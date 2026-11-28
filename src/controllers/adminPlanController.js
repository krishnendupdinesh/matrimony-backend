import { z } from "zod";
import { pool } from "../config/db.js";
import { GST_RATE, getPlanById as getFallbackPlanById, PLANS as FALLBACK_PLANS } from "../config/plans.js";
import { logAdminAction } from "../services/auditService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const planIdRegex = /^[a-z0-9_-]{2,30}$/;

const createPlanSchema = z.object({
  id: z.string().trim().toLowerCase().regex(planIdRegex, "Plan ID must be 2-30 lowercase letters, numbers, - or _."),
  name: z.string().trim().min(2, "Plan name is required.").max(80),
  blurb: z.string().trim().max(200).optional().default(""),
  priceInr: z.coerce.number().int().min(0, "Price cannot be negative.").max(500000),
  months: z.coerce.number().int().min(0).max(60),
  periodLabel: z.string().trim().max(40).optional().default(""),
  contactsLimit: z.coerce.number().int().min(0).max(10000).default(0),
  ctaLabel: z.string().trim().max(60).optional().default(""),
  popular: z.boolean().optional().default(false),
  active: z.boolean().optional().default(true),
  sortOrder: z.coerce.number().int().optional().default(10),
  features: z.array(z.string().trim().min(1).max(200)).min(1, "Add at least one feature."),
});

const updatePlanSchema = createPlanSchema.omit({ id: true }).partial();

// Formats a subscription_plans DB row into the API response shape.
function formatPlanRow(r) {
  let features = [];
  if (Array.isArray(r.features_json)) {
    features = r.features_json;
  } else if (typeof r.features_json === "string") {
    try {
      features = JSON.parse(r.features_json);
    } catch {
      features = [];
    }
  }
  return {
    id: r.id,
    name: r.name,
    blurb: r.blurb || "",
    priceInr: Number(r.price_inr || 0),
    months: Number(r.months || 0),
    periodLabel: r.period_label || (r.months ? `${r.months} months` : "Always free"),
    contactsLimit: Number(r.contacts_limit || 0),
    ctaLabel: r.cta_label || (r.price_inr === 0 ? "Current plan" : `Choose ${r.name}`),
    popular: Boolean(r.popular),
    active: Boolean(r.active),
    sortOrder: Number(r.sort_order || 0),
    features,
  };
}

// Loads a single active paid/free plan from DB (falling back to config/plans.js if needed).
export async function getLivePlanById(planId) {
  if (!planId) return null;
  const cleanId = String(planId).trim().toLowerCase();
  try {
    const [[row]] = await pool.query(
      "SELECT * FROM subscription_plans WHERE id = ? AND active = 1 LIMIT 1",
      [cleanId],
    );
    if (row) return formatPlanRow(row);
  } catch {
    // Fall back to static config if table isn't migrated yet.
  }
  return getFallbackPlanById(cleanId);
}

// Handles GET /api/plans — returns all active subscription plans and GST rate for the public /plans page.
export async function listPublicPlans(_req, res) {
  try {
    const [rows] = await pool.query(
      "SELECT * FROM subscription_plans WHERE active = 1 ORDER BY sort_order ASC, price_inr ASC",
    );
    if (rows.length > 0) {
      return sendSuccess(res, { plans: rows.map(formatPlanRow), gstRate: GST_RATE });
    }
  } catch {
    // Fall back to static config if table isn't migrated yet.
  }
  return sendSuccess(res, { plans: FALLBACK_PLANS, gstRate: GST_RATE });
}

// Handles GET /api/admin/plans — lists all plans (active and hidden) for admin management.
export async function listAdminPlans(_req, res) {
  const [rows] = await pool.query(
    "SELECT * FROM subscription_plans ORDER BY sort_order ASC, price_inr ASC",
  );
  return sendSuccess(res, { plans: rows.map(formatPlanRow), gstRate: GST_RATE });
}

// Handles POST /api/admin/plans — creates a new subscription plan.
export async function createAdminPlan(req, res) {
  const parsed = createPlanSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const d = parsed.data;
  const [[existing]] = await pool.query("SELECT id FROM subscription_plans WHERE id = ? LIMIT 1", [d.id]);
  if (existing) return sendError(res, `Plan ID '${d.id}' already exists.`, 409);

  if (d.popular) {
    await pool.query("UPDATE subscription_plans SET popular = 0");
  }

  const periodLabel = d.periodLabel || (d.months > 0 ? `${d.months} months` : "Always free");
  const ctaLabel = d.ctaLabel || (d.priceInr === 0 ? "Current plan" : `Choose ${d.name}`);

  await pool.query(
    `INSERT INTO subscription_plans
      (id, name, blurb, price_inr, months, period_label, contacts_limit, cta_label, popular, active, sort_order, features_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      d.id,
      d.name,
      d.blurb,
      d.priceInr,
      d.months,
      periodLabel,
      d.contactsLimit,
      ctaLabel,
      d.popular ? 1 : 0,
      d.active ? 1 : 0,
      d.sortOrder,
      JSON.stringify(d.features),
    ],
  );

  const [[created]] = await pool.query("SELECT * FROM subscription_plans WHERE id = ? LIMIT 1", [d.id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "plan.create",
    targetType: "plan",
    targetId: d.id,
    details: `Created plan '${d.name}' (₹${d.priceInr}, ${periodLabel})`,
  });

  return sendSuccess(res, { plan: formatPlanRow(created) }, 201);
}

// Handles PATCH /api/admin/plans/:id — updates plan price, duration, features, badge, or active state.
export async function updateAdminPlan(req, res) {
  const id = String(req.params.id || "").trim().toLowerCase();
  if (!planIdRegex.test(id)) return sendError(res, "Invalid plan ID.", 400);

  const [[existing]] = await pool.query("SELECT * FROM subscription_plans WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "Plan not found.", 404);

  const parsed = updatePlanSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const d = parsed.data;
  if (d.popular === true) {
    await pool.query("UPDATE subscription_plans SET popular = 0 WHERE id != ?", [id]);
  }

  const nextName = d.name ?? existing.name;
  const nextBlurb = d.blurb ?? existing.blurb;
  const nextPrice = d.priceInr !== undefined ? d.priceInr : Number(existing.price_inr);
  const nextMonths = d.months !== undefined ? d.months : Number(existing.months);
  const nextPeriod = d.periodLabel ?? existing.period_label;
  const nextContacts = d.contactsLimit !== undefined ? d.contactsLimit : Number(existing.contacts_limit);
  const nextCta = d.ctaLabel ?? existing.cta_label;
  const nextPopular = d.popular !== undefined ? d.popular : Boolean(existing.popular);
  const nextActive = d.active !== undefined ? d.active : Boolean(existing.active);
  const nextOrder = d.sortOrder !== undefined ? d.sortOrder : Number(existing.sort_order);
  const nextFeatures = d.features !== undefined ? JSON.stringify(d.features) : existing.features_json;

  await pool.query(
    `UPDATE subscription_plans
        SET name = ?, blurb = ?, price_inr = ?, months = ?, period_label = ?,
            contacts_limit = ?, cta_label = ?, popular = ?, active = ?, sort_order = ?, features_json = ?
      WHERE id = ?`,
    [
      nextName,
      nextBlurb,
      nextPrice,
      nextMonths,
      nextPeriod,
      nextContacts,
      nextCta,
      nextPopular ? 1 : 0,
      nextActive ? 1 : 0,
      nextOrder,
      typeof nextFeatures === "string" ? nextFeatures : JSON.stringify(nextFeatures),
      id,
    ],
  );

  const [[updated]] = await pool.query("SELECT * FROM subscription_plans WHERE id = ? LIMIT 1", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "plan.update",
    targetType: "plan",
    targetId: id,
    details: `Updated plan '${nextName}' price ₹${existing.price_inr} -> ₹${nextPrice}, active=${nextActive}`,
  });

  return sendSuccess(res, { plan: formatPlanRow(updated) });
}

// Handles DELETE /api/admin/plans/:id — deletes a custom subscription plan (free plan cannot be deleted).
export async function deleteAdminPlan(req, res) {
  const id = String(req.params.id || "").trim().toLowerCase();
  if (!planIdRegex.test(id)) return sendError(res, "Invalid plan ID.", 400);
  if (id === "free") return sendError(res, "The Free plan cannot be deleted.", 400);

  const [[existing]] = await pool.query("SELECT id, name FROM subscription_plans WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "Plan not found.", 404);

  await pool.query("DELETE FROM subscription_plans WHERE id = ?", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "plan.delete",
    targetType: "plan",
    targetId: id,
    details: `Deleted plan '${existing.name}'`,
  });

  return sendSuccess(res, { message: "Plan deleted." });
}
