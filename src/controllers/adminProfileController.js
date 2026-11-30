import { z } from "zod";
import { pool } from "../config/db.js";
import { logAdminAction } from "../services/auditService.js";
import { getPreferences, savePreferences } from "../services/discoveryService.js";
import { createNotification } from "../services/notificationService.js";
import {
  addMemberPhotos,
  deleteMemberPhoto,
  setPrimaryPhoto,
  uploadHoroscopeDocument,
  uploadIdDocument,
} from "../services/profileService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";
import { preferencesSchema } from "./discoveryController.js";
import { updateProfileSchema } from "./profileController.js";

const contactChangeSchema = z
  .object({
    mobile: z
      .string()
      .trim()
      .regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit Indian mobile number.")
      .optional(),
    email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(150).optional(),
    reason: z.string().trim().min(3, "Reason is required (min 3 characters).").max(300),
    confirmed: z.literal(true, {
      errorMap: () => ({ message: "Explicit admin confirmation is required to change verified contact." }),
    }),
  })
  .refine((d) => Boolean(d.mobile || d.email), {
    message: "Provide a new mobile number or email address.",
  });

// Normalizes a value to a comparable string for field-level audit diffs.
function normVal(val) {
  if (val === undefined || val === null) return "";
  if (Array.isArray(val)) return val.join(", ");
  return String(val).trim();
}

// Stamps edited_by_staff_at and edited_by_staff_id on the member's profile row.
async function markEditedByStaff(memberId, staffId) {
  await pool.query(
    `INSERT INTO profiles (user_id, edited_by_staff_at, edited_by_staff_id)
     VALUES (?, NOW(), ?)
     ON DUPLICATE KEY UPDATE
       edited_by_staff_at = NOW(),
       edited_by_staff_id = VALUES(edited_by_staff_id)`,
    [memberId, staffId],
  );
}

// Handles PUT /api/admin/members/:id/profile — staff-assisted profile editing reusing member validators.
export async function putAdminMemberProfile(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const rawBody = req.body || {};

  // Block verified contact & password edits on this endpoint.
  if (
    rawBody.mobile !== undefined ||
    rawBody.email !== undefined ||
    rawBody.password !== undefined
  ) {
    return sendError(
      res,
      "Verified phone, email, and password cannot be changed here. Use the separate Change Contact action.",
      400,
    );
  }

  const {
    reason: rawReason,
    preferences: rawPreferences,
    closePendingRequestIds: rawCloseIds,
    ...profileInput
  } = rawBody;

  const reason = typeof rawReason === "string" ? rawReason.trim().slice(0, 300) : "";

  // Reuse the exact same member profile validator (updateProfileSchema).
  const parsedProfile = updateProfileSchema.safeParse(profileInput);
  if (!parsedProfile.success) {
    return sendError(res, formatZodError(parsedProfile.error), 400);
  }

  let parsedPrefs = null;
  if (rawPreferences !== undefined) {
    const prefResult = preferencesSchema.safeParse(rawPreferences);
    if (!prefResult.success) {
      return sendError(res, formatZodError(prefResult.error), 400);
    }
    if (prefResult.data.ageMin > prefResult.data.ageMax) {
      return sendError(res, "Partner preference minimum age cannot exceed maximum age.", 400);
    }
    if (prefResult.data.heightMin > prefResult.data.heightMax) {
      return sendError(res, "Partner preference minimum height cannot exceed maximum height.", 400);
    }
    parsedPrefs = prefResult.data;
  }

  const [[currentUser]] = await pool.query(
    "SELECT id, name, profile_for, gender, DATE_FORMAT(dob, '%Y-%m-%d') AS dob, religion FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!currentUser) return sendError(res, "Member not found.", 404);

  const [[existingProfile]] = await pool.query(
    "SELECT * FROM profiles WHERE user_id = ? LIMIT 1",
    [id],
  );
  const p = existingProfile || {};

  const data = {
    ...parsedProfile.data,
    community: parsedProfile.data.community ?? parsedProfile.data.caste,
    heightCm: parsedProfile.data.heightCm ?? parsedProfile.data.height,
  };

  // Compute field-level diffs before saving.
  const diff = [];
  const checkDiff = (field, oldVal, newVal) => {
    if (newVal === undefined) return;
    if (normVal(oldVal) !== normVal(newVal)) {
      diff.push({ field, oldValue: normVal(oldVal), newValue: normVal(newVal) });
    }
  };

  const nextUser = {
    profileFor: data.profileFor ?? currentUser.profile_for,
    name: data.name ?? currentUser.name,
    gender: data.gender ?? currentUser.gender,
    dob: data.dob ?? currentUser.dob,
    religion: data.religion ?? currentUser.religion,
  };

  checkDiff("profileFor", currentUser.profile_for, data.profileFor);
  checkDiff("name", currentUser.name, data.name);
  checkDiff("gender", currentUser.gender, data.gender);
  checkDiff("dob", currentUser.dob, data.dob);
  checkDiff("religion", currentUser.religion, data.religion);

  const profileFieldMap = [
    ["heightCm", "height_cm", null],
    ["bodyType", "body_type", ""],
    ["maritalStatus", "marital_status", "Never married"],
    ["motherTongue", "mother_tongue", "Malayalam"],
    ["state", "state", "Kerala"],
    ["district", "district", ""],
    ["place", "place", ""],
    ["pincode", "pincode", ""],
    ["houseName", "house_name", ""],
    ["landmark", "landmark", ""],
    ["mapLink", "map_link", ""],
    ["addressVisibility", "address_visibility", "Accepted matches only"],
    ["community", "community", ""],
    ["subCommunity", "sub_community", ""],
    ["education", "education", ""],
    ["college", "college", ""],
    ["occupation", "occupation", ""],
    ["employer", "employer", ""],
    ["income", "income", ""],
    ["workLocation", "work_location", ""],
    ["fatherOccupation", "father_occupation", ""],
    ["motherOccupation", "mother_occupation", ""],
    ["siblings", "siblings", ""],
    ["familyType", "family_type", "Nuclear"],
    ["familyStatus", "family_status", "Middle class"],
    ["star", "star", ""],
    ["rasi", "rasi", ""],
    ["dosham", "dosham", "No dosham"],
    ["timeOfBirth", "time_of_birth", ""],
    ["placeOfBirth", "place_of_birth", ""],
    ["diet", "diet", "Vegetarian"],
    ["smoking", "smoking", "No"],
    ["drinking", "drinking", "No"],
    ["about", "about", ""],
  ];

  const resolvedProfile = {};
  for (const [key, col, fallback] of profileFieldMap) {
    checkDiff(key, p[col] ?? fallback, data[key]);
    resolvedProfile[key] = data[key] ?? p[col] ?? fallback;
  }

  // Check partner preference diffs if provided.
  if (parsedPrefs) {
    const currentPrefs = await getPreferences(id);
    for (const key of Object.keys(parsedPrefs)) {
      checkDiff(`preferences.${key}`, currentPrefs[key], parsedPrefs[key]);
    }
  }

  // Persist user non-contact fields.
  await pool.query(
    "UPDATE users SET profile_for = ?, name = ?, gender = ?, dob = ?, religion = ? WHERE id = ?",
    [nextUser.profileFor, nextUser.name, nextUser.gender, nextUser.dob || null, nextUser.religion, id],
  );

  // Upsert profiles row and mark edited_by_staff_at.
  await pool.query(
    `INSERT INTO profiles
      (user_id, height_cm, body_type, marital_status, mother_tongue, state, district, place, pincode,
       house_name, landmark, map_link, address_visibility, community, sub_community,
       education, college, occupation, employer, income, work_location,
       father_occupation, mother_occupation, siblings, family_type, family_status,
       star, rasi, dosham, time_of_birth, place_of_birth, diet, smoking, drinking, about,
       edited_by_staff_at, edited_by_staff_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)
     ON DUPLICATE KEY UPDATE
       height_cm = VALUES(height_cm),
       body_type = VALUES(body_type),
       marital_status = VALUES(marital_status),
       mother_tongue = VALUES(mother_tongue),
       state = VALUES(state),
       district = VALUES(district),
       place = VALUES(place),
       pincode = VALUES(pincode),
       house_name = VALUES(house_name),
       landmark = VALUES(landmark),
       map_link = VALUES(map_link),
       address_visibility = VALUES(address_visibility),
       community = VALUES(community),
       sub_community = VALUES(sub_community),
       education = VALUES(education),
       college = VALUES(college),
       occupation = VALUES(occupation),
       employer = VALUES(employer),
       income = VALUES(income),
       work_location = VALUES(work_location),
       father_occupation = VALUES(father_occupation),
       mother_occupation = VALUES(mother_occupation),
       siblings = VALUES(siblings),
       family_type = VALUES(family_type),
       family_status = VALUES(family_status),
       star = VALUES(star),
       rasi = VALUES(rasi),
       dosham = VALUES(dosham),
       time_of_birth = VALUES(time_of_birth),
       place_of_birth = VALUES(place_of_birth),
       diet = VALUES(diet),
       smoking = VALUES(smoking),
       drinking = VALUES(drinking),
       about = VALUES(about),
       edited_by_staff_at = NOW(),
       edited_by_staff_id = VALUES(edited_by_staff_id)`,
    [
      id,
      resolvedProfile.heightCm,
      resolvedProfile.bodyType,
      resolvedProfile.maritalStatus,
      resolvedProfile.motherTongue,
      resolvedProfile.state,
      resolvedProfile.district,
      resolvedProfile.place,
      resolvedProfile.pincode,
      resolvedProfile.houseName,
      resolvedProfile.landmark,
      resolvedProfile.mapLink,
      resolvedProfile.addressVisibility,
      resolvedProfile.community,
      resolvedProfile.subCommunity,
      resolvedProfile.education,
      resolvedProfile.college,
      resolvedProfile.occupation,
      resolvedProfile.employer,
      resolvedProfile.income,
      resolvedProfile.workLocation,
      resolvedProfile.fatherOccupation,
      resolvedProfile.motherOccupation,
      resolvedProfile.siblings,
      resolvedProfile.familyType,
      resolvedProfile.familyStatus,
      resolvedProfile.star,
      resolvedProfile.rasi,
      resolvedProfile.dosham,
      resolvedProfile.timeOfBirth,
      resolvedProfile.placeOfBirth,
      resolvedProfile.diet,
      resolvedProfile.smoking,
      resolvedProfile.drinking,
      resolvedProfile.about || null,
      req.admin.id,
    ],
  );

  if (parsedPrefs) {
    await savePreferences(id, parsedPrefs);
  }

  // Optionally close matching pending profile edit requests as handled.
  const closedEditRequestIds = [];
  if (Array.isArray(rawCloseIds) && rawCloseIds.length > 0) {
    const safeIds = rawCloseIds.filter((reqId) => /^\d+$/.test(String(reqId)));
    for (const reqId of safeIds) {
      const [result] = await pool.query(
        `UPDATE profile_edit_requests
            SET status = 'approved', reviewed_by = ?, reviewed_at = NOW(), reason = ?
          WHERE id = ? AND user_id = ? AND status = 'pending'`,
        [req.admin.id, reason || "Handled via staff profile edit", reqId, id],
      );
      if (result.affectedRows > 0) {
        closedEditRequestIds.push(String(reqId));
      }
    }
  }

  // Store structured field-level diff in audit_logs.
  await logAdminAction({
    adminId: req.admin.id,
    action: "profiles.staff_edit",
    targetType: "user",
    targetId: id,
    details: JSON.stringify({
      reason: reason || null,
      changedCount: diff.length,
      diff,
      closedEditRequestIds,
    }),
  });

  // Notify the member of the support update.
  await createNotification({
    userId: id,
    kind: "profile_updated",
    title: "Profile updated by support",
    body: reason
      ? `Your profile was updated by Manasammatham support (${reason.slice(0, 120)}).`
      : "Your profile was updated by Manasammatham support.",
    link: "/profile",
  });

  return sendSuccess(res, {
    message: "Member profile updated.",
    diff,
    closedEditRequestIds,
    editedByStaffAt: new Date().toISOString(),
  });
}

// Handles PATCH /api/admin/members/:id/contact — separate super-admin-only action to update verified phone/email.
export async function patchAdminMemberContact(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const parsed = contactChangeSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const [[member]] = await pool.query(
    "SELECT id, name, mobile, email FROM users WHERE id = ? AND role = 'user' LIMIT 1",
    [id],
  );
  if (!member) return sendError(res, "Member not found.", 404);

  const diff = [];
  let nextMobile = member.mobile;
  let nextEmail = member.email;

  if (parsed.data.mobile && parsed.data.mobile !== member.mobile) {
    const [[dupMobile]] = await pool.query(
      "SELECT id FROM users WHERE mobile = ? AND id != ? LIMIT 1",
      [parsed.data.mobile, id],
    );
    if (dupMobile) return sendError(res, "That mobile number is already registered.", 409);
    diff.push({ field: "mobile", oldValue: member.mobile, newValue: parsed.data.mobile });
    nextMobile = parsed.data.mobile;
  }

  if (parsed.data.email && parsed.data.email !== member.email) {
    const [[dupEmail]] = await pool.query(
      "SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1",
      [parsed.data.email, id],
    );
    if (dupEmail) return sendError(res, "That email address is already registered.", 409);
    diff.push({ field: "email", oldValue: member.email, newValue: parsed.data.email });
    nextEmail = parsed.data.email;
  }

  if (diff.length === 0) {
    return sendError(res, "No contact changes detected.", 400);
  }

  await pool.query("UPDATE users SET mobile = ?, email = ? WHERE id = ?", [nextMobile, nextEmail, id]);
  await markEditedByStaff(id, req.admin.id);

  await logAdminAction({
    adminId: req.admin.id,
    action: "profiles.contact_change",
    targetType: "user",
    targetId: id,
    details: JSON.stringify({
      reason: parsed.data.reason,
      diff,
    }),
  });

  await createNotification({
    userId: id,
    kind: "profile_updated",
    title: "Contact details updated",
    body: "Your verified contact details were updated by Manasammatham admin support.",
    link: "/profile",
  });

  return sendSuccess(res, { message: "Member contact details updated.", diff });
}

// Handles POST /api/admin/members/:id/photos — uploads auto-approved photos on behalf of a member.
export async function postAdminMemberPhotos(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const photos = await addMemberPhotos(id, req.files || [], { autoApprove: true });
  await markEditedByStaff(id, req.admin.id);

  await logAdminAction({
    adminId: req.admin.id,
    action: "profiles.staff_photo_upload",
    targetType: "user",
    targetId: id,
    details: JSON.stringify({
      count: (req.files || []).length,
      autoApproved: true,
    }),
  });

  await createNotification({
    userId: id,
    kind: "profile_updated",
    title: "Photos added by support",
    body: "Manasammatham support uploaded and approved new photos on your profile.",
    link: "/profile",
  });

  return sendSuccess(res, { photos }, 201);
}

// Handles DELETE /api/admin/members/:id/photos/:photoId — deletes a member photo on their behalf.
export async function deleteAdminMemberPhoto(req, res) {
  const { id, photoId } = req.params;
  if (!/^\d+$/.test(id) || !/^\d+$/.test(photoId)) {
    return sendError(res, "Invalid ID.", 400);
  }

  await deleteMemberPhoto(id, photoId);
  await markEditedByStaff(id, req.admin.id);

  await logAdminAction({
    adminId: req.admin.id,
    action: "profiles.staff_photo_delete",
    targetType: "user",
    targetId: id,
    details: JSON.stringify({ photoId }),
  });

  return sendSuccess(res, { message: "Photo deleted." });
}

// Handles PATCH /api/admin/members/:id/photos/:photoId/primary — sets a member's primary photo.
export async function patchAdminMemberPhotoPrimary(req, res) {
  const { id, photoId } = req.params;
  if (!/^\d+$/.test(id) || !/^\d+$/.test(photoId)) {
    return sendError(res, "Invalid ID.", 400);
  }

  await setPrimaryPhoto(id, photoId);
  await markEditedByStaff(id, req.admin.id);

  await logAdminAction({
    adminId: req.admin.id,
    action: "profiles.staff_photo_primary",
    targetType: "user",
    targetId: id,
    details: JSON.stringify({ photoId }),
  });

  return sendSuccess(res, { message: "Primary photo updated." });
}

// Handles POST /api/admin/members/:id/horoscope — uploads or replaces a member's horoscope image.
export async function postAdminMemberHoroscope(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const result = await uploadHoroscopeDocument(id, req.file);
  await markEditedByStaff(id, req.admin.id);

  await logAdminAction({
    adminId: req.admin.id,
    action: "profiles.staff_horoscope_upload",
    targetType: "user",
    targetId: id,
    details: JSON.stringify({ horoscopeUrl: result.horoscopeUrl }),
  });

  await createNotification({
    userId: id,
    kind: "profile_updated",
    title: "Horoscope updated by support",
    body: "Manasammatham support uploaded your horoscope chart.",
    link: "/profile",
  });

  return sendSuccess(res, result, 201);
}

// Handles POST /api/admin/members/:id/id-document — uploads or replaces a member's ID document (auto-approved).
export async function postAdminMemberIdDocument(req, res) {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) return sendError(res, "Invalid member ID.", 400);

  const result = await uploadIdDocument(id, req.file, { reviewedBy: req.admin.id });
  await markEditedByStaff(id, req.admin.id);

  await logAdminAction({
    adminId: req.admin.id,
    action: "profiles.staff_id_upload",
    targetType: "user",
    targetId: id,
    details: JSON.stringify({ status: result.status }),
  });

  await createNotification({
    userId: id,
    kind: "profile_updated",
    title: "ID document verified by support",
    body: "Manasammatham support uploaded and verified your ID document.",
    link: "/profile",
  });

  return sendSuccess(res, result, 201);
}
