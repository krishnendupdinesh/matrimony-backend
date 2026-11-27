// Subscription plan definitions. Edit prices, durations, or features here.

export const GST_RATE = 0.18;

export const PLANS = [
  {
    id: "gold",
    name: "Gold",
    months: 3,
    priceInr: 2499,
    contactsLimit: 30,
    features: [
      "View up to 30 verified contact numbers",
      "Unlimited chat with accepted matches",
      "See who viewed your profile",
      "10-Porutham horoscope matching",
    ],
  },
  {
    id: "diamond",
    name: "Diamond",
    months: 6,
    priceInr: 4499,
    contactsLimit: 75,
    popular: true,
    features: [
      "View up to 75 verified contact numbers",
      "Unlimited chat with accepted matches",
      "Priority listing in match results",
      "See who viewed your profile",
      "10-Porutham horoscope matching",
    ],
  },
  {
    id: "platinum",
    name: "Platinum",
    months: 12,
    priceInr: 7999,
    contactsLimit: 200,
    features: [
      "View up to 200 verified contact numbers",
      "Unlimited chat with accepted matches",
      "Top priority listing & featured badge",
      "Dedicated family relationship support",
      "10-Porutham horoscope matching",
    ],
  },
];

// Finds a subscription plan by its lowercase id (gold, diamond, platinum).
export function getPlanById(planId) {
  if (!planId) return null;
  return PLANS.find((p) => p.id === String(planId).toLowerCase()) || null;
}
