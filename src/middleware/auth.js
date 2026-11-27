import jwt from "jsonwebtoken";
import { pool } from "../config/db.js";
import { env } from "../config/env.js";
import { ADMIN_COOKIE, MEMBER_COOKIE } from "../utils/cookies.js";
import { sendError } from "../utils/response.js";

// Verifies the member JWT cookie, loads the user from DB, and attaches req.user.
export async function requireAuth(req, res, next) {
  try {
    const token = req.cookies?.[MEMBER_COOKIE];
    if (!token) {
      return sendError(res, "Authentication required. Please sign in.", 401);
    }

    const payload = jwt.verify(token, env.JWT_SECRET);
    const [[user]] = await pool.query(
      "SELECT id, name, gender, dob, religion, email, mobile, role, status, profile_code FROM users WHERE id = ? LIMIT 1",
      [payload.sub],
    );

    if (!user || user.status === "suspended" || user.status === "deactivated") {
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

// Verifies the admin JWT cookie, checks CSRF headers on writes, and optionally enforces staff roles.
export function requireAdminAuth(allowedRoles = []) {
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
        "SELECT id, name, email, role, admin_role, status FROM users WHERE id = ? AND role = 'admin' LIMIT 1",
        [payload.sub],
      );

      if (!admin || admin.status === "suspended" || admin.status === "deactivated") {
        return sendError(res, "Admin session is invalid.", 401);
      }

      const effectiveRole = admin.admin_role || "super_admin";
      if (allowedRoles.length > 0 && !allowedRoles.includes(effectiveRole)) {
        return sendError(res, "You do not have permission for this action.", 403);
      }

      req.admin = { ...admin, admin_role: effectiveRole };
      next();
    } catch {
      return sendError(res, "Invalid or expired admin session.", 401);
    }
  };
}
