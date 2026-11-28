import { z } from "zod";
import {
  deleteCloudinaryImage,
  isCloudinaryConfigured,
  uploadMemberPhoto,
} from "../config/cloudinary.js";
import { pool } from "../config/db.js";
import { logAdminAction } from "../services/auditService.js";
import { processImageBuffer } from "../utils/image.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const CONTENT_FOLDER = "sammatham/content";

const createReviewSchema = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(100),
  place: z.string().trim().max(120).optional().default(""),
  rating: z.coerce.number().int().min(1).max(5).default(5),
  comment: z.string().trim().min(10, "Review must be at least 10 characters.").max(2000),
});

const updateReviewSchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  name: z.string().trim().min(2).max(100).optional(),
  place: z.string().trim().max(120).optional(),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  comment: z.string().trim().min(10).max(2000).optional(),
  photoFit: z.enum(["cover", "contain"]).optional(),
  photoPosition: z.string().trim().max(30).optional(),
  photoZoom: z.coerce.number().min(0.5).max(2.5).optional(),
  photoHeight: z.coerce.number().int().min(140).max(450).optional(),
});

// Formats a review database row into the API response shape.
function formatReview(r) {
  return {
    id: String(r.id),
    userId: r.user_id ? String(r.user_id) : null,
    name: r.name,
    place: r.place || "",
    rating: Number(r.rating || 5),
    comment: r.comment,
    photoUrl: r.photo_url || "",
    publicId: r.public_id || null,
    photoFit: r.photo_fit || "cover",
    photoPosition: r.photo_position || "50% 30%",
    photoZoom: Number(r.photo_zoom || 1),
    photoHeight: Number(r.photo_height || 240),
    status: r.status,
    promotedStoryId: r.promoted_story_id ? String(r.promoted_story_id) : null,
    createdAt: r.created_at,
  };
}

// Processes and uploads an optional review photo to Cloudinary.
async function uploadReviewPhoto(file) {
  if (!file) return null;
  if (!isCloudinaryConfigured()) {
    const err = new Error("Image storage (Cloudinary) is not configured yet.");
    err.statusCode = 503;
    throw err;
  }
  const processed = await processImageBuffer(file.buffer, 1200);
  if (!processed) {
    const err = new Error("Uploaded file is not a valid image.");
    err.statusCode = 400;
    throw err;
  }
  return uploadMemberPhoto(processed, CONTENT_FOLDER);
}

// Handles GET /api/content/reviews — returns approved public reviews and summary rating stats.
export async function listPublicReviews(_req, res) {
  const [rows] = await pool.query(
    `SELECT * FROM reviews
      WHERE status = 'approved'
      ORDER BY created_at DESC, id DESC
      LIMIT 50`,
  );

  const count = rows.length;
  const averageRating =
    count > 0
      ? Number((rows.reduce((sum, r) => sum + Number(r.rating || 5), 0) / count).toFixed(1))
      : 0;

  return sendSuccess(res, {
    reviews: rows.map(formatReview),
    summary: { count, averageRating },
  });
}

// Handles POST /api/content/reviews — submits a new review for admin moderation.
export async function submitPublicReview(req, res) {
  const parsed = createReviewSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  let photoUrl = "";
  let publicId = null;
  if (req.file) {
    const uploaded = await uploadReviewPhoto(req.file);
    photoUrl = uploaded.url;
    publicId = uploaded.publicId;
  }

  await pool.query(
    `INSERT INTO reviews (user_id, name, place, rating, comment, photo_url, public_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
    [
      req.user?.id || null,
      parsed.data.name,
      parsed.data.place,
      parsed.data.rating,
      parsed.data.comment,
      photoUrl,
      publicId,
    ],
  );

  const [[created]] = await pool.query("SELECT * FROM reviews ORDER BY id DESC LIMIT 1");
  return sendSuccess(
    res,
    {
      review: formatReview(created),
      message: "Thank you! Your review has been submitted for approval.",
    },
    201,
  );
}

// Handles GET /api/admin/reviews — lists all reviews with optional status filter.
export async function listAdminReviews(req, res) {
  const where = ["1=1"];
  const params = [];

  if (req.query.status && ["pending", "approved", "rejected"].includes(String(req.query.status))) {
    where.push("status = ?");
    params.push(String(req.query.status));
  }

  const [rows] = await pool.query(
    `SELECT * FROM reviews WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT 100`,
    params,
  );

  return sendSuccess(res, { reviews: rows.map(formatReview) });
}

// Handles PATCH /api/admin/reviews/:id — approves, rejects, or edits a review.
export async function updateAdminReview(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid review ID.", 400);

  const [[existing]] = await pool.query("SELECT * FROM reviews WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "Review not found.", 404);

  const parsed = updateReviewSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const nextStatus = parsed.data.status ?? existing.status;
  let photoUrl = existing.photo_url || "";
  let publicId = existing.public_id || null;

  if (req.file) {
    const uploaded = await uploadReviewPhoto(req.file);
    if (existing.public_id && !existing.promoted_story_id) {
      await deleteCloudinaryImage(existing.public_id).catch(() => {});
    }
    photoUrl = uploaded.url;
    publicId = uploaded.publicId;
  }

  await pool.query(
    `UPDATE reviews
        SET name = ?, place = ?, rating = ?, comment = ?, status = ?,
            photo_url = ?, public_id = ?, photo_fit = ?, photo_position = ?, photo_zoom = ?, photo_height = ?
      WHERE id = ?`,
    [
      parsed.data.name ?? existing.name,
      parsed.data.place ?? existing.place,
      parsed.data.rating ?? existing.rating,
      parsed.data.comment ?? existing.comment,
      nextStatus,
      photoUrl,
      publicId,
      parsed.data.photoFit ?? existing.photo_fit ?? "cover",
      parsed.data.photoPosition ?? existing.photo_position ?? "50% 30%",
      parsed.data.photoZoom ?? existing.photo_zoom ?? 1,
      parsed.data.photoHeight ?? existing.photo_height ?? 240,
      id,
    ],
  );

  const [[updated]] = await pool.query("SELECT * FROM reviews WHERE id = ? LIMIT 1", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "review.update",
    targetType: "review",
    targetId: id,
    details: `Updated review by ${updated.name} (status=${nextStatus})`,
  });

  return sendSuccess(res, { review: formatReview(updated) });
}

// Handles POST /api/admin/reviews/:id/add-to-stories — publishes a review into success_stories for the Stories loop.
export async function promoteReviewToStory(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid review ID.", 400);

  const [[review]] = await pool.query("SELECT * FROM reviews WHERE id = ? LIMIT 1", [id]);
  if (!review) return sendError(res, "Review not found.", 404);

  if (review.promoted_story_id) {
    return sendError(res, "This review has already been added to the Stories section.", 409);
  }

  const coupleLabel = review.place ? `${review.name} (${review.place})` : review.name;

  await pool.query(
    `INSERT INTO success_stories (couple_names, story, photo_url, public_id, status)
     VALUES (?, ?, ?, ?, 'published')`,
    [coupleLabel, review.comment, review.photo_url || "", review.public_id || null],
  );

  const [[story]] = await pool.query("SELECT * FROM success_stories ORDER BY id DESC LIMIT 1");

  await pool.query(
    "UPDATE reviews SET status = 'approved', promoted_story_id = ? WHERE id = ?",
    [story.id, review.id],
  );

  await logAdminAction({
    adminId: req.admin.id,
    action: "review.promote_story",
    targetType: "review",
    targetId: review.id,
    details: `Promoted review by ${review.name} to published success story #${story.id}`,
  });

  return sendSuccess(
    res,
    {
      reviewId: String(review.id),
      storyId: String(story.id),
      message: "Review added to the Stories section.",
    },
    201,
  );
}

// Handles DELETE /api/admin/reviews/:id — deletes a review and cleans up its Cloudinary photo if unused.
export async function deleteAdminReview(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid review ID.", 400);

  const [[existing]] = await pool.query(
    "SELECT id, name, public_id, promoted_story_id FROM reviews WHERE id = ? LIMIT 1",
    [id],
  );
  if (!existing) return sendError(res, "Review not found.", 404);

  if (existing.public_id && !existing.promoted_story_id) {
    await deleteCloudinaryImage(existing.public_id).catch(() => {});
  }
  await pool.query("DELETE FROM reviews WHERE id = ?", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "review.delete",
    targetType: "review",
    targetId: id,
    details: `Deleted review by ${existing.name}`,
  });

  return sendSuccess(res, { message: "Review deleted." });
}
