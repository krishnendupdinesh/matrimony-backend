import crypto from "node:crypto";
import PDFDocument from "pdfkit";
import Razorpay from "razorpay";
import { pool } from "../config/db.js";
import { env } from "../config/env.js";
import { GST_RATE } from "../config/plans.js";
import { getLivePlanById } from "../controllers/adminPlanController.js";
import { logAdminAction } from "./auditService.js";
import { createNotification } from "./notificationService.js";

// Returns true when Razorpay API keys are configured in .env.
export function isRazorpayConfigured() {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
}

// Creates a Razorpay client instance or throws a 503 error if keys are not configured.
function getRazorpayClient() {
  if (!isRazorpayConfigured()) {
    const err = new Error("Payments are not configured yet.");
    err.statusCode = 503;
    throw err;
  }
  return new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  });
}

// Validates a coupon code against the coupons table and calculates the INR discount.
export async function validateCoupon(code, subtotalInr) {
  const cleanCode = String(code || "").trim().toUpperCase();
  if (!cleanCode) return null;

  const [[coupon]] = await pool.query(
    `SELECT id, code, discount_type, discount_value, max_uses, used_count, expires_at, active
       FROM coupons
      WHERE code = ?
      LIMIT 1`,
    [cleanCode],
  );

  if (!coupon || Number(coupon.active) !== 1) {
    const err = new Error("Coupon code is invalid or inactive.");
    err.statusCode = 400;
    throw err;
  }
  if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
    const err = new Error("This coupon has expired.");
    err.statusCode = 400;
    throw err;
  }
  if (coupon.max_uses !== null && Number(coupon.used_count) >= Number(coupon.max_uses)) {
    const err = new Error("This coupon has reached its usage limit.");
    err.statusCode = 400;
    throw err;
  }

  let discountInr = 0;
  if (coupon.discount_type === "percent") {
    discountInr = Math.round((subtotalInr * Number(coupon.discount_value)) / 100);
  } else {
    discountInr = Number(coupon.discount_value);
  }
  discountInr = Math.min(subtotalInr, Math.max(0, discountInr));

  return {
    code: coupon.code,
    discountType: coupon.discount_type,
    discountValue: Number(coupon.discount_value),
    discountInr,
  };
}

// Computes authoritative plan pricing (subtotal, coupon discount, 18% GST, total) on the server.
export async function computeOrderPricing(planId, couponCode = "") {
  const plan = await getLivePlanById(planId);
  if (!plan || plan.priceInr <= 0) {
    const err = new Error("Invalid subscription plan selected.");
    err.statusCode = 400;
    throw err;
  }

  const subtotalInr = plan.priceInr;
  const coupon = couponCode ? await validateCoupon(couponCode, subtotalInr) : null;
  const discountInr = coupon ? coupon.discountInr : 0;
  const taxableInr = Math.max(0, subtotalInr - discountInr);
  const gstInr = Math.round(taxableInr * GST_RATE);
  const totalInr = taxableInr + gstInr;

  return {
    plan,
    couponCode: coupon ? coupon.code : null,
    subtotalInr,
    discountInr,
    taxableInr,
    gstInr,
    totalInr,
  };
}

// Verifies a Razorpay Checkout HMAC-SHA256 signature using constant-time comparison.
export function verifyPaymentSignature(razorpayOrderId, razorpayPaymentId, signature, secret = env.RAZORPAY_KEY_SECRET) {
  if (!secret || !signature) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(String(signature), "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

// Verifies a Razorpay webhook HMAC-SHA256 signature against the raw request body buffer.
export function verifyWebhookSignature(rawBodyBuffer, signature, secret = env.RAZORPAY_WEBHOOK_SECRET) {
  if (!secret || !signature) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBodyBuffer)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(String(signature), "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

// Creates a Razorpay order and saves a pending row in the orders table.
export async function createPaymentOrder(userId, planId, couponCode = "") {
  const razorpay = getRazorpayClient();
  const pricing = await computeOrderPricing(planId, couponCode);
  const orderRef = `SM-${Date.now()}-${crypto.randomInt(100, 999)}`;

  const rzpOrder = await razorpay.orders.create({
    amount: pricing.totalInr * 100, // Razorpay expects paise
    currency: "INR",
    receipt: orderRef,
    notes: {
      userId: String(userId),
      planId: pricing.plan.id,
      couponCode: pricing.couponCode || "",
    },
  });

  await pool.query(
    `INSERT INTO orders
      (order_ref, user_id, plan_id, months, amount_inr, subtotal_inr, discount_inr, gst_inr, coupon_code, status, razorpay_order_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'created', ?)`,
    [
      orderRef,
      userId,
      pricing.plan.id,
      pricing.plan.months,
      pricing.totalInr,
      pricing.subtotalInr,
      pricing.discountInr,
      pricing.gstInr,
      pricing.couponCode,
      rzpOrder.id,
    ],
  );

  return {
    orderRef,
    razorpayOrderId: rzpOrder.id,
    razorpayKeyId: env.RAZORPAY_KEY_ID,
    currency: "INR",
    amountPaise: pricing.totalInr * 100,
    plan: pricing.plan,
    breakdown: {
      subtotalInr: pricing.subtotalInr,
      discountInr: pricing.discountInr,
      gstInr: pricing.gstInr,
      totalInr: pricing.totalInr,
      couponCode: pricing.couponCode,
    },
  };
}

// Marks an order paid and activates or extends the user's subscription inside a DB transaction.
export async function activateOrderSubscription(orderId, paymentId, webhookEventId = null) {
  const conn = await pool.getConnection();
  let activatedUserId = null;
  let planName = "";

  try {
    await conn.beginTransaction();

    const [[order]] = await conn.query(
      "SELECT * FROM orders WHERE id = ? FOR UPDATE",
      [orderId],
    );
    if (!order) {
      await conn.rollback();
      const err = new Error("Order not found.");
      err.statusCode = 404;
      throw err;
    }

    // Idempotent: if already marked success, do nothing.
    if (order.status === "success") {
      await conn.commit();
      return { alreadyActivated: true, orderRef: order.order_ref };
    }

    const plan = getPlanById(order.plan_id);
    planName = plan?.name || order.plan_id;
    const contactsLimit = plan?.contactsLimit || 30;

    await conn.query(
      `UPDATE orders
          SET status = 'success',
              gateway_payment_id = ?,
              webhook_event_id = COALESCE(?, webhook_event_id)
        WHERE id = ?`,
      [paymentId, webhookEventId, order.id],
    );

    if (order.coupon_code) {
      await conn.query(
        "UPDATE coupons SET used_count = used_count + 1 WHERE code = ?",
        [order.coupon_code],
      );
    }

    // Extend active subscription if one exists; otherwise create a new one.
    const [[activeSub]] = await conn.query(
      `SELECT id FROM subscriptions
        WHERE user_id = ? AND status = 'active' AND expires_at > NOW()
        ORDER BY expires_at DESC LIMIT 1`,
      [order.user_id],
    );

    if (activeSub) {
      await conn.query(
        `UPDATE subscriptions
            SET plan_id = ?,
                contacts_limit = contacts_limit + ?,
                expires_at = DATE_ADD(expires_at, INTERVAL ? MONTH)
          WHERE id = ?`,
        [order.plan_id, contactsLimit, order.months, activeSub.id],
      );
    } else {
      await conn.query(
        `INSERT INTO subscriptions (user_id, plan_id, contacts_limit, contacts_used, starts_at, expires_at, status)
         VALUES (?, ?, ?, 0, NOW(), DATE_ADD(NOW(), INTERVAL ? MONTH), 'active')`,
        [order.user_id, order.plan_id, contactsLimit, order.months],
      );
    }

    await conn.commit();
    activatedUserId = order.user_id;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  if (activatedUserId) {
    await createNotification({
      userId: activatedUserId,
      kind: "subscription",
      title: `${planName} plan activated`,
      body: `Your ${planName} subscription is now active. Thank you for choosing Manasammatham.`,
      link: "/invoices",
    });
  }

  return { alreadyActivated: false };
}

// Verifies the client's Razorpay Checkout payment callback and activates the subscription.
export async function verifyAndActivatePayment(userId, { razorpayOrderId, razorpayPaymentId, razorpaySignature }) {
  if (!isRazorpayConfigured()) {
    const err = new Error("Payments are not configured yet.");
    err.statusCode = 503;
    throw err;
  }

  const valid = verifyPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature);
  if (!valid) {
    const err = new Error("Payment signature verification failed.");
    err.statusCode = 400;
    throw err;
  }

  const [[order]] = await pool.query(
    "SELECT id, order_ref, plan_id, amount_inr FROM orders WHERE razorpay_order_id = ? AND user_id = ? LIMIT 1",
    [razorpayOrderId, userId],
  );
  if (!order) {
    const err = new Error("Matching order not found.");
    err.statusCode = 404;
    throw err;
  }

  await activateOrderSubscription(order.id, razorpayPaymentId);
  return {
    orderId: String(order.id),
    orderRef: order.order_ref,
    planId: order.plan_id,
    amountInr: Number(order.amount_inr),
    status: "success",
  };
}

// Processes Razorpay webhooks idempotently (payment.captured, payment.failed, refund.processed).
export async function processRazorpayWebhook(rawBodyBuffer, signature, eventId) {
  if (!env.RAZORPAY_WEBHOOK_SECRET) {
    const err = new Error("Payments are not configured yet.");
    err.statusCode = 503;
    throw err;
  }

  if (!verifyWebhookSignature(rawBodyBuffer, signature)) {
    const err = new Error("Invalid webhook signature.");
    err.statusCode = 400;
    throw err;
  }

  let payload;
  try {
    payload = JSON.parse(rawBodyBuffer.toString("utf8"));
  } catch {
    const err = new Error("Invalid webhook JSON payload.");
    err.statusCode = 400;
    throw err;
  }

  const event = payload.event || "";
  const paymentEntity = payload?.payload?.payment?.entity;
  const refundEntity = payload?.payload?.refund?.entity;

  // Deduplicate by eventId if provided.
  if (eventId) {
    const [[seen]] = await pool.query(
      "SELECT id FROM orders WHERE webhook_event_id = ? LIMIT 1",
      [eventId],
    );
    if (seen) return { handled: true, duplicate: true };
  }

  if (event === "payment.captured" && paymentEntity?.order_id) {
    const [[order]] = await pool.query(
      "SELECT id FROM orders WHERE razorpay_order_id = ? LIMIT 1",
      [paymentEntity.order_id],
    );
    if (order) {
      await activateOrderSubscription(order.id, paymentEntity.id, eventId || null);
    }
    return { handled: true, event };
  }

  if (event === "payment.failed" && paymentEntity?.order_id) {
    await pool.query(
      `UPDATE orders
          SET status = 'failed', webhook_event_id = COALESCE(?, webhook_event_id)
        WHERE razorpay_order_id = ? AND status = 'created'`,
      [eventId || null, paymentEntity.order_id],
    );
    return { handled: true, event };
  }

  if ((event === "refund.processed" || event === "refund.created") && refundEntity?.payment_id) {
    const [[order]] = await pool.query(
      "SELECT id, user_id, status FROM orders WHERE gateway_payment_id = ? LIMIT 1",
      [refundEntity.payment_id],
    );
    if (order && order.status !== "refunded") {
      await pool.query(
        "UPDATE orders SET status = 'refunded', webhook_event_id = COALESCE(?, webhook_event_id) WHERE id = ?",
        [eventId || null, order.id],
      );
      await pool.query(
        "UPDATE subscriptions SET status = 'cancelled' WHERE user_id = ? AND status = 'active'",
        [order.user_id],
      );
    }
    return { handled: true, event };
  }

  return { handled: false, event };
}

// Lists the signed-in member's orders and active subscription.
export async function getMemberInvoices(userId) {
  const [orders] = await pool.query(
    `SELECT id, order_ref, plan_id, months, subtotal_inr, discount_inr, gst_inr, amount_inr,
            coupon_code, status, gateway_payment_id, created_at
       FROM orders
      WHERE user_id = ?
      ORDER BY created_at DESC`,
    [userId],
  );

  const [[subscription]] = await pool.query(
    `SELECT id, plan_id, contacts_limit, contacts_used, starts_at, expires_at, status
       FROM subscriptions
      WHERE user_id = ? AND status = 'active' AND expires_at > NOW()
      ORDER BY expires_at DESC LIMIT 1`,
    [userId],
  );

  return {
    activeSubscription: subscription
      ? {
          id: String(subscription.id),
          planId: subscription.plan_id,
          contactsLimit: Number(subscription.contacts_limit),
          contactsUsed: Number(subscription.contacts_used),
          startsAt: subscription.starts_at,
          expiresAt: subscription.expires_at,
          status: subscription.status,
        }
      : null,
    invoices: orders.map((o) => ({
      id: String(o.id),
      orderRef: o.order_ref,
      planId: o.plan_id,
      months: Number(o.months),
      subtotalInr: Number(o.subtotal_inr),
      discountInr: Number(o.discount_inr),
      gstInr: Number(o.gst_inr),
      amountInr: Number(o.amount_inr),
      couponCode: o.coupon_code || null,
      status: o.status,
      paymentId: o.gateway_payment_id || null,
      createdAt: o.created_at,
    })),
  };
}

// Builds a PDF invoice buffer using pdfkit for an order owned by the requesting user.
export async function generateInvoicePdf(userId, orderId) {
  const [[row]] = await pool.query(
    `SELECT o.*, u.name AS member_name, u.email AS member_email, u.mobile AS member_mobile, u.profile_code
       FROM orders o
       JOIN users u ON u.id = o.user_id
      WHERE o.id = ? AND o.user_id = ?
      LIMIT 1`,
    [orderId, userId],
  );

  if (!row) {
    const err = new Error("Invoice not found.");
    err.statusCode = 404;
    throw err;
  }

  const plan = getPlanById(row.plan_id);
  const planName = plan?.name || row.plan_id;
  const dateStr = new Date(row.created_at).toISOString().slice(0, 10);

  const buffer = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(20).text("MANASAMMATHAM MATRIMONY", { align: "left" });
    doc.fontSize(10).fillColor("#555555").text("Tax Invoice / Receipt");
    doc.moveDown();

    doc.fillColor("#000000").fontSize(11);
    doc.text(`Invoice Number: ${row.order_ref}`);
    doc.text(`Date: ${dateStr}`);
    doc.text(`Status: ${String(row.status).toUpperCase()}`);
    if (row.gateway_payment_id) {
      doc.text(`Payment ID: ${row.gateway_payment_id}`);
    }
    doc.moveDown();

    doc.fontSize(12).text("Billed To:", { underline: true });
    doc.fontSize(11);
    doc.text(`Name: ${row.member_name} (${row.profile_code || ""})`);
    doc.text(`Email: ${row.member_email}`);
    doc.text(`Mobile: +91 ${row.member_mobile}`);
    doc.moveDown();

    doc.fontSize(12).text("Plan & Amount Breakdown:", { underline: true });
    doc.fontSize(11);
    doc.text(`Plan: ${planName} (${row.months} months)`);
    doc.text(`Subtotal: INR ${row.subtotal_inr}`);
    if (Number(row.discount_inr) > 0) {
      doc.text(`Discount (${row.coupon_code || "Coupon"}): -INR ${row.discount_inr}`);
    }
    doc.text(`GST (18%): INR ${row.gst_inr}`);
    doc.moveDown(0.5);
    doc.fontSize(13).text(`Total Paid: INR ${row.amount_inr}`);
    doc.moveDown(2);

    doc.fontSize(9).fillColor("#666666").text("This is a computer-generated invoice from Manasammatham.");
    doc.end();
  });

  return { filename: `invoice-${row.order_ref}.pdf`, buffer };
}

// Refunds a paid order (calling Razorpay if configured), cancels subscription, and writes audit log.
export async function refundOrderAsAdmin(orderId, adminId, reason = "Admin initiated refund") {
  const [[order]] = await pool.query("SELECT * FROM orders WHERE id = ? LIMIT 1", [orderId]);
  if (!order) {
    const err = new Error("Order not found.");
    err.statusCode = 404;
    throw err;
  }
  if (order.status !== "success") {
    const err = new Error("Only paid orders can be refunded.");
    err.statusCode = 400;
    throw err;
  }

  let refundId = null;
  if (order.gateway_payment_id) {
    const razorpay = getRazorpayClient();
    const refund = await razorpay.payments.refund(order.gateway_payment_id, {
      notes: { reason, adminId: String(adminId) },
    });
    refundId = refund.id;
  }

  await pool.query("UPDATE orders SET status = 'refunded' WHERE id = ?", [order.id]);
  await pool.query(
    "UPDATE subscriptions SET status = 'cancelled' WHERE user_id = ? AND status = 'active'",
    [order.user_id],
  );

  await createNotification({
    userId: order.user_id,
    kind: "refund",
    title: "Payment refunded",
    body: `Your order ${order.order_ref} (INR ${order.amount_inr}) has been refunded.`,
    link: "/invoices",
  });

  await logAdminAction({
    adminId,
    action: "payment.refund",
    targetType: "order",
    targetId: order.id,
    details: `${reason}${refundId ? ` (Razorpay refund: ${refundId})` : ""}`,
  });

  return { orderId: String(order.id), orderRef: order.order_ref, status: "refunded", refundId };
}
