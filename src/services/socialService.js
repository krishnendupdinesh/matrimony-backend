import { pool } from "../config/db.js";
import { formatMemberCard, isBlockedBetween } from "../utils/memberCard.js";
import { createNotification } from "./notificationService.js";

// Lists received, sent, or accepted interests for the signed-in member.
export async function listInterests(userId, type = "received") {
  let sql;
  let params;

  if (type === "sent") {
    sql = `
      SELECT i.id AS interest_id, i.status AS interest_status, i.note, i.created_at AS interest_created_at,
             u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
             p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
             p.education, p.occupation, p.star, p.rasi,
             (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
        FROM interests i
        JOIN users u ON u.id = i.receiver_id
        LEFT JOIN profiles p ON p.user_id = u.id
       WHERE i.sender_id = ?
       ORDER BY i.created_at DESC`;
    params = [userId];
  } else if (type === "accepted") {
    sql = `
      SELECT i.id AS interest_id, i.status AS interest_status, i.note, i.created_at AS interest_created_at,
             u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
             p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
             p.education, p.occupation, p.star, p.rasi,
             (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
        FROM interests i
        JOIN users u ON u.id = IF(i.sender_id = ?, i.receiver_id, i.sender_id)
        LEFT JOIN profiles p ON p.user_id = u.id
       WHERE i.status = 'accepted' AND (i.sender_id = ? OR i.receiver_id = ?)
       ORDER BY i.updated_at DESC`;
    params = [userId, userId, userId];
  } else {
    sql = `
      SELECT i.id AS interest_id, i.status AS interest_status, i.note, i.created_at AS interest_created_at,
             u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
             p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
             p.education, p.occupation, p.star, p.rasi,
             (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
        FROM interests i
        JOIN users u ON u.id = i.sender_id
        LEFT JOIN profiles p ON p.user_id = u.id
       WHERE i.receiver_id = ?
       ORDER BY i.created_at DESC`;
    params = [userId];
  }

  const [rows] = await pool.query(sql, params);
  return rows.map((r) => ({
    id: String(r.interest_id),
    status: r.interest_status,
    note: r.note || "",
    createdAt: r.interest_created_at,
    member: formatMemberCard(r),
  }));
}

// Sends a new interest to an opposite-gender approved member and notifies them.
export async function sendInterest(sender, receiverId, note = "") {
  if (String(sender.id) === String(receiverId)) {
    const err = new Error("You cannot send an interest to yourself.");
    err.statusCode = 400;
    throw err;
  }

  const [[receiver]] = await pool.query(
    "SELECT id, name, gender, status FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [receiverId],
  );
  if (!receiver || receiver.status !== "approved" || receiver.gender === sender.gender) {
    const err = new Error("Member not available.");
    err.statusCode = 404;
    throw err;
  }

  if (await isBlockedBetween(sender.id, receiver.id)) {
    const err = new Error("You cannot interact with this member.");
    err.statusCode = 403;
    throw err;
  }

  const [[existing]] = await pool.query(
    `SELECT id, sender_id, status FROM interests
      WHERE (sender_id = ? AND receiver_id = ?)
         OR (sender_id = ? AND receiver_id = ?)
      ORDER BY id DESC
      LIMIT 1`,
    [sender.id, receiver.id, receiver.id, sender.id],
  );
  if (existing) {
    if (existing.status === "accepted") {
      const err = new Error("You are already connected with this member.");
      err.statusCode = 409;
      throw err;
    }
    if (String(existing.sender_id) === String(sender.id)) {
      const err = new Error("You have already sent an interest to this member.");
      err.statusCode = 409;
      throw err;
    }
    if (existing.status === "pending") {
      const err = new Error("This member already sent you an interest. Accept it from your Interests page.");
      err.statusCode = 409;
      throw err;
    }
  }

  await pool.query(
    "INSERT INTO interests (sender_id, receiver_id, status, note) VALUES (?, ?, 'pending', ?)",
    [sender.id, receiver.id, note],
  );

  const [[created]] = await pool.query(
    "SELECT id, status, note, created_at FROM interests WHERE sender_id = ? AND receiver_id = ? LIMIT 1",
    [sender.id, receiver.id],
  );

  await createNotification({
    userId: receiver.id,
    kind: "interest_received",
    title: "New interest received",
    body: `${sender.name} has expressed interest in your profile.`,
    link: "/interests",
  });

  return {
    id: String(created.id),
    receiverId: String(receiver.id),
    status: created.status,
    note: created.note,
    createdAt: created.created_at,
  };
}

// Accepts, declines, or withdraws a pending interest; accepting creates a conversation and notification.
export async function respondToInterest(user, interestId, action) {
  const [[interest]] = await pool.query(
    "SELECT id, sender_id, receiver_id, status FROM interests WHERE id = ? LIMIT 1",
    [interestId],
  );
  if (!interest) {
    const err = new Error("Interest not found.");
    err.statusCode = 404;
    throw err;
  }

  const isSender = String(interest.sender_id) === String(user.id);
  const isReceiver = String(interest.receiver_id) === String(user.id);

  if (action === "withdraw") {
    if (!isSender || interest.status !== "pending") {
      const err = new Error("Only pending interests you sent can be withdrawn.");
      err.statusCode = 403;
      throw err;
    }
    await pool.query("DELETE FROM interests WHERE id = ?", [interest.id]);
    return { id: String(interest.id), status: "withdrawn" };
  }

  if (!isReceiver || interest.status !== "pending") {
    const err = new Error("Only the recipient can accept or decline a pending interest.");
    err.statusCode = 403;
    throw err;
  }

  const newStatus = action === "accept" ? "accepted" : "declined";
  await pool.query("UPDATE interests SET status = ? WHERE id = ?", [newStatus, interest.id]);

  let conversationId = null;
  if (newStatus === "accepted") {
    const userA = BigInt(interest.sender_id) < BigInt(interest.receiver_id)
      ? interest.sender_id
      : interest.receiver_id;
    const userB = BigInt(interest.sender_id) < BigInt(interest.receiver_id)
      ? interest.receiver_id
      : interest.sender_id;

    await pool.query(
      "INSERT IGNORE INTO conversations (user_a, user_b) VALUES (?, ?)",
      [userA, userB],
    );
    const [[conv]] = await pool.query(
      "SELECT id FROM conversations WHERE user_a = ? AND user_b = ? LIMIT 1",
      [userA, userB],
    );
    conversationId = conv ? String(conv.id) : null;

    await createNotification({
      userId: interest.sender_id,
      kind: "interest_accepted",
      title: "Interest accepted",
      body: `${user.name} accepted your interest. You can now start a conversation.`,
      link: "/messages",
    });
  }

  return { id: String(interest.id), status: newStatus, conversationId };
}

// Lists the signed-in member's shortlisted profiles.
export async function listShortlist(userId) {
  const [rows] = await pool.query(
    `SELECT s.note, s.created_at AS shortlisted_at,
            u.id, u.profile_code, u.name, u.gender, u.dob, u.religion,
            p.community, p.height_cm, p.marital_status, p.district, p.place, p.state,
            p.education, p.occupation, p.star, p.rasi,
            (SELECT url FROM photos ph WHERE ph.user_id = u.id AND ph.is_primary = TRUE ORDER BY ph.id DESC LIMIT 1) AS avatar_url
       FROM shortlists s
       JOIN users u ON u.id = s.target_user_id
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE s.user_id = ? AND u.status = 'approved'
        AND NOT EXISTS (
          SELECT 1 FROM blocks b
           WHERE (b.blocker_id = ? AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = ?)
        )
      ORDER BY s.created_at DESC`,
    [userId, userId, userId],
  );

  return rows.map((r) =>
    formatMemberCard(r, { note: r.note || "", shortlistedAt: r.shortlisted_at }),
  );
}

// Adds a member to the user's shortlist (or updates the note if already shortlisted).
export async function addToShortlist(user, targetUserId, note = "") {
  if (String(user.id) === String(targetUserId)) {
    const err = new Error("You cannot shortlist yourself.");
    err.statusCode = 400;
    throw err;
  }

  const [[target]] = await pool.query(
    "SELECT id, gender, status FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [targetUserId],
  );
  if (!target || target.status !== "approved" || target.gender === user.gender) {
    const err = new Error("Member not found.");
    err.statusCode = 404;
    throw err;
  }

  await pool.query(
    `INSERT INTO shortlists (user_id, target_user_id, note)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE note = VALUES(note)`,
    [user.id, target.id, note],
  );
}

// Removes a member from the user's shortlist.
export async function removeFromShortlist(userId, targetUserId) {
  await pool.query("DELETE FROM shortlists WHERE user_id = ? AND target_user_id = ?", [
    userId,
    targetUserId,
  ]);
}

// Lists members blocked by the signed-in user.
export async function listBlocks(userId) {
  const [rows] = await pool.query(
    `SELECT b.blocked_id, b.created_at, u.name, u.profile_code
       FROM blocks b
       JOIN users u ON u.id = b.blocked_id
      WHERE b.blocker_id = ?
      ORDER BY b.created_at DESC`,
    [userId],
  );

  return rows.map((r) => ({
    blockedId: String(r.blocked_id),
    name: r.name,
    profileCode: r.profile_code || "",
    blockedAt: r.created_at,
  }));
}

// Blocks another member and removes any shortlist entry between them.
export async function blockMember(userId, blockedId) {
  if (String(userId) === String(blockedId)) {
    const err = new Error("You cannot block yourself.");
    err.statusCode = 400;
    throw err;
  }

  await pool.query("INSERT IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)", [
    userId,
    blockedId,
  ]);
  await pool.query("DELETE FROM shortlists WHERE user_id = ? AND target_user_id = ?", [
    userId,
    blockedId,
  ]);
}

// Unblocks a previously blocked member.
export async function unblockMember(userId, blockedId) {
  await pool.query("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?", [
    userId,
    blockedId,
  ]);
}
