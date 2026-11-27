import { pool } from "../config/db.js";
import { emitToUser } from "../socket/index.js";

// Maps notification kinds to user_settings preference columns.
const PREFERENCE_COLUMN = {
  interest_received: "notify_interests",
  interest_accepted: "notify_interests",
  message: "notify_messages",
  profile_view: "notify_profile_views",
};

// Creates a notification respecting user_settings preferences and pushes it live via Socket.IO.
export async function createNotification({ userId, kind, title, body = "", link = "" }) {
  const prefCol = PREFERENCE_COLUMN[kind];
  if (prefCol) {
    const [[settings]] = await pool.query(
      `SELECT ${prefCol} AS allowed FROM user_settings WHERE user_id = ? LIMIT 1`,
      [userId],
    );
    if (settings && Number(settings.allowed) === 0) {
      return null;
    }
  }

  await pool.query(
    `INSERT INTO notifications (user_id, kind, title, body, link)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, kind, title, body, link],
  );

  const [[created]] = await pool.query(
    `SELECT id, user_id, kind, title, body, link, read_at, created_at
       FROM notifications
      WHERE user_id = ?
      ORDER BY id DESC
      LIMIT 1`,
    [userId],
  );

  if (!created) return null;

  const formatted = {
    id: String(created.id),
    kind: created.kind,
    title: created.title,
    body: created.body || "",
    link: created.link || "",
    readAt: created.read_at,
    createdAt: created.created_at,
  };

  emitToUser(userId, "notification:new", formatted);
  return formatted;
}

// Returns paginated notifications for a member along with their unread count.
export async function listNotifications(userId, page = 1, limit = 20) {
  const offset = (page - 1) * limit;

  const [[counts]] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) AS unread
       FROM notifications
      WHERE user_id = ?`,
    [userId],
  );

  const [rows] = await pool.query(
    `SELECT id, kind, title, body, link, read_at, created_at
       FROM notifications
      WHERE user_id = ?
      ORDER BY created_at DESC
      LIMIT ? OFFSET ?`,
    [userId, limit, offset],
  );

  const total = Number(counts?.total || 0);
  return {
    unreadCount: Number(counts?.unread || 0),
    notifications: rows.map((r) => ({
      id: String(r.id),
      kind: r.kind,
      title: r.title,
      body: r.body || "",
      link: r.link || "",
      readAt: r.read_at,
      createdAt: r.created_at,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

// Marks a single notification owned by the user as read.
export async function markNotificationRead(userId, notificationId) {
  const [result] = await pool.query(
    "UPDATE notifications SET read_at = NOW() WHERE id = ? AND user_id = ? AND read_at IS NULL",
    [notificationId, userId],
  );
  return { updated: result.affectedRows > 0 };
}

// Marks all unread notifications for the user as read.
export async function markAllNotificationsRead(userId) {
  const [result] = await pool.query(
    "UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL",
    [userId],
  );
  return { updatedCount: result.affectedRows };
}
