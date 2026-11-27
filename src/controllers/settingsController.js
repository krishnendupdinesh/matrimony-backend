import { z } from "zod";
import {
  changeUserPassword,
  createMemberReport,
  createSupportTicket,
  deactivateUserAccount,
  getUserSettings,
  listSupportTickets,
  updateUserSettings,
} from "../services/settingsService.js";
import { clearMemberCookie } from "../utils/cookies.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const settingsSchema = z.object({
  showPhotoTo: z.enum(["everyone", "members", "accepted"]).default("members"),
  showContactTo: z.enum(["accepted_premium", "accepted", "none"]).default("accepted_premium"),
  showOnlineStatus: z.boolean().default(true),
  showLastSeen: z.boolean().default(true),
  hideProfile: z.boolean().default(false),
  notifyInterests: z.boolean().default(true),
  notifyMessages: z.boolean().default(true),
  notifyProfileViews: z.boolean().default(true),
  notifyEmail: z.boolean().default(true),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required."),
  newPassword: z
    .string()
    .min(8, "New password must be at least 8 characters.")
    .max(100)
    .regex(/[A-Za-z]/, "New password must include at least one letter.")
    .regex(/\d/, "New password must include at least one number."),
});

const deactivateSchema = z.object({
  password: z.string().min(1, "Please enter your password to confirm deactivation."),
});

const reportSchema = z.object({
  reportedUserId: z.string().regex(/^\d+$/, "Invalid member ID."),
  reason: z.string().trim().min(3, "Please select or enter a reason.").max(120),
  note: z.string().trim().max(1000).optional().default(""),
});

const supportSchema = z.object({
  category: z.string().trim().min(2).max(50).default("General"),
  subject: z.string().trim().min(3, "Subject must be at least 3 characters.").max(150),
  message: z.string().trim().min(10, "Please describe your issue in at least 10 characters.").max(2000),
});

// Handles GET /api/settings — returns user privacy and notification settings.
export async function fetchSettings(req, res) {
  const settings = await getUserSettings(req.user.id);
  return sendSuccess(res, { settings });
}

// Handles PUT /api/settings — updates user privacy and notification settings.
export async function putSettings(req, res) {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const settings = await updateUserSettings(req.user.id, parsed.data);
  return sendSuccess(res, { settings });
}

// Handles POST /api/auth/change-password — changes the signed-in user's password.
export async function postChangePassword(req, res) {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  await changeUserPassword(req.user.id, parsed.data.currentPassword, parsed.data.newPassword);
  return sendSuccess(res, { message: "Password changed successfully." });
}

// Handles POST /api/account/deactivate — deactivates the account and clears the session cookie.
export async function postDeactivateAccount(req, res) {
  const parsed = deactivateSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  await deactivateUserAccount(req.user.id, parsed.data.password);
  clearMemberCookie(res);
  return sendSuccess(res, { message: "Your account has been deactivated." });
}

// Handles POST /api/reports — submits a report against another member.
export async function postReport(req, res) {
  const parsed = reportSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  await createMemberReport(
    req.user.id,
    parsed.data.reportedUserId,
    parsed.data.reason,
    parsed.data.note,
  );
  return sendSuccess(res, { message: "Report submitted. Our team will review it." }, 201);
}

// Handles POST /api/support — submits a support ticket.
export async function postSupportTicket(req, res) {
  const parsed = supportSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const ticket = await createSupportTicket(
    req.user.id,
    parsed.data.category,
    parsed.data.subject,
    parsed.data.message,
  );
  return sendSuccess(res, { ticket }, 201);
}

// Handles GET /api/support — lists the signed-in member's support tickets.
export async function getSupportTickets(req, res) {
  const tickets = await listSupportTickets(req.user.id);
  return sendSuccess(res, { tickets });
}
