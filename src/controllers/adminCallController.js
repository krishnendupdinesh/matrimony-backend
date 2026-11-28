import { z } from "zod";
import { pool } from "../config/db.js";
import { logAdminAction } from "../services/auditService.js";
import { maskPhone } from "../utils/phone.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const CALL_OUTCOMES = [
  "answered",
  "no_answer",
  "interested",
  "not_interested",
  "call_back_later",
  "wrong_number",
];

const QUEUE_TYPES = ["new", "incomplete", "free", "expiring", "followups"];

const createCallLogSchema = z.object({
  outcome: z.enum(CALL_OUTCOMES),
  note: z.string().trim().max(1000).optional().default(""),
  followUpAt: z.string().trim().nullable().optional(),
  follow_up_at: z.string().trim().nullable().optional(),
});

const doNotCallSchema = z.object({
  doNotCall: z.boolean(),
  reason: z.string().trim().max(300).optional().default(""),
});

// Computes profile completeness percentage (0-100) from joined user/profile/photo fields.
function computeCompleteness(row) {
  const checks = [
    Boolean(row.name),
    Boolean(row.dob),
    Boolean(row.religion),
    Boolean(row.district),
    Boolean(row.education),
    Boolean(row.occupation),
    Boolean(row.about),
    Boolean(row.has_photo),
  ];
  return Math.round((checks.filter(Boolean).length / checks.length) * 100);
}

// Handles POST /api/admin/members/:id/reveal-phone — reveals full phone number and writes an audit log.
export async function revealMemberPhone(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const [[member]] = await pool.query(
    "SELECT id, name, profile_code, mobile FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!member) return sendError(res, "Member not found.", 404);

  await logAdminAction({
    adminId: req.admin.id,
    action: "member.reveal_phone",
    targetType: "user",
    targetId: member.id,
    details: `${req.admin.name} (${req.admin.email}) revealed phone number of ${member.name} (${member.profile_code || member.id})`,
  });

  return sendSuccess(res, {
    id: String(member.id),
    name: member.name,
    profileCode: member.profile_code || "",
    mobile: member.mobile,
  });
}

// Handles GET /api/admin/calls/queue — returns paginated call queue filtered by queue type, excluding do_not_call members.
export async function listCallQueue(req, res) {
  const type = String(req.query.type || "new").toLowerCase();
  if (!QUEUE_TYPES.includes(type)) {
    return sendError(res, `Invalid queue type. Use one of: ${QUEUE_TYPES.join(", ")}.`, 400);
  }

  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  const where = [
    "u.role = 'user'",
    "u.do_not_call = 0",
    "u.status NOT IN ('suspended', 'deactivated')",
  ];
  let orderBy = "u.created_at DESC";

  if (type === "new") {
    where.push(
      "(u.status IN ('pending', 'pending_review') OR (u.status = 'approved' AND u.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)))",
    );
  } else if (type === "incomplete") {
    // Same 8 fields as authService profileCompletion: < 80% means <= 6 of 8 fields filled.
    where.push(
      `(
        (CASE WHEN u.name IS NOT NULL AND u.name != '' THEN 1 ELSE 0 END) +
        (CASE WHEN u.dob IS NOT NULL THEN 1 ELSE 0 END) +
        (CASE WHEN u.religion IS NOT NULL AND u.religion != '' THEN 1 ELSE 0 END) +
        (CASE WHEN p.district IS NOT NULL AND p.district != '' THEN 1 ELSE 0 END) +
        (CASE WHEN p.education IS NOT NULL AND p.education != '' THEN 1 ELSE 0 END) +
        (CASE WHEN p.occupation IS NOT NULL AND p.occupation != '' THEN 1 ELSE 0 END) +
        (CASE WHEN p.about IS NOT NULL AND p.about != '' THEN 1 ELSE 0 END) +
        (CASE WHEN EXISTS (SELECT 1 FROM photos ph WHERE ph.user_id = u.id) THEN 1 ELSE 0 END)
      ) <= 6`,
    );
  } else if (type === "free") {
    where.push("u.status = 'approved'");
    where.push("u.created_at <= DATE_SUB(NOW(), INTERVAL 3 DAY)");
    where.push(
      "NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW())",
    );
  } else if (type === "expiring") {
    where.push(
      "EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW() AND s.expires_at <= DATE_ADD(NOW(), INTERVAL 7 DAY))",
    );
  } else if (type === "followups") {
    where.push(
      `EXISTS (
        SELECT 1 FROM call_logs cl
         WHERE cl.member_id = u.id
           AND cl.follow_up_at IS NOT NULL
           AND DATE(cl.follow_up_at) <= CURDATE()
           AND cl.id = (SELECT c2.id FROM call_logs c2 WHERE c2.member_id = u.id ORDER BY c2.created_at DESC, c2.id DESC LIMIT 1)
      )`,
    );
    orderBy = "next_follow_up_at ASC";
  }

  const whereSql = where.join(" AND ");

  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE ${whereSql}`,
  );
  const total = Number(countRow?.total || 0);

  const [rows] = await pool.query(
    `SELECT u.id, u.name, u.profile_code, u.mobile, u.status, u.dob, u.religion, u.created_at,
            p.district, p.education, p.occupation, p.about,
            EXISTS (SELECT 1 FROM photos ph WHERE ph.user_id = u.id) AS has_photo,
            (SELECT s.plan_id FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW() ORDER BY s.expires_at DESC LIMIT 1) AS active_plan,
            (SELECT s.expires_at FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW() ORDER BY s.expires_at DESC LIMIT 1) AS plan_expires_at,
            (SELECT cl.outcome FROM call_logs cl WHERE cl.member_id = u.id ORDER BY cl.created_at DESC, cl.id DESC LIMIT 1) AS last_call_outcome,
            (SELECT cl.created_at FROM call_logs cl WHERE cl.member_id = u.id ORDER BY cl.created_at DESC, cl.id DESC LIMIT 1) AS last_call_at,
            (SELECT cl.follow_up_at FROM call_logs cl WHERE cl.member_id = u.id ORDER BY cl.created_at DESC, cl.id DESC LIMIT 1) AS next_follow_up_at
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE ${whereSql}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?`,
    [limit, offset],
  );

  return sendSuccess(res, {
    type,
    members: rows.map((r) => ({
      id: String(r.id),
      name: r.name,
      profileCode: r.profile_code || "",
      mobile: maskPhone(r.mobile),
      status: r.status,
      district: r.district || "",
      activePlan: r.active_plan || "free",
      planExpiresAt: r.plan_expires_at || null,
      profileCompletion: computeCompleteness(r),
      lastCallOutcome: r.last_call_outcome || null,
      lastCallAt: r.last_call_at || null,
      nextFollowUpAt: r.next_follow_up_at || null,
      createdAt: r.created_at,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}

// Handles POST /api/admin/members/:id/calls — logs a call outcome, note, and optional follow-up date.
export async function logMemberCall(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const parsed = createCallLogSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const [[member]] = await pool.query(
    "SELECT id, name, profile_code FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!member) return sendError(res, "Member not found.", 404);

  const rawFollowUp = parsed.data.followUpAt ?? parsed.data.follow_up_at ?? null;
  let followUpDate = null;
  if (rawFollowUp) {
    followUpDate = new Date(rawFollowUp);
    if (Number.isNaN(followUpDate.getTime())) {
      return sendError(res, "Invalid follow-up date.", 400);
    }
  }

  await pool.query(
    `INSERT INTO call_logs (member_id, staff_id, outcome, note, follow_up_at)
     VALUES (?, ?, ?, ?, ?)`,
    [member.id, req.admin.id, parsed.data.outcome, parsed.data.note || null, followUpDate],
  );

  const [[created]] = await pool.query(
    `SELECT cl.id, cl.member_id, cl.staff_id, cl.outcome, cl.note, cl.follow_up_at, cl.created_at,
            u.name AS staff_name
       FROM call_logs cl
       LEFT JOIN users u ON u.id = cl.staff_id
      WHERE cl.member_id = ?
      ORDER BY cl.id DESC
      LIMIT 1`,
    [member.id],
  );

  await logAdminAction({
    adminId: req.admin.id,
    action: "call.log",
    targetType: "user",
    targetId: member.id,
    details: `Logged call (${parsed.data.outcome}) for ${member.name}${followUpDate ? `, follow-up ${followUpDate.toISOString()}` : ""}`,
  });

  return sendSuccess(
    res,
    {
      call: {
        id: String(created.id),
        memberId: String(created.member_id),
        staffId: String(created.staff_id),
        staffName: created.staff_name || req.admin.name,
        outcome: created.outcome,
        note: created.note || "",
        followUpAt: created.follow_up_at,
        createdAt: created.created_at,
      },
    },
    201,
  );
}

// Handles GET /api/admin/members/:id/calls — returns a member's call history and do-not-call state.
export async function getMemberCallHistory(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const [[member]] = await pool.query(
    `SELECT u.id, u.name, u.profile_code, u.mobile, u.status,
            u.do_not_call, u.do_not_call_reason, u.do_not_call_at,
            d.name AS do_not_call_by_name
       FROM users u
       LEFT JOIN users d ON d.id = u.do_not_call_by
      WHERE u.id = ? AND u.role = 'user'
      LIMIT 1`,
    [id],
  );
  if (!member) return sendError(res, "Member not found.", 404);

  const [rows] = await pool.query(
    `SELECT cl.id, cl.member_id, cl.staff_id, cl.outcome, cl.note, cl.follow_up_at, cl.created_at,
            u.name AS staff_name
       FROM call_logs cl
       LEFT JOIN users u ON u.id = cl.staff_id
      WHERE cl.member_id = ?
      ORDER BY cl.created_at DESC, cl.id DESC
      LIMIT 100`,
    [member.id],
  );

  return sendSuccess(res, {
    member: {
      id: String(member.id),
      name: member.name,
      profileCode: member.profile_code || "",
      mobile: maskPhone(member.mobile),
      status: member.status,
      doNotCall: Boolean(member.do_not_call),
      doNotCallReason: member.do_not_call_reason || null,
      doNotCallBy: member.do_not_call_by_name || null,
      doNotCallAt: member.do_not_call_at || null,
    },
    calls: rows.map((r) => ({
      id: String(r.id),
      memberId: String(r.member_id),
      staffId: String(r.staff_id),
      staffName: r.staff_name || "Staff",
      outcome: r.outcome,
      note: r.note || "",
      followUpAt: r.follow_up_at,
      createdAt: r.created_at,
    })),
  });
}

// Handles PATCH /api/admin/members/:id/do-not-call — sets or clears the do_not_call flag on a member.
export async function updateMemberDoNotCall(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const parsed = doNotCallSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const [[member]] = await pool.query(
    "SELECT id, name FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!member) return sendError(res, "Member not found.", 404);

  const { doNotCall, reason } = parsed.data;
  if (doNotCall) {
    await pool.query(
      "UPDATE users SET do_not_call = 1, do_not_call_reason = ?, do_not_call_by = ?, do_not_call_at = NOW() WHERE id = ?",
      [reason || null, req.admin.id, member.id],
    );
  } else {
    await pool.query(
      "UPDATE users SET do_not_call = 0, do_not_call_reason = NULL, do_not_call_by = NULL, do_not_call_at = NULL WHERE id = ?",
      [member.id],
    );
  }

  await logAdminAction({
    adminId: req.admin.id,
    action: "member.do_not_call",
    targetType: "user",
    targetId: member.id,
    details: doNotCall
      ? `Marked ${member.name} as Do Not Call${reason ? `: ${reason}` : ""}`
      : `Removed Do Not Call flag from ${member.name}`,
  });

  return sendSuccess(res, {
    id: String(member.id),
    doNotCall,
    reason: doNotCall ? reason || null : null,
  });
}
