import { env } from "@lib/env/environment.js";
import { MAIN_PASS_LABELS } from "@constants/pass.constants.js";

// ═══════════════════════════════════════════════════════════════════
// MANUAL PAYMENT PRICING
//
// Kashiyatra pass prices come from env (PASS_PRICE_*), so they can be
// changed without a code change. Group totals are always computed here on
// the server; amounts sent by the client are never trusted.
// ═══════════════════════════════════════════════════════════════════

export type MainPassType = keyof typeof MAIN_PASS_LABELS; // "YATRI" | "DARBAR" | "SWARNIM"
export const MAIN_PASS_TYPES = Object.keys(MAIN_PASS_LABELS) as MainPassType[];

export function getMainPassPrices(): Record<MainPassType, number> {
  return {
    YATRI: env.PASS_PRICE_YATRI,
    DARBAR: env.PASS_PRICE_DARBAR,
    SWARNIM: env.PASS_PRICE_SWARNIM,
  };
}

/** Round to paise (2 decimals). */
export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface AllocatedGroup {
  passType: MainPassType;
  quantity: number;
  /** List price per pass (from env). */
  unitPrice: number;
  /** quantity x unitPrice. */
  subtotal: number;
  /** This group's share of the amount actually received. */
  total: number;
}

/**
 * The admin enters the total amount actually received for the whole request
 * (e.g. a CA or bulk discount is already taken off). Split that amount across
 * groups in proportion to their list price, so revenue per pass stays
 * realistic. Parts add up exactly to `amount` (to the paisa).
 */
export function allocateReceivedAmount(
  groups: { passType: MainPassType; quantity: number }[],
  amount: number,
): { groups: AllocatedGroup[]; expectedAmount: number } {
  const prices = getMainPassPrices();
  const priced = groups.map((g) => ({
    passType: g.passType,
    quantity: g.quantity,
    unitPrice: prices[g.passType],
    subtotal: roundMoney(prices[g.passType] * g.quantity),
  }));
  const expectedAmount = roundMoney(priced.reduce((sum, g) => sum + g.subtotal, 0));
  const amountPaise = Math.round(amount * 100);

  // Weight each group by its list subtotal (fall back to head count if all prices are 0).
  const weights = priced.map((g) => (expectedAmount > 0 ? g.subtotal : g.quantity));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map((w) => (weightSum > 0 ? (amountPaise * w) / weightSum : 0));
  const floors = exact.map(Math.floor);
  let leftover = amountPaise - floors.reduce((a, b) => a + b, 0);
  // Largest remainder first, so the parts sum exactly to the amount.
  const order = exact.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((x, y) => y.r - x.r);
  for (const { i } of order) {
    if (leftover <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    leftover--;
  }

  return {
    groups: priced.map((g, i) => ({ ...g, total: (floors[i] ?? 0) / 100 })),
    expectedAmount,
  };
}

/**
 * Split a group total across its members so the parts add up exactly to the
 * total (any leftover paise go to the first members).
 */
export function splitAmount(total: number, parts: number): number[] {
  if (parts <= 0) return [];
  const totalPaise = Math.round(total * 100);
  const base = Math.floor(totalPaise / parts);
  const remainder = totalPaise - base * parts;
  return Array.from({ length: parts }, (_, i) => (base + (i < remainder ? 1 : 0)) / 100);
}

/** Map the request's payment method to the Purchase.manualVerification enum. */
export function toPurchasePaymentMethod(method: string): "upi" | "bank_transfer" | "cash" | "other" {
  switch (method) {
    case "UPI":
      return "upi";
    case "NETBANKING":
      return "bank_transfer";
    case "CASH":
      return "cash";
    default:
      return "other";
  }
}

// ─── Reading requests (old and new shapes) ─────────────────────────

interface RequestUserLike {
  userId: string;
  kyId: string;
  email: string;
}

interface RequestGroupLike {
  passType: string;
  users: RequestUserLike[];
  total: number;
}

interface RequestLike {
  passType: string;
  users: RequestUserLike[];
  amount: number;
  groups?: RequestGroupLike[] | null;
}

export interface MainPassAllocation {
  user: RequestUserLike;
  passType: string;
  amountPaid: number;
}

/**
 * One entry per user: which Kashiyatra pass they get and their share.
 * Grouped requests split each group's total within that group; older
 * single-pass requests split the request amount evenly.
 */
export function mainPassAllocations(request: RequestLike): MainPassAllocation[] {
  if (request.groups && request.groups.length > 0) {
    return request.groups.flatMap((g) => {
      const shares = splitAmount(g.total, g.users.length);
      return g.users.map((user, i) => ({ user, passType: g.passType, amountPaid: shares[i] ?? 0 }));
    });
  }
  const shares = splitAmount(request.amount, request.users.length);
  return request.users.map((user, i) => ({ user, passType: request.passType, amountPaid: shares[i] ?? 0 }));
}

/** Human summary for emails, e.g. "Swarnim Pass x25, Darbar Pass x25". */
export function describeRequestPasses(request: RequestLike, names: Record<string, string>): string {
  if (request.groups && request.groups.length > 0) {
    return request.groups.map((g) => `${names[g.passType] ?? g.passType} x${g.users.length}`).join(", ");
  }
  return names[request.passType] ?? request.passType;
}
