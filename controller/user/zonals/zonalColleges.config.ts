// ═══════════════════════════════════════════════════════════════════
// ZONAL COLLEGES CONFIG (shared)
//
// Static college config - matches frontend config
// (KY2027-Frontend/components/pages/zonals/config/zonals.config.ts).
// Used by GET /zonals/colleges and by zonal event registration validation.
// This is static config data for now - could move to DB later.
// ═══════════════════════════════════════════════════════════════════

export type ZonalCollegeStatus = "upcoming" | "registration-open" | "completed";

export interface ZonalCollegeConfig {
  slug: string;
  name: string;
  shortName: string;
  city: string;
  state: string;
  venue: string;
  date: string;
  status: ZonalCollegeStatus;
  passes: { type: "SINGLE_EVENT" | "MULTI_EVENT"; price: number; description: string }[];
  events: { slug: string; name: string; category: string }[];
  prizeDistribution: { first: string; second: string; participation?: string };
}

export const ZONAL_COLLEGES: ZonalCollegeConfig[] = [
  {
    slug: "rgipt",
    name: "Rajiv Gandhi Institute of Petroleum Technology",
    shortName: "RGIPT",
    city: "Amethi",
    state: "Uttar Pradesh",
    venue: "TBD",
    date: "2027-01-15",
    status: "completed",
    passes: [
      {
        type: "SINGLE_EVENT",
        price: 400,
        description: "Register for any 1 event of your choice",
      },
      {
        type: "MULTI_EVENT",
        price: 550,
        description: "Register for unlimited events",
      },
    ],
    // Must match KY2027-Frontend components/pages/zonals/config/zonals.config.ts
    // (RGIPT_EVENTS). Registration rejects any slug not listed here.
    events: [
      { slug: "solo-group-dance", name: "Solo & Group Dance", category: "DANCE" },
      { slug: "abhivyakti", name: "Abhivyakti", category: "ART" },
      { slug: "film-fever", name: "Film Fever", category: "ART" },
      { slug: "canvas-of-imagination", name: "Canvas of Imagination", category: "ART" },
      { slug: "mono-act", name: "Mono Act", category: "THEATRE" },
      { slug: "mr-ms-rgipt", name: "Mr. & Ms. RGIPT", category: "PERSONALITY" },
      { slug: "nukkad-natak", name: "Nukkad Natak", category: "THEATRE" },
      { slug: "debate", name: "Debate", category: "LITERARY" },
      { slug: "quiz", name: "Quiz", category: "LITERARY" },
      { slug: "words-of-wonder", name: "Words of Wonder", category: "LITERARY" },
      { slug: "solo-instrumental-music", name: "Solo Instrumental & Solo Music", category: "MUSIC" },
      // Older event slugs no longer shown on the site; kept so existing
      // registrations under them stay valid.
      { slug: "paper-costume-design", name: "Paper Costume Design", category: "ART" },
      { slug: "face-painting", name: "Face Painting", category: "ART" },
      { slug: "sketching", name: "Sketching", category: "ART" },
      { slug: "open-mic", name: "Open Mic", category: "MUSIC" },
    ],
    prizeDistribution: {
      first: "35%",
      second: "25%",
    },
  },
  {
    slug: "ogi",
    name: "Oriental Group of Institutions",
    shortName: "OGI",
    city: "Bhopal",
    state: "Madhya Pradesh",
    venue: "TBD",
    date: "2026-12-16",
    status: "registration-open",
    passes: [
      {
        type: "SINGLE_EVENT",
        price: 299,
        description: "Register for any 1 event of your choice",
      },
      {
        type: "MULTI_EVENT",
        price: 499,
        description: "Register for unlimited events",
      },
    ],
    // Must match KY2027-Frontend zonals.config.ts (OGI events).
    events: [
      { slug: "solo-dance", name: "Solo Dance", category: "DANCE" },
      { slug: "paper-costume-design", name: "Paper Costume Design", category: "ART" },
      { slug: "solo-music", name: "Solo Music", category: "MUSIC" },
      { slug: "solo-instrumental", name: "Solo Instrumental", category: "MUSIC" },
      { slug: "mono-act", name: "Mono Act", category: "THEATRE" },
      { slug: "mr-ms-oriental", name: "Mr. & Ms. Oriental", category: "PERSONALITY" },
      { slug: "group-dance", name: "Group Dance", category: "DANCE" },
      { slug: "debate", name: "Debate", category: "LITERARY" },
      { slug: "quiz", name: "Quiz", category: "LITERARY" },
      { slug: "open-mic", name: "Open Mic", category: "MUSIC" },
      { slug: "face-painting", name: "Face Painting", category: "ART" },
      { slug: "sketching", name: "Sketching", category: "ART" },
      { slug: "nukkad-natak", name: "Nukkad Natak", category: "THEATRE" },
    ],
    prizeDistribution: {
      first: "100% fee waiver (main KY)",
      second: "50% fee waiver (main KY)",
      participation: "10% off + certificate + musical eve",
    },
  },
];

export function getZonalCollege(collegeSlug: string): ZonalCollegeConfig | undefined {
  return ZONAL_COLLEGES.find((c) => c.slug === collegeSlug);
}
