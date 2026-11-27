import sharp from "sharp";

const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

// Checks if an uploaded file's MIME type is JPG, PNG, or WebP.
export function isAllowedImageMime(mimetype) {
  return ALLOWED_MIME_TYPES.has(mimetype);
}

// Validates, auto-rotates, resizes, and compresses an image buffer to JPEG (strips EXIF/GPS).
export async function processImageBuffer(buffer, maxDimension = 1200) {
  try {
    return await sharp(buffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({
        width: maxDimension,
        height: maxDimension,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch {
    return null;
  }
}
