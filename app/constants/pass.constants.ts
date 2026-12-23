// ═══════════════════════════════════════════════════════════════════
// PASS & TEAM CONSTANTS (single source of truth)
//
// Pass names, the zonal purchase naming scheme and the team size cap used to
// be written out separately in the webhooks, the revenue endpoint, the manual
// payment emails and the schemas. Define them here and import them.
// ═══════════════════════════════════════════════════════════════════

// ─── Kashiyatra (main fest) passes ──────────────────────────────────

/** Display name of each main fest pass, keyed by the manual-payment enum value. */
export const MAIN_PASS_LABELS = {
  YATRI: "Yatri Pass",
  DARBAR: "Darbar Pass",
  SWARNIM: "Swarnim Pass",
} as const;

/**
 * Normalise any stored main-fest pass name ("SWARNIM", "Swarnim Pass",
 * "swarnim pass") to its display label. Unknown names are returned trimmed.
 */
export function normalizeMainPassName(passType: string | null | undefined): string {
  if (!passType) return "Unknown";
  const key = passType.trim().toUpperCase().replace(/\s+PASS$/, "");
  return (MAIN_PASS_LABELS as Record<string, string>)[key] ?? passType.trim();
}

// ─── Zonal passes ───────────────────────────────────────────────────

/** Every zonal Purchase record's passType starts with this word. */
export const ZONAL_PURCHASE_PREFIX = "Zonals";

export type ZonalPassType = "SINGLE_EVENT" | "MULTI_EVENT";

const ZONAL_PASS_TYPE_LABELS: Record<ZonalPassType, string> = {
  SINGLE_EVENT: "Single Event",
  MULTI_EVENT: "Multi Event",
};

/** e.g. ("ogi", "MULTI_EVENT") -> "Zonals OGI - Multi Event" (stored in Purchase.passType). */
export function zonalPurchasePassType(college: string, passType: ZonalPassType | string): string {
  const label = ZONAL_PASS_TYPE_LABELS[passType as ZonalPassType] ?? passType;
  return `${ZONAL_PURCHASE_PREFIX} ${college.toUpperCase()} - ${label}`;
}

/** Same, with a trailing "Pass" for emails and invoices. */
export function zonalPassDisplayName(college: string, passType: ZonalPassType | string): string {
  return `${zonalPurchasePassType(college, passType)} Pass`;
}

/** Matches any zonal Purchase.passType (used to keep zonals out of main fest logic). */
export const ZONAL_PURCHASE_PASS_TYPE_REGEX = new RegExp(`^${ZONAL_PURCHASE_PREFIX} `);

// ─── Teams ──────────────────────────────────────────────────────────

/**
 * Largest team (creator included) that can be created. Also used as the
 * "no limit" upper bound for events whose rulebook gives no maximum.
 * Must be >= the largest rulebook team (Bliss: 40).
 */
export const MAX_TEAM_SIZE = 50;
