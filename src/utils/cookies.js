import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

export const MEMBER_COOKIE = "session";
export const ADMIN_COOKIE = "admin_token";

// Builds consistent httpOnly cookie options from environment settings.
export function getCookieOptions(maxAgeMs) {
  const options = {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: "/",
  };
  if (env.COOKIE_DOMAIN) {
    options.domain = env.COOKIE_DOMAIN;
  }
  if (typeof maxAgeMs === "number") {
    options.maxAge = maxAgeMs;
  }
  return options;
}

// Signs a member JWT and sets the httpOnly session cookie on the response.
export function setMemberCookie(res, userId, remember = true) {
  const expiresIn = remember ? "30d" : "1d";
  const maxAgeMs = remember ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const token = jwt.sign({ sub: String(userId) }, env.JWT_SECRET, { expiresIn });
  res.cookie(MEMBER_COOKIE, token, getCookieOptions(maxAgeMs));
}

// Clears the member session cookie.
export function clearMemberCookie(res) {
  res.clearCookie(MEMBER_COOKIE, getCookieOptions());
}

// Signs an admin JWT and sets the httpOnly admin_token cookie on the response.
export function setAdminCookie(res, admin) {
  const maxAgeMs = 2 * 60 * 60 * 1000;
  const token = jwt.sign(
    { sub: String(admin.id), role: admin.role, adminRole: admin.admin_role || "super_admin" },
    env.ADMIN_JWT_SECRET,
    { expiresIn: "2h" },
  );
  res.cookie(ADMIN_COOKIE, token, getCookieOptions(maxAgeMs));
}

// Clears the admin session cookie.
export function clearAdminCookie(res) {
  res.clearCookie(ADMIN_COOKIE, getCookieOptions());
}
