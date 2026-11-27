import bcrypt from "bcryptjs";
import { pool } from "../config/db.js";

// Loads a member's privacy and notification settings (creating defaults if missing).
export async function getUserSettings(userId) {
  await pool.query("INSERT IGNORE INTO user_settings (user_id) VALUES (?)", [userId]);
  const [[row]] = await pool.query("SELECT * FROM user_settings WHERE user_id = ? LIMIT 1", [
    userId,
  ]);

  return {
    showPhotoTo: row.show_photo_to,
    showContactTo: row.show_contact_to,
    showOnlineStatus: Number(row.show_online_status) === 1,
    showLastSeen: Number(row.show_last_seen) === 1,
    hideProfile: Number(row.hide_profile) === 1,
    notifyInterests: Number(row.notify_interests) === 1,
    notifyMessages: Number(row.notify_messages) === 1,
    notifyProfileViews: Number(row.notify_profile_views) === 1,
    notifyEmail: Number(row.notify_email) === 1,
  };
}

// Updates privacy and notification toggles in user_settings.
export async function updateUserSettings(userId, data) {
  await pool.query(
    `INSERT INTO user_settings
      (user_id, show_photo_to, show_contact_to, show_online_status, show_last_seen,
       hide_profile, notify_interests, notify_messages, notify_profile_views, notify_email)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       show_photo_to = VALUES(show_photo_to),
       show_contact_to = VALUES(show_contact_to),
       show_online_status = VALUES(show_online_status),
       show_last_seen = VALUES(show_last_seen),
       hide_profile = VALUES(hide_profile),
       notify_interests = VALUES(notify_interests),
       notify_messages = VALUES(notify_messages),
       notify_profile_views = VALUES(notify_profile_views),
       notify_email = VALUES(notify_email)`,
    [
      userId,
      data.showPhotoTo,
      data.showContactTo,
      data.showOnlineStatus,
      data.showLastSeen,
      data.hideProfile,
      data.notifyInterests,
      data.notifyMessages,
      data.notifyProfileViews,
      data.notifyEmail,
    ],
  );

  return getUserSettings(userId);
}

// Verifies the user's current password and updates it to a new bcrypt-hashed password.
export async function changeUserPassword(userId, currentPassword, newPassword) {
  const [[user]] = await pool.query("SELECT password_hash FROM users WHERE id = ? LIMIT 1", [
    userId,
  ]);
  if (!user) {
    const err = new Error("User not found.");
    err.statusCode = 404;
    throw err;
  }

  const matches = await bcrypt.compare(currentPassword, user.password_hash);
  if (!matches) {
    const err = new Error("Current password is incorrect.");
    err.statusCode = 400;
    throw err;
  }

  const newHash = await bcrypt.hash(newPassword, 12);
  await pool.query("UPDATE users SET password_hash = ? WHERE id = ?", [newHash, userId]);
}

// Marks a member's account as deactivated after confirming their password.
export async function deactivateUserAccount(userId, password) {
  const [[user]] = await pool.query("SELECT password_hash FROM users WHERE id = ? LIMIT 1", [
    userId,
  ]);
  if (!user) {
    const err = new Error("User not found.");
    err.statusCode = 404;
    throw err;
  }

  const matches = await bcrypt.compare(password, user.password_hash);
  if (!matches) {
    const err = new Error("Password is incorrect.");
    err.statusCode = 400;
    throw err;
  }

  await pool.query(
    "UPDATE users SET status = 'deactivated', deactivated_at = NOW() WHERE id = ?",
    [userId],
  );
}

// Files an abuse/fake-profile report against another member.
export async function createMemberReport(reporterId, reportedUserId, reason, note = "") {
  if (String(reporterId) === String(reportedUserId)) {
    const err = new Error("You cannot report yourself.");
    err.statusCode = 400;
    throw err;
  }

  const [[target]] = await pool.query("SELECT id FROM users WHERE id = ? LIMIT 1", [
    reportedUserId,
  ]);
  if (!target) {
    const err = new Error("Reported member not found.");
    err.statusCode = 404;
    throw err;
  }

  await pool.query(
    "INSERT INTO reports (reporter_id, reported_user_id, reason, note, status) VALUES (?, ?, ?, ?, 'open')",
    [reporterId, reportedUserId, reason, note || null],
  );
}

// Creates a new support ticket for the signed-in member.
export async function createSupportTicket(userId, category, subject, message) {
  await pool.query(
    "INSERT INTO support_tickets (user_id, category, subject, message, status) VALUES (?, ?, ?, ?, 'open')",
    [userId, category, subject, message],
  );

  const [[ticket]] = await pool.query(
    "SELECT id, category, subject, message, status, created_at FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1",
    [userId],
  );

  return {
    id: String(ticket.id),
    category: ticket.category,
    subject: ticket.subject,
    message: ticket.message,
    status: ticket.status,
    createdAt: ticket.created_at,
  };
}

// Lists the signed-in member's own support tickets.
export async function listSupportTickets(userId) {
  const [rows] = await pool.query(
    "SELECT id, category, subject, message, status, created_at FROM support_tickets WHERE user_id = ? ORDER BY created_at DESC",
    [userId],
  );
  return rows.map((t) => ({
    id: String(t.id),
    category: t.category,
    subject: t.subject,
    message: t.message,
    status: t.status,
    createdAt: t.created_at,
  }));
}
