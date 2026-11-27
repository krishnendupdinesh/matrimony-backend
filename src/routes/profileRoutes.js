import express from "express";
import {
  getProfile,
  makePrimaryPhoto,
  postIdDocument,
  putProfile,
  removePhoto,
  uploadPhotos,
} from "../controllers/profileController.js";
import { requireAuth } from "../middleware/auth.js";
import { photoUpload } from "../middleware/upload.js";

const router = express.Router();
router.use(requireAuth);

router.get("/", getProfile);
router.put("/", putProfile);

router.post("/photos", photoUpload.array("photos", 5), uploadPhotos);
router.delete("/photos/:id", removePhoto);
router.patch("/photos/:id/primary", makePrimaryPhoto);

router.post("/id-document", photoUpload.single("document"), postIdDocument);

export default router;
