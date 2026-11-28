import express from "express";
import {
  listPublicBanners,
  listPublicFaqs,
  listPublicSuccessStories,
} from "../controllers/contentController.js";
import { listPublicReviews, submitPublicReview } from "../controllers/reviewController.js";
import { photoUpload } from "../middleware/upload.js";

const router = express.Router();

// Public read-only content endpoints (no authentication required)
router.get("/banners", listPublicBanners);
router.get("/faqs", listPublicFaqs);
router.get("/success-stories", listPublicSuccessStories);
router.get("/reviews", listPublicReviews);
router.post("/reviews", photoUpload.single("photo"), submitPublicReview);

export default router;
