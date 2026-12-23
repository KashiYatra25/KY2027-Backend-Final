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

export type DiscountType = "NONE" | "PERCENT" | "FLAT";

export function getMainPassPrices(): Record<MainPassType, number> {
  return {
    YATRI: env.PASS_PRICE_YATRI,
    DARBAR: env.PASS_PRICE_DARBAR,
    SWARNIM: env.PASS_PRICE_SWARNIM,
  };
}

export interface GroupDiscountInput {
  type: "PERCENT" | "FLAT";
  value: number;
  reason?: string | undefined;
}

export interface PricedGroup {
  passType: MainPassType;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  discountType: DiscountType;
  discountValue: number;
  discountAmount: number;
  discountReason: string | null;
  total: number;
}

/** Round to paise (2 decimals). */
export function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Price one group: quantity x unit price, minus an optional discount.
 * Returns an error message instead of a group if the discount is invalid.
 */
export function priceGroup(
  passType: MainPassType,
  quantity: number,
  discount: GroupDiscountInput | undefined,
): { group: PricedGroup } | { error: string } {
  const unitPrice = getMainPassPrices()[passType];
  const subtotal = roundMoney(unitPrice * quantity);
  const label = MAIN_PASS_LABELS[passType];

  let discountType: DiscountType = "NONE";
  let discountValue = 0;
  let discountAmount = 0;

  if (discount && discount.value > 0) {
    discountType = discount.type;
    discountValue = discount.value;
    if (discount.type === "PERCENT") {
      if (discount.value > 100) return { error: `${label}: percentage discount cannot exceed 100%` };
      discountAmount = roundMoney((subtotal * discount.value) / 100);
    } else {
      if (discount.value > subtotal) {
        return { error: `${label}: discount ₹${discount.value} is more than the group subtotal ₹${subtotal}` };
      }
      discountAmount = roundMoney(discount.value);
    }
  }

  return {
    group: {
      passType,
      quantity,
      unitPrice,
      subtotal,
      discountType,
      discountValue,
      discountAmount,
      discountReason: discountType === "NONE" ? null : discount?.reason?.trim() || null,
      total: roundMoney(subtotal - discountAmount),
    },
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
