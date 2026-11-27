import express from "express";
import { getHoroscopeMatch } from "../controllers/horoscopeController.js";
import { requireApproved, requireAuth } from "../middleware/auth.js";

const router = express.Router();
router.use(requireAuth, requireApproved);

router.get("/match/:memberId", getHoroscopeMatch);

export default router;
