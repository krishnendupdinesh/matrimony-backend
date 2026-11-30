import bcrypt from "bcryptjs";
import { z } from "zod";
import { pool } from "../config/db.js";
import { deleteCloudinaryImage, getSignedPrivateUrl } from "../config/cloudinary.js";
import {
  ADMIN_ROLES,
  ALL_PERMISSIONS,
  ROLE_TEMPLATES,
  SUPER_ADMIN_ONLY_PERMISSIONS,
  getRoleTemplate,
  resolveEffectivePermissions,
} from "../config/permissions.js";
import { logAdminAction } from "../services/auditService.js";
import { createNotification } from "../services/notificationService.js";
import { clearAdminCookie, setAdminCookie } from "../utils/cookies.js";
import { maskPhone } from "../utils/phone.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const DUMMY_HASH = "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvali";

const adminLoginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  password: z.string().min(1, "Password is required."),
});

const createStaffSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters.").max(100),
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  mobile: z.string().trim().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit mobile number."),
  password: z.string().min(12, "Staff password must be at least 12 characters.").optional(),
  adminRole: z.enum(ADMIN_ROLES).default("sales_support"),
});

const updatePermissionsSchema = z.object({
  adminRole: z.enum(ADMIN_ROLES).optional(),
  permissions: z.array(z.enum(ALL_PERMISSIONS)).optional(),
});

const rejectApprovalSchema = z.object({
  reason: z.string().trim().min(3, "Please provide a rejection reason.").max(300),
});

// Counts active (non-suspended) super_admin accounts to prevent removing or demoting the last one.
async function countActiveSuperAdmins() {
  const [[row]] = await pool.query(
    "SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND admin_role = 'super_admin' AND status NOT IN ('suspended', 'deactivated')",
  );
  return Number(row?.cnt || 0);
}

// Handles POST /api/admin/login — signs in an admin staff account and sets the admin cookie.
export async function adminLogin(req, res) {
  const parsed = adminLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const { email, password } = parsed.data;
  const [[admin]] = await pool.query(
    "SELECT id, name, email, password_hash, role, admin_role, permissions, status FROM users WHERE email = ? AND role = 'admin' LIMIT 1",
    [email],
  );

  const ok = await bcrypt.compare(password, admin ? admin.password_hash : DUMMY_HASH);
  if (!admin || !ok || admin.status === "suspended" || admin.status === "deactivated") {
    return sendError(res, "Invalid email or password.", 401);
  }

  const effectiveRole = admin.admin_role || "super_admin";
  const permissions = resolveEffectivePermissions(effectiveRole, admin.permissions);

  setAdminCookie(res, admin);
  return sendSuccess(res, {
    admin: {
      id: String(admin.id),
      name: admin.name,
      email: admin.email,
      role: admin.role,
      adminRole: effectiveRole,
      permissions,
    },
  });
}

// Handles POST /api/admin/logout — clears the admin cookie.
export function adminLogout(_req, res) {
  clearAdminCookie(res);
  return sendSuccess(res, { message: "Admin signed out." });
}

// Handles GET /api/admin/me — returns the signed-in admin's details and permissions.
export function getAdminMe(req, res) {
  return sendSuccess(res, {
    admin: {
      id: String(req.admin.id),
      name: req.admin.name,
      email: req.admin.email,
      role: req.admin.role,
      adminRole: req.admin.admin_role,
      permissions: req.admin.permissions,
    },
  });
}

// Handles GET /api/admin/staff — lists all admin staff accounts and permission metadata.
export async function listStaff(req, res) {
  const [rows] = await pool.query(
    `SELECT id, name, email, mobile, role, admin_role, permissions, status, created_at
       FROM users
      WHERE role = 'admin'
      ORDER BY created_at ASC`,
  );

  return sendSuccess(res, {
    currentAdminId: String(req.admin.id),
    allPermissions: ALL_PERMISSIONS,
    superAdminOnlyPermissions: SUPER_ADMIN_ONLY_PERMISSIONS,
    roleTemplates: ROLE_TEMPLATES,
    staff: rows.map((r) => {
      const effectiveRole = r.admin_role || "super_admin";
      return {
        id: String(r.id),
        name: r.name,
        email: r.email,
        mobile: maskPhone(r.mobile),
        role: r.role,
        adminRole: effectiveRole,
        permissions: resolveEffectivePermissions(effectiveRole, r.permissions),
        status: r.status,
        createdAt: r.created_at,
      };
    }),
  });
}

// Handles POST /api/admin/staff — creates a new admin staff account or upgrades an existing user.
export async function createStaff(req, res) {
  const parsed = createStaffSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const { name, email, mobile, password, adminRole } = parsed.data;
  const initialPermissions = getRoleTemplate(adminRole);
  const permsJson = JSON.stringify(initialPermissions);

  const [[existingByEmail]] = await pool.query(
    "SELECT id, role FROM users WHERE email = ? LIMIT 1",
    [email],
  );

  if (existingByEmail) {
    if (existingByEmail.role === "admin") {
      return sendError(res, "This email already has admin access.", 409);
    }

    if (password) {
      const hash = await bcrypt.hash(password, 12);
      await pool.query(
        "UPDATE users SET role = 'admin', admin_role = ?, permissions = ?, status = 'approved', name = ?, password_hash = ? WHERE id = ?",
        [adminRole, permsJson, name, hash, existingByEmail.id],
      );
    } else {
      await pool.query(
        "UPDATE users SET role = 'admin', admin_role = ?, permissions = ?, status = 'approved', name = ? WHERE id = ?",
        [adminRole, permsJson, name, existingByEmail.id],
      );
    }

    await logAdminAction({
      adminId: req.admin.id,
      action: "staff.upgrade",
      targetType: "user",
      targetId: existingByEmail.id,
      details: `Upgraded ${email} to ${adminRole} with template permissions`,
    });

    return sendSuccess(
      res,
      {
        upgraded: true,
        admin: {
          id: String(existingByEmail.id),
          name,
          email,
          mobile: maskPhone(mobile),
          role: "admin",
          adminRole,
          permissions: initialPermissions,
          status: "approved",
        },
      },
      201,
    );
  }

  if (!password) {
    return sendError(res, "Password (min 12 characters) is required for new staff accounts.", 400);
  }

  const [[existingByMobile]] = await pool.query(
    "SELECT id FROM users WHERE mobile = ? LIMIT 1",
    [mobile],
  );
  if (existingByMobile) {
    return sendError(res, "That mobile number is already registered to another account.", 409);
  }

  const hash = await bcrypt.hash(password, 12);
  await pool.query(
    `INSERT INTO users
      (profile_for, name, gender, dob, religion, mobile, email, password_hash, status, role, admin_role, permissions)
     VALUES ('Myself', ?, 'male', '1990-01-01', 'Other', ?, ?, ?, 'approved', 'admin', ?, ?)`,
    [name, mobile, email, hash, adminRole, permsJson],
  );

  const [[created]] = await pool.query(
    "SELECT id, name, email, mobile, role, admin_role, permissions, status, created_at FROM users WHERE email = ? LIMIT 1",
    [email],
  );

  await logAdminAction({
    adminId: req.admin.id,
    action: "staff.create",
    targetType: "user",
    targetId: created.id,
    details: `Created staff ${email} (${adminRole})`,
  });

  return sendSuccess(
    res,
    {
      upgraded: false,
      admin: {
        id: String(created.id),
        name: created.name,
        email: created.email,
        mobile: maskPhone(created.mobile),
        role: created.role,
        adminRole: created.admin_role,
        permissions: initialPermissions,
        status: created.status,
        createdAt: created.created_at,
      },
    },
    201,
  );
}

// Handles PATCH /api/admin/staff/:id/permissions — updates a staff member's role template or permissions.
export async function updateStaffPermissions(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return sendError(res, "Invalid staff ID.", 400);
  }
  if (String(req.admin.id) === id) {
    return sendError(res, "You cannot edit your own permissions.", 403);
  }

  const parsed = updatePermissionsSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const [[target]] = await pool.query(
    "SELECT id, name, email, admin_role, permissions, status FROM users WHERE id = ? AND role = 'admin' LIMIT 1",
    [id],
  );
  if (!target) {
    return sendError(res, "Staff member not found.", 404);
  }

  const nextRole = parsed.data.adminRole ?? target.admin_role ?? "sales_support";

  // Prevent demoting the last active super admin.
  if (target.admin_role === "super_admin" && nextRole !== "super_admin") {
    const superCount = await countActiveSuperAdmins();
    if (superCount <= 1) {
      return sendError(res, "Cannot change the role of the last super admin.", 400);
    }
  }

  let nextPermissions;
  if (nextRole === "super_admin") {
    nextPermissions = [...ALL_PERMISSIONS];
  } else if (parsed.data.permissions) {
    const callerPerms = new Set(req.admin.permissions || []);
    const missingFromCaller = parsed.data.permissions.filter((p) => !callerPerms.has(p));
    if (missingFromCaller.length > 0) {
      return sendError(
        res,
        `You cannot grant permissions you do not have: ${missingFromCaller.join(", ")}.`,
        403,
      );
    }

    const restricted = parsed.data.permissions.filter((p) =>
      SUPER_ADMIN_ONLY_PERMISSIONS.includes(p),
    );
    if (restricted.length > 0) {
      return sendError(
        res,
        `Only super_admin can hold these permissions: ${restricted.join(", ")}.`,
        403,
      );
    }
    nextPermissions = [...new Set(parsed.data.permissions)];
  } else {
    nextPermissions = getRoleTemplate(nextRole);
  }

  const prevPermissions = resolveEffectivePermissions(target.admin_role, target.permissions);

  await pool.query(
    "UPDATE users SET admin_role = ?, permissions = ? WHERE id = ? AND role = 'admin'",
    [nextRole, JSON.stringify(nextPermissions), id],
  );

  await logAdminAction({
    adminId: req.admin.id,
    action: "staff.permissions.update",
    targetType: "user",
    targetId: target.id,
    details: `Updated ${target.email} role=${target.admin_role}->${nextRole}; permissions=[${prevPermissions.join(",")}]->[${nextPermissions.join(",")}]`,
  });

  return sendSuccess(res, {
    id: String(target.id),
    adminRole: nextRole,
    permissions: nextPermissions,
  });
}

// Handles PATCH /api/admin/staff/:id/suspend — suspends a staff account.
export async function suspendStaff(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid staff ID.", 400);
  if (String(req.admin.id) === id) {
    return sendError(res, "You cannot suspend your own account.", 403);
  }

  const [[target]] = await pool.query(
    "SELECT id, email, admin_role, status FROM users WHERE id = ? AND role = 'admin' LIMIT 1",
    [id],
  );
  if (!target) return sendError(res, "Staff member not found.", 404);

  if (target.admin_role === "super_admin") {
    const superCount = await countActiveSuperAdmins();
    if (superCount <= 1) {
      return sendError(res, "Cannot suspend the last active super admin.", 400);
    }
  }

  await pool.query("UPDATE users SET status = 'suspended' WHERE id = ? AND role = 'admin'", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "staff.suspend",
    targetType: "user",
    targetId: target.id,
    details: `Suspended staff account ${target.email}`,
  });

  return sendSuccess(res, { id: String(target.id), status: "suspended" });
}

// Handles PATCH /api/admin/staff/:id/unsuspend — reactivates a suspended staff account.
export async function unsuspendStaff(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid staff ID.", 400);

  const [[target]] = await pool.query(
    "SELECT id, email FROM users WHERE id = ? AND role = 'admin' LIMIT 1",
    [id],
  );
  if (!target) return sendError(res, "Staff member not found.", 404);

  await pool.query("UPDATE users SET status = 'approved' WHERE id = ? AND role = 'admin'", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "staff.unsuspend",
    targetType: "user",
    targetId: target.id,
    details: `Unsuspended staff account ${target.email}`,
  });

  return sendSuccess(res, { id: String(target.id), status: "approved" });
}

// Handles DELETE /api/admin/staff/:id — revokes admin access from a staff member.
export async function removeStaff(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return sendError(res, "Invalid staff ID.", 400);
  }
  if (String(req.admin.id) === id) {
    return sendError(res, "You cannot remove your own admin access.", 400);
  }

  const [[target]] = await pool.query(
    "SELECT id, email, admin_role FROM users WHERE id = ? AND role = 'admin' LIMIT 1",
    [id],
  );
  if (!target) {
    return sendError(res, "Staff member not found.", 404);
  }

  if (target.admin_role === "super_admin") {
    const superCount = await countActiveSuperAdmins();
    if (superCount <= 1) {
      return sendError(res, "Cannot delete or revoke the last super admin.", 400);
    }
  }

  await pool.query(
    "UPDATE users SET role = 'user', admin_role = NULL, permissions = NULL WHERE id = ? AND role = 'admin'",
    [id],
  );

  await logAdminAction({
    adminId: req.admin.id,
    action: "staff.revoke",
    targetType: "user",
    targetId: id,
    details: `Revoked admin access for ${target.email}`,
  });

  return sendSuccess(res, { message: "Staff admin access revoked." });
}

// Handles GET /api/admin/approvals — lists pending member accounts waiting for admin approval.
export async function listPendingApprovals(_req, res) {
  const [rows] = await pool.query(
    `SELECT u.id, u.profile_code, u.profile_for, u.name, u.gender, u.dob, u.religion,
            u.mobile, u.email, u.status, u.created_at,
            p.district, p.place, p.community, p.education, p.occupation, p.about
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.role = 'user' AND u.status IN ('pending', 'pending_review')
      ORDER BY u.created_at ASC
      LIMIT 100`,
  );

  const userIds = rows.map((r) => r.id);
  const photosByUser = new Map();

  if (userIds.length > 0) {
    const [photos] = await pool.query(
      "SELECT id, user_id, url, is_primary, status FROM photos WHERE user_id IN (?) ORDER BY is_primary DESC, id ASC",
      [userIds],
    );
    for (const photo of photos) {
      const key = String(photo.user_id);
      if (!photosByUser.has(key)) photosByUser.set(key, []);
      photosByUser.get(key).push({
        id: String(photo.id),
        url: photo.url,
        isPrimary: Boolean(photo.is_primary),
        status: photo.status,
      });
    }
  }

  const profiles = rows.map((r) => ({
    id: String(r.id),
    profileCode: r.profile_code,
    profileFor: r.profile_for,
    name: r.name,
    gender: r.gender,
    dob: r.dob,
    religion: r.religion,
    mobile: maskPhone(r.mobile),
    email: r.email,
    status: r.status,
    district: r.district || "",
    place: r.place || "",
    community: r.community || "",
    education: r.education || "",
    occupation: r.occupation || "",
    about: r.about || "",
    photos: photosByUser.get(String(r.id)) || [],
    createdAt: r.created_at,
  }));

  return sendSuccess(res, { profiles });
}

// Handles POST /api/admin/approvals/:id/approve — approves a pending member and notifies them.
export async function approveMember(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return sendError(res, "Invalid member ID.", 400);
  }

  const [[target]] = await pool.query(
    "SELECT id, name, status FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!target) {
    return sendError(res, "Member not found.", 404);
  }

  await pool.query(
    "UPDATE users SET status = 'approved', rejection_reason = NULL WHERE id = ? AND role = 'user'",
    [id],
  );
  await pool.query("UPDATE photos SET status = 'approved' WHERE user_id = ? AND status = 'pending'", [
    id,
  ]);

  await createNotification({
    userId: target.id,
    kind: "approval",
    title: "Profile approved",
    body: "Welcome to Manasammatham! Your profile has been approved and is now live.",
    link: "/matches",
  });

  await logAdminAction({
    adminId: req.admin.id,
    action: "member.approve",
    targetType: "user",
    targetId: target.id,
    details: `Approved member ${target.name}`,
  });

  return sendSuccess(res, { id: String(target.id), status: "approved" });
}

// Handles POST /api/admin/approvals/:id/reject — rejects a pending member with a reason and notifies them.
export async function rejectMember(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return sendError(res, "Invalid member ID.", 400);
  }

  const parsed = rejectApprovalSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const [[target]] = await pool.query(
    "SELECT id, name FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!target) {
    return sendError(res, "Member not found.", 404);
  }

  await pool.query(
    "UPDATE users SET status = 'rejected', rejection_reason = ? WHERE id = ? AND role = 'user'",
    [parsed.data.reason, id],
  );
  await pool.query("UPDATE photos SET status = 'rejected' WHERE user_id = ? AND status = 'pending'", [
    id,
  ]);

  await createNotification({
    userId: target.id,
    kind: "rejection",
    title: "Profile needs attention",
    body: `Your profile was not approved: ${parsed.data.reason}`,
    link: "/profile",
  });

  await logAdminAction({
    adminId: req.admin.id,
    action: "member.reject",
    targetType: "user",
    targetId: target.id,
    details: `Rejected member ${target.name}: ${parsed.data.reason}`,
  });

  return sendSuccess(res, { id: String(target.id), status: "rejected", reason: parsed.data.reason });
}

// Handles DELETE /api/admin/members/:id — permanently deletes a member and their Cloudinary photos.
export async function deleteMember(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return sendError(res, "Invalid member ID.", 400);
  }

  const [[target]] = await pool.query("SELECT id, name, role FROM users WHERE id = ? LIMIT 1", [
    id,
  ]);
  if (!target) {
    return sendError(res, "Member not found.", 404);
  }
  if (target.role === "admin") {
    return sendError(res, "Remove admin access before deleting this account.", 400);
  }

  const [photos] = await pool.query("SELECT public_id FROM photos WHERE user_id = ?", [id]);
  for (const photo of photos) {
    if (photo.public_id) {
      await deleteCloudinaryImage(photo.public_id).catch(() => {});
    }
  }

  const userTables = [
    "photos",
    "id_documents",
    "profiles",
    "partner_preferences",
    "user_settings",
    "saved_searches",
    "password_resets",
    "notifications",
    "shortlists",
  ];
  for (const table of userTables) {
    await pool.query(`DELETE FROM ${table} WHERE user_id = ?`, [id]).catch(() => {});
  }
  await pool.query("DELETE FROM call_logs WHERE member_id = ?", [id]).catch(() => {});
  await pool.query("DELETE FROM users WHERE id = ? AND role = 'user'", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "member.delete",
    targetType: "user",
    targetId: id,
    details: `Deleted member ${target.name}`,
  });

  return sendSuccess(res, { message: "Member permanently deleted." });
}

// Handles GET /api/admin/id-documents/:id/url — returns a short-lived signed URL for a private ID document.
export async function getIdDocumentSignedUrl(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return sendError(res, "Invalid document ID.", 400);
  }

  const [[doc]] = await pool.query(
    "SELECT id, user_id, storage_key, status FROM id_documents WHERE id = ? LIMIT 1",
    [id],
  );
  if (!doc) {
    return sendError(res, "ID document not found.", 404);
  }

  const signedUrl = getSignedPrivateUrl(doc.storage_key, 10);
  return sendSuccess(res, {
    id: String(doc.id),
    userId: String(doc.user_id),
    status: doc.status,
    url: signedUrl,
    expiresInMinutes: 10,
  });
}
