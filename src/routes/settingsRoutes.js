import express from "express";
import {
  fetchSettings,
  getSupportTickets,
  postDeactivateAccount,
  postReport,
  postSupportTicket,
  putSettings,
} from "../controllers/settingsController.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();

router.get("/settings", requireAuth, fetchSettings);
router.put("/settings", requireAuth, putSettings);

router.post("/account/deactivate", requireAuth, postDeactivateAccount);

router.post("/reports", requireAuth, postReport);
router.get("/support", requireAuth, getSupportTickets);
router.post("/support", requireAuth, postSupportTicket);

export default router;
