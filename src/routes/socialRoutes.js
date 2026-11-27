import express from "express";
import {
  deleteBlock,
  deleteShortlist,
  getBlocks,
  getInterests,
  getShortlist,
  patchInterest,
  postBlock,
  postInterest,
  postShortlist,
} from "../controllers/socialController.js";
import { requireApproved, requireAuth } from "../middleware/auth.js";

const router = express.Router();

router.get("/interests", requireAuth, requireApproved, getInterests);
router.post("/interests", requireAuth, requireApproved, postInterest);
router.patch("/interests/:id", requireAuth, requireApproved, patchInterest);

router.get("/shortlist", requireAuth, requireApproved, getShortlist);
router.post("/shortlist", requireAuth, requireApproved, postShortlist);
router.delete("/shortlist/:targetUserId", requireAuth, requireApproved, deleteShortlist);

router.get("/blocks", requireAuth, requireApproved, getBlocks);
router.post("/blocks", requireAuth, requireApproved, postBlock);
router.delete("/blocks/:blockedId", requireAuth, requireApproved, deleteBlock);

export default router;
