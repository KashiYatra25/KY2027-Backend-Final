import type { Request, Response } from "express";
import { prisma } from "@root/prisma.js";
import { PurchaseModel, MAIN_FEST_PURCHASE_FILTER } from "@root/databaseManagers/mongoose/index.js";
import { queuePassesInvoiceEmail } from "@services/queue/emailQueue.service.js";
import { queueWebsitePaymentExport } from "@services/queue/sheetsQueue.service.js";
import { env } from "@lib/env/environment.js";
import { logger } from "@logger/logger.js";
import { invalidateProfileCache } from "@root/services/redis/entityCache.service.js";
import { metrics } from "@services/metrics/index.js";
import { MAIN_PASS_LABELS } from "@constants/pass.constants.js";

/**
 * Normalize a ticket name for robust comparison:
 * lowercase, trim, and collapse all internal whitespace to single spaces.
 * e.g. "  Darbar   Pass " -> "darbar pass"
 */
function normalizeTicketName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

// ─────────────────────────────────────────────────────────────────────
// PASS TIERS — the three internal tiers and their benefit bundles.
// ─────────────────────────────────────────────────────────────────────
type PassTier = "darbar" | "swarnim" | "yatri";

const PASS_TIERS = {
  darbar: {
    passType: MAIN_PASS_LABELS.DARBAR,
    benefits: {
      festivalEntry: true,
      allDaysAccess: true,
      proNiteAccess: true,
      proNiteSeating: "vip" as const,
      welcomeKit: true,
      tshirt: true,
      merchandise: true,
      mealsIncluded: 6,
      refreshments: true,
      backstageAccess: true,
      workshopAccess: true,
      meetAndGreet: true,
    },
  },
  swarnim: {
    passType: MAIN_PASS_LABELS.SWARNIM,
    benefits: {
      festivalEntry: true,
      allDaysAccess: true,
      proNiteAccess: true,
      proNiteSeating: "priority" as const,
      welcomeKit: true,
      tshirt: true,
      mealsIncluded: 3,
      refreshments: true,
      workshopAccess: true,
    },
  },
  yatri: {
    passType: MAIN_PASS_LABELS.YATRI,
    benefits: {
      festivalEntry: true,
      allDaysAccess: true,
      proNiteAccess: true,
      proNiteSeating: "general" as const,
      welcomeKit: true,
    },
  },
} as const;

/**
 * Build an exact ticket-name -> tier map from env.
 * Format: "Darbar Pass=darbar;Swarnim Pass=swarnim;Yatri Pass=yatri"
 * Keys are stored lowercased/trimmed for case-insensitive exact matching.
 */
function parseTierMap(raw: string): Map<string, PassTier> {
  const map = new Map<string, PassTier>();
  for (const entry of raw.split(";")) {
    const [name, tier] = entry.split("=");
    const key = name ? normalizeTicketName(name) : "";
    const value = tier?.trim().toLowerCase();
    if (key && (value === "darbar" || value === "swarnim" || value === "yatri")) {
      map.set(key, value);
    }
  }
  return map;
}

const TICKET_TIER_MAP = parseTierMap(env.KONFHUB_TICKET_TIER_MAP);

// ═══════════════════════════════════════════════════════════════════
// KONFHUB WEBHOOK HANDLER
// Receives notifications from KonfHub for pass purchases
// ═══════════════════════════════════════════════════════════════════

/**
 * Attendee data extracted from KonfHub webhook
 */
export interface KonfHubAttendee {
  bookingId: string;
  name: string;
  email: string;
  phone: string | null;
  kyId: string | null;
  ticketName: string;
  ticketPrice: number;
  amountPaid: number;
  currency: string;
  paymentId: string | null;
  ticketUrl: string | null;
  invoiceUrl: string | null;
  teamName: string | null;
  parentBookingId: string | null;
  buyerEmail: string | null;
}

/**
 * Map a KonfHub ticket name to our pass tier + benefits.
 *
 * Resolution order:
 *   1. EXACT ticket-name match (KONFHUB_TICKET_TIER_MAP) — the only match.
 *   2. Yatri tier — final default when there is no exact match.
 *
 * NOTE: matching is EXACT only (after case/whitespace normalization).
 * No partial/substring matching — a ticket name must match a mapped name
 * exactly, otherwise it falls through to the Yatri default.
 */
function mapTicketToPassDetails(ticketName: string) {
  const normalized = normalizeTicketName(ticketName);

  // Exact normalized name match — the ONLY way to resolve a specific tier.
  const exactTier = TICKET_TIER_MAP.get(normalized);
  if (exactTier) {
    logger.debug({ msg: "Ticket tier resolved", ticketName, via: "exact", tier: exactTier });
    return PASS_TIERS[exactTier];
  }

  // No exact match → default (logged so unmapped names are visible).
  logger.warn({
    msg: "Ticket tier unresolved (no exact match) — defaulting to Yatri",
    ticketName,
    normalized,
  });
  return PASS_TIERS.yatri;
}

/**
 * Find our user from KonfHub attendee data
 * Priority: 1. KY_ID (custom form field) 2. email match
 */
async function findUserByAttendee(attendee: KonfHubAttendee) {
  // Try matching by KY_ID first (custom form field)
  if (attendee.kyId) {
    const userByKyId = await prisma.user.findUnique({
      where: { kyId: attendee.kyId },
      select: { id: true, email: true, firstName: true, lastName: true, phone: true, kyId: true, college: true },
    });
    if (userByKyId) {
      return { user: userByKyId, matchedBy: "ky_id" as const };
    }
    
    logger.warn({
      msg: "KonfHub attendee provided invalid KY_ID",
      kyId: attendee.kyId,
      attendeeEmail: attendee.email,
    });
  }

  // Fallback to email match
  const userByEmail = await prisma.user.findUnique({
    where: { email: attendee.email.toLowerCase() },
    select: { id: true, email: true, firstName: true, lastName: true, phone: true, kyId: true, college: true },
  });
  
  if (userByEmail) {
    return { user: userByEmail, matchedBy: "email" as const };
  }

  return null;
}

/**
 * Handle registration event
 * Creates purchase record and marks user as paid
 */
async function handleRegistration(
  attendee: KonfHubAttendee,
  webhookId: string,
  eventAt: Date,
  rawPayload: unknown
) {
  const logContext = {
    webhookId,
    bookingId: attendee.bookingId,
    attendeeEmail: attendee.email,
    ticketName: attendee.ticketName,
  };

  // Check if we already processed this booking
  const existingPurchase = await PurchaseModel.findOne({
    "konfhub.bookingId": attendee.bookingId,
  });
  
  if (existingPurchase) {
    metrics.recordWebhook("repeat", "main");
    logger.info({ msg: "KonfHub webhook: booking already processed", webhookStatus: "repeat", ...logContext });
    return { success: true, skipped: true, reason: "already_processed" };
  }

  // Map ticket name to pass details
  const { passType, benefits } = mapTicketToPassDetails(attendee.ticketName);

  // Find matching user in our system
  const matchResult = await findUserByAttendee(attendee);
  
  if (!matchResult) {
    logger.warn({
      msg: "KonfHub webhook: could not match attendee to user",
      webhookStatus: "unmatched",
      ...logContext,
      kyId: attendee.kyId,
    });
    
    // Still create purchase record for manual review
    await PurchaseModel.create({
      userId: "UNMATCHED",
      source: "konfhub",
      passType,
      amountPaid: attendee.amountPaid,
      currency: attendee.currency,
      benefits,
      status: "VERIFIED", // KonfHub payment is already verified
      konfhub: {
        webhookId,
        bookingId: attendee.bookingId,
        attendeeEmail: attendee.email,
        attendeeName: attendee.name,
        attendeePhone: attendee.phone,
        ticketName: attendee.ticketName,
        ticketPrice: attendee.ticketPrice,
        paymentId: attendee.paymentId,
        ticketUrl: attendee.ticketUrl,
        invoiceUrl: attendee.invoiceUrl,
        teamName: attendee.teamName,
        registeredAt: eventAt,
        matchedBy: "unmatched",
        rawPayload,
      },
      userSnapshot: {
        email: attendee.email,
        name: attendee.name,
        phone: attendee.phone,
      },
    });
    
    return { success: true, matched: false, passType };
  }

  const { user, matchedBy } = matchResult;

  // Create purchase record
  const purchase = await PurchaseModel.create({
    userId: user.id,
    source: "konfhub",
    passType,
    amountPaid: attendee.amountPaid,
    currency: attendee.currency,
    benefits,
    status: "VERIFIED",
    konfhub: {
      webhookId,
      bookingId: attendee.bookingId,
      attendeeEmail: attendee.email,
      attendeeName: attendee.name,
      attendeePhone: attendee.phone,
      ticketName: attendee.ticketName,
      ticketPrice: attendee.ticketPrice,
      paymentId: attendee.paymentId,
      ticketUrl: attendee.ticketUrl,
      invoiceUrl: attendee.invoiceUrl,
      teamName: attendee.teamName,
      registeredAt: eventAt,
      matchedBy,
      rawPayload,
    },
    userSnapshot: {
      email: user.email,
      name: `${user.firstName || ""} ${user.lastName || ""}`.trim() || attendee.name,
      phone: user.phone || attendee.phone,
      kyId: user.kyId,
      college: user.college,
    },
  });

  queueWebsitePaymentExport({
    purchaseId: String(purchase._id),
    kyId: user.kyId ?? "",
    email: user.email,
    phone: user.phone || attendee.phone || "",
    passType,
    amountPaid: attendee.amountPaid,
    source: "konfhub",
    paymentMethod: "konfhub",
    verifiedBy: "konfhub_webhook",
    bookingId: attendee.bookingId,
    paymentId: attendee.paymentId ?? "",
    verifiedAt: eventAt.toISOString(),
  }).catch((err) => {
    logger.warn("Failed to queue website payment Sheets export", {
      purchaseId: String(purchase._id),
      kyId: user.kyId,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  // Mark user as paid (best-effort - Purchase is source of truth)
  // If this fails, the purchase is still recorded and reconciliation will fix it
  try {
    await prisma.user.update({
      where: { id: user.id },
      data: { isPaidUser: true },
    });
    await invalidateProfileCache(user.id);
  } catch (prismaError) {
    // CRITICAL: Log for reconciliation - purchase exists but isPaidUser not set
    logger.error({
      msg: "RECONCILE_NEEDED: Purchase created but isPaidUser update failed",
      userId: user.id,
      userEmail: user.email,
      passType,
      error: prismaError instanceof Error ? prismaError.message : String(prismaError),
      ...logContext,
    });
    // Don't throw - the purchase is recorded, reconciliation script will fix this
  }

  // Queue confirmation email with data matching the template
  const userName = `${user.firstName || ""} ${user.lastName || ""}`.trim() || attendee.name;
  const registeredDate = eventAt.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  
  await queuePassesInvoiceEmail({
    userName,
    email: user.email,
    invoiceUrl: attendee.invoiceUrl || "",
    orderDetails: {
      // Template expects these exact field names
      orderId: attendee.bookingId,
      paidAt: registeredDate,
      items: [
        {
          passName: passType,
          quantity: 1,
          unitPrice: attendee.ticketPrice,
        },
      ],
      subtotal: attendee.ticketPrice,
      totalAmount: attendee.amountPaid,
      viewPassUrl: attendee.ticketUrl || "https://kashiyatra.in/profile",
    },
  });

  // Record payment metrics
  metrics.recordPayment("main", attendee.amountPaid);

  logger.info({
    msg: "KonfHub webhook: registration successful",
    webhookStatus: "processed",
    userId: user.id,
    matchedBy,
    passType,
    amountPaid: attendee.amountPaid,
    ...logContext,
  });

  return { success: true, matched: true, userId: user.id, matchedBy, passType };
}

/**
 * Handle cancel event
 * Updates purchase status and potentially revokes paid status
 */
async function handleCancellation(attendee: KonfHubAttendee, webhookId: string, eventAt: Date) {
  const logContext = {
    webhookId,
    bookingId: attendee.bookingId,
    attendeeEmail: attendee.email,
  };

  const purchase = await PurchaseModel.findOneAndUpdate(
    { "konfhub.bookingId": attendee.bookingId },
    {
      status: "CANCELLED",
      "konfhub.cancelledAt": eventAt,
    },
    { new: true }
  );

  if (!purchase) {
    logger.warn({ msg: "KonfHub webhook: cancellation for unknown booking", webhookStatus: "failed", ...logContext });
    return { success: false, error: "Purchase not found" };
  }

  // Check if user has any other active MAIN FEST purchases.
  // Zonal purchases are excluded: they never grant isPaidUser.
  if (purchase.userId !== "UNMATCHED") {
    const otherActivePurchases = await PurchaseModel.countDocuments({
      userId: purchase.userId,
      status: { $in: ["VERIFIED", "CHECKED_IN"] },
      _id: { $ne: purchase._id },
      ...MAIN_FEST_PURCHASE_FILTER,
    });

    // If no other active purchases, revoke paid status
    if (otherActivePurchases === 0) {
      await prisma.user.update({
        where: { id: purchase.userId },
        data: { isPaidUser: false },
      });
      await invalidateProfileCache(purchase.userId);
      logger.info({
        msg: "KonfHub webhook: revoked paid status (no active purchases)",
        webhookStatus: "processed",
        userId: purchase.userId,
        ...logContext,
      });
    }
  }

  logger.info({ msg: "KonfHub webhook: cancellation processed", webhookStatus: "processed", ...logContext });
  return { success: true };
}

/**
 * Handle check_in event
 */
async function handleCheckIn(attendee: KonfHubAttendee, webhookId: string, eventAt: Date) {
  const purchase = await PurchaseModel.findOneAndUpdate(
    { "konfhub.bookingId": attendee.bookingId },
    {
      status: "CHECKED_IN",
      "konfhub.checkedInAt": eventAt,
      "checkIn.checkedInAt": eventAt,
    },
    { new: true }
  );

  if (!purchase) {
    logger.warn({
      msg: "KonfHub webhook: check-in for unknown booking",
      webhookStatus: "failed",
      webhookId,
      bookingId: attendee.bookingId,
    });
    return { success: false, error: "Purchase not found" };
  }

  logger.info({
    msg: "KonfHub webhook: check-in processed",
    webhookStatus: "processed",
    webhookId,
    bookingId: attendee.bookingId,
    userId: purchase.userId,
  });

  return { success: true };
}

/**
 * Handle check_out event
 */
async function handleCheckOut(attendee: KonfHubAttendee, webhookId: string, eventAt: Date) {
  const purchase = await PurchaseModel.findOneAndUpdate(
    { "konfhub.bookingId": attendee.bookingId },
    {
      status: "CHECKED_OUT",
      "konfhub.checkedOutAt": eventAt,
      "checkIn.checkedOutAt": eventAt,
    },
    { new: true }
  );

  if (!purchase) {
    logger.warn({
      msg: "KonfHub webhook: check-out for unknown booking",
      webhookStatus: "failed",
      webhookId,
      bookingId: attendee.bookingId,
    });
    return { success: false, error: "Purchase not found" };
  }

  logger.info({
    msg: "KonfHub webhook: check-out processed",
    webhookStatus: "processed",
    webhookId,
    bookingId: attendee.bookingId,
    userId: purchase.userId,
  });

  return { success: true };
}

/**
 * Main webhook handler
 */
export const handleKonfhubWebhook = async (
  req: Request,
  res: Response
) => {
  // Extract basic info for logging (no PII)
  const rawBody = req.body as Record<string, unknown>;
  const webhookId = String(rawBody.Id || "");
  const rawEventType = String(rawBody["Event Type"] || "").toLowerCase().trim();
  
  logger.info({ 
    msg: "KonfHub webhook received",
    webhookId,
    eventType: rawEventType,
  });
  
  try {
    // Parse raw body
    const rawBody = req.body as Record<string, unknown>;
    
    const webhookId = String(rawBody.Id || "");
    const rawEventType = String(rawBody["Event Type"] || "").toLowerCase().trim();
    const eventAt = new Date(Number(rawBody["Event At"]) || Date.now());
    
    // Normalize event type
    let eventType: "registration" | "cancel" | "check_in" | "check_out" | "unknown" = "unknown";
    if (rawEventType === "registration") eventType = "registration";
    else if (rawEventType === "cancel" || rawEventType === "cancelled") eventType = "cancel";
    else if (rawEventType === "check_in" || rawEventType === "checkin") eventType = "check_in";
    else if (rawEventType === "check_out" || rawEventType === "checkout") eventType = "check_out";
    
    // Extract attendee details
    const data = rawBody.Data as Record<string, unknown> | undefined;
    const details = (data?.["Attendee Details"] || {}) as Record<string, unknown>;
    const ticketDetails = (details["Ticket Details"] || {}) as Record<string, unknown>;
    const amountDetails = (details["Amount Details"] || {}) as Record<string, unknown>;
    
    const attendee: KonfHubAttendee = {
      bookingId: String(details["Booking Id"] || ""),
      name: String(details["Name"] || ""),
      email: String(details["Email Address"] || ""),
      phone: details["Phone Number"] ? String(details["Phone Number"]) : null,
      kyId: (() => {
        const raw = details[env.KONFHUB_KY_ID_FIELD];
        return raw && String(raw).trim() ? String(raw).trim() : null;
      })(),
      ticketName: String(ticketDetails["Ticket Name"] || ""),
      ticketPrice: Number(ticketDetails["Ticket Price"] || 0),
      amountPaid: Number(amountDetails["Amount Paid"] || 0),
      currency: String(amountDetails["Currency"] || "INR"),
      paymentId: String(details["payment_id"] || amountDetails["Payment ID"] || "") || null,
      ticketUrl: details["Ticket URL"] ? String(details["Ticket URL"]) : null,
      invoiceUrl: details["Invoice URL"] ? String(details["Invoice URL"]) : null,
      teamName: details["Team Name"] ? String(details["Team Name"]) : null,
      parentBookingId: details["Parent Booking Id"] ? String(details["Parent Booking Id"]) : null,
      buyerEmail: details["Buyer Email"] ? String(details["Buyer Email"]) : null,
    };

    logger.info({
      msg: "KonfHub webhook received",
      webhookId,
      eventType,
      bookingId: attendee.bookingId,
      attendeeEmail: attendee.email,
      ticketName: attendee.ticketName,
    });

    let result;
    
    switch (eventType) {
      case "registration":
        result = await handleRegistration(attendee, webhookId, eventAt, rawBody);
        break;
      case "cancel":
        result = await handleCancellation(attendee, webhookId, eventAt);
        break;
      case "check_in":
        result = await handleCheckIn(attendee, webhookId, eventAt);
        break;
      case "check_out":
        result = await handleCheckOut(attendee, webhookId, eventAt);
        break;
      default:
        logger.warn({ msg: "Unknown event type", rawEventType });
        result = { success: true, note: `Unknown event type: ${rawEventType}` };
    }

    logger.info({
      msg: "KonfHub webhook processed",
      webhookId,
      eventType,
      result,
    });

    // Record webhook accepted (if not a repeat)
    if (!("skipped" in result && result.skipped)) {
      metrics.recordWebhook("accepted", "main");
    }

    res.status(200).json({
      webhookId,
      ...result,
    });
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    
    // Record failed webhook
    metrics.recordWebhook("failed", "main");
    
    logger.error({
      msg: "KonfHub webhook: error processing",
      webhookStatus: "failed",
      webhookId,
      error: errorMsg,
      stack: error instanceof Error ? error.stack : undefined,
    });

    // Return 500 for transient errors so KonfHub retries
    // The idempotency check (unique bookingId) prevents duplicate processing
    res.status(500).json({
      webhookId,
      success: false,
      error: "Internal server error - please retry",
    });
  }
};
