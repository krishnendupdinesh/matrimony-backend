import express from "express";
import {
  fetchPreferences,
  getMatches,
  getMember,
  getSavedSearches,
  getSearch,
  getSearchById,
  getViewers,
  postSavedSearch,
  putPreferences,
  removeSavedSearch,
} from "../controllers/discoveryController.js";
import { requireApproved, requireAuth } from "../middleware/auth.js";

const router = express.Router();

// Preferences can be edited even while pending approval
router.get("/preferences", requireAuth, fetchPreferences);
router.put("/preferences", requireAuth, putPreferences);

// Member discovery, matching, search, saved searches, and viewers require approved status
router.get("/members/:id", requireAuth, requireApproved, getMember);
router.get("/matches", requireAuth, requireApproved, getMatches);
router.get("/search", requireAuth, requireApproved, getSearch);
router.get("/search/by-id/:profileCode", requireAuth, requireApproved, getSearchById);

router.get("/saved-searches", requireAuth, requireApproved, getSavedSearches);
router.post("/saved-searches", requireAuth, requireApproved, postSavedSearch);
router.delete("/saved-searches/:id", requireAuth, requireApproved, removeSavedSearch);

router.get("/viewers", requireAuth, requireApproved, getViewers);
router.get("/profile-views", requireAuth, requireApproved, getViewers);

export default router;
