import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { pool } from "../config/db.js";
import { env } from "../config/env.js";
import { MEMBER_COOKIE } from "../utils/cookies.js";
import { markConversationRead, sendMessage } from "../services/messagingService.js";

let ioInstance = null;
const onlineCounts = new Map(); // userId -> number of active sockets

// Parses a raw Cookie header string into a key-value map.
function parseCookieHeader(cookieHeader = "") {
  const result = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = decodeURIComponent(part.slice(idx + 1).trim());
    result[key] = value;
  }
  return result;
}

// Emits an event to a specific user's private room if Socket.IO is running.
export function emitToUser(userId, eventName, payload) {
  if (!ioInstance) return;
  ioInstance.to(`user:${userId}`).emit(eventName, payload);
}

// Returns true if a member currently has at least one active socket connection.
export function isUserOnline(userId) {
  return (onlineCounts.get(String(userId)) || 0) > 0;
}

// Attaches and configures Socket.IO on the HTTP server using the member JWT cookie.
export function setupSocketServer(httpServer) {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: env.ALLOWED_ORIGINS,
      credentials: true,
    },
  });

  // Authenticate every socket handshake via the httpOnly session cookie.
  ioInstance.use(async (socket, next) => {
    try {
      const cookies = parseCookieHeader(socket.handshake.headers.cookie || "");
      const token = cookies[MEMBER_COOKIE];
      if (!token) return next(new Error("Authentication required."));

      const payload = jwt.verify(token, env.JWT_SECRET);
      const [[user]] = await pool.query(
        "SELECT id, name, gender, status FROM users WHERE id = ? AND role = 'user' LIMIT 1",
        [payload.sub],
      );
      if (!user || user.status === "suspended" || user.status === "deactivated") {
        return next(new Error("Invalid session."));
      }

      socket.user = {
        id: String(user.id),
        name: user.name,
        gender: user.gender,
        status: user.status,
      };
      next();
    } catch {
      next(new Error("Invalid or expired session."));
    }
  });

  ioInstance.on("connection", (socket) => {
    const userId = socket.user.id;
    socket.join(`user:${userId}`);

    // Track online presence count across multiple tabs.
    const prevCount = onlineCounts.get(userId) || 0;
    onlineCounts.set(userId, prevCount + 1);
    if (prevCount === 0) {
      ioInstance.emit("presence:update", { userId, online: true });
    }

    // Send a message using the exact same service function as REST.
    socket.on("message:send", async (data, callback) => {
      try {
        const conversationId = String(data?.conversationId || "");
        const body = String(data?.body || "");
        if (!/^\d+$/.test(conversationId)) {
          throw new Error("Invalid conversation ID.");
        }
        const message = await sendMessage(socket.user, conversationId, body);
        if (typeof callback === "function") {
          callback({ success: true, data: { message } });
        }
      } catch (err) {
        if (typeof callback === "function") {
          callback({ success: false, message: err.message || "Could not send message." });
        }
      }
    });

    // Forward typing indicators to the recipient's room.
    socket.on("typing:start", (data) => {
      const recipientId = String(data?.recipientId || "");
      if (/^\d+$/.test(recipientId)) {
        emitToUser(recipientId, "typing:start", {
          conversationId: String(data?.conversationId || ""),
          userId,
        });
      }
    });

    socket.on("typing:stop", (data) => {
      const recipientId = String(data?.recipientId || "");
      if (/^\d+$/.test(recipientId)) {
        emitToUser(recipientId, "typing:stop", {
          conversationId: String(data?.conversationId || ""),
          userId,
        });
      }
    });

    // Mark messages read and notify the sender with a read receipt.
    socket.on("conversation:read", async (data, callback) => {
      try {
        const conversationId = String(data?.conversationId || "");
        if (!/^\d+$/.test(conversationId)) {
          throw new Error("Invalid conversation ID.");
        }
        const result = await markConversationRead(userId, conversationId);
        if (typeof callback === "function") {
          callback({ success: true, data: result });
        }
      } catch (err) {
        if (typeof callback === "function") {
          callback({ success: false, message: err.message || "Could not mark as read." });
        }
      }
    });

    socket.on("disconnect", () => {
      const remaining = Math.max(0, (onlineCounts.get(userId) || 1) - 1);
      if (remaining === 0) {
        onlineCounts.delete(userId);
        ioInstance.emit("presence:update", { userId, online: false });
      } else {
        onlineCounts.set(userId, remaining);
      }
    });
  });

  return ioInstance;
}

// Closes the Socket.IO server cleanly during graceful shutdown.
export async function closeSocketServer() {
  if (!ioInstance) return;
  await new Promise((resolve) => ioInstance.close(resolve));
  ioInstance = null;
}
