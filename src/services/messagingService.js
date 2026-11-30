import { pool } from "../config/db.js";
import { emitToUser, isUserOnline } from "../socket/index.js";
import { hasAcceptedInterest, isBlockedBetween, isPremiumUser } from "../utils/memberCard.js";
import { createNotification } from "./notificationService.js";

const MAX_MESSAGE_LENGTH = 2000;

// Idempotently ensures the live chat columns and indexes exist on startup (safe on TiDB/MySQL).
export async function ensureChatSchema() {
  const statements = [
    "ALTER TABLE users ADD COLUMN last_seen TIMESTAMP NULL",
    "ALTER TABLE conversations ADD COLUMN last_message_id BIGINT NULL",
    "ALTER TABLE conversations ADD COLUMN last_message_at TIMESTAMP NULL",
    "ALTER TABLE messages ADD COLUMN receiver_id BIGINT NULL",
    "ALTER TABLE messages ADD COLUMN status ENUM('sent','delivered','seen') NOT NULL DEFAULT 'sent'",
    "ALTER TABLE messages ADD COLUMN delivered_at TIMESTAMP NULL",
    "ALTER TABLE messages ADD COLUMN seen_at TIMESTAMP NULL",
    "CREATE INDEX idx_msg_receiver_status ON messages (receiver_id, status)",
    "CREATE INDEX idx_conv_last_msg ON conversations (last_message_at)",
  ];

  const ignorable = new Set(["ER_DUP_FIELDNAME", "ER_DUP_KEYNAME", "ER_CANT_DROP_FIELD_OR_KEY"]);
  for (const sql of statements) {
    try {
      await pool.query(sql);
    } catch (err) {
      if (!ignorable.has(err?.code)) {
        console.error("Chat schema auto-migration warning:", err?.message || err);
      }
    }
  }

  try {
    await pool.query(
      `UPDATE messages m
         JOIN conversations c ON c.id = m.conversation_id
          SET m.receiver_id = IF(m.sender_id = c.user_a, c.user_b, c.user_a)
        WHERE m.receiver_id IS NULL`,
    );
    await pool.query(
      `UPDATE messages
          SET status = 'seen', seen_at = COALESCE(seen_at, read_at)
        WHERE read_at IS NOT NULL AND status != 'seen'`,
    );
    await pool.query(
      `UPDATE conversations c
          SET c.last_message_id = (
                SELECT m.id FROM messages m
                 WHERE m.conversation_id = c.id
                 ORDER BY m.created_at DESC, m.id DESC LIMIT 1
              ),
              c.last_message_at = (
                SELECT m.created_at FROM messages m
                 WHERE m.conversation_id = c.id
                 ORDER BY m.created_at DESC, m.id DESC LIMIT 1
              )
        WHERE c.last_message_id IS NULL`,
    );
  } catch (err) {
    console.error("Chat schema backfill warning:", err?.message || err);
  }
}

// Formats a full name into "First L." (e.g. "Divya Krishnan" -> "Divya K.").
export function formatShortName(fullName = "") {
  const parts = String(fullName).trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return parts[0] || "Member";
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

// Loads a conversation and confirms the user is one of its two participants.
export async function loadParticipantConversation(userId, conversationId) {
  const [[conv]] = await pool.query(
    "SELECT id, user_a, user_b, last_message_id, last_message_at, created_at FROM conversations WHERE id = ? LIMIT 1",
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

// Returns the user IDs of all chat partners for a given user (used for targeted presence updates).
export async function getChatPartnerIds(userId) {
  const [rows] = await pool.query(
    `SELECT IF(c.user_a = ?, c.user_b, c.user_a) AS partner_id
       FROM conversations c
      WHERE c.user_a = ? OR c.user_b = ?`,
    [userId, userId, userId],
  );
  return rows.map((r) => String(r.partner_id));
}

// Ensures a conversation row exists between two users (smaller ID stored first) if an accepted interest exists.
export async function ensureConversation(userOneId, userTwoId) {
  const userA = BigInt(userOneId) < BigInt(userTwoId) ? userOneId : userTwoId;
  const userB = BigInt(userOneId) < BigInt(userTwoId) ? userTwoId : userOneId;

  await pool.query(
    "INSERT IGNORE INTO conversations (user_a, user_b) VALUES (?, ?)",
    [userA, userB],
  );
  const [[conv]] = await pool.query(
    "SELECT id FROM conversations WHERE user_a = ? AND user_b = ? LIMIT 1",
    [userA, userB],
  );
  return conv ? String(conv.id) : null;
}

// Formats a database message row into a consistent API/socket payload.
function formatMessageRow(row) {
  const seenAt = row.seen_at || row.read_at || null;
  const status = row.status || (seenAt ? "seen" : "sent");
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    senderId: String(row.sender_id),
    receiverId: row.receiver_id ? String(row.receiver_id) : null,
    body: row.body,
    status,
    deliveredAt: row.delivered_at || null,
    seenAt,
    readAt: seenAt,
    createdAt: row.created_at,
  };
}

// Lists all conversations for the signed-in member with last message, unread count, and live online status.
export async function listConversations(userId, searchQuery = "") {
  const q = String(searchQuery || "").trim().toLowerCase();
  const params = [userId, userId, userId, userId, userId, userId];

  let searchClause = "";
  if (q) {
    searchClause = " AND LOWER(u.name) LIKE ?";
    params.push(`%${q}%`);
  }

  const [rows] = await pool.query(
    `SELECT c.id AS conversation_id,
            c.created_at AS conversation_created_at,
            c.last_message_at AS conv_last_message_at,
            u.id AS other_id,
            u.name AS other_name,
            u.profile_code AS other_profile_code,
            u.last_seen AS other_last_seen,
            p.occupation AS other_occupation,
            p.place AS other_place,
            p.district AS other_district,
            COALESCE(us.show_online_status, 1) AS show_online_status,
            COALESCE(us.show_last_seen, 1) AS show_last_seen,
            (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS other_avatar,
            (SELECT body FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
            (SELECT sender_id FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_sender_id,
            (SELECT created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_msg_created_at,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.sender_id != ? AND m.status != 'seen' AND m.read_at IS NULL) AS unread_count
       FROM conversations c
       JOIN users u ON u.id = IF(c.user_a = ?, c.user_b, c.user_a)
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN user_settings us ON us.user_id = u.id
      WHERE (c.user_a = ? OR c.user_b = ?)
        AND u.status = 'approved'
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
           WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
        ${searchClause}
      ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
    params,
  );

  return rows
    .map((r) => {
      const showOnline = Number(r.show_online_status) !== 0;
      const showLastSeen = Number(r.show_last_seen) !== 0;
      const location = [r.other_place, r.other_district].filter(Boolean).join(", ");
      const subtitle = [r.other_occupation, location].filter(Boolean).join(" · ");

      return {
        id: String(r.conversation_id),
        member: {
          id: String(r.other_id),
          name: formatShortName(r.other_name),
          fullName: r.other_name,
          profileCode: r.other_profile_code || "",
          subtitle,
          avatarUrl: r.other_avatar || null,
          online: showOnline ? isUserOnline(r.other_id) : false,
          lastSeen: showLastSeen ? r.other_last_seen || null : null,
        },
        lastMessage: r.last_message || null,
        lastMessageSenderId: r.last_message_sender_id ? String(r.last_message_sender_id) : null,
        lastMessageAt: r.last_msg_created_at || r.conv_last_message_at || r.conversation_created_at,
        unreadCount: Number(r.unread_count || 0),
      };
    })
    .sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());
}

// Returns cursor-paginated messages in a conversation (newest page first, ordered chronologically for display).
export async function getConversationMessages(userId, conversationId, { before = null, limit = 30 } = {}) {
  await loadParticipantConversation(userId, conversationId);

  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 30));
  let rows;

  if (before && /^\d+$/.test(String(before))) {
    const [[cursorRow]] = await pool.query(
      "SELECT id, created_at FROM messages WHERE id = ? AND conversation_id = ? LIMIT 1",
      [before, conversationId],
    );

    if (cursorRow) {
      const [fetched] = await pool.query(
        `SELECT id, conversation_id, sender_id, receiver_id, body, status, read_at, delivered_at, seen_at, created_at
           FROM messages
          WHERE conversation_id = ?
            AND (created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC, id DESC
          LIMIT ?`,
        [conversationId, cursorRow.created_at, cursorRow.created_at, cursorRow.id, safeLimit + 1],
      );
      rows = fetched;
    } else {
      rows = [];
    }
  } else {
    const [fetched] = await pool.query(
      `SELECT id, conversation_id, sender_id, receiver_id, body, status, read_at, delivered_at, seen_at, created_at
         FROM messages
        WHERE conversation_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
      [conversationId, safeLimit + 1],
    );
    rows = fetched;
  }

  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  const chronological = pageRows.reverse().map(formatMessageRow);

  return {
    messages: chronological,
    hasMore,
    nextBefore: chronological.length > 0 ? chronological[0].id : null,
  };
}

// Shared service used by both REST and Socket.IO to validate rules, store a message, emit live, and notify.
export async function sendMessage(sender, conversationId, rawBody, { tempId = null } = {}) {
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

  // Enforce both accounts approved, not blocked, accepted interest, and active premium plan.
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

  if (!(await isPremiumUser(sender.id))) {
    const err = new Error("Upgrade to a premium plan to chat with accepted matches.");
    err.statusCode = 403;
    err.code = "PREMIUM_REQUIRED";
    throw err;
  }

  const receiverOnline = isUserOnline(otherUserId);
  const initialStatus = receiverOnline ? "delivered" : "sent";

  const [insertResult] = await pool.query(
    `INSERT INTO messages (conversation_id, sender_id, receiver_id, body, status, delivered_at)
     VALUES (?, ?, ?, ?, ?, ${receiverOnline ? "NOW()" : "NULL"})`,
    [conversationId, sender.id, otherUserId, body, initialStatus],
  );

  let created;
  if (insertResult?.insertId) {
    const [[byId]] = await pool.query(
      `SELECT id, conversation_id, sender_id, receiver_id, body, status, read_at, delivered_at, seen_at, created_at
         FROM messages
        WHERE id = ?
        LIMIT 1`,
      [insertResult.insertId],
    );
    created = byId;
  }

  if (!created) {
    const [[latest]] = await pool.query(
      `SELECT id, conversation_id, sender_id, receiver_id, body, status, read_at, delivered_at, seen_at, created_at
         FROM messages
        WHERE conversation_id = ? AND sender_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 1`,
      [conversationId, sender.id],
    );
    created = latest;
  }

  // Keep conversation metadata up to date for fast sorting.
  await pool.query(
    "UPDATE conversations SET last_message_id = ?, last_message_at = ? WHERE id = ?",
    [created.id, created.created_at, conversationId],
  );

  const formatted = formatMessageRow(created);

  // Deliver instantly to the recipient and sync across the sender's other open tabs.
  emitToUser(otherUserId, "message:new", formatted);
  emitToUser(sender.id, "message:new", tempId ? { ...formatted, tempId } : formatted);

  if (receiverOnline) {
    emitToUser(sender.id, "message:delivered", {
      conversationId: formatted.conversationId,
      messageIds: [formatted.id],
      deliveredAt: formatted.deliveredAt || new Date().toISOString(),
    });
  } else {
    // Receiver is offline: create at most one unread message notification per conversation.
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
        title: `New message from ${formatShortName(sender.name)}`,
        body: body.slice(0, 120),
        link: notifLink,
      });
    }
  }

  return formatted;
}

// Marks all undelivered messages sent to a user as delivered when they come online and notifies senders.
export async function markMessagesDeliveredForUser(userId) {
  const [pendingRows] = await pool.query(
    `SELECT id, conversation_id, sender_id
       FROM messages
      WHERE receiver_id = ? AND status = 'sent'`,
    [userId],
  );

  if (pendingRows.length === 0) return;

  await pool.query(
    `UPDATE messages
        SET status = 'delivered', delivered_at = NOW()
      WHERE receiver_id = ? AND status = 'sent'`,
    [userId],
  );

  const deliveredAt = new Date().toISOString();
  const grouped = new Map();

  for (const row of pendingRows) {
    const key = `${row.sender_id}:${row.conversation_id}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        senderId: String(row.sender_id),
        conversationId: String(row.conversation_id),
        messageIds: [],
      });
    }
    grouped.get(key).messageIds.push(String(row.id));
  }

  for (const entry of grouped.values()) {
    emitToUser(entry.senderId, "message:delivered", {
      conversationId: entry.conversationId,
      messageIds: entry.messageIds,
      deliveredAt,
    });
  }
}

// Marks all unread messages from the other participant as seen and emits a live seen receipt.
export async function markConversationRead(userId, conversationId) {
  const { otherUserId } = await loadParticipantConversation(userId, conversationId);

  const [result] = await pool.query(
    `UPDATE messages
        SET status = 'seen',
            seen_at = NOW(),
            read_at = NOW(),
            delivered_at = COALESCE(delivered_at, NOW())
      WHERE conversation_id = ?
        AND sender_id = ?
        AND (status != 'seen' OR read_at IS NULL)`,
    [conversationId, otherUserId],
  );

  // Clear the unread message notification for this conversation.
  await pool.query(
    `UPDATE notifications
        SET read_at = NOW()
      WHERE user_id = ? AND kind = 'message' AND link = ? AND read_at IS NULL`,
    [userId, `/messages?conversation=${conversationId}`],
  );

  const seenAt = new Date().toISOString();
  if (result.affectedRows > 0) {
    const payload = {
      conversationId: String(conversationId),
      seenBy: String(userId),
      seenAt,
    };
    emitToUser(otherUserId, "messages:seen", payload);
    emitToUser(userId, "messages:seen", payload);
  }

  return {
    conversationId: String(conversationId),
    markedSeen: result.affectedRows,
    seenAt,
  };
}

// Returns the total number of unread messages across all active conversations for the navbar badge.
export async function getUnreadMessageCount(userId) {
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS cnt
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       JOIN users u ON u.id = m.sender_id
      WHERE (c.user_a = ? OR c.user_b = ?)
        AND m.sender_id != ?
        AND m.status != 'seen'
        AND m.read_at IS NULL
        AND u.status = 'approved'
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
           WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )`,
    [userId, userId, userId, userId, userId],
  );

  return Number(row?.cnt || 0);
}

// Persists the user's last_seen timestamp when their final socket disconnects.
export async function updateUserLastSeen(userId) {
  await pool.query("UPDATE users SET last_seen = NOW() WHERE id = ?", [userId]);
}
