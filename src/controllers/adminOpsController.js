import { z } from "zod";
import { pool } from "../config/db.js";
import { hasPermission } from "../config/permissions.js";
import { logAdminAction } from "../services/auditService.js";
import { getPreferences } from "../services/discoveryService.js";
import { createNotification } from "../services/notificationService.js";
import { refundOrderAsAdmin } from "../services/paymentService.js";
import { maskPhone } from "../utils/phone.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const editDecisionSchema = z.object({
  action: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(200).optional().default(""),
});

const suspendSchema = z.object({
  reason: z.string().trim().min(3, "Please provide a reason for suspension.").max(300),
});

const refundSchema = z.object({
  reason: z.string().trim().min(3).max(300).optional().default("Admin initiated refund"),
});

const reportActionSchema = z.object({
  action: z.enum(["warn", "suspend", "dismiss"]),
  note: z.string().trim().max(300).optional().default(""),
});

const supportUpdateSchema = z.object({
  status: z.enum(["open", "in_progress", "resolved", "closed"]),
  adminReply: z.string().trim().max(2000).optional().default(""),
});

// Handles GET /api/admin/stats — returns dashboard counts and revenue metrics (revenue requires analytics.revenue).
export async function getAdminStats(req, res) {
  const canSeeRevenue = hasPermission(req.admin, "analytics.revenue");
  const [[counts]] = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE role = 'user' AND status IN ('pending', 'pending_review')) AS pendingApprovals,
       (SELECT COUNT(*) FROM users WHERE role = 'user' AND status = 'approved') AS activeMembers,
       (SELECT COUNT(*) FROM users WHERE role = 'user' AND created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)) AS newMembersThisWeek,
       (SELECT COUNT(DISTINCT user_id) FROM subscriptions WHERE status = 'active' AND expires_at > NOW()) AS premiumMembers,
       (SELECT COALESCE(SUM(amount_inr), 0) FROM orders WHERE status = 'success' AND YEAR(created_at) = YEAR(NOW()) AND MONTH(created_at) = MONTH(NOW())) AS revenueThisMonthInr,
       (SELECT COALESCE(SUM(amount_inr), 0) FROM orders WHERE status = 'success') AS revenueTotalInr,
       (SELECT COUNT(*) FROM reports WHERE status = 'open') AS openReports,
       (SELECT COUNT(*) FROM support_tickets WHERE status IN ('open', 'in_progress')) AS openSupportTickets`,
  );

  return sendSuccess(res, {
    stats: {
      pendingApprovals: Number(counts.pendingApprovals || 0),
      activeMembers: Number(counts.activeMembers || 0),
      newMembersThisWeek: Number(counts.newMembersThisWeek || 0),
      premiumMembers: Number(counts.premiumMembers || 0),
      revenueThisMonthInr: canSeeRevenue ? Number(counts.revenueThisMonthInr || 0) : null,
      revenueTotalInr: canSeeRevenue ? Number(counts.revenueTotalInr || 0) : null,
      openReports: Number(counts.openReports || 0),
      openSupportTickets: Number(counts.openSupportTickets || 0),
    },
  });
}

// Handles GET /api/admin/profile-edit-requests — lists pending sensitive profile edit requests.
export async function listProfileEditRequests(_req, res) {
  const [rows] = await pool.query(
    `SELECT r.id, r.user_id, r.changes_json, r.status, r.created_at,
            u.name, u.profile_code, u.email, u.mobile
       FROM profile_edit_requests r
       JOIN users u ON u.id = r.user_id
      WHERE r.status = 'pending'
      ORDER BY r.created_at ASC
      LIMIT 100`,
  );

  return sendSuccess(res, {
    requests: rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      memberName: r.name,
      profileCode: r.profile_code || "",
      email: r.email,
      mobile: maskPhone(r.mobile),
      changes: typeof r.changes_json === "string" ? JSON.parse(r.changes_json) : r.changes_json,
      status: r.status,
      createdAt: r.created_at,
    })),
  });
}

// Handles PATCH /api/admin/profile-edit-requests/:id — approves (applies) or rejects a sensitive edit request.
export async function decideProfileEditRequest(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid request ID.", 400);

  const parsed = editDecisionSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const { action, reason } = parsed.data;
  if (action === "reject" && reason.length < 3) {
    return sendError(res, "Please provide a rejection reason.", 400);
  }

  const [[request]] = await pool.query(
    "SELECT id, user_id, changes_json, status FROM profile_edit_requests WHERE id = ? LIMIT 1",
    [id],
  );
  if (!request) return sendError(res, "Profile edit request not found.", 404);
  if (request.status !== "pending") {
    return sendError(res, "This edit request has already been processed.", 400);
  }

  const changes =
    typeof request.changes_json === "string"
      ? JSON.parse(request.changes_json)
      : request.changes_json;

  if (action === "approve") {
    const sets = [];
    const params = [];
    if (changes.name?.after) {
      sets.push("name = ?");
      params.push(changes.name.after);
    }
    if (changes.dob?.after) {
      sets.push("dob = ?");
      params.push(changes.dob.after);
    }
    if (changes.gender?.after && ["male", "female"].includes(changes.gender.after)) {
      sets.push("gender = ?");
      params.push(changes.gender.after);
    }

    if (sets.length > 0) {
      params.push(request.user_id);
      await pool.query(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, params);
    }

    await pool.query(
      "UPDATE profile_edit_requests SET status = 'approved', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
      [req.admin.id, request.id],
    );

    await createNotification({
      userId: request.user_id,
      kind: "profile_edit",
      title: "Profile edit approved",
      body: "Your requested profile detail changes have been approved and applied.",
      link: "/profile",
    });

    await logAdminAction({
      adminId: req.admin.id,
      action: "profile_edit.approve",
      targetType: "profile_edit_request",
      targetId: request.id,
      details: `Approved edits for user ${request.user_id}: ${Object.keys(changes).join(", ")}`,
    });

    return sendSuccess(res, { id: String(request.id), status: "approved" });
  }

  await pool.query(
    "UPDATE profile_edit_requests SET status = 'rejected', reason = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?",
    [reason, req.admin.id, request.id],
  );

  await createNotification({
    userId: request.user_id,
    kind: "profile_edit",
    title: "Profile edit rejected",
    body: `Your profile edit request was not approved: ${reason}`,
    link: "/profile",
  });

  await logAdminAction({
    adminId: req.admin.id,
    action: "profile_edit.reject",
    targetType: "profile_edit_request",
    targetId: request.id,
    details: `Rejected edits for user ${request.user_id}: ${reason}`,
  });

  return sendSuccess(res, { id: String(request.id), status: "rejected", reason });
}

// Handles GET /api/admin/members — paginated member directory with search and filters.
export async function listAdminMembers(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  const where = ["u.role = 'user'"];
  const params = [];

  if (req.query.q) {
    const like = `%${String(req.query.q).trim()}%`;
    where.push("(u.name LIKE ? OR u.mobile LIKE ? OR u.email LIKE ? OR u.profile_code LIKE ?)");
    params.push(like, like, like, like);
  }
  if (req.query.status) {
    where.push("u.status = ?");
    params.push(String(req.query.status));
  }
  if (req.query.gender && ["male", "female"].includes(String(req.query.gender))) {
    where.push("u.gender = ?");
    params.push(String(req.query.gender));
  }
  if (req.query.plan === "free") {
    where.push(
      "NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW())",
    );
  } else if (req.query.plan === "premium") {
    where.push(
      "EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW())",
    );
  } else if (req.query.plan) {
    where.push(
      "EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW() AND s.plan_id = ?)",
    );
    params.push(String(req.query.plan));
  }

  const whereSql = where.join(" AND ");
  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM users u WHERE ${whereSql}`,
    params,
  );
  const total = Number(countRow?.total || 0);

  const [rows] = await pool.query(
    `SELECT u.id, u.profile_code, u.name, u.gender, u.dob, u.religion, u.mobile, u.email,
            u.status, u.suspension_reason, u.do_not_call, u.created_at,
            p.district, p.community,
            (SELECT s.plan_id FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW() ORDER BY s.expires_at DESC LIMIT 1) AS active_plan
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE ${whereSql}
      ORDER BY u.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return sendSuccess(res, {
    members: rows.map((r) => ({
      id: String(r.id),
      profileCode: r.profile_code || "",
      name: r.name,
      gender: r.gender,
      dob: r.dob,
      religion: r.religion,
      mobile: maskPhone(r.mobile),
      email: r.email,
      district: r.district || "",
      community: r.community || "",
      status: r.status,
      suspensionReason: r.suspension_reason || null,
      doNotCall: Boolean(r.do_not_call),
      activePlan: r.active_plan || "free",
      createdAt: r.created_at,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}

// Handles GET /api/admin/members/:id — returns a member's full admin detail with masked phone.
export async function getAdminMemberDetail(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const [[row]] = await pool.query(
    `SELECT u.id, u.profile_code, u.profile_for, u.name, u.gender, u.dob, u.religion,
            u.mobile, u.email, u.status, u.suspension_reason, u.rejection_reason,
            u.do_not_call, u.do_not_call_reason, u.created_at,
            p.height_cm, p.body_type, p.marital_status, p.mother_tongue, p.state, p.district, p.place,
            p.pincode, p.house_name, p.landmark, p.map_link, p.address_visibility,
            p.community, p.sub_community, p.education, p.college, p.occupation, p.employer,
            p.income, p.work_location, p.father_occupation, p.mother_occupation, p.siblings,
            p.family_type, p.family_status, p.star, p.rasi, p.dosham, p.time_of_birth,
            p.place_of_birth, p.diet, p.smoking, p.drinking, p.about,
            p.edited_by_staff_at, p.horoscope_url,
            (SELECT s.plan_id FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW() ORDER BY s.expires_at DESC LIMIT 1) AS active_plan
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.id = ? AND u.role = 'user'
      LIMIT 1`,
    [id],
  );
  if (!row) return sendError(res, "Member not found.", 404);

  const [photos] = await pool.query(
    "SELECT id, url, is_primary, status FROM photos WHERE user_id = ? ORDER BY is_primary DESC, id ASC",
    [id],
  );

  const [[idDoc]] = await pool.query(
    "SELECT id, status, reviewed_at FROM id_documents WHERE user_id = ? ORDER BY id DESC LIMIT 1",
    [id],
  );

  const [pendingEdits] = await pool.query(
    "SELECT id, changes_json, status, created_at FROM profile_edit_requests WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC",
    [id],
  );

  const partnerPreferences = await getPreferences(id);

  return sendSuccess(res, {
    member: {
      id: String(row.id),
      profileCode: row.profile_code || "",
      profileFor: row.profile_for,
      name: row.name,
      gender: row.gender,
      dob: row.dob instanceof Date ? row.dob.toISOString().slice(0, 10) : row.dob ? String(row.dob).slice(0, 10) : "",
      religion: row.religion,
      mobile: maskPhone(row.mobile),
      email: row.email,
      status: row.status,
      suspensionReason: row.suspension_reason || null,
      rejectionReason: row.rejection_reason || null,
      doNotCall: Boolean(row.do_not_call),
      doNotCallReason: row.do_not_call_reason || null,
      activePlan: row.active_plan || "free",
      heightCm: row.height_cm ? Number(row.height_cm) : null,
      bodyType: row.body_type || "",
      maritalStatus: row.marital_status || "Never married",
      motherTongue: row.mother_tongue || "Malayalam",
      state: row.state || "Kerala",
      district: row.district || "",
      place: row.place || "",
      pincode: row.pincode || "",
      houseName: row.house_name || "",
      landmark: row.landmark || "",
      mapLink: row.map_link || "",
      addressVisibility: row.address_visibility || "Accepted matches only",
      community: row.community || "",
      subCommunity: row.sub_community || "",
      education: row.education || "",
      college: row.college || "",
      occupation: row.occupation || "",
      employer: row.employer || "",
      income: row.income || "",
      workLocation: row.work_location || "",
      fatherOccupation: row.father_occupation || "",
      motherOccupation: row.mother_occupation || "",
      siblings: row.siblings || "",
      familyType: row.family_type || "Nuclear",
      familyStatus: row.family_status || "Middle class",
      star: row.star || "",
      rasi: row.rasi || "",
      dosham: row.dosham || "No dosham",
      timeOfBirth: row.time_of_birth || "",
      placeOfBirth: row.place_of_birth || "",
      diet: row.diet || "Vegetarian",
      smoking: row.smoking || "No",
      drinking: row.drinking || "No",
      about: row.about || "",
      editedByStaffAt: row.edited_by_staff_at || null,
      horoscopeUrl: row.horoscope_url || null,
      partnerPreferences,
      idVerification: idDoc
        ? { id: String(idDoc.id), status: idDoc.status, reviewedAt: idDoc.reviewed_at }
        : { status: "not_submitted" },
      pendingEditRequests: pendingEdits.map((e) => ({
        id: String(e.id),
        changes: typeof e.changes_json === "string" ? JSON.parse(e.changes_json) : e.changes_json,
        status: e.status,
        createdAt: e.created_at,
      })),
      photos: photos.map((p) => ({
        id: String(p.id),
        url: p.url,
        isPrimary: Boolean(p.is_primary),
        status: p.status,
      })),
      createdAt: row.created_at,
    },
  });
}

// Handles PATCH /api/admin/members/:id/suspend — suspends a member, blocking login and active sessions.
export async function suspendMember(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const parsed = suspendSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const [[target]] = await pool.query(
    "SELECT id, name FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!target) return sendError(res, "Member not found.", 404);

  await pool.query(
    "UPDATE users SET status = 'suspended', suspension_reason = ? WHERE id = ? AND role = 'user'",
    [parsed.data.reason, id],
  );

  await createNotification({
    userId: target.id,
    kind: "account",
    title: "Account suspended",
    body: `Your account has been suspended: ${parsed.data.reason}`,
    link: "/help",
  });

  await logAdminAction({
    adminId: req.admin.id,
    action: "member.suspend",
    targetType: "user",
    targetId: target.id,
    details: `Suspended ${target.name}: ${parsed.data.reason}`,
  });

  return sendSuccess(res, { id: String(target.id), status: "suspended", reason: parsed.data.reason });
}

// Handles PATCH /api/admin/members/:id/unsuspend — restores a suspended member to approved status.
export async function unsuspendMember(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const [[target]] = await pool.query(
    "SELECT id, name FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!target) return sendError(res, "Member not found.", 404);

  await pool.query(
    "UPDATE users SET status = 'approved', suspension_reason = NULL WHERE id = ? AND role = 'user'",
    [id],
  );

  await createNotification({
    userId: target.id,
    kind: "account",
    title: "Account restored",
    body: "Your Manasammatham account has been unsuspended and is active again.",
    link: "/dashboard",
  });

  await logAdminAction({
    adminId: req.admin.id,
    action: "member.unsuspend",
    targetType: "user",
    targetId: target.id,
    details: `Unsuspended ${target.name}`,
  });

  return sendSuccess(res, { id: String(target.id), status: "approved" });
}

// Handles GET /api/admin/payments — lists payment orders with filters and pagination.
export async function listAdminPayments(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  const where = ["1=1"];
  const params = [];

  if (req.query.status) {
    where.push("o.status = ?");
    params.push(String(req.query.status));
  }
  if (req.query.planId) {
    where.push("o.plan_id = ?");
    params.push(String(req.query.planId));
  }
  if (req.query.q) {
    const like = `%${String(req.query.q).trim()}%`;
    where.push("(o.order_ref LIKE ? OR u.name LIKE ? OR u.email LIKE ?)");
    params.push(like, like, like);
  }

  const whereSql = where.join(" AND ");
  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM orders o JOIN users u ON u.id = o.user_id WHERE ${whereSql}`,
    params,
  );
  const total = Number(countRow?.total || 0);

  const [rows] = await pool.query(
    `SELECT o.id, o.order_ref, o.user_id, o.plan_id, o.months, o.subtotal_inr, o.discount_inr,
            o.gst_inr, o.amount_inr, o.coupon_code, o.status, o.gateway_payment_id, o.created_at,
            u.name AS member_name, u.email AS member_email, u.profile_code
       FROM orders o
       JOIN users u ON u.id = o.user_id
      WHERE ${whereSql}
      ORDER BY o.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return sendSuccess(res, {
    payments: rows.map((r) => ({
      id: String(r.id),
      orderRef: r.order_ref,
      userId: String(r.user_id),
      memberName: r.member_name,
      memberEmail: r.member_email,
      profileCode: r.profile_code || "",
      planId: r.plan_id,
      months: Number(r.months),
      subtotalInr: Number(r.subtotal_inr),
      discountInr: Number(r.discount_inr),
      gstInr: Number(r.gst_inr),
      amountInr: Number(r.amount_inr),
      couponCode: r.coupon_code || null,
      status: r.status,
      paymentId: r.gateway_payment_id || null,
      createdAt: r.created_at,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}

// Handles POST /api/admin/payments/:id/refund — refunds a paid order and logs the action.
export async function refundAdminPayment(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid payment order ID.", 400);

  const parsed = refundSchema.safeParse(req.body || {});
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const result = await refundOrderAsAdmin(id, req.admin.id, parsed.data.reason);
  return sendSuccess(res, result);
}

// Handles GET /api/admin/reports — lists member reports with status filter and pagination.
export async function listAdminReports(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  const where = ["1=1"];
  const params = [];
  if (req.query.status) {
    where.push("r.status = ?");
    params.push(String(req.query.status));
  }

  const whereSql = where.join(" AND ");
  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM reports r WHERE ${whereSql}`,
    params,
  );
  const total = Number(countRow?.total || 0);

  const [rows] = await pool.query(
    `SELECT r.id, r.reporter_id, r.reported_user_id, r.reason, r.note, r.status, r.created_at,
            u1.name AS reporter_name, u2.name AS reported_name, u2.profile_code AS reported_code
       FROM reports r
       JOIN users u1 ON u1.id = r.reporter_id
       JOIN users u2 ON u2.id = r.reported_user_id
      WHERE ${whereSql}
      ORDER BY r.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return sendSuccess(res, {
    reports: rows.map((r) => ({
      id: String(r.id),
      reporterId: String(r.reporter_id),
      reporterName: r.reporter_name,
      reportedUserId: String(r.reported_user_id),
      reportedName: r.reported_name,
      reportedProfileCode: r.reported_code || "",
      reason: r.reason,
      note: r.note || "",
      status: r.status,
      createdAt: r.created_at,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}

// Handles PATCH /api/admin/reports/:id — warns, suspends, or dismisses a report with audit logging.
export async function handleAdminReport(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid report ID.", 400);

  const parsed = reportActionSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const [[report]] = await pool.query(
    "SELECT id, reported_user_id, reason, status FROM reports WHERE id = ? LIMIT 1",
    [id],
  );
  if (!report) return sendError(res, "Report not found.", 404);

  const { action, note } = parsed.data;
  if (action === "suspend" && !hasPermission(req.admin, "profiles.suspend")) {
    return sendError(
      res,
      "Permission denied. You need the 'profiles.suspend' permission to suspend a member.",
      403,
    );
  }
  const nextStatus = action === "dismiss" ? "dismissed" : "resolved";

  await pool.query("UPDATE reports SET status = ?, handled_by = ? WHERE id = ?", [
    nextStatus,
    req.admin.id,
    report.id,
  ]);

  if (action === "warn") {
    await createNotification({
      userId: report.reported_user_id,
      kind: "warning",
      title: "Community guidelines warning",
      body: note || `We received a report regarding: ${report.reason}. Please follow our community guidelines.`,
      link: "/terms",
    });
  } else if (action === "suspend") {
    const suspendReason = note || `Suspended following report: ${report.reason}`;
    await pool.query(
      "UPDATE users SET status = 'suspended', suspension_reason = ? WHERE id = ? AND role = 'user'",
      [suspendReason, report.reported_user_id],
    );
    await createNotification({
      userId: report.reported_user_id,
      kind: "account",
      title: "Account suspended",
      body: suspendReason,
      link: "/help",
    });
  }

  await logAdminAction({
    adminId: req.admin.id,
    action: `report.${action}`,
    targetType: "report",
    targetId: report.id,
    details: `Action ${action} on report against user ${report.reported_user_id}${note ? `: ${note}` : ""}`,
  });

  return sendSuccess(res, { id: String(report.id), status: nextStatus, action });
}

// Handles GET /api/admin/support-tickets — lists support tickets with status filter and pagination.
export async function listAdminSupportTickets(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
  const offset = (page - 1) * limit;

  const where = ["1=1"];
  const params = [];
  if (req.query.status) {
    where.push("t.status = ?");
    params.push(String(req.query.status));
  }

  const whereSql = where.join(" AND ");
  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM support_tickets t WHERE ${whereSql}`,
    params,
  );
  const total = Number(countRow?.total || 0);

  const [rows] = await pool.query(
    `SELECT t.id, t.user_id, t.category, t.subject, t.message, t.status, t.admin_reply,
            t.created_at, t.updated_at, u.name AS member_name, u.email AS member_email
       FROM support_tickets t
       JOIN users u ON u.id = t.user_id
      WHERE ${whereSql}
      ORDER BY t.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return sendSuccess(res, {
    tickets: rows.map((t) => ({
      id: String(t.id),
      userId: String(t.user_id),
      memberName: t.member_name,
      memberEmail: t.member_email,
      category: t.category,
      subject: t.subject,
      message: t.message,
      status: t.status,
      adminReply: t.admin_reply || null,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}

// Handles PATCH /api/admin/support-tickets/:id — updates ticket status and reply note.
export async function updateAdminSupportTicket(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid ticket ID.", 400);

  const parsed = supportUpdateSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const [[ticket]] = await pool.query(
    "SELECT id, user_id, subject FROM support_tickets WHERE id = ? LIMIT 1",
    [id],
  );
  if (!ticket) return sendError(res, "Support ticket not found.", 404);

  await pool.query(
    "UPDATE support_tickets SET status = ?, admin_reply = ?, handled_by = ? WHERE id = ?",
    [parsed.data.status, parsed.data.adminReply || null, req.admin.id, ticket.id],
  );

  await createNotification({
    userId: ticket.user_id,
    kind: "support",
    title: `Support ticket updated: ${ticket.subject}`,
    body: parsed.data.adminReply || `Status changed to ${parsed.data.status}.`,
    link: "/help",
  });

  await logAdminAction({
    adminId: req.admin.id,
    action: "support.update",
    targetType: "support_ticket",
    targetId: ticket.id,
    details: `Updated ticket status to ${parsed.data.status}`,
  });

  return sendSuccess(res, {
    id: String(ticket.id),
    status: parsed.data.status,
    adminReply: parsed.data.adminReply || null,
  });
}

// Handles GET /api/admin/audit-logs — lists audit logs with admin, action, date filters, and pagination.
export async function listAuditLogs(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const offset = (page - 1) * limit;

  const where = ["1=1"];
  const params = [];

  if (req.query.adminId && /^\d+$/.test(String(req.query.adminId))) {
    where.push("a.admin_id = ?");
    params.push(String(req.query.adminId));
  }
  if (req.query.action) {
    where.push("a.action LIKE ?");
    params.push(`%${String(req.query.action).trim()}%`);
  }
  if (req.query.fromDate) {
    where.push("a.created_at >= ?");
    params.push(String(req.query.fromDate));
  }
  if (req.query.toDate) {
    where.push("a.created_at <= ?");
    params.push(String(req.query.toDate));
  }

  const whereSql = where.join(" AND ");
  const [[countRow]] = await pool.query(
    `SELECT COUNT(*) AS total FROM audit_logs a WHERE ${whereSql}`,
    params,
  );
  const total = Number(countRow?.total || 0);

  const [rows] = await pool.query(
    `SELECT a.id, a.admin_id, a.action, a.target_type, a.target_id, a.details, a.created_at,
            u.name AS admin_name, u.email AS admin_email
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.admin_id
      WHERE ${whereSql}
      ORDER BY a.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  return sendSuccess(res, {
    logs: rows.map((l) => ({
      id: String(l.id),
      adminId: String(l.admin_id),
      adminName: l.admin_name || "Admin",
      adminEmail: l.admin_email || "",
      action: l.action,
      targetType: l.target_type,
      targetId: l.target_id,
      details: l.details || "",
      createdAt: l.created_at,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
}
