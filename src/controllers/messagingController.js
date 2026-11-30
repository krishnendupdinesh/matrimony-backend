import { z } from "zod";
import {
  getConversationMessages,
  getUnreadMessageCount,
  listConversations,
  markConversationRead,
  sendMessage,
} from "../services/messagingService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const sendMessageSchema = z.object({
  body: z.string().trim().min(1, "Message cannot be empty.").max(2000, "Message max 2000 characters."),
});

// Handles GET /api/chat/conversations — lists conversations for the signed-in member (supports ?q=).
export async function getConversations(req, res) {
  const q = typeof req.query.q === "string" ? req.query.q : "";
  const conversations = await listConversations(req.user.id, q);
  return sendSuccess(res, { conversations });
}

// Handles GET /api/chat/conversations/:id/messages — returns cursor-paginated messages (?before=&limit=30).
export async function getMessages(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid conversation ID.", 400);

  const before = typeof req.query.before === "string" ? req.query.before : null;
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 30));
  const data = await getConversationMessages(req.user.id, req.params.id, { before, limit });
  return sendSuccess(res, data);
}

// Handles POST /api/chat/conversations/:id/messages — sends a message in a conversation via REST.
export async function postMessage(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid conversation ID.", 400);

  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const message = await sendMessage(req.user, req.params.id, parsed.data.body);
  return sendSuccess(res, { message }, 201);
}

// Handles POST /api/chat/conversations/:id/read — marks the other member's messages as seen.
export async function postConversationRead(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid conversation ID.", 400);

  const result = await markConversationRead(req.user.id, req.params.id);
  return sendSuccess(res, result);
}

// Handles GET /api/chat/unread-count — returns total unread messages for the navbar badge.
export async function getUnreadCount(req, res) {
  const unreadCount = await getUnreadMessageCount(req.user.id);
  return sendSuccess(res, { unreadCount });
}
