import express from "express";
import {
  adminLogin,
  adminLogout,
  approveMember,
  createStaff,
  deleteMember,
  getAdminMe,
  getIdDocumentSignedUrl,
  listPendingApprovals,
  listStaff,
  rejectMember,
  removeStaff,
} from "../controllers/adminController.js";
import {
  decideProfileEditRequest,
  getAdminStats,
  handleAdminReport,
  listAdminMembers,
  listAdminPayments,
  listAdminReports,
  listAdminSupportTickets,
  listAuditLogs,
  listProfileEditRequests,
  refundAdminPayment,
  suspendMember,
  unsuspendMember,
  updateAdminSupportTicket,
} from "../controllers/adminOpsController.js";
import { requireAdminAuth } from "../middleware/auth.js";
import { strictAuthLimiter } from "../middleware/rateLimiters.js";

const router = express.Router();

// Public admin auth endpoints
router.post("/login", strictAuthLimiter, adminLogin);
router.post("/logout", adminLogout);

// Protected admin profile & dashboard stats
router.get("/me", requireAdminAuth(), getAdminMe);
router.get("/stats", requireAdminAuth(), getAdminStats);

// Staff RBAC management (super_admin only for mutations)
router.get("/staff", requireAdminAuth(), listStaff);
router.post("/staff", requireAdminAuth(["super_admin"]), createStaff);
router.delete("/staff/:id", requireAdminAuth(["super_admin"]), removeStaff);

// Member approvals & profile edit requests (super_admin and moderator)
router.get("/approvals", requireAdminAuth(["super_admin", "moderator"]), listPendingApprovals);
router.post("/approvals/:id/approve", requireAdminAuth(["super_admin", "moderator"]), approveMember);
router.post("/approvals/:id/reject", requireAdminAuth(["super_admin", "moderator"]), rejectMember);

router.get("/profile-edit-requests", requireAdminAuth(["super_admin", "moderator"]), listProfileEditRequests);
router.patch("/profile-edit-requests/:id", requireAdminAuth(["super_admin", "moderator"]), decideProfileEditRequest);

// Private ID document signed URL (super_admin and moderator)
router.get("/id-documents/:id/url", requireAdminAuth(["super_admin", "moderator"]), getIdDocumentSignedUrl);

// Member management
router.get("/members", requireAdminAuth(), listAdminMembers);
router.patch("/members/:id/suspend", requireAdminAuth(["super_admin", "moderator"]), suspendMember);
router.patch("/members/:id/unsuspend", requireAdminAuth(["super_admin", "moderator"]), unsuspendMember);
router.delete("/members/:id", requireAdminAuth(["super_admin"]), deleteMember);

// Payments & refunds
router.get("/payments", requireAdminAuth(["super_admin", "support"]), listAdminPayments);
router.post("/payments/:id/refund", requireAdminAuth(["super_admin"]), refundAdminPayment);

// Reports & support tickets
router.get("/reports", requireAdminAuth(["super_admin", "moderator"]), listAdminReports);
router.patch("/reports/:id", requireAdminAuth(["super_admin", "moderator"]), handleAdminReport);

router.get("/support-tickets", requireAdminAuth(["super_admin", "support"]), listAdminSupportTickets);
router.patch("/support-tickets/:id", requireAdminAuth(["super_admin", "support"]), updateAdminSupportTicket);

// Audit logs
router.get("/audit-logs", requireAdminAuth(["super_admin"]), listAuditLogs);

export default router;
