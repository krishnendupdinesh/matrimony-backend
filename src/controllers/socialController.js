import { z } from "zod";
import {
  addToShortlist,
  blockMember,
  listBlocks,
  listInterests,
  listShortlist,
  removeFromShortlist,
  respondToInterest,
  sendInterest,
  unblockMember,
} from "../services/socialService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const sendInterestSchema = z.object({
  receiverId: z.string().regex(/^\d+$/, "Invalid receiver ID."),
  note: z.string().trim().max(300).optional().default(""),
});

const respondInterestSchema = z.object({
  action: z.enum(["accept", "decline", "withdraw"]),
});

const shortlistSchema = z.object({
  targetUserId: z.string().regex(/^\d+$/, "Invalid member ID."),
  note: z.string().trim().max(300).optional().default(""),
});

const blockSchema = z.object({
  blockedId: z.string().regex(/^\d+$/, "Invalid member ID."),
});

// Handles GET /api/interests?type=received|sent|accepted.
export async function getInterests(req, res) {
  const type = ["received", "sent", "accepted"].includes(req.query.type)
    ? req.query.type
    : "received";
  const interests = await listInterests(req.user.id, type);
  return sendSuccess(res, { interests });
}

// Handles POST /api/interests — sends an interest to another member.
export async function postInterest(req, res) {
  const parsed = sendInterestSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const interest = await sendInterest(req.user, parsed.data.receiverId, parsed.data.note);
  return sendSuccess(res, { interest }, 201);
}

// Handles PATCH /api/interests/:id — accept, decline, or withdraw an interest.
export async function patchInterest(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid interest ID.", 400);

  const parsed = respondInterestSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const result = await respondToInterest(req.user, req.params.id, parsed.data.action);
  return sendSuccess(res, result);
}

// Handles GET /api/shortlist — returns shortlisted members.
export async function getShortlist(req, res) {
  const items = await listShortlist(req.user.id);
  return sendSuccess(res, { shortlist: items });
}

// Handles POST /api/shortlist — adds a member to the shortlist.
export async function postShortlist(req, res) {
  const parsed = shortlistSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  await addToShortlist(req.user, parsed.data.targetUserId, parsed.data.note);
  return sendSuccess(res, { message: "Added to shortlist." }, 201);
}

// Handles DELETE /api/shortlist/:targetUserId — removes a member from the shortlist.
export async function deleteShortlist(req, res) {
  if (!/^\d+$/.test(req.params.targetUserId)) return sendError(res, "Invalid member ID.", 400);

  await removeFromShortlist(req.user.id, req.params.targetUserId);
  return sendSuccess(res, { message: "Removed from shortlist." });
}

// Handles GET /api/blocks — lists blocked members.
export async function getBlocks(req, res) {
  const blocks = await listBlocks(req.user.id);
  return sendSuccess(res, { blocks });
}

// Handles POST /api/blocks — blocks a member.
export async function postBlock(req, res) {
  const parsed = blockSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  await blockMember(req.user.id, parsed.data.blockedId);
  return sendSuccess(res, { message: "Member blocked." }, 201);
}

// Handles DELETE /api/blocks/:blockedId — unblocks a member.
export async function deleteBlock(req, res) {
  if (!/^\d+$/.test(req.params.blockedId)) return sendError(res, "Invalid member ID.", 400);

  await unblockMember(req.user.id, req.params.blockedId);
  return sendSuccess(res, { message: "Member unblocked." });
}
