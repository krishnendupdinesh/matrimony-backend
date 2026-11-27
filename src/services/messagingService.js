import { pool } from "../config/db.js";
import { emitToUser, isUserOnline } from "../socket/index.js";
import { hasAcceptedInterest, isBlockedBetween } from "../utils/memberCard.js";
import { createNotification } from "./notificationService.js";

const MAX_MESSAGE_LENGTH = 2000;

// Loads a conversation and confirms the user is one of its two participants.
async function loadParticipantConversation(userId, conversationId) {
  const [[conv]] = await pool.query(
    "SELECT id, user_a, user_b, created_at FROM conversations WHERE id = ? LIMIT 1",
    [conversationId],
  );
  if (!conv) {
    const err = new Error("Conversation not found.");
    err.statusCode = 404;
    throw err;
  }

  const isA = String(conv.user_a) === String(userId);
  const isB = String(conv.user_b) === String(userId);
  if (!isA && !isB) {
    const err = new Error("You do not have access to this conversation.");
    err.statusCode = 403;
    throw err;
  }

  const otherUserId = isA ? String(conv.user_b) : String(conv.user_a);
  return { conv, otherUserId };
}

// Lists all conversations for the signed-in member with last message, unread count, and online flag.
export async function listConversations(userId) {
  const [rows] = await pool.query(
    `SELECT c.id AS conversation_id,
            c.created_at AS conversation_created_at,
            u.id AS other_id,
            u.name AS other_name,
            u.profile_code AS other_profile_code,
            (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS other_avatar,
            (SELECT body FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
            (SELECT created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.sender_id != ? AND m.read_at IS NULL) AS unread_count
       FROM conversations c
       JOIN users u ON u.id = IF(c.user_a = ?, c.user_b, c.user_a)
      WHERE (c.user_a = ? OR c.user_b = ?)
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
           WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
      ORDER BY COALESCE(last_message_at, c.created_at) DESC`,
    [userId, userId, userId, userId, userId, userId],
  );

  return rows.map((r) => ({
    id: String(r.conversation_id),
    member: {
      id: String(r.other_id),
      name: r.other_name,
      profileCode: r.other_profile_code || "",
      avatarUrl: r.other_avatar || null,
      online: isUserOnline(r.other_id),
    },
    lastMessage: r.last_message || null,
    lastMessageAt: r.last_message_at || r.conversation_created_at,
    unreadCount: Number(r.unread_count || 0),
  }));
}

// Returns paginated messages in a conversation (newest pages first, ordered chronologically inside page).
export async function getConversationMessages(userId, conversationId, page = 1, limit = 30) {
  await loadParticipantConversation(userId, conversationId);

  const [[countRow]] = await pool.query(
    "SELECT COUNT(*) AS total FROM messages WHERE conversation_id = ?",
    [conversationId],
  );
  const total = Number(countRow?.total || 0);
  const offset = (page - 1) * limit;

  const [rows] = await pool.query(
    `SELECT id, conversation_id, sender_id, body, read_at, created_at
       FROM messages
      WHERE conversation_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
    [conversationId, limit, offset],
  );

  return {
    messages: rows.reverse().map((m) => ({
      id: String(m.id),
      conversationId: String(m.conversation_id),
      senderId: String(m.sender_id),
      body: m.body,
      readAt: m.read_at,
      createdAt: m.created_at,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

// Shared service used by both REST and Socket.IO to validate rules, store a message, emit live, and notify.
export async function sendMessage(sender, conversationId, rawBody) {
  const body = String(rawBody || "").trim();
  if (!body) {
    const err = new Error("Message cannot be empty.");
    err.statusCode = 400;
    throw err;
  }
  if (body.length > MAX_MESSAGE_LENGTH) {
    const err = new Error(`Message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`);
    err.statusCode = 400;
    throw err;
  }

  const { otherUserId } = await loadParticipantConversation(sender.id, conversationId);

  // Enforce both accounts approved, not blocked, and accepted interest.
  const [[otherUser]] = await pool.query(
    "SELECT id, status FROM users WHERE id = ? LIMIT 1",
    [otherUserId],
  );
  if (sender.status !== "approved" || !otherUser || otherUser.status !== "approved") {
    const err = new Error("Both members must have approved profiles to exchange messages.");
    err.statusCode = 403;
    throw err;
  }

  if (await isBlockedBetween(sender.id, otherUserId)) {
    const err = new Error("You cannot message this member.");
    err.statusCode = 403;
    throw err;
  }

  if (!(await hasAcceptedInterest(sender.id, otherUserId))) {
    const err = new Error("An accepted interest is required before messaging.");
    err.statusCode = 403;
    throw err;
  }

  await pool.query(
    "INSERT INTO messages (conversation_id, sender_id, body) VALUES (?, ?, ?)",
    [conversationId, sender.id, body],
  );

  const [[created]] = await pool.query(
    `SELECT id, conversation_id, sender_id, body, read_at, created_at
       FROM messages
      WHERE conversation_id = ? AND sender_id = ?
      ORDER BY id DESC
      LIMIT 1`,
    [conversationId, sender.id],
  );

  const formatted = {
    id: String(created.id),
    conversationId: String(created.conversation_id),
    senderId: String(created.sender_id),
    body: created.body,
    readAt: created.read_at,
    createdAt: created.created_at,
  };

  // Deliver instantly to the recipient via Socket.IO.
  emitToUser(otherUserId, "message:new", formatted);

  // Create at most one unread message notification per conversation until read.
  const notifLink = `/messages?conversation=${conversationId}`;
  const [[existingUnread]] = await pool.query(
    `SELECT id FROM notifications
      WHERE user_id = ? AND kind = 'message' AND link = ? AND read_at IS NULL
      LIMIT 1`,
    [otherUserId, notifLink],
  );

  if (!existingUnread) {
    await createNotification({
      userId: otherUserId,
      kind: "message",
      title: `New message from ${sender.name}`,
      body: body.slice(0, 120),
      link: notifLink,
    });
  }

  return formatted;
}

// Marks all unread messages from the other participant as read and emits a live read receipt.
export async function markConversationRead(userId, conversationId) {
  const { otherUserId } = await loadParticipantConversation(userId, conversationId);

  const [result] = await pool.query(
    `UPDATE messages
        SET read_at = NOW()
      WHERE conversation_id = ? AND sender_id = ? AND read_at IS NULL`,
    [conversationId, otherUserId],
  );

  // Also clear the unread message notification for this conversation.
  await pool.query(
    `UPDATE notifications
        SET read_at = NOW()
      WHERE user_id = ? AND kind = 'message' AND link = ? AND read_at IS NULL`,
    [userId, `/messages?conversation=${conversationId}`],
  );

  const readAt = new Date().toISOString();
  if (result.affectedRows > 0) {
    emitToUser(otherUserId, "conversation:read", {
      conversationId: String(conversationId),
      readBy: String(userId),
      readAt,
    });
  }

  return {
    conversationId: String(conversationId),
    markedRead: result.affectedRows,
    readAt,
  };
}
