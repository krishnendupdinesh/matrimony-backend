import {
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/notificationService.js";
import { sendError, sendSuccess } from "../utils/response.js";

// Handles GET /api/notifications — returns paginated notifications and unread count.
export async function getNotifications(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const data = await listNotifications(req.user.id, page, limit);
  return sendSuccess(res, data);
}

// Handles PATCH /api/notifications/:id/read — marks a single notification as read.
export async function patchNotificationRead(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid notification ID.", 400);
  const result = await markNotificationRead(req.user.id, req.params.id);
  return sendSuccess(res, result);
}

// Handles PATCH /api/notifications/read-all — marks all notifications as read.
export async function patchAllNotificationsRead(req, res) {
  const result = await markAllNotificationsRead(req.user.id);
  return sendSuccess(res, result);
}
