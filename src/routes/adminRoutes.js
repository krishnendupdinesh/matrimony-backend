import express from "express";
import {
  getMemberCallHistory,
  listCallQueue,
  logMemberCall,
  revealMemberPhone,
  updateMemberDoNotCall,
} from "../controllers/adminCallController.js";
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
  suspendStaff,
  unsuspendStaff,
  updateStaffPermissions,
} from "../controllers/adminController.js";
import {
  createAdminCoupon,
  listAdminCoupons,
  updateAdminCoupon,
} from "../controllers/adminCouponController.js";
import {
  decideProfileEditRequest,
  getAdminMemberDetail,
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
import {
  createAndSendAnnouncement,
  createBanner,
  createFaq,
  createSuccessStory,
  deleteAnnouncement,
  deleteBanner,
  deleteFaq,
  deleteSuccessStory,
  listAdminAnnouncements,
  listAdminBanners,
  listAdminFaqs,
  listAdminSuccessStories,
  updateBanner,
  updateFaq,
  updateSuccessStory,
} from "../controllers/contentController.js";
import {
  createAdminPlan,
  deleteAdminPlan,
  listAdminPlans,
  updateAdminPlan,
} from "../controllers/adminPlanController.js";
import {
  deleteAdminReview,
  listAdminReviews,
  promoteReviewToStory,
  updateAdminReview,
} from "../controllers/reviewController.js";
import {
  deleteAdminMemberPhoto,
  patchAdminMemberContact,
  patchAdminMemberPhotoPrimary,
  postAdminMemberHoroscope,
  postAdminMemberIdDocument,
  postAdminMemberPhotos,
  putAdminMemberProfile,
} from "../controllers/adminProfileController.js";
import {
  requireAdminAuth,
  requireAnyPermission,
  requirePermission,
  requireSuperAdmin,
} from "../middleware/auth.js";
import { strictAuthLimiter } from "../middleware/rateLimiters.js";
import { photoUpload } from "../middleware/upload.js";

const router = express.Router();

// Public admin auth endpoints
router.post("/login", strictAuthLimiter, adminLogin);
router.post("/logout", adminLogout);

// All routes below require an authenticated admin session
router.use(requireAdminAuth());

// Admin self profile & dashboard stats
router.get("/me", getAdminMe);
router.get("/stats", requirePermission("analytics.view"), getAdminStats);

// Staff & permission management (strictly super_admin only)
router.get("/staff", requireSuperAdmin, listStaff);
router.post("/staff", requireSuperAdmin, createStaff);
router.patch("/staff/:id/permissions", requireSuperAdmin, updateStaffPermissions);
router.patch("/staff/:id/suspend", requireSuperAdmin, suspendStaff);
router.patch("/staff/:id/unsuspend", requireSuperAdmin, unsuspendStaff);
router.delete("/staff/:id", requireSuperAdmin, removeStaff);

// Member approvals & profile edit requests
router.get("/approvals", requirePermission("verification.review"), listPendingApprovals);
router.post("/approvals/:id/approve", requirePermission("verification.review"), approveMember);
router.post("/approvals/:id/reject", requirePermission("verification.review"), rejectMember);

router.get("/profile-edit-requests", requirePermission("profiles.edit"), listProfileEditRequests);
router.patch("/profile-edit-requests/:id", requirePermission("profiles.edit"), decideProfileEditRequest);

// Private ID document signed URL
router.get("/id-documents/:id/url", requirePermission("idDocuments.view"), getIdDocumentSignedUrl);

// Member management (permanent delete is strictly super_admin only)
router.get("/members", requirePermission("profiles.view"), listAdminMembers);
router.get(
  "/members/:id",
  requireAnyPermission("profiles.view", "verification.review"),
  getAdminMemberDetail,
);
router.patch("/members/:id/suspend", requirePermission("profiles.suspend"), suspendMember);
router.patch("/members/:id/unsuspend", requirePermission("profiles.suspend"), unsuspendMember);
router.delete("/members/:id", requireSuperAdmin, deleteMember);

// Admin-assisted profile editing & media uploads (permission: profiles.edit)
router.put("/members/:id/profile", requirePermission("profiles.edit"), putAdminMemberProfile);
router.patch("/members/:id/contact", requireSuperAdmin, patchAdminMemberContact);
router.post(
  "/members/:id/photos",
  requirePermission("profiles.edit"),
  photoUpload.array("photos", 5),
  postAdminMemberPhotos,
);
router.delete("/members/:id/photos/:photoId", requirePermission("profiles.edit"), deleteAdminMemberPhoto);
router.patch(
  "/members/:id/photos/:photoId/primary",
  requirePermission("profiles.edit"),
  patchAdminMemberPhotoPrimary,
);
router.post(
  "/members/:id/horoscope",
  requirePermission("profiles.edit"),
  photoUpload.single("horoscope"),
  postAdminMemberHoroscope,
);
router.post(
  "/members/:id/id-document",
  requirePermission("profiles.edit"),
  photoUpload.single("document"),
  postAdminMemberIdDocument,
);

// Phone reveal & calling queue / logs
router.post(
  "/members/:id/reveal-phone",
  requireAnyPermission("calls.manage", "profiles.view"),
  revealMemberPhone,
);
router.get("/calls/queue", requirePermission("calls.manage"), listCallQueue);
router.post("/members/:id/calls", requirePermission("calls.manage"), logMemberCall);
router.get("/members/:id/calls", requirePermission("calls.manage"), getMemberCallHistory);
router.patch("/members/:id/do-not-call", requirePermission("calls.manage"), updateMemberDoNotCall);

// Coupons
router.get("/coupons", requirePermission("coupons.manage"), listAdminCoupons);
router.post("/coupons", requirePermission("coupons.manage"), createAdminCoupon);
router.patch("/coupons/:id", requirePermission("coupons.manage"), updateAdminCoupon);

// Subscription plans (prices, duration, features)
router.get("/plans", requirePermission("plans.manage"), listAdminPlans);
router.post("/plans", requirePermission("plans.manage"), createAdminPlan);
router.patch("/plans/:id", requirePermission("plans.manage"), updateAdminPlan);
router.delete("/plans/:id", requirePermission("plans.manage"), deleteAdminPlan);

// Payments & refunds
router.get("/payments", requirePermission("payments.view"), listAdminPayments);
router.post("/payments/:id/refund", requirePermission("payments.refund"), refundAdminPayment);

// Reports & support tickets
router.get("/reports", requirePermission("support.manage"), listAdminReports);
router.patch("/reports/:id", requirePermission("support.manage"), handleAdminReport);

router.get("/support-tickets", requirePermission("support.manage"), listAdminSupportTickets);
router.patch("/support-tickets/:id", requirePermission("support.manage"), updateAdminSupportTicket);

// Content management (banners, FAQs, success stories, announcements)
router.get("/content/banners", requirePermission("content.manage"), listAdminBanners);
router.post(
  "/content/banners",
  requirePermission("content.manage"),
  photoUpload.single("image"),
  createBanner,
);
router.patch(
  "/content/banners/:id",
  requirePermission("content.manage"),
  photoUpload.single("image"),
  updateBanner,
);
router.delete("/content/banners/:id", requirePermission("content.manage"), deleteBanner);

router.get("/content/faqs", requirePermission("content.manage"), listAdminFaqs);
router.post("/content/faqs", requirePermission("content.manage"), createFaq);
router.patch("/content/faqs/:id", requirePermission("content.manage"), updateFaq);
router.delete("/content/faqs/:id", requirePermission("content.manage"), deleteFaq);

router.get("/content/success-stories", requirePermission("content.manage"), listAdminSuccessStories);
router.post(
  "/content/success-stories",
  requirePermission("content.manage"),
  photoUpload.single("photo"),
  createSuccessStory,
);
router.patch(
  "/content/success-stories/:id",
  requirePermission("content.manage"),
  photoUpload.single("photo"),
  updateSuccessStory,
);
router.delete("/content/success-stories/:id", requirePermission("content.manage"), deleteSuccessStory);

router.get("/content/announcements", requirePermission("content.manage"), listAdminAnnouncements);
router.post(
  "/content/announcements",
  requirePermission("content.manage"),
  createAndSendAnnouncement,
);
router.delete("/content/announcements/:id", requirePermission("content.manage"), deleteAnnouncement);

// Review management & promoting reviews to Stories
router.get("/reviews", requirePermission("content.manage"), listAdminReviews);
router.patch(
  "/reviews/:id",
  requirePermission("content.manage"),
  photoUpload.single("photo"),
  updateAdminReview,
);
router.post("/reviews/:id/add-to-stories", requirePermission("content.manage"), promoteReviewToStory);
router.delete("/reviews/:id", requirePermission("content.manage"), deleteAdminReview);

// Audit logs (strictly super_admin only)
router.get("/audit-logs", requireSuperAdmin, listAuditLogs);

export default router;
