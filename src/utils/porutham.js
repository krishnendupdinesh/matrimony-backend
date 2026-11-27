// Kerala 10-Porutham (Dashaporutham) compatibility calculator.
// Uses the 27 Malayalam Nakshatras (stars) and 12 Rasis.
// Every porutham rule is implemented as its own small, readable function.

export const STARS = [
  "Ashwathi", "Bharani", "Karthika", "Rohini", "Makayiram", "Thiruvathira",
  "Punartham", "Pooyam", "Ayilyam", "Makam", "Pooram", "Uthram",
  "Atham", "Chithira", "Chothi", "Vishakham", "Anizham", "Thrikketta",
  "Moolam", "Pooradam", "Uthradam", "Thiruvonam", "Avittam", "Chathayam",
  "Pooruruttathi", "Uthrattathi", "Revathi",
];

export const RASIS = [
  "Mesham", "Edavam", "Mithunam", "Karkidakam", "Chingam", "Kanni",
  "Thulam", "Vrischikam", "Dhanu", "Makaram", "Kumbham", "Meenam",
];

// Common spelling aliases mapped to canonical indices.
const STAR_ALIASES = {
  aswathi: 0, ashwini: 0, ashwathi: 0,
  bharani: 1,
  karthika: 2, krittika: 2,
  rohini: 3,
  makayiram: 4, mrigashira: 4,
  thiruvathira: 5, ardra: 5,
  punartham: 6, punarvasu: 6,
  pooyam: 7, pushya: 7,
  ayilyam: 8, ashlesha: 8,
  makam: 9, magha: 9,
  pooram: 10, purvaphalguni: 10,
  uthram: 11, uttaraphalguni: 11,
  atham: 12, hasta: 12,
  chithira: 13, chitra: 13,
  chothi: 14, swati: 14, swathi: 14,
  vishakham: 15, vishakha: 15,
  anizham: 16, anuradha: 16,
  thrikketta: 17, jyeshtha: 17,
  moolam: 18, mula: 18,
  pooradam: 19, purvashadha: 19,
  uthradam: 20, uttarashadha: 20,
  thiruvonam: 21, shravana: 21,
  avittam: 22, dhanishta: 22,
  chathayam: 23, shatabhisha: 23,
  pooruruttathi: 24, purvabhadrapada: 24,
  uthrattathi: 25, uttarabhadrapada: 25,
  revathi: 26, revati: 26,
};

const RASI_ALIASES = {
  mesham: 0, aries: 0,
  edavam: 1, vrishabham: 1, taurus: 1,
  mithunam: 2, gemini: 2,
  karkidakam: 3, cancer: 3,
  chingam: 4, simham: 4, leo: 4,
  kanni: 5, virgo: 5,
  thulam: 6, libra: 6,
  vrischikam: 7, scorpio: 7,
  dhanu: 8, sagittarius: 8,
  makaram: 9, capricorn: 9,
  kumbham: 10, aquarius: 10,
  meenam: 11, pisces: 11,
};

// Gana for each star index (0..26): "deva", "manushya", or "rakshasa".
const STAR_GANA = [
  "deva", "manushya", "rakshasa", "manushya", "deva", "manushya",
  "deva", "deva", "rakshasa", "rakshasa", "manushya", "manushya",
  "deva", "rakshasa", "deva", "rakshasa", "deva", "rakshasa",
  "rakshasa", "manushya", "manushya", "deva", "rakshasa", "rakshasa",
  "manushya", "manushya", "deva",
];

// Yoni (animal symbol) for each star index (0..26).
const STAR_YONI = [
  "horse", "elephant", "sheep", "serpent", "serpent", "dog",
  "cat", "sheep", "cat", "rat", "rat", "cow",
  "buffalo", "tiger", "buffalo", "tiger", "deer", "deer",
  "dog", "monkey", "mongoose", "monkey", "lion", "horse",
  "lion", "cow", "elephant",
];

// Mutually hostile Yoni animal pairs.
const ENEMY_YONI_PAIRS = new Set([
  "horse:buffalo", "buffalo:horse",
  "elephant:lion", "lion:elephant",
  "sheep:monkey", "monkey:sheep",
  "serpent:mongoose", "mongoose:serpent",
  "dog:deer", "deer:dog",
  "cat:rat", "rat:cat",
  "cow:tiger", "tiger:cow",
]);

// Planetary lord for each Rasi index (0..11).
const RASI_LORD = [
  "mars", "venus", "mercury", "moon", "sun", "mercury",
  "venus", "mars", "jupiter", "saturn", "saturn", "jupiter",
];

// Natural planetary friendships (lord -> list of friendly or neutral planets).
const PLANET_ENEMIES = {
  sun: new Set(["venus", "saturn"]),
  moon: new Set([]),
  mars: new Set(["mercury"]),
  mercury: new Set(["moon"]),
  jupiter: new Set(["mercury", "venus"]),
  venus: new Set(["sun", "moon"]),
  saturn: new Set(["sun", "moon", "mars"]),
};

// Vasya Rasi lookup (rasiIndex -> array of vasya rasi indices).
const VASYA_RASIS = {
  0: [4, 7],       // Mesham -> Chingam, Vrischikam
  1: [3, 6],       // Edavam -> Karkidakam, Thulam
  2: [5],          // Mithunam -> Kanni
  3: [7, 8],       // Karkidakam -> Vrischikam, Dhanu
  4: [6],          // Chingam -> Thulam
  5: [2, 11],      // Kanni -> Mithunam, Meenam
  6: [5, 9],       // Thulam -> Kanni, Makaram
  7: [3],          // Vrischikam -> Karkidakam
  8: [11],         // Dhanu -> Meenam
  9: [0, 10],      // Makaram -> Mesham, Kumbham
  10: [0],         // Kumbham -> Mesham
  11: [9],         // Meenam -> Makaram
};

// Rajju group (0=Pada, 1=Kati, 2=Nabhi, 3=Kantha, 4=Siro) for each star index (0..26).
const STAR_RAJJU = [
  0, 1, 2, 3, 4, 3, 2, 1, 0,
  0, 1, 2, 3, 4, 3, 2, 1, 0,
  0, 1, 2, 3, 4, 3, 2, 1, 0,
];

// Vedha (incompatible) star index pairs.
const VEDHA_PAIRS = new Set([
  "0:17", "17:0",   // Ashwathi - Thrikketta
  "1:16", "16:1",   // Bharani - Anizham
  "2:15", "15:2",   // Karthika - Vishakham
  "3:14", "14:3",   // Rohini - Chothi
  "5:21", "21:5",   // Thiruvathira - Thiruvonam
  "6:20", "20:6",   // Punartham - Uthradam
  "7:19", "19:7",   // Pooyam - Pooradam
  "8:18", "18:8",   // Ayilyam - Moolam
  "9:26", "26:9",   // Makam - Revathi
  "10:25", "25:10", // Pooram - Uthrattathi
  "11:24", "24:11", // Uthram - Pooruruttathi
  "12:23", "23:12", // Atham - Chathayam
  "4:22", "22:4",   // Makayiram - Avittam
  "4:13", "13:4",   // Makayiram - Chithira
  "13:22", "22:13", // Chithira - Avittam
]);

// Resolves a star name string into its 0..26 index, or -1 if unknown.
export function resolveStarIndex(name) {
  if (!name) return -1;
  const key = String(name).trim().toLowerCase().replace(/[\s_-]+/g, "");
  return key in STAR_ALIASES ? STAR_ALIASES[key] : -1;
}

// Resolves a rasi name string into its 0..11 index, or -1 if unknown.
export function resolveRasiIndex(name) {
  if (!name) return -1;
  const key = String(name).trim().toLowerCase().replace(/[\s_-]+/g, "");
  return key in RASI_ALIASES ? RASI_ALIASES[key] : -1;
}

// Counts stars inclusively from brideStar to groomStar (returns 1..27).
function starDistance(brideStar, groomStar) {
  return ((groomStar - brideStar + 27) % 27) + 1;
}

// Counts rasis inclusively from brideRasi to groomRasi (returns 1..12).
function rasiDistance(brideRasi, groomRasi) {
  return ((groomRasi - brideRasi + 12) % 12) + 1;
}

// 1. Dinam Porutham: health and daily harmony (count % 9 in 2, 4, 6, 8, 0).
export function checkDinam(brideStar, groomStar) {
  const count = starDistance(brideStar, groomStar);
  const rem = count % 9;
  const matched = rem === 2 || rem === 4 || rem === 6 || rem === 8 || rem === 0;
  return { name: "Dinam", matched, note: matched ? "Good health and prosperity" : "Weak Dinam alignment" };
}

// 2. Gana Porutham: temperament compatibility (Deva, Manushya, Rakshasa).
export function checkGana(brideStar, groomStar) {
  const brideGana = STAR_GANA[brideStar];
  const groomGana = STAR_GANA[groomStar];
  let matched = false;
  if (brideGana === groomGana) matched = true;
  else if (brideGana === "deva" && groomGana === "manushya") matched = true;
  else if (brideGana === "manushya" && groomGana === "deva") matched = true;
  else if (brideGana === "rakshasa" && groomGana === "deva") matched = false;
  else if (brideGana === "deva" && groomGana === "rakshasa") matched = false;
  return { name: "Gana", matched, note: `${brideGana} & ${groomGana}` };
}

// 3. Mahendram Porutham: well-being and longevity of the family.
export function checkMahendram(brideStar, groomStar) {
  const count = starDistance(brideStar, groomStar);
  const favorable = new Set([4, 7, 10, 13, 16, 19, 22, 25]);
  const matched = favorable.has(count);
  return { name: "Mahendram", matched, note: matched ? "Supportive family growth" : "Not in Mahendram count" };
}

// 4. Sthree Deergham Porutham: long-term well-being (groom star at least 14 stars away).
export function checkSthreeDeergham(brideStar, groomStar) {
  const count = starDistance(brideStar, groomStar);
  const matched = count >= 14;
  return { name: "Sthree Deergham", matched, note: matched ? "Strong longevity score" : "Close star distance" };
}

// 5. Yoni Porutham: mutual affection and compatibility (not mutually hostile animal symbols).
export function checkYoni(brideStar, groomStar) {
  const a = STAR_YONI[brideStar];
  const b = STAR_YONI[groomStar];
  const matched = !ENEMY_YONI_PAIRS.has(`${a}:${b}`);
  return { name: "Yoni", matched, note: matched ? "Compatible temperament" : "Incompatible Yoni pair" };
}

// 6. Rasi Porutham: emotional harmony based on Moon sign distance.
export function checkRasi(brideRasi, groomRasi) {
  const count = rasiDistance(brideRasi, groomRasi);
  const favorable = new Set([1, 7, 9, 10, 11, 12]);
  const matched = favorable.has(count);
  return { name: "Rasi", matched, note: matched ? "Harmonious Rasi placement" : "Challenging Rasi distance" };
}

// 7. Rasi Adhipathi Porutham: friendship between the planetary lords of the two Rasis.
export function checkRasiAdhipathi(brideRasi, groomRasi) {
  const lordA = RASI_LORD[brideRasi];
  const lordB = RASI_LORD[groomRasi];
  const hostile =
    PLANET_ENEMIES[lordA]?.has(lordB) && PLANET_ENEMIES[lordB]?.has(lordA);
  const matched = !hostile;
  return { name: "Rasi Adhipathi", matched, note: matched ? "Friendly planetary lords" : "Conflicting planetary lords" };
}

// 8. Vasyam Porutham: mutual attraction and understanding between the two Rasis.
export function checkVasyam(brideRasi, groomRasi) {
  const matched =
    (VASYA_RASIS[brideRasi]?.includes(groomRasi) || false) ||
    (VASYA_RASIS[groomRasi]?.includes(brideRasi) || false);
  return { name: "Vasyam", matched, note: matched ? "Strong mutual attraction" : "Neutral Vasyam" };
}

// 9. Rajju Porutham: marital longevity (stars must belong to different Rajju groups).
export function checkRajju(brideStar, groomStar) {
  const matched = STAR_RAJJU[brideStar] !== STAR_RAJJU[groomStar];
  return { name: "Rajju", matched, note: matched ? "Different Rajju groups" : "Same Rajju group" };
}

// 10. Vedha Porutham: absence of star affliction (not in known Vedha pairs).
export function checkVedha(brideStar, groomStar) {
  const matched = !VEDHA_PAIRS.has(`${brideStar}:${groomStar}`);
  return { name: "Vedha", matched, note: matched ? "No Vedha affliction" : "Vedha pair detected" };
}

// Computes the full 10-Porutham match result for a bride and groom pair.
export function calculatePorutham({ brideStar, brideRasi, groomStar, groomRasi }) {
  const bStarIdx = resolveStarIndex(brideStar);
  const gStarIdx = resolveStarIndex(groomStar);
  const bRasiIdx = resolveRasiIndex(brideRasi);
  const gRasiIdx = resolveRasiIndex(groomRasi);

  if (bStarIdx === -1 || gStarIdx === -1 || bRasiIdx === -1 || gRasiIdx === -1) {
    return {
      available: false,
      message: "Both members need a valid star (nakshatra) and rasi on their profile to calculate 10-Porutham.",
      total: null,
      max: 10,
      verdict: null,
      items: [],
    };
  }

  const items = [
    checkDinam(bStarIdx, gStarIdx),
    checkGana(bStarIdx, gStarIdx),
    checkMahendram(bStarIdx, gStarIdx),
    checkSthreeDeergham(bStarIdx, gStarIdx),
    checkYoni(bStarIdx, gStarIdx),
    checkRasi(bRasiIdx, gRasiIdx),
    checkRasiAdhipathi(bRasiIdx, gRasiIdx),
    checkVasyam(bRasiIdx, gRasiIdx),
    checkRajju(bStarIdx, gStarIdx),
    checkVedha(bStarIdx, gStarIdx),
  ];

  const total = items.filter((item) => item.matched).length;
  let verdict = "Low Match";
  if (total >= 8) verdict = "Excellent Match";
  else if (total >= 6) verdict = "Good Match";
  else if (total >= 4) verdict = "Average Match";

  return {
    available: true,
    total,
    max: 10,
    verdict,
    bride: { star: STARS[bStarIdx], rasi: RASIS[bRasiIdx] },
    groom: { star: STARS[gStarIdx], rasi: RASIS[gRasiIdx] },
    items,
  };
}
