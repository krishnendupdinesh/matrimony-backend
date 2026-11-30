import { z } from "zod";
import {
  createSavedSearch,
  deleteSavedSearch,
  getMemberDetail,
  getPreferences,
  getProfileViewers,
  getRecommendedMatches,
  listSavedSearches,
  savePreferences,
  searchByProfileCode,
  searchMembers,
} from "../services/discoveryService.js";
import { formatZodError, sendError, sendSuccess } from "../utils/response.js";

export const preferencesSchema = z.object({
  ageMin: z.coerce.number().int().min(18).max(75).default(21),
  ageMax: z.coerce.number().int().min(18).max(80).default(35),
  heightMin: z.coerce.number().int().min(100).max(220).default(145),
  heightMax: z.coerce.number().int().min(100).max(240).default(190),
  religion: z.string().trim().max(30).default(""),
  community: z.string().trim().max(80).default(""),
  districts: z.array(z.string().trim().max(60)).max(20).default([]),
  education: z.string().trim().max(120).default(""),
  maritalStatus: z.string().trim().max(30).default(""),
  diet: z.string().trim().max(30).default(""),
  dosham: z.string().trim().max(40).default(""),
});

const searchQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  ageMin: z.coerce.number().int().min(18).max(80).optional(),
  ageMax: z.coerce.number().int().min(18).max(80).optional(),
  heightMin: z.coerce.number().int().min(100).max(240).optional(),
  heightMax: z.coerce.number().int().min(100).max(240).optional(),
  religion: z.string().trim().max(30).optional(),
  community: z.string().trim().max(80).optional(),
  district: z.string().trim().max(60).optional(),
  state: z.string().trim().max(50).optional(),
  maritalStatus: z.string().trim().max(30).optional(),
  education: z.string().trim().max(120).optional(),
  occupation: z.string().trim().max(120).optional(),
  diet: z.string().trim().max(30).optional(),
  star: z.string().trim().max(40).optional(),
  rasi: z.string().trim().max(40).optional(),
  dosham: z.string().trim().max(40).optional(),
  hasPhoto: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  sort: z.enum(["newest", "age_asc", "age_desc", "height_desc"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

const savedSearchSchema = z.object({
  name: z.string().trim().min(2, "Search name must be at least 2 characters.").max(100),
  filters: z.record(z.any()),
});

// Handles GET /api/members/:id — returns a member's full profile with server-enforced privacy rules.
export async function getMember(req, res) {
  if (!/^\d+$/.test(req.params.id)) {
    return sendError(res, "Invalid member ID.", 400);
  }
  const member = await getMemberDetail(req.user, req.params.id);
  return sendSuccess(res, { member });
}

// Handles GET /api/preferences — returns partner preferences.
export async function fetchPreferences(req, res) {
  const preferences = await getPreferences(req.user.id);
  return sendSuccess(res, { preferences });
}

// Handles PUT /api/preferences — updates partner preferences.
export async function putPreferences(req, res) {
  const parsed = preferencesSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);
  if (parsed.data.ageMin > parsed.data.ageMax) {
    return sendError(res, "Minimum age cannot be greater than maximum age.", 400);
  }
  if (parsed.data.heightMin > parsed.data.heightMax) {
    return sendError(res, "Minimum height cannot be greater than maximum height.", 400);
  }

  const preferences = await savePreferences(req.user.id, parsed.data);
  return sendSuccess(res, { preferences });
}

// Handles GET /api/matches — returns paginated preference-scored matches.
export async function getMatches(req, res) {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));
  const data = await getRecommendedMatches(req.user, page, limit);
  return sendSuccess(res, data);
}

// Handles GET /api/search — searches members with filters, sorting, and pagination.
export async function getSearch(req, res) {
  const parsed = searchQuerySchema.safeParse(req.query);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const data = await searchMembers(req.user, parsed.data);
  return sendSuccess(res, data);
}

// Handles GET /api/search/by-id/:profileCode — looks up a member by profile code.
export async function getSearchById(req, res) {
  const code = req.params.profileCode;
  if (!code || code.length > 20) {
    return sendError(res, "Invalid profile code.", 400);
  }
  const member = await searchByProfileCode(req.user, code);
  return sendSuccess(res, { member });
}

// Handles GET /api/saved-searches — lists saved searches.
export async function getSavedSearches(req, res) {
  const savedSearches = await listSavedSearches(req.user.id);
  return sendSuccess(res, { savedSearches });
}

// Handles POST /api/saved-searches — saves a search preset.
export async function postSavedSearch(req, res) {
  const parsed = savedSearchSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, formatZodError(parsed.error), 400);

  const savedSearch = await createSavedSearch(req.user.id, parsed.data.name, parsed.data.filters);
  return sendSuccess(res, { savedSearch }, 201);
}

// Handles DELETE /api/saved-searches/:id — deletes a saved search preset.
export async function removeSavedSearch(req, res) {
  if (!/^\d+$/.test(req.params.id)) return sendError(res, "Invalid saved search ID.", 400);

  await deleteSavedSearch(req.user.id, req.params.id);
  return sendSuccess(res, { message: "Saved search deleted." });
}

// Handles GET /api/viewers?days=7|30 — lists recent profile viewers (masked for free users).
export async function getViewers(req, res) {
  const days = Number(req.query.days) === 30 ? 30 : 7;
  const data = await getProfileViewers(req.user.id, days);
  return sendSuccess(res, data);
}
