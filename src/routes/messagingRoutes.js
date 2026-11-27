import express from "express";
import {
  getConversations,
  getMessages,
  patchConversationRead,
  postMessage,
} from "../controllers/messagingController.js";
import { requireApproved, requireAuth } from "../middleware/auth.js";
import { messageLimiter } from "../middleware/rateLimiters.js";

const router = express.Router();
router.use(requireAuth, requireApproved);

router.get("/", getConversations);
router.get("/:id/messages", getMessages);
router.post("/:id/messages", messageLimiter, postMessage);
router.patch("/:id/read", patchConversationRead);

export default router;
