import rateLimit from "express-rate-limit";
import { env } from "../config/env.js";

// Creates a rate limiter that returns the standard { success: false, message } error format.
function createLimiter(windowMinutes, prodLimit, devLimit, message) {
  return rateLimit({
    windowMs: windowMinutes * 60 * 1000,
    limit: env.isProduction ? prodLimit : devLimit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ success: false, message });
    },
  });
}

// Strict rate limit for registration, login, and password reset endpoints.
export const strictAuthLimiter = createLimiter(
  15,
  10,
  100,
  "Too many attempts. Please wait a few minutes and try again.",
);

// Normal rate limit applied across general API endpoints.
export const apiLimiter = createLimiter(
  15,
  200,
  1000,
  "Too many requests. Please slow down and try again shortly.",
);

// Rate limit for sending chat messages (per IP).
export const messageLimiter = createLimiter(
  1,
  30,
  120,
  "You are sending messages too quickly. Please pause for a moment.",
);
