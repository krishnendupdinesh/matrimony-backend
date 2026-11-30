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
const ANNOUNCEMENT_BATCH_SIZE = 200;

// Idempotently ensures the banners.placement column exists on startup (safe on TiDB/MySQL).
export async function ensureBannerSchema() {
  try {
    await pool.query(
      "ALTER TABLE banners ADD COLUMN placement ENUM('hero','bottom') NOT NULL DEFAULT 'hero'",
    );
  } catch (err) {
    if (err?.code !== "ER_DUP_FIELDNAME") {
      console.error("Banner schema auto-migration warning:", err?.message || err);
    }
  }
}

// Parses boolean values from either JSON booleans or multipart form strings.
function parseBool(val, fallback) {
  if (val === undefined || val === null || val === "") return fallback;
  if (typeof val === "boolean") return val;
  return String(val).toLowerCase() === "true" || String(val) === "1";
}

// Parses optional date strings into Date objects or null; returns "INVALID" on bad input.
function parseOptionalDate(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "INVALID";
  return d;
}

// Processes an uploaded image with sharp and uploads it to Cloudinary under sammatham/content.
async function uploadContentImage(file) {
  if (!file) return null;
  if (!isCloudinaryConfigured()) {
    const err = new Error("Image storage (Cloudinary) is not configured yet.");
    err.statusCode = 503;
    throw err;
  }
  const processed = await processImageBuffer(file.buffer, 1600);
  if (!processed) {
    const err = new Error("Uploaded file is not a valid image.");
    err.statusCode = 400;
    throw err;
  }
  return uploadMemberPhoto(processed, CONTENT_FOLDER);
}

// ---------- Zod Schemas ----------

const bannerSchema = z.object({
  title: z.string().trim().min(2, "Title is required.").max(150),
  subtitle: z.string().trim().max(300).optional().default(""),
  link: z.string().trim().max(500).optional().default(""),
  imageUrl: z.string().trim().max(500).optional().default(""),
  placement: z.enum(["hero", "bottom"]).optional().default("hero"),
  active: z.union([z.boolean(), z.string()]).optional(),
  sortOrder: z.coerce.number().int().optional().default(0),
  startAt: z.string().trim().nullable().optional(),
  endAt: z.string().trim().nullable().optional(),
});

const faqSchema = z.object({
  question: z.string().trim().min(3, "Question is required.").max(300),
  answer: z.string().trim().min(3, "Answer is required.").max(4000),
  category: z.string().trim().min(1).max(80).optional().default("General"),
  sortOrder: z.coerce.number().int().optional().default(0),
  active: z.boolean().optional().default(true),
});

const faqUpdateSchema = faqSchema.partial();

const storySchema = z.object({
  coupleNames: z.string().trim().min(2, "Couple names are required.").max(150),
  story: z.string().trim().min(10, "Story must be at least 10 characters.").max(5000),
  photoUrl: z.string().trim().max(500).optional().default(""),
  weddingDate: z.string().trim().nullable().optional(),
  status: z.enum(["pending", "published", "hidden"]).optional().default("pending"),
});

const announcementSchema = z.object({
  title: z.string().trim().min(3, "Title is required.").max(150),
  message: z.string().trim().min(5, "Message is required.").max(2000),
  audience: z.enum(["all", "free", "premium"]).default("all"),
});

// ---------- Row Formatters ----------

// Formats a banner database row for API responses.
function formatBanner(r) {
  return {
    id: String(r.id),
    title: r.title,
    subtitle: r.subtitle || "",
    imageUrl: r.image_url || "",
    publicId: r.public_id || null,
    link: r.link || "",
    placement: r.placement === "bottom" ? "bottom" : "hero",
    active: Boolean(r.active),
    sortOrder: Number(r.sort_order || 0),
    startAt: r.start_at,
    endAt: r.end_at,
    createdAt: r.created_at,
  };
}

// Formats an FAQ database row for API responses.
function formatFaq(r) {
  return {
    id: String(r.id),
    question: r.question,
    answer: r.answer,
    category: r.category || "General",
    sortOrder: Number(r.sort_order || 0),
    active: Boolean(r.active),
    createdAt: r.created_at,
  };
}

// Formats a success story database row for API responses.
function formatStory(r) {
  return {
    id: String(r.id),
    coupleNames: r.couple_names,
    story: r.story,
    photoUrl: r.photo_url || "",
    publicId: r.public_id || null,
    weddingDate: r.wedding_date,
    status: r.status,
    createdAt: r.created_at,
  };
}

// Formats an announcement database row for API responses.
function formatAnnouncement(r) {
  return {
    id: String(r.id),
    title: r.title,
    message: r.message,
    audience: r.audience,
    sentAt: r.sent_at,
    recipientCount: Number(r.recipient_count || 0),
    sentByName: r.sent_by_name || null,
    createdAt: r.created_at,
  };
}

// ========== PUBLIC READ ENDPOINTS (NO LOGIN) ==========

// Handles GET /api/content/banners — returns active banners within their start/end schedule.
export async function listPublicBanners(req, res) {
  const placement = req.query.placement === "hero" || req.query.placement === "bottom"
    ? req.query.placement
    : null;
  const params = [];
  let placementClause = "";
  if (placement) {
    placementClause = " AND placement = ?";
    params.push(placement);
  }

  const [rows] = await pool.query(
    `SELECT id, title, subtitle, image_url, public_id, link, placement, active, sort_order, start_at, end_at, created_at
       FROM banners
      WHERE active = 1
        AND (start_at IS NULL OR start_at <= NOW())
        AND (end_at IS NULL OR end_at >= NOW())
        ${placementClause}
      ORDER BY sort_order ASC, id DESC`,
    params,
  );
  return sendSuccess(res, { banners: rows.map(formatBanner) });
}

// Handles GET /api/content/faqs — returns active FAQs ordered by sort_order.
export async function listPublicFaqs(_req, res) {
  const [rows] = await pool.query(
    `SELECT id, question, answer, category, sort_order, active, created_at
       FROM faqs
      WHERE active = 1
      ORDER BY sort_order ASC, id ASC`,
  );
  return sendSuccess(res, { faqs: rows.map(formatFaq) });
}

// Handles GET /api/content/success-stories — returns published success stories.
export async function listPublicSuccessStories(_req, res) {
  const [rows] = await pool.query(
    `SELECT id, couple_names, story, photo_url, public_id, wedding_date, status, created_at
       FROM success_stories
      WHERE status = 'published'
      ORDER BY wedding_date DESC, id DESC`,
  );
  return sendSuccess(res, { stories: rows.map(formatStory) });
}

// ========== ADMIN BANNERS ==========

// Handles GET /api/admin/content/banners — lists all banners for admins.
export async function listAdminBanners(_req, res) {
  const [rows] = await pool.query(
    "SELECT * FROM banners ORDER BY sort_order ASC, id DESC",
  );
  return sendSuccess(res, { banners: rows.map(formatBanner) });
}

// Handles POST /api/admin/content/banners — creates a banner with optional Cloudinary image upload.
export async function createBanner(req, res) {
  const parsed = bannerSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const startAt = parseOptionalDate(parsed.data.startAt);
  const endAt = parseOptionalDate(parsed.data.endAt);
  if (startAt === "INVALID" || endAt === "INVALID") {
    return sendError(res, "Invalid start or end date.", 400);
  }

  let imageUrl = parsed.data.imageUrl || "";
  let publicId = null;
  if (req.file) {
    const uploaded = await uploadContentImage(req.file);
    imageUrl = uploaded.url;
    publicId = uploaded.publicId;
  }

  const active = parseBool(parsed.data.active, true);

  await pool.query(
    `INSERT INTO banners (title, subtitle, image_url, public_id, link, placement, active, sort_order, start_at, end_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      parsed.data.title,
      parsed.data.subtitle,
      imageUrl,
      publicId,
      parsed.data.link,
      parsed.data.placement,
      active ? 1 : 0,
      parsed.data.sortOrder,
      startAt,
      endAt,
    ],
  );

  const [[created]] = await pool.query("SELECT * FROM banners ORDER BY id DESC LIMIT 1");

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.banner.create",
    targetType: "banner",
    targetId: created.id,
    details: `Created banner '${created.title}'`,
  });

  return sendSuccess(res, { banner: formatBanner(created) }, 201);
}

// Handles PATCH /api/admin/content/banners/:id — updates, reorders, or toggles a banner.
export async function updateBanner(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid banner ID.", 400);

  const [[existing]] = await pool.query("SELECT * FROM banners WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "Banner not found.", 404);

  const parsed = bannerSchema.partial().safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const startAt =
    parsed.data.startAt !== undefined ? parseOptionalDate(parsed.data.startAt) : existing.start_at;
  const endAt =
    parsed.data.endAt !== undefined ? parseOptionalDate(parsed.data.endAt) : existing.end_at;
  if (startAt === "INVALID" || endAt === "INVALID") {
    return sendError(res, "Invalid start or end date.", 400);
  }

  let imageUrl = parsed.data.imageUrl !== undefined ? parsed.data.imageUrl : existing.image_url;
  let publicId = existing.public_id;
  if (req.file) {
    const uploaded = await uploadContentImage(req.file);
    if (existing.public_id) {
      await deleteCloudinaryImage(existing.public_id).catch(() => {});
    }
    imageUrl = uploaded.url;
    publicId = uploaded.publicId;
  }

  const nextActive =
    parsed.data.active !== undefined
      ? parseBool(parsed.data.active, Boolean(existing.active))
      : Boolean(existing.active);

  await pool.query(
    `UPDATE banners
        SET title = ?, subtitle = ?, image_url = ?, public_id = ?, link = ?, placement = ?,
            active = ?, sort_order = ?, start_at = ?, end_at = ?
      WHERE id = ?`,
    [
      parsed.data.title ?? existing.title,
      parsed.data.subtitle ?? existing.subtitle,
      imageUrl,
      publicId,
      parsed.data.link ?? existing.link,
      parsed.data.placement ?? existing.placement ?? "hero",
      nextActive ? 1 : 0,
      parsed.data.sortOrder ?? existing.sort_order,
      startAt,
      endAt,
      id,
    ],
  );

  const [[updated]] = await pool.query("SELECT * FROM banners WHERE id = ? LIMIT 1", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.banner.update",
    targetType: "banner",
    targetId: id,
    details: `Updated banner '${updated.title}' (active=${nextActive})`,
  });

  return sendSuccess(res, { banner: formatBanner(updated) });
}

// Handles DELETE /api/admin/content/banners/:id — deletes a banner and removes its Cloudinary image.
export async function deleteBanner(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid banner ID.", 400);

  const [[existing]] = await pool.query("SELECT id, title, public_id FROM banners WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "Banner not found.", 404);

  if (existing.public_id) {
    await deleteCloudinaryImage(existing.public_id).catch(() => {});
  }
  await pool.query("DELETE FROM banners WHERE id = ?", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.banner.delete",
    targetType: "banner",
    targetId: id,
    details: `Deleted banner '${existing.title}'`,
  });

  return sendSuccess(res, { message: "Banner deleted." });
}

// ========== ADMIN FAQS ==========

// Handles GET /api/admin/content/faqs — lists all FAQs for admins.
export async function listAdminFaqs(_req, res) {
  const [rows] = await pool.query("SELECT * FROM faqs ORDER BY sort_order ASC, id ASC");
  return sendSuccess(res, { faqs: rows.map(formatFaq) });
}

// Handles POST /api/admin/content/faqs — creates a new FAQ item.
export async function createFaq(req, res) {
  const parsed = faqSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  await pool.query(
    "INSERT INTO faqs (question, answer, category, sort_order, active) VALUES (?, ?, ?, ?, ?)",
    [
      parsed.data.question,
      parsed.data.answer,
      parsed.data.category,
      parsed.data.sortOrder,
      parsed.data.active ? 1 : 0,
    ],
  );

  const [[created]] = await pool.query("SELECT * FROM faqs ORDER BY id DESC LIMIT 1");

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.faq.create",
    targetType: "faq",
    targetId: created.id,
    details: `Created FAQ '${created.question.slice(0, 60)}'`,
  });

  return sendSuccess(res, { faq: formatFaq(created) }, 201);
}

// Handles PATCH /api/admin/content/faqs/:id — updates, reorders, or toggles an FAQ.
export async function updateFaq(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid FAQ ID.", 400);

  const [[existing]] = await pool.query("SELECT * FROM faqs WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "FAQ not found.", 404);

  const parsed = faqUpdateSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const nextActive = parsed.data.active !== undefined ? parsed.data.active : Boolean(existing.active);

  await pool.query(
    `UPDATE faqs
        SET question = ?, answer = ?, category = ?, sort_order = ?, active = ?
      WHERE id = ?`,
    [
      parsed.data.question ?? existing.question,
      parsed.data.answer ?? existing.answer,
      parsed.data.category ?? existing.category,
      parsed.data.sortOrder ?? existing.sort_order,
      nextActive ? 1 : 0,
      id,
    ],
  );

  const [[updated]] = await pool.query("SELECT * FROM faqs WHERE id = ? LIMIT 1", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.faq.update",
    targetType: "faq",
    targetId: id,
    details: `Updated FAQ '${updated.question.slice(0, 60)}'`,
  });

  return sendSuccess(res, { faq: formatFaq(updated) });
}

// Handles DELETE /api/admin/content/faqs/:id — permanently deletes an FAQ.
export async function deleteFaq(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid FAQ ID.", 400);

  const [[existing]] = await pool.query("SELECT id, question FROM faqs WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "FAQ not found.", 404);

  await pool.query("DELETE FROM faqs WHERE id = ?", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.faq.delete",
    targetType: "faq",
    targetId: id,
    details: `Deleted FAQ '${existing.question.slice(0, 60)}'`,
  });

  return sendSuccess(res, { message: "FAQ deleted." });
}

// ========== ADMIN SUCCESS STORIES ==========

// Handles GET /api/admin/content/success-stories — lists all success stories for admins.
export async function listAdminSuccessStories(_req, res) {
  const [rows] = await pool.query("SELECT * FROM success_stories ORDER BY created_at DESC, id DESC");
  return sendSuccess(res, { stories: rows.map(formatStory) });
}

// Handles POST /api/admin/content/success-stories — creates a success story with optional Cloudinary photo.
export async function createSuccessStory(req, res) {
  const parsed = storySchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  let photoUrl = parsed.data.photoUrl || "";
  let publicId = null;
  if (req.file) {
    const uploaded = await uploadContentImage(req.file);
    photoUrl = uploaded.url;
    publicId = uploaded.publicId;
  }

  const weddingDate = parsed.data.weddingDate || null;

  await pool.query(
    `INSERT INTO success_stories (couple_names, story, photo_url, public_id, wedding_date, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      parsed.data.coupleNames,
      parsed.data.story,
      photoUrl,
      publicId,
      weddingDate,
      parsed.data.status,
    ],
  );

  const [[created]] = await pool.query("SELECT * FROM success_stories ORDER BY id DESC LIMIT 1");

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.story.create",
    targetType: "success_story",
    targetId: created.id,
    details: `Created success story '${created.couple_names}' (${created.status})`,
  });

  return sendSuccess(res, { story: formatStory(created) }, 201);
}

// Handles PATCH /api/admin/content/success-stories/:id — edits or changes status of a success story.
export async function updateSuccessStory(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid story ID.", 400);

  const [[existing]] = await pool.query("SELECT * FROM success_stories WHERE id = ? LIMIT 1", [id]);
  if (!existing) return sendError(res, "Success story not found.", 404);

  const parsed = storySchema.partial().safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  let photoUrl = parsed.data.photoUrl !== undefined ? parsed.data.photoUrl : existing.photo_url;
  let publicId = existing.public_id;
  if (req.file) {
    const uploaded = await uploadContentImage(req.file);
    if (existing.public_id) {
      await deleteCloudinaryImage(existing.public_id).catch(() => {});
    }
    photoUrl = uploaded.url;
    publicId = uploaded.publicId;
  }

  await pool.query(
    `UPDATE success_stories
        SET couple_names = ?, story = ?, photo_url = ?, public_id = ?, wedding_date = ?, status = ?
      WHERE id = ?`,
    [
      parsed.data.coupleNames ?? existing.couple_names,
      parsed.data.story ?? existing.story,
      photoUrl,
      publicId,
      parsed.data.weddingDate !== undefined ? parsed.data.weddingDate || null : existing.wedding_date,
      parsed.data.status ?? existing.status,
      id,
    ],
  );

  const [[updated]] = await pool.query("SELECT * FROM success_stories WHERE id = ? LIMIT 1", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.story.update",
    targetType: "success_story",
    targetId: id,
    details: `Updated success story '${updated.couple_names}' (${updated.status})`,
  });

  return sendSuccess(res, { story: formatStory(updated) });
}

// Handles DELETE /api/admin/content/success-stories/:id — deletes a success story and its Cloudinary photo.
export async function deleteSuccessStory(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid story ID.", 400);

  const [[existing]] = await pool.query(
    "SELECT id, couple_names, public_id FROM success_stories WHERE id = ? LIMIT 1",
    [id],
  );
  if (!existing) return sendError(res, "Success story not found.", 404);

  if (existing.public_id) {
    await deleteCloudinaryImage(existing.public_id).catch(() => {});
  }
  await pool.query("DELETE FROM success_stories WHERE id = ?", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.story.delete",
    targetType: "success_story",
    targetId: id,
    details: `Deleted success story '${existing.couple_names}'`,
  });

  return sendSuccess(res, { message: "Success story deleted." });
}

// ========== ADMIN ANNOUNCEMENTS ==========

// Handles GET /api/admin/content/announcements — lists sent announcements.
export async function listAdminAnnouncements(_req, res) {
  const [rows] = await pool.query(
    `SELECT a.*, u.name AS sent_by_name
       FROM announcements a
       LEFT JOIN users u ON u.id = a.sent_by
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 100`,
  );
  return sendSuccess(res, { announcements: rows.map(formatAnnouncement) });
}

// Handles POST /api/admin/content/announcements — sends an announcement and notifies target audience in batches.
export async function createAndSendAnnouncement(req, res) {
  const parsed = announcementSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const { title, message, audience } = parsed.data;

  // Query target member IDs according to audience filter.
  let audienceSql = "SELECT u.id FROM users u WHERE u.role = 'user' AND u.status = 'approved'";
  if (audience === "premium") {
    audienceSql +=
      " AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW())";
  } else if (audience === "free") {
    audienceSql +=
      " AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id AND s.status = 'active' AND s.expires_at > NOW())";
  }

  const [recipients] = await pool.query(audienceSql);
  const bodySnippet = message.slice(0, 300);

  // Insert notifications in batches to keep memory and query sizes bounded.
  for (let i = 0; i < recipients.length; i += ANNOUNCEMENT_BATCH_SIZE) {
    const batch = recipients.slice(i, i + ANNOUNCEMENT_BATCH_SIZE);
    const values = batch.map((r) => [r.id, "announcement", title, bodySnippet, "/notifications"]);
    await pool.query(
      "INSERT INTO notifications (user_id, kind, title, body, link) VALUES ?",
      [values],
    );
  }

  await pool.query(
    `INSERT INTO announcements (title, message, audience, sent_at, sent_by, recipient_count)
     VALUES (?, ?, ?, NOW(), ?, ?)`,
    [title, message, audience, req.admin.id, recipients.length],
  );

  const [[created]] = await pool.query(
    `SELECT a.*, u.name AS sent_by_name
       FROM announcements a
       LEFT JOIN users u ON u.id = a.sent_by
      ORDER BY a.id DESC
      LIMIT 1`,
  );

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.announcement.send",
    targetType: "announcement",
    targetId: created.id,
    details: `Sent announcement '${title}' to ${audience} (${recipients.length} members)`,
  });

  return sendSuccess(res, { announcement: formatAnnouncement(created) }, 201);
}

// Handles DELETE /api/admin/content/announcements/:id — deletes an announcement record.
export async function deleteAnnouncement(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid announcement ID.", 400);

  const [[existing]] = await pool.query(
    "SELECT id, title FROM announcements WHERE id = ? LIMIT 1",
    [id],
  );
  if (!existing) return sendError(res, "Announcement not found.", 404);

  await pool.query("DELETE FROM announcements WHERE id = ?", [id]);

  await logAdminAction({
    adminId: req.admin.id,
    action: "content.announcement.delete",
    targetType: "announcement",
    targetId: id,
    details: `Deleted announcement '${existing.title}'`,
  });

  return sendSuccess(res, { message: "Announcement deleted." });
}
