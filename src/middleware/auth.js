import jwt from "jsonwebtoken";
import { pool } from "../config/db.js";
import { env } from "../config/env.js";
import {
  hasPermission,
  resolveEffectivePermissions,
} from "../config/permissions.js";
import { ADMIN_COOKIE, MEMBER_COOKIE } from "../utils/cookies.js";
import { sendError } from "../utils/response.js";

// Extracts a member JWT from either the httpOnly session cookie or Authorization Bearer header.
function extractMemberToken(req) {
  if (req.cookies?.[MEMBER_COOKIE]) {
    return req.cookies[MEMBER_COOKIE];
  }
  const authHeader = req.get("authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  return "";
}

// Verifies the member JWT, loads the user from DB, and attaches req.user.
export async function requireAuth(req, res, next) {
  try {
    const token = extractMemberToken(req);
    if (!token) {
      return sendError(res, "Authentication required. Please sign in.", 401);
    }

    const payload = jwt.verify(token, env.JWT_SECRET);
    const [[user]] = await pool.query(
      "SELECT id, name, gender, dob, religion, email, mobile, role, status, profile_code FROM users WHERE id = ? LIMIT 1",
      [payload.sub],
    );

    if (!user || user.role !== "user" || user.status === "suspended" || user.status === "deactivated") {
      return sendError(res, "Your session is no longer valid. Please sign in again.", 401);
    }

    req.user = user;
    next();
  } catch {
    return sendError(res, "Invalid or expired session. Please sign in again.", 401);
  }
}

// Ensures the signed-in member's account has been approved by an admin.
export function requireApproved(req, res, next) {
  if (!req.user) {
    return sendError(res, "Authentication required.", 401);
  }
  if (req.user.status !== "approved") {
    return sendError(res, "Your profile is pending admin approval.", 403);
  }
  next();
}

// Ensures the signed-in member has an active, non-expired premium subscription.
export async function requirePremium(req, res, next) {
  if (!req.user) {
    return sendError(res, "Authentication required.", 401);
  }

  const [[subscription]] = await pool.query(
    `SELECT id, plan_id, contacts_limit, contacts_used, starts_at, expires_at
       FROM subscriptions
      WHERE user_id = ? AND status = 'active' AND expires_at > NOW()
      ORDER BY expires_at DESC
      LIMIT 1`,
    [req.user.id],
  );

  if (!subscription) {
    return sendError(res, "An active premium subscription is required for this feature.", 403);
  }

  req.subscription = subscription;
  next();
}

// Verifies the admin JWT cookie, checks CSRF headers on writes, and attaches req.admin with permissions.
export function requireAdminAuth() {
  return async (req, res, next) => {
    try {
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        const origin = req.get("origin");
        const requestedWith = req.get("x-requested-with");
        if (requestedWith !== "sammatham-admin") {
          return sendError(res, "Missing required admin request header.", 403);
        }
        if (origin && !env.ALLOWED_ORIGINS.includes(origin)) {
          return sendError(res, "Request origin not allowed.", 403);
        }
      }

      const token = req.cookies?.[ADMIN_COOKIE];
      if (!token) {
        return sendError(res, "Admin authentication required.", 401);
      }

      const payload = jwt.verify(token, env.ADMIN_JWT_SECRET);
      const [[admin]] = await pool.query(
        "SELECT id, name, email, role, admin_role, permissions, status FROM users WHERE id = ? AND role = 'admin' LIMIT 1",
        [payload.sub],
      );

      if (!admin || admin.status === "suspended" || admin.status === "deactivated") {
        return sendError(res, "Admin session is invalid.", 401);
      }

      const effectiveRole = admin.admin_role || "super_admin";
      const permissions = resolveEffectivePermissions(effectiveRole, admin.permissions);

      req.admin = {
        id: admin.id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
        admin_role: effectiveRole,
        permissions,
        status: admin.status,
      };
      next();
    } catch {
      return sendError(res, "Invalid or expired admin session.", 401);
    }
  };
}

// Ensures the authenticated admin has the required permission (super_admin always passes).
export function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.admin) {
      return sendError(res, "Admin authentication required.", 401);
    }
    if (!hasPermission(req.admin, permission)) {
      return sendError(
        res,
        `Permission denied. You need the '${permission}' permission for this action.`,
        403,
      );
    }
    next();
  };
}

// Ensures the authenticated admin has at least one of the listed permissions.
export function requireAnyPermission(...permissions) {
  return (req, res, next) => {
    if (!req.admin) {
      return sendError(res, "Admin authentication required.", 401);
    }
    const allowed = permissions.some((perm) => hasPermission(req.admin, perm));
    if (!allowed) {
      return sendError(
        res,
        `Permission denied. You need one of: ${permissions.join(", ")}.`,
        403,
      );
    }
    next();
  };
}

// Restricts an endpoint strictly to super_admin accounts (cannot be overridden by permissions).
export function requireSuperAdmin(req, res, next) {
  if (!req.admin) {
    return sendError(res, "Admin authentication required.", 401);
  }
  if (req.admin.admin_role !== "super_admin") {
    return sendError(res, "Permission denied. Only a super admin can perform this action.", 403);
  }
  next();
}
