import express from "express";
import {
  getNotifications,
  patchAllNotificationsRead,
  patchNotificationRead,
} from "../controllers/notificationController.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();
router.use(requireAuth);

router.get("/", getNotifications);
router.patch("/read-all", patchAllNotificationsRead);
router.patch("/:id/read", patchNotificationRead);

export default router;
