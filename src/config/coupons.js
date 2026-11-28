// Coupon creation/edit limits enforced for non-super-admin staff.

export const COUPON_LIMITS = {
  maxPercentDiscount: Number(process.env.COUPON_MAX_PERCENT || 20),
  maxFlatDiscountInr: Number(process.env.COUPON_MAX_FLAT_INR || 500),
  requireExpiryDate: true,
  requireUsageLimit: true,
  maxValidityDays: Number(process.env.COUPON_MAX_VALIDITY_DAYS || 90),
};

// Validates coupon fields against non-super-admin limits and returns an error message or null.
export function checkCouponLimitsForStaff({ discountType, discountValue, maxUses, expiresAt }) {
  if (discountType === "percent" && discountValue > COUPON_LIMITS.maxPercentDiscount) {
    return `Percent discount above ${COUPON_LIMITS.maxPercentDiscount}% requires a super admin to approve.`;
  }
  if (discountType === "flat" && discountValue > COUPON_LIMITS.maxFlatDiscountInr) {
    return `Flat discount above ₹${COUPON_LIMITS.maxFlatDiscountInr} requires a super admin to approve.`;
  }
  if (COUPON_LIMITS.requireUsageLimit && (!maxUses || maxUses <= 0)) {
    return "A usage limit is required for non-super-admin staff. Ask a super admin for unlimited coupons.";
  }
  if (COUPON_LIMITS.requireExpiryDate && !expiresAt) {
    return "An expiry date is required for non-super-admin staff. Ask a super admin for open-ended coupons.";
  }
  if (expiresAt) {
    const expiryDate = new Date(expiresAt);
    const maxDate = new Date(Date.now() + COUPON_LIMITS.maxValidityDays * 24 * 60 * 60 * 1000);
    if (expiryDate > maxDate) {
      return `Coupon validity cannot exceed ${COUPON_LIMITS.maxValidityDays} days without super admin approval.`;
    }
  }
  return null;
}
