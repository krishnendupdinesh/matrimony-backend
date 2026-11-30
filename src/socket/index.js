import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { pool } from "../config/db.js";
import { env } from "../config/env.js";
import { MEMBER_COOKIE } from "../utils/cookies.js";
import {
  getChatPartnerIds,
  loadParticipantConversation,
  markConversationRead,
  markMessagesDeliveredForUser,
  sendMessage,
  updateUserLastSeen,
} from "../services/messagingService.js";

const RATE_LIMIT_MAX_MESSAGES = 20;
const RATE_LIMIT_WINDOW_MS = 10_000;

let ioInstance = null;

// In-memory presence map: userId -> number of active sockets.
// Note: This requires running a single backend instance. Use @socket.io/redis-adapter to scale horizontally.
const onlineCounts = new Map();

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

// Emits an event to a specific user's private room (syncs all tabs/devices for that user).
export function emitToUser(userId, eventName, payload) {
  if (!ioInstance) return;
  ioInstance.to(`user:${userId}`).emit(eventName, payload);
}

// Returns true if a member currently has at least one active socket connection.
export function isUserOnline(userId) {
  return (onlineCounts.get(String(userId)) || 0) > 0;
}

// Emits a presence update only to the given user's chat partners.
async function broadcastPresenceToPartners(userId, online, lastSeen = null) {
  try {
    const partnerIds = await getChatPartnerIds(userId);
    const payload = { userId: String(userId), online, lastSeen };
    for (const partnerId of partnerIds) {
      emitToUser(partnerId, "presence:update", payload);
    }
  } catch (err) {
    console.error("Failed to broadcast presence update:", err.message);
  }
}

// Attaches and configures Socket.IO on the HTTP server.
export function setupSocketServer(httpServer) {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: env.ALLOWED_ORIGINS,
      credentials: true,
    },
    transports: ["websocket", "polling"],
  });

  // Authenticate every socket handshake via auth.token or the httpOnly session cookie.
  ioInstance.use(async (socket, next) => {
    try {
      const authToken = socket.handshake.auth?.token;
      const cookies = parseCookieHeader(socket.handshake.headers.cookie || "");
      const token = (typeof authToken === "string" && authToken.trim()) || cookies[MEMBER_COOKIE];

      if (!token) {
        return next(new Error("Authentication required."));
      }

      const payload = jwt.verify(token, env.JWT_SECRET);
      const [[user]] = await pool.query(
        "SELECT id, name, gender, status, role FROM users WHERE id = ? LIMIT 1",
        [payload.sub],
      );

      if (!user || user.role !== "user" || user.status !== "approved") {
        return next(new Error("Account must be active and approved to connect."));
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

    // Track online presence count across multiple tabs/devices.
    const prevCount = onlineCounts.get(userId) || 0;
    onlineCounts.set(userId, prevCount + 1);

    if (prevCount === 0) {
      broadcastPresenceToPartners(userId, true, null);
    }

    // Mark any undelivered messages sent to this user as delivered and notify senders.
    markMessagesDeliveredForUser(userId).catch((err) => {
      console.error("Failed to mark messages delivered on connect:", err.message);
    });

    // Sliding-window rate limiter per socket: max 20 messages per 10 seconds.
    const messageTimestamps = [];

    // Send a message, persist to DB, ack with saved message + tempId, and emit live.
    socket.on("message:send", async (data, callback) => {
      const ack = typeof callback === "function" ? callback : () => {};

      const now = Date.now();
      while (messageTimestamps.length > 0 && now - messageTimestamps[0] > RATE_LIMIT_WINDOW_MS) {
        messageTimestamps.shift();
      }
      if (messageTimestamps.length >= RATE_LIMIT_MAX_MESSAGES) {
        const friendly = "You are sending messages too fast. Please wait a few seconds.";
        socket.emit("error", { message: friendly });
        return ack({ success: false, message: friendly });
      }
      messageTimestamps.push(now);

      try {
        const conversationId = String(data?.conversationId || "");
        const body = String(data?.body || "");
        const tempId = data?.tempId ? String(data.tempId) : null;

        if (!/^\d+$/.test(conversationId)) {
          throw new Error("Invalid conversation ID.");
        }

        const message = await sendMessage(socket.user, conversationId, body, { tempId });
        ack({ success: true, data: { message, tempId } });
      } catch (err) {
        ack({
          success: false,
          code: err.code || null,
          message: err.message || "Could not send message.",
        });
      }
    });

    // Forward typing indicators only after confirming participation in DB.
    async function handleTyping(data, isTyping) {
      try {
        const conversationId = String(data?.conversationId || "");
        if (!/^\d+$/.test(conversationId)) return;

        const { otherUserId } = await loadParticipantConversation(userId, conversationId);
        emitToUser(otherUserId, "typing", {
          conversationId,
          userId,
          isTyping,
        });
      } catch {
        // Silently ignore invalid or unauthorized typing events.
      }
    }

    socket.on("typing:start", (data) => handleTyping(data, true));
    socket.on("typing:stop", (data) => handleTyping(data, false));

    // Mark the other participant's messages as seen and notify them so ticks update.
    socket.on("messages:seen", async (data, callback) => {
      const ack = typeof callback === "function" ? callback : () => {};
      try {
        const conversationId = String(data?.conversationId || "");
        if (!/^\d+$/.test(conversationId)) {
          throw new Error("Invalid conversation ID.");
        }
        const result = await markConversationRead(userId, conversationId);
        ack({ success: true, data: result });
      } catch (err) {
        ack({ success: false, message: err.message || "Could not mark messages as seen." });
      }
    });

    socket.on("disconnect", async () => {
      const remaining = Math.max(0, (onlineCounts.get(userId) || 1) - 1);
      if (remaining === 0) {
        onlineCounts.delete(userId);
        const lastSeen = new Date().toISOString();
        try {
          await updateUserLastSeen(userId);
        } catch (err) {
          console.error("Failed to save last_seen on disconnect:", err.message);
        }
        broadcastPresenceToPartners(userId, false, lastSeen);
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
