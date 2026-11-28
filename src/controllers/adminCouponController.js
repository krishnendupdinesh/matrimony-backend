import { z } from "zod";
import { pool } from "../config/db.js";
import { COUPON_LIMITS, checkCouponLimitsForStaff } from "../config/coupons.js";
import { logAdminAction } from "../services/auditService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const createCouponSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3, "Coupon code must be at least 3 characters.")
    .max(30)
    .regex(/^[A-Za-z0-9_-]+$/, "Coupon code can only contain letters, numbers, - and _."),
  discountType: z.enum(["percent", "flat"]),
  discountValue: z.coerce.number().int().positive("Discount value must be greater than 0."),
  maxUses: z.coerce.number().int().positive().nullable().optional().default(null),
  expiresAt: z.string().trim().nullable().optional().default(null),
  active: z.boolean().optional().default(true),
});

const updateCouponSchema = z.object({
  discountType: z.enum(["percent", "flat"]).optional(),
  discountValue: z.coerce.number().int().positive().optional(),
  maxUses: z.coerce.number().int().positive().nullable().optional(),
  expiresAt: z.string().trim().nullable().optional(),
  active: z.boolean().optional(),
});

// Formats a database coupon row into the API response shape.
function formatCouponRow(row) {
  return {
    id: String(row.id),
    code: row.code,
    discountType: row.discount_type,
    discountValue: Number(row.discount_value),
    maxUses: row.max_uses !== null ? Number(row.max_uses) : null,
    usedCount: Number(row.used_count || 0),
    expiresAt: row.expires_at,
    active: Boolean(row.active),
    createdAt: row.created_at,
  };
}

// Validates a date string if provided and returns a MySQL-compatible Date or null.
function parseOptionalExpiry(raw) {
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "INVALID";
  return date;
}

// Handles GET /api/admin/coupons — lists all coupons with usage counts and staff limits.
export async function listAdminCoupons(req, res) {
  const [rows] = await pool.query(
    `SELECT id, code, discount_type, discount_value, max_uses, used_count, expires_at, active, created_at
       FROM coupons
      ORDER BY created_at DESC`,
  );

  return sendSuccess(res, {
    coupons: rows.map(formatCouponRow),
    limits: req.admin.admin_role === "super_admin" ? null : COUPON_LIMITS,
  });
}

// Handles POST /api/admin/coupons — creates a coupon, enforcing non-super-admin limits.
export async function createAdminCoupon(req, res) {
  const parsed = createCouponSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const data = parsed.data;
  const cleanCode = data.code.toUpperCase();

  if (data.discountType === "percent" && data.discountValue > 100) {
    return sendError(res, "Percent discount cannot exceed 100%.", 400);
  }

  const expiryDate = parseOptionalExpiry(data.expiresAt);
  if (expiryDate === "INVALID") {
    return sendError(res, "Invalid expiry date format.", 400);
  }

  if (req.admin.admin_role !== "super_admin") {
    const limitError = checkCouponLimitsForStaff({
      discountType: data.discountType,
      discountValue: data.discountValue,
      maxUses: data.maxUses,
      expiresAt: expiryDate,
    });
    if (limitError) {
      return sendError(res, limitError, 403);
    }
  }

  const [[existing]] = await pool.query("SELECT id FROM coupons WHERE code = ? LIMIT 1", [
    cleanCode,
  ]);
  if (existing) {
    return sendError(res, `Coupon code '${cleanCode}' already exists.`, 409);
  }

  await pool.query(
    `INSERT INTO coupons (code, discount_type, discount_value, max_uses, expires_at, active)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      cleanCode,
      data.discountType,
      data.discountValue,
      data.maxUses,
      expiryDate,
      data.active ? 1 : 0,
    ],
  );

  const [[created]] = await pool.query("SELECT * FROM coupons WHERE code = ? LIMIT 1", [cleanCode]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "coupon.create",
    targetType: "coupon",
    targetId: created.id,
    details: `Created coupon ${cleanCode} (${data.discountType} ${data.discountValue}, maxUses=${data.maxUses ?? "unlimited"})`,
  });

  return sendSuccess(res, { coupon: formatCouponRow(created) }, 201);
}

// Handles PATCH /api/admin/coupons/:id — edits, enables, or disables a coupon within staff limits.
export async function updateAdminCoupon(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return sendError(res, "Invalid coupon ID.", 400);
  }

  const parsed = updateCouponSchema.safeParse(req.body);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const [[existing]] = await pool.query("SELECT * FROM coupons WHERE id = ? LIMIT 1", [id]);
  if (!existing) {
    return sendError(res, "Coupon not found.", 404);
  }

  const nextType = parsed.data.discountType ?? existing.discount_type;
  const nextValue = parsed.data.discountValue ?? Number(existing.discount_value);
  const nextMaxUses =
    parsed.data.maxUses !== undefined
      ? parsed.data.maxUses
      : existing.max_uses !== null
        ? Number(existing.max_uses)
        : null;
  const nextActive = parsed.data.active !== undefined ? parsed.data.active : Boolean(existing.active);

  let nextExpiry = existing.expires_at;
  if (parsed.data.expiresAt !== undefined) {
    const parsedDate = parseOptionalExpiry(parsed.data.expiresAt);
    if (parsedDate === "INVALID") {
      return sendError(res, "Invalid expiry date format.", 400);
    }
    nextExpiry = parsedDate;
  }

  if (nextType === "percent" && nextValue > 100) {
    return sendError(res, "Percent discount cannot exceed 100%.", 400);
  }

  // Non-super-admins can always disable a coupon, but any active/edited coupon must stay inside limits.
  const isOnlyDisabling =
    parsed.data.active === false &&
    parsed.data.discountType === undefined &&
    parsed.data.discountValue === undefined &&
    parsed.data.maxUses === undefined &&
    parsed.data.expiresAt === undefined;

  if (req.admin.admin_role !== "super_admin" && !isOnlyDisabling) {
    const limitError = checkCouponLimitsForStaff({
      discountType: nextType,
      discountValue: nextValue,
      maxUses: nextMaxUses,
      expiresAt: nextExpiry,
    });
    if (limitError) {
      return sendError(res, limitError, 403);
    }
  }

  await pool.query(
    `UPDATE coupons
        SET discount_type = ?, discount_value = ?, max_uses = ?, expires_at = ?, active = ?
      WHERE id = ?`,
    [nextType, nextValue, nextMaxUses, nextExpiry, nextActive ? 1 : 0, id],
  );

  const [[updated]] = await pool.query("SELECT * FROM coupons WHERE id = ? LIMIT 1", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "coupon.update",
    targetType: "coupon",
    targetId: id,
    details: `Updated coupon ${existing.code} (active=${nextActive}, ${nextType}=${nextValue}, maxUses=${nextMaxUses ?? "unlimited"})`,
  });

  return sendSuccess(res, { coupon: formatCouponRow(updated) });
}
