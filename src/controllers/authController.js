import { z } from "zod";
import {
  getMemberSummary,
  loginMember,
  otpLoginMember,
  registerMember,
  requestPasswordReset,
  resetPasswordWithToken,
} from "../services/authService.js";
import { clearMemberCookie, setMemberCookie } from "../utils/cookies.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const registerSchema = z.object({
  profileFor: z.string().trim().min(2).max(30).default("Myself"),
  name: z.string().trim().min(2, "Name must be at least 2 characters.").max(100),
  gender: z
    .string()
    .trim()
    .transform((v) => v.toLowerCase())
    .pipe(z.enum(["male", "female"])),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date of birth must be YYYY-MM-DD."),
  religion: z.string().trim().min(2).max(30),
  mobile: z.string().trim().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number."),
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(255),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(100)
    .regex(/[A-Za-z]/, "Password must include at least one letter.")
    .regex(/\d/, "Password must include at least one number."),
  // Optional profile fields matching matrimony/app/register and matrimony/app/profile
  community: z.string().trim().max(80).optional(),
  caste: z.string().trim().max(80).optional(),
  subCommunity: z.string().trim().max(80).optional(),
  motherTongue: z.string().trim().max(30).optional(),
  maritalStatus: z.string().trim().max(30).optional(),
  height: z.coerce.number().int().min(100).max(240).optional(),
  heightCm: z.coerce.number().int().min(100).max(240).optional(),
  education: z.string().trim().max(120).optional(),
  occupation: z.string().trim().max(120).optional(),
  district: z.string().trim().max(60).optional(),
  state: z.string().trim().max(50).optional(),
  place: z.string().trim().max(100).optional(),
  star: z.string().trim().max(40).optional(),
  rasi: z.string().trim().max(40).optional(),
  about: z.string().trim().max(1000).optional(),
  website: z.string().optional(), // honeypot field
});

const loginSchema = z.object({
  identifier: z.string().trim().min(3, "Enter your email, mobile number, or profile ID.").max(255),
  password: z.string().min(1, "Password is required.").max(100),
  remember: z.boolean().optional(),
});

const otpLoginSchema = z.object({
  fullName: z.string().trim().min(2, "Please enter your full name.").max(100),
  mobile: z.string().trim().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit mobile number."),
  otp: z.string().trim().regex(/^\d{6}$/, "Enter a valid 6-digit OTP."),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(255),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, "Invalid reset token.").max(200),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(100)
    .regex(/[A-Za-z]/, "Password must include at least one letter.")
    .regex(/\d/, "Password must include at least one number."),
});

// Handles POST /api/auth/register — single-step multipart registration with 1-5 photos.
export async function register(req, res) {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const data = parsed.data;
  if (data.website) {
    return sendError(res, "Request rejected.", 400);
  }

  const fields = {
    ...data,
    community: data.community || data.caste || "",
    heightCm: data.heightCm ?? data.height ?? null,
  };

  const result = await registerMember(fields, req.files || []);
  setMemberCookie(res, result.user.id, true);
  return sendSuccess(res, result, 201);
}

// Handles POST /api/auth/login — signs in a member with mobile, email, or profile code.
export async function login(req, res) {
  // Support either { identifier, password } or { email/mobile, password }.
  const body = {
    identifier: req.body?.identifier || req.body?.email || req.body?.mobile || "",
    password: req.body?.password || "",
    remember: req.body?.remember,
  };

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const user = await loginMember(parsed.data.identifier, parsed.data.password);
  setMemberCookie(res, user.id, parsed.data.remember ?? true);
  return sendSuccess(res, { user });
}

// Handles POST /api/auth/otp-login — verifies mobile OTP, creates/loads member, and sets session cookie.
export async function otpLogin(req, res) {
  const parsed = otpLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const result = await otpLoginMember(parsed.data);
  setMemberCookie(res, result.user.id, true);
  return sendSuccess(res, result);
}

// Handles POST /api/auth/logout — clears the member session cookie.
export function logout(_req, res) {
  clearMemberCookie(res);
  return sendSuccess(res, { message: "Signed out successfully." });
}

// Handles GET /api/auth/me — returns the signed-in member's profile summary.
export async function getMe(req, res) {
  const user = await getMemberSummary(req.user.id);
  if (!user) {
    return sendError(res, "User not found.", 404);
  }
  return sendSuccess(res, { user });
}

// Handles POST /api/auth/forgot-password — emails a 30-minute reset link (always same response).
export async function forgotPassword(req, res) {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  await requestPasswordReset(parsed.data.email);
  return sendSuccess(res, {
    message: "If an account exists for that email, a password reset link has been sent.",
  });
}

// Handles POST /api/auth/reset-password — sets a new password using a valid reset token.
export async function resetPassword(req, res) {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  await resetPasswordWithToken(parsed.data.token, parsed.data.password);
  return sendSuccess(res, { message: "Password updated successfully. You can now sign in." });
}
