import { z } from "zod";
import { GST_RATE, PLANS } from "../config/plans.js";
import {
  computeOrderPricing,
  createPaymentOrder,
  generateInvoicePdf,
  getMemberInvoices,
  processRazorpayWebhook,
  verifyAndActivatePayment,
} from "../services/paymentService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const validateCouponSchema = z.object({
  planId: z.string().trim().min(2),
  couponCode: z.string().trim().min(2).max(30),
});

const createOrderSchema = z.object({
  planId: z.string().trim().min(2),
  couponCode: z.string().trim().max(30).optional().default(""),
});

const verifyPaymentSchema = z.object({
  razorpayOrderId: z.string().trim().min(5),
  razorpayPaymentId: z.string().trim().min(5),
  razorpaySignature: z.string().trim().min(10),
});

// Handles GET /api/plans — returns available subscription plans and GST rate.
export function getPlans(_req, res) {
  return sendSuccess(res, { plans: PLANS, gstRate: GST_RATE });
}

// Handles POST /api/coupons/validate — validates a coupon code and returns the server-computed breakdown.
export async function postValidateCoupon(req, res) {
  const parsed = validateCouponSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const pricing = await computeOrderPricing(parsed.data.planId, parsed.data.couponCode);
  return sendSuccess(res, {
    couponCode: pricing.couponCode,
    subtotalInr: pricing.subtotalInr,
    discountInr: pricing.discountInr,
    gstInr: pricing.gstInr,
    totalInr: pricing.totalInr,
  });
}

// Handles POST /api/orders — creates a Razorpay order with server-computed pricing and 18% GST.
export async function postCreateOrder(req, res) {
  const parsed = createOrderSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const order = await createPaymentOrder(req.user.id, parsed.data.planId, parsed.data.couponCode);
  return sendSuccess(res, { order }, 201);
}

// Handles POST /api/payments/verify — verifies Razorpay HMAC signature and activates subscription.
export async function postVerifyPayment(req, res) {
  const parsed = verifyPaymentSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const result = await verifyAndActivatePayment(req.user.id, parsed.data);
  return sendSuccess(res, result);
}

// Handles POST /api/webhooks/razorpay — verifies webhook signature on raw body and handles events idempotently.
export async function postRazorpayWebhook(req, res) {
  const signature = req.get("x-razorpay-signature") || "";
  const eventId = req.get("x-razorpay-event-id") || "";
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));

  const result = await processRazorpayWebhook(rawBody, signature, eventId);
  return sendSuccess(res, result);
}

// Handles GET /api/invoices — returns the signed-in member's orders and active subscription.
export async function getInvoices(req, res) {
  const data = await getMemberInvoices(req.user.id);
  return sendSuccess(res, data);
}

// Handles GET /api/invoices/:orderId/pdf — streams a PDF invoice owned by the signed-in member.
export async function getInvoicePdf(req, res) {
  if (!/^\d+$/.test(req.params.orderId)) {
    return sendError(res, "Invalid order ID.", 400);
  }

  const { filename, buffer } = await generateInvoicePdf(req.user.id, req.params.orderId);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  return res.send(buffer);
}
