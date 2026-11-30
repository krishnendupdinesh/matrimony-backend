import { z } from "zod";
import {
  addMemberPhotos,
  deleteMemberPhoto,
  getOwnProfile,
  setPrimaryPhoto,
  uploadIdDocument,
  updateOwnProfile,
} from "../services/profileService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

const optionalHeight = z.preprocess(
  (v) => (v === "" || v === null || v === undefined ? undefined : v),
  z.coerce.number().int().min(100).max(240).optional(),
);

export const updateProfileSchema = z.object({
  profileFor: z.string().trim().min(2).max(30).optional(),
  name: z.string().trim().min(2).max(100).optional(),
  email: z.preprocess(
    (v) => (v === "" || v === null || v === undefined ? undefined : String(v).trim().toLowerCase()),
    z.string().email("Please enter a valid email address.").max(150).optional(),
  ),
  gender: z
    .string()
    .trim()
    .transform((v) => v.toLowerCase())
    .pipe(z.enum(["male", "female"]))
    .optional(),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date of birth must be YYYY-MM-DD.").optional(),
  religion: z.string().trim().min(2).max(30).optional(),
  height: optionalHeight,
  heightCm: optionalHeight,
  bodyType: z.string().trim().max(30).optional(),
  maritalStatus: z.string().trim().max(30).optional(),
  motherTongue: z.string().trim().max(30).optional(),
  state: z.string().trim().max(50).optional(),
  district: z.string().trim().max(60).optional(),
  place: z.string().trim().max(100).optional(),
  pincode: z.string().trim().regex(/^(\d{6})?$/, "Pincode must be 6 digits.").optional(),
  houseName: z.string().trim().max(120).optional(),
  landmark: z.string().trim().max(150).optional(),
  mapLink: z.string().trim().max(500).optional(),
  addressVisibility: z.string().trim().max(40).optional(),
  community: z.string().trim().max(80).optional(),
  caste: z.string().trim().max(80).optional(),
  subCommunity: z.string().trim().max(80).optional(),
  education: z.string().trim().max(120).optional(),
  college: z.string().trim().max(150).optional(),
  occupation: z.string().trim().max(120).optional(),
  employer: z.string().trim().max(150).optional(),
  income: z.string().trim().max(60).optional(),
  workLocation: z.string().trim().max(120).optional(),
  fatherOccupation: z.string().trim().max(120).optional(),
  motherOccupation: z.string().trim().max(120).optional(),
  siblings: z.string().trim().max(150).optional(),
  familyType: z.string().trim().max(30).optional(),
  familyStatus: z.string().trim().max(40).optional(),
  star: z.string().trim().max(40).optional(),
  rasi: z.string().trim().max(40).optional(),
  dosham: z.string().trim().max(40).optional(),
  timeOfBirth: z.string().trim().max(20).optional(),
  placeOfBirth: z.string().trim().max(100).optional(),
  diet: z.string().trim().max(30).optional(),
  smoking: z.string().trim().max(20).optional(),
  drinking: z.string().trim().max(20).optional(),
  about: z.string().trim().max(1000).optional(),
});

// Handles GET /api/profile — returns the signed-in member's full profile.
export async function getProfile(req, res) {
  const profile = await getOwnProfile(req.user.id);
  if (!profile) {
    return sendError(res, "Profile not found.", 404);
  }
  return sendSuccess(res, { profile });
}

// Handles PUT /api/profile — updates profile fields (queues sensitive edits for admin review).
export async function putProfile(req, res) {
  // Support both plain JSON and multipart form with JSON string in "profile" field.
  let raw = req.body;
  if (typeof req.body?.profile === "string") {
    try {
      raw = JSON.parse(req.body.profile);
    } catch {
      return sendError(res, "Invalid JSON in profile field.", 400);
    }
  }

  const parsed = updateProfileSchema.safeParse(raw);
  if (!parsed.success) {
    return sendError(res, formatZodError(parsed.error), 400);
  }

  const data = {
    ...parsed.data,
    community: parsed.data.community ?? parsed.data.caste,
    heightCm: parsed.data.heightCm ?? parsed.data.height,
  };

  const result = await updateOwnProfile(req.user.id, data);
  return sendSuccess(res, result);
}

// Handles POST /api/profile/photos — uploads 1-5 photos to Cloudinary.
export async function uploadPhotos(req, res) {
  const photos = await addMemberPhotos(req.user.id, req.files || []);
  return sendSuccess(res, { photos }, 201);
}

// Handles DELETE /api/profile/photos/:id — deletes a photo from DB and Cloudinary.
export async function removePhoto(req, res) {
  if (!/^\d+$/.test(req.params.id)) {
    return sendError(res, "Invalid photo ID.", 400);
  }
  await deleteMemberPhoto(req.user.id, req.params.id);
  return sendSuccess(res, { message: "Photo deleted." });
}

// Handles PATCH /api/profile/photos/:id/primary — sets a photo as primary.
export async function makePrimaryPhoto(req, res) {
  if (!/^\d+$/.test(req.params.id)) {
    return sendError(res, "Invalid photo ID.", 400);
  }
  await setPrimaryPhoto(req.user.id, req.params.id);
  return sendSuccess(res, { message: "Primary photo updated." });
}

// Handles POST /api/profile/id-document — uploads a private ID document for verification.
export async function postIdDocument(req, res) {
  const result = await uploadIdDocument(req.user.id, req.file);
  return sendSuccess(res, result, 201);
}
