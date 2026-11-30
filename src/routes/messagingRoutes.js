import express from "express";
import {
  getConversations,
  getMessages,
  getUnreadCount,
  postConversationRead,
  postMessage,
} from "../controllers/messagingController.js";
import { requireApproved, requireAuth } from "../middleware/auth.js";
import { messageLimiter } from "../middleware/rateLimiters.js";

const router = express.Router();
router.use(requireAuth, requireApproved);

router.get("/conversations", getConversations);
router.get("/conversations/:id/messages", getMessages);
router.post("/conversations/:id/messages", messageLimiter, postMessage);
router.post("/conversations/:id/read", postConversationRead);
router.get("/unread-count", getUnreadCount);

export default router;
