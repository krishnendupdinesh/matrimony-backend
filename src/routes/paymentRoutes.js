import express from "express";
import {
  getInvoicePdf,
  getInvoices,
  getPlans,
  postCreateOrder,
  postValidateCoupon,
  postVerifyPayment,
} from "../controllers/paymentController.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

router.get("/plans", getPlans);
router.post("/coupons/validate", requireAuth, postValidateCoupon);
router.post("/orders", requireAuth, postCreateOrder);
router.post("/payments/verify", requireAuth, postVerifyPayment);
router.get("/invoices", requireAuth, getInvoices);
router.get("/invoices/:orderId/pdf", requireAuth, getInvoicePdf);

export default router;
