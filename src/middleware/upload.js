import multer from "multer";
import { isAllowedImageMime } from "../utils/image.js";

const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

// Rejects non-image uploads before the controller runs.
function imageFileFilter(_req, file, cb) {
  if (!isAllowedImageMime(file.mimetype)) {
    const err = new Error("Only JPG, PNG, and WebP images are allowed.");
    err.statusCode = 400;
    return cb(err, false);
  }
  cb(null, true);
}

// Multer middleware for member photos (memory storage, up to 5 MB per file, max 5 files).
export const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 5,
  },
  fileFilter: imageFileFilter,
});
