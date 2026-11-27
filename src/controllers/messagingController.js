import { z } from "zod";
import {
  getConversationMessages,
  listConversations,
  markConversationRead,
  sendMessage,
} from "../services/messagingService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const sendMessageSchema = z.object({
  body: z.string().trim().min(1, "Message cannot be empty.").max(2000, "Message max 2000 characters."),
});

// Handles GET /api/conversations — lists conversations for the signed-in member.
export async function getConversations(req, res) {
  const conversations = await listConversations(req.user.id);
  return sendSuccess(res, { conversations });
}

// Handles GET /api/conversations/:id/messages — returns paginated messages in a conversation.
export async function getMessages(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid conversation ID.", 400);

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 30));
  const data = await getConversationMessages(req.user.id, req.params.id, page, limit);
  return sendSuccess(res, data);
}

// Handles POST /api/conversations/:id/messages — sends a message in a conversation.
export async function postMessage(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid conversation ID.", 400);

  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const message = await sendMessage(req.user, req.params.id, parsed.data.body);
  return sendSuccess(res, { message }, 201);
}

// Handles PATCH /api/conversations/:id/read — marks the other member's messages as read.
export async function patchConversationRead(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid conversation ID.", 400);

  const result = await markConversationRead(req.user.id, req.params.id);
  return sendSuccess(res, result);
}
