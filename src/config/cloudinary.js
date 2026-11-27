import { v2 as cloudinary } from "cloudinary";
import { env } from "./env.js";

// Configure Cloudinary either from CLOUDINARY_URL or individual credential env vars.
if (env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET) {
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
} else {
  cloudinary.config({ secure: true });
}

// Returns true when Cloudinary credentials are configured in the environment.
export function isCloudinaryConfigured() {
  if (env.CLOUDINARY_URL && env.CLOUDINARY_URL.trim()) return true;
  return Boolean(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET);
}

// Uploads a public member photo buffer to Cloudinary and returns { url, publicId }.
export function uploadMemberPhoto(buffer, folder = "sammatham/photos") {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: "image", type: "upload" },
      (err, result) => {
        if (err) return reject(err);
        resolve({ url: result.secure_url, publicId: result.public_id });
      },
    );
    stream.end(buffer);
  });
}

// Uploads a private ID document as an authenticated Cloudinary asset and returns its publicId.
export function uploadPrivateDocument(buffer, folder = "sammatham/id-documents") {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: "image", type: "authenticated" },
      (err, result) => {
        if (err) return reject(err);
        resolve({ publicId: result.public_id });
      },
    );
    stream.end(buffer);
  });
}

// Generates a short-lived signed URL for an authenticated Cloudinary asset (for admin viewing).
export function getSignedPrivateUrl(publicId, minutes = 10) {
  return cloudinary.url(publicId, {
    type: "authenticated",
    sign_url: true,
    secure: true,
    expires_at: Math.floor(Date.now() / 1000) + minutes * 60,
  });
}

// Deletes an image from Cloudinary by publicId and delivery type ("upload" or "authenticated").
export async function deleteCloudinaryImage(publicId, type = "upload") {
  if (!publicId || !isCloudinaryConfigured()) return;
  await cloudinary.uploader.destroy(publicId, { type, resource_type: "image" });
}
