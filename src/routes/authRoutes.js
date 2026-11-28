import express from "express";
import {
  forgotPassword,
  getMe,
  login,
  logout,
  otpLogin,
  register,
  resetPassword,
} from "../controllers/authController.js";
import { postChangePassword } from "../controllers/settingsController.js";
import { requireAuth } from "../middleware/auth.js";
import { strictAuthLimiter } from "../middleware/rateLimiters.js";
import { photoUpload } from "../middleware/upload.js";

const router = express.Router();

router.post("/register", strictAuthLimiter, photoUpload.array("photos", 5), register);
router.post("/login", strictAuthLimiter, login);
router.post("/otp-login", strictAuthLimiter, otpLogin);
router.post("/logout", logout);
router.get("/me", requireAuth, getMe);
router.post("/forgot-password", strictAuthLimiter, forgotPassword);
router.post("/reset-password", strictAuthLimiter, resetPassword);
router.post("/change-password", requireAuth, strictAuthLimiter, postChangePassword);

export default router;
