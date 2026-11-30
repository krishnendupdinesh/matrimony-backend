import http from "node:http";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env, validateEnv } from "./config/env.js";
import { pingDb, pool } from "./config/db.js";
import { postRazorpayWebhook } from "./controllers/paymentController.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";
import { apiLimiter } from "./middleware/rateLimiters.js";
import { requestLogger } from "./middleware/requestLogger.js";
import adminRoutes from "./routes/adminRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import contentRoutes from "./routes/contentRoutes.js";
import discoveryRoutes from "./routes/discoveryRoutes.js";
import horoscopeRoutes from "./routes/horoscopeRoutes.js";
import messagingRoutes from "./routes/messagingRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import profileRoutes from "./routes/profileRoutes.js";
import settingsRoutes from "./routes/settingsRoutes.js";
import socialRoutes from "./routes/socialRoutes.js";
import { closeSocketServer, setupSocketServer } from "./socket/index.js";
import { ensureBannerSchema } from "./controllers/contentController.js";
import { ensureChatSchema } from "./services/messagingService.js";
import { ensureProfileStaffSchema } from "./services/profileService.js";
import { sendError, sendSuccess } from "./utils/response.js";

// Fail fast on startup if required environment variables are missing.
validateEnv();

const app = express();
app.set("trust proxy", 1);

app.use(helmet());
app.use(
  cors({
    origin: env.ALLOWED_ORIGINS,
    credentials: true,
  }),
);
app.use(requestLogger);

// Razorpay webhook MUST receive the raw request body before express.json() parses it.
app.post(
  "/api/webhooks/razorpay",
  express.raw({ type: "application/json", limit: "1mb" }),
  postRazorpayWebhook,
);

app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use("/api", apiLimiter);

// Health check endpoints
app.get("/health", (_req, res) => {
  return sendSuccess(res, { status: "ok", uptimeSeconds: Math.round(process.uptime()) });
});

app.get("/health/db", async (_req, res) => {
  try {
    const info = await pingDb();
    return sendSuccess(res, { db: "tidb", version: info.version });
  } catch (err) {
    console.error("DB health check failed:", err.message);
    return sendError(res, "Database unreachable.", 503);
  }
});

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/chat", messagingRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/horoscope", horoscopeRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/content", contentRoutes);
app.use("/api", discoveryRoutes);
app.use("/api", socialRoutes);
app.use("/api", settingsRoutes);
app.use("/api", paymentRoutes);

// 404 and central error handler
app.use(notFoundHandler);
app.use(errorHandler);

const httpServer = http.createServer(app);
setupSocketServer(httpServer);

process.on("unhandledRejection", (err) => {
  console.error("Unhandled promise rejection:", err);
});

// Gracefully closes HTTP connections, Socket.IO, and the TiDB pool on shutdown signals.
async function shutdown(signal) {
  console.log(`Received ${signal}. Shutting down gracefully...`);
  try {
    await closeSocketServer();
    await new Promise((resolve) => httpServer.close(resolve));
    await pool.end();
    console.log("Shutdown complete.");
    process.exit(0);
  } catch (err) {
    console.error("Error during shutdown:", err);
    process.exit(1);
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

const HOST = "0.0.0.0";
Promise.all([ensureChatSchema(), ensureBannerSchema(), ensureProfileStaffSchema()])
  .catch((err) => console.error("Failed to ensure startup schemas:", err))
  .finally(() => {
    httpServer.listen(env.PORT, HOST, () => {
      console.log(`Manasammatham API running on http://${HOST}:${env.PORT} (${env.NODE_ENV})`);
    });
  });
