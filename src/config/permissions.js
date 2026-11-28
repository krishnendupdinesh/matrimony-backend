// Central permission definitions and role templates for Sammatham admin staff.

export const ALL_PERMISSIONS = [
  "profiles.view",
  "profiles.edit",
  "profiles.suspend",
  "profiles.delete",
  "verification.review",
  "idDocuments.view",
  "support.manage",
  "coupons.manage",
  "plans.manage",
  "subscriptions.manage",
  "payments.view",
  "payments.refund",
  "content.manage",
  "analytics.view",
  "analytics.revenue",
  "calls.manage",
  "staff.manage",
  "auditlogs.view",
  "settings.manage",
];

// Permissions that are strictly locked to super_admin regardless of stored JSON overrides.
export const SUPER_ADMIN_ONLY_PERMISSIONS = [
  "profiles.delete",
  "staff.manage",
  "auditlogs.view",
  "settings.manage",
];

export const ADMIN_ROLES = ["super_admin", "finance_content", "sales_support"];

export const ROLE_TEMPLATES = {
  super_admin: [...ALL_PERMISSIONS],
  finance_content: [
    "payments.view",
    "payments.refund",
    "subscriptions.manage",
    "plans.manage",
    "content.manage",
    "analytics.view",
    "analytics.revenue",
    "support.manage",
  ],
  sales_support: [
    "profiles.view",
    "profiles.edit",
    "profiles.suspend",
    "verification.review",
    "support.manage",
    "coupons.manage",
    "calls.manage",
    "analytics.view",
  ],
};

// Returns a fresh copy of the default permission list for a given role template.
export function getRoleTemplate(role) {
  const list = ROLE_TEMPLATES[role];
  return list ? [...list] : [];
}

// Safely parses a stored permissions JSON column (string or array) into a filtered array of valid names.
export function parseStoredPermissions(raw) {
  if (!raw) return null;
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed)) return null;
  const validSet = new Set(ALL_PERMISSIONS);
  return [...new Set(parsed.filter((p) => validSet.has(p)))];
}

// Computes the effective permission list for an admin staff member.
export function resolveEffectivePermissions(adminRole, storedPermissions) {
  if (adminRole === "super_admin") {
    return [...ALL_PERMISSIONS];
  }
  const parsed = parseStoredPermissions(storedPermissions);
  const base = parsed ?? getRoleTemplate(adminRole);
  const locked = new Set(SUPER_ADMIN_ONLY_PERMISSIONS);
  return base.filter((p) => !locked.has(p));
}

// Checks whether an admin object has a specific permission (enforcing super_admin-only locks).
export function hasPermission(admin, permission) {
  if (!admin) return false;
  if (admin.admin_role === "super_admin") return true;
  if (SUPER_ADMIN_ONLY_PERMISSIONS.includes(permission)) return false;
  return Array.isArray(admin.permissions) && admin.permissions.includes(permission);
}
