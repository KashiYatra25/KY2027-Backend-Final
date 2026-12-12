import type { Request, Response } from "express";
import type { UpdateWithAggregationPipeline } from "mongoose";
import { prisma } from "@root/prisma.js";
import { ZonalUserCollegeModel, PurchaseModel } from "@root/databaseManagers/mongoose/index.js";
import type { ZonalUserCollegeDoc } from "@root/databaseManagers/mongoose/zonals/index.js";
import { queuePassesInvoiceEmail } from "@services/queue/emailQueue.service.js";
import { queueZonalRegistrationExport } from "@services/queue/sheetsQueue.service.js";
import { env } from "@lib/env/environment.js";
import { logger } from "@logger/logger.js";
import { metrics } from "@services/metrics/index.js";

// ═══════════════════════════════════════════════════════════════════
// ZONALS KONFHUB WEBHOOK HANDLER
// 
// Same pattern as main KonfHub webhook:
// - Keywords in env map ticket name to college + pass type
// - Each college has its own SINGLE and MULTI keywords
// ═══════════════════════════════════════════════════════════════════

// Parse a comma-separated keyword env var into a lowercased string[]
function parseKeywords(raw: string): string[] {
  return raw
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length > 0);
}

// College keyword configs from env
const RGIPT_SINGLE_KEYWORDS = parseKeywords(env.KONFHUB_ZONALS_RGIPT_SINGLE_KEYWORDS);
const RGIPT_MULTI_KEYWORDS = parseKeywords(env.KONFHUB_ZONALS_RGIPT_MULTI_KEYWORDS);
const OGI_SINGLE_KEYWORDS = parseKeywords(env.KONFHUB_ZONALS_OGI_SINGLE_KEYWORDS);
const OGI_MULTI_KEYWORDS = parseKeywords(env.KONFHUB_ZONALS_OGI_MULTI_KEYWORDS);

/**
 * Attendee data extracted from KonfHub webhook
 */
interface ZonalAttendee {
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
}

/**
 * Map KonfHub ticket name to college and pass type
 * Same pattern as main webhook's mapTicketToPassDetails
 */
function mapTicketToZonalDetails(ticketName: string): { college: string; passType: "SINGLE_EVENT" | "MULTI_EVENT" } | null {
  const ticketLower = ticketName.toLowerCase();

  // RGIPT
  if (RGIPT_MULTI_KEYWORDS.some((kw) => ticketLower.includes(kw))) {
    return { college: "rgipt", passType: "MULTI_EVENT" };
  }
  if (RGIPT_SINGLE_KEYWORDS.some((kw) => ticketLower.includes(kw))) {
    return { college: "rgipt", passType: "SINGLE_EVENT" };
  }

  // OGI
  if (OGI_MULTI_KEYWORDS.some((kw) => ticketLower.includes(kw))) {
    return { college: "ogi", passType: "MULTI_EVENT" };
  }
  if (OGI_SINGLE_KEYWORDS.some((kw) => ticketLower.includes(kw))) {
    return { college: "ogi", passType: "SINGLE_EVENT" };
  }

  return null;
}

/**
 * Find user by KY ID or email
 */
async function findUserByAttendee(attendee: ZonalAttendee) {
  // Try matching by KY_ID first
  if (attendee.kyId) {
    const userByKyId = await prisma.user.findUnique({
      where: { kyId: attendee.kyId },
      select: { id: true, email: true },
    });
    if (userByKyId) {
      return { user: userByKyId, matchedBy: "ky_id" as const };
    }
    
    logger.warn({
      msg: "Zonals webhook: attendee provided invalid KY_ID",
      kyId: attendee.kyId,
      attendeeEmail: attendee.email,
    });
  }

  // Fallback to email match
  const userByEmail = await prisma.user.findUnique({
    where: { email: attendee.email.toLowerCase() },
    select: { id: true, email: true },
  });
  
  if (userByEmail) {
    return { user: userByEmail, matchedBy: "email" as const };
  }

  return null;
}

/**
 * MongoDB duplicate key error (E11000)
 */
function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Idempotently add a pass (keyed by bookingId) to the {userId, collegeSlug} doc.
 *
 * 1. If a doc for this user+college already contains the bookingId -> already
 *    processed, nothing is written (passWasAdded = false).
 * 2. Otherwise run the pipeline update with filter
 *    {userId, collegeSlug, "passes.paymentId": {$ne: bookingId}} and upsert.
 * 3. If that upsert hits E11000 (a concurrent webhook inserted the same
 *    {userId, collegeSlug} doc, or recorded this same booking, between our
 *    read and write), retry once WITHOUT upsert. If the retry matches nothing,
 *    the booking was recorded concurrently -> treat as already processed.
 *
 * Never upserts when the booking is already recorded, so KonfHub retries can no
 * longer trigger the unique {userId, collegeSlug} index (E11000 -> 500 loop).
 */
async function addZonalPassIdempotent(
  userId: string,
  collegeSlug: string,
  bookingId: string,
  pipeline: UpdateWithAggregationPipeline,
): Promise<{ doc: ZonalUserCollegeDoc; passWasAdded: boolean }> {
  const alreadyRecorded = await ZonalUserCollegeModel.findOne({
    userId,
    collegeSlug,
    "passes.paymentId": bookingId,
  });
  if (alreadyRecorded) {
    return { doc: alreadyRecorded, passWasAdded: false };
  }

  const filter = {
    userId,
    collegeSlug,
    "passes.paymentId": { $ne: bookingId }, // Only if this payment not already recorded
  };

  try {
    const doc = await ZonalUserCollegeModel.findOneAndUpdate(filter, pipeline, {
      upsert: true,
      returnDocument: "after",
      updatePipeline: true, // Mongoose 9 rejects array (pipeline) updates without this
    });
    if (doc) {
      return { doc, passWasAdded: true };
    }
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    logger.warn({
      msg: "Zonals webhook: E11000 on pass upsert (concurrent insert), retrying without upsert",
      userId,
      collegeSlug,
      bookingId,
    });
  }

  // Retry once without upsert: the doc now exists
  const retried = await ZonalUserCollegeModel.findOneAndUpdate(filter, pipeline, {
    returnDocument: "after",
    updatePipeline: true,
  });
  if (retried) {
    return { doc: retried, passWasAdded: true };
  }

  // Filter didn't match: the booking was recorded by the concurrent request
  const existing = await ZonalUserCollegeModel.findOne({
    userId,
    collegeSlug,
    "passes.paymentId": bookingId,
  });
  if (existing) {
    return { doc: existing, passWasAdded: false };
  }

  throw new Error(
    `Zonals webhook: could not record pass for booking ${bookingId} (no doc matched after retry)`,
  );
}

/**
 * Build the aggregation pipeline that appends `newPass` and updates eventLimit.
 * eventLimit: MULTI_EVENT always wins (-1), SINGLE only sets 1 if currently 0/missing.
 */
function buildAddPassPipeline(
  newPass: Record<string, unknown>,
  passType: "SINGLE_EVENT" | "MULTI_EVENT",
  snapshot?: Record<string, unknown>,
): UpdateWithAggregationPipeline {
  const pipeline: UpdateWithAggregationPipeline = [
    // $literal so values from the webhook (e.g. a string starting with "$")
    // are never interpreted as field paths / expressions
    { $set: { passes: { $concatArrays: [{ $ifNull: ["$passes", []] }, [{ $literal: newPass }]] } } },
    {
      $set: {
        eventLimit:
          passType === "MULTI_EVENT"
            ? -1
            : { $cond: [{ $eq: [{ $ifNull: ["$eventLimit", 0] }, 0] }, 1, "$eventLimit"] },
        registeredEvents: { $ifNull: ["$registeredEvents", []] },
        // Pipeline upserts don't get Mongoose's createdAt timestamp automatically
        createdAt: { $ifNull: ["$createdAt", "$$NOW"] },
      },
    },
  ];
  if (snapshot) {
    pipeline.push({ $set: { userSnapshot: { $ifNull: ["$userSnapshot", { $literal: snapshot }] } } });
  }
  return pipeline;
}

/**
 * Idempotent Purchase record (keyed by konfhub.bookingId, $setOnInsert only).
 * Safe to run on every retry.
 */
async function upsertZonalPurchase(
  attendee: ZonalAttendee,
  college: string,
  passType: "SINGLE_EVENT" | "MULTI_EVENT",
  webhookId: string,
  eventAt: Date,
  userId: string,
  userEmail: string,
  matchedBy: "ky_id" | "email" | "unmatched",
) {
  await PurchaseModel.findOneAndUpdate(
    { "konfhub.bookingId": attendee.bookingId },
    {
      $setOnInsert: {
        userId,
        source: "konfhub",
        passType: `Zonals ${college.toUpperCase()} - ${passType === "MULTI_EVENT" ? "Multi Event" : "Single Event"}`,
        amountPaid: attendee.ticketPrice, // Rupees (ticket price), same unit as all UIs
        currency: attendee.currency,
        status: "VERIFIED",
        benefits: {
          festivalEntry: true,
          allDaysAccess: passType === "MULTI_EVENT",
        },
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
          registeredAt: eventAt,
          matchedBy,
        },
        userSnapshot: {
          email: userEmail,
          name: attendee.name,
          phone: attendee.phone,
          kyId: attendee.kyId,
        },
      },
    },
    { upsert: true }
  );
}

/**
 * Handle registration event - idempotent per bookingId.
 */
async function handleRegistration(
  attendee: ZonalAttendee,
  college: string,
  passType: "SINGLE_EVENT" | "MULTI_EVENT",
  webhookId: string,
  eventAt: Date
) {
  const logContext = {
    webhookId,
    bookingId: attendee.bookingId,
    attendeeEmail: attendee.email,
    ticketName: attendee.ticketName,
    college,
    passType,
  };

  // Build the pass object
  const newPass = {
    passType,
    amount: attendee.ticketPrice,
    paymentStatus: "completed" as const,
    paymentId: attendee.bookingId,
    paymentSource: "konfhub" as const,
    ticketUrl: attendee.ticketUrl,
    invoiceUrl: attendee.invoiceUrl,
    purchasedAt: eventAt,
  };

  // Find user
  const matchResult = await findUserByAttendee(attendee);
  
  if (!matchResult) {
    logger.warn({
      msg: "Zonals webhook: could not match attendee to user",
      webhookStatus: "unmatched",
      ...logContext,
      kyId: attendee.kyId,
    });
    
    // Store with unmatched prefix for manual review
    const userId = `unmatched:${attendee.email}`;

    const { passWasAdded } = await addZonalPassIdempotent(
      userId,
      college,
      attendee.bookingId,
      buildAddPassPipeline(newPass, passType),
    );

    // Purchase record for admin visibility (idempotent, runs on retries too)
    await upsertZonalPurchase(attendee, college, passType, webhookId, eventAt, userId, attendee.email, "unmatched");

    if (!passWasAdded) {
      logger.info({ msg: "Zonals webhook: booking already processed (unmatched)", webhookStatus: "repeat", ...logContext });
      return { success: true, skipped: true, reason: "already_processed" };
    }

    return { success: true, matched: false, passType };
  }

  const { user, matchedBy } = matchResult;

  const { doc: result, passWasAdded } = await addZonalPassIdempotent(
    user.id,
    college,
    attendee.bookingId,
    buildAddPassPipeline(newPass, passType, {
      email: user.email,
      name: attendee.name,
      phone: attendee.phone,
      kyId: attendee.kyId,
    }),
  );

  // ═══════════════════════════════════════════════════════════════════
  // CREATE PURCHASE RECORD
  // So zonals purchases appear in the user's purchase history alongside
  // main KY passes. Idempotent ($setOnInsert keyed by bookingId), so it
  // also runs on retries in case a previous attempt failed after the pass
  // write but before the purchase write.
  // ═══════════════════════════════════════════════════════════════════
  await upsertZonalPurchase(attendee, college, passType, webhookId, eventAt, user.id, user.email, matchedBy);

  if (!passWasAdded) {
    // Already processed: no duplicate confirmation email
    logger.info({ msg: "Zonals webhook: booking already processed", webhookStatus: "repeat", userId: user.id, ...logContext });
    return { success: true, skipped: true, reason: "already_processed" };
  }

  // Queue Google Sheets export for the newly persisted zonal pass
  if (result) {
    prisma.user
      .findUnique({
        where: { id: user.id },
        select: { kyId: true, phone: true },
      })
      .then((dbUser) =>
        queueZonalRegistrationExport({
          registrationId: `${result._id.toString()}-${attendee.bookingId}`,
          kyId: dbUser?.kyId || attendee.kyId || "",
          email: user.email,
          phone: dbUser?.phone || attendee.phone || "",
          collegeSlug: college,
          passType,
          amount: attendee.ticketPrice,
          paymentSource: "konfhub",
          paymentId: attendee.bookingId,
          purchasedAt: eventAt.toISOString(),
        })
      )
      .catch((err) => {
        logger.error({
          msg: "Failed to queue zonal registration export",
          error: err instanceof Error ? err.message : String(err),
          ...logContext,
        });
      });
  }

  // ═══════════════════════════════════════════════════════════════════
  // QUEUE CONFIRMATION EMAIL
  // Only when the pass was newly added by this request.
  // ═══════════════════════════════════════════════════════════════════
  const userName = attendee.name || "Attendee";
  const registeredDate = eventAt.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const passDisplayName = `Zonals ${college.toUpperCase()} - ${passType === "MULTI_EVENT" ? "Multi Event Pass" : "Single Event Pass"}`;

  await queuePassesInvoiceEmail({
    userName,
    email: user.email,
    invoiceUrl: attendee.invoiceUrl || "",
    orderDetails: {
      orderId: attendee.bookingId,
      paidAt: registeredDate,
      items: [
        {
          passName: passDisplayName,
          quantity: 1,
          unitPrice: attendee.ticketPrice,
        },
      ],
      subtotal: attendee.ticketPrice,
      totalAmount: attendee.amountPaid,
      viewPassUrl: attendee.ticketUrl || "https://kashiyatra.org/zonals",
    },
  });

  logger.info({
    msg: "Zonals webhook: pass added successfully",
    webhookStatus: "processed",
    userId: user.id,
    matchedBy,
    eventLimit: result.eventLimit,
    totalPasses: result.passes.length,
    ...logContext,
  });

  return { success: true, matched: true, userId: user.id, matchedBy, passType };
}

/**
 * Handle cancel event.
 * - Marks the matching zonal pass as "refunded"
 * - Recomputes eventLimit from remaining completed passes
 *   (any completed MULTI_EVENT -> -1, else any completed SINGLE_EVENT -> 1, else 0)
 * - registeredEvents are NOT removed (admins decide what to do with them)
 * - Marks the matching Purchase as CANCELLED
 * - Never touches isPaidUser (zonal passes never grant it)
 * Idempotent: re-running yields the same state.
 */
async function handleCancellation(attendee: ZonalAttendee, webhookId: string, eventAt: Date) {
  const logContext = {
    webhookId,
    bookingId: attendee.bookingId,
    attendeeEmail: attendee.email,
  };

  const bookingId = attendee.bookingId;

  const completedOfType = (type: "SINGLE_EVENT" | "MULTI_EVENT") => ({
    $anyElementTrue: [
      {
        $map: {
          input: { $ifNull: ["$passes", []] },
          as: "p",
          in: {
            $and: [
              { $eq: ["$$p.paymentStatus", "completed"] },
              { $eq: ["$$p.passType", type] },
            ],
          },
        },
      },
    ],
  });

  const zonalDoc = bookingId
    ? await ZonalUserCollegeModel.findOneAndUpdate(
        { "passes.paymentId": bookingId },
        [
          {
            $set: {
              passes: {
                $map: {
                  input: "$passes",
                  as: "p",
                  in: {
                    $cond: [
                      { $eq: ["$$p.paymentId", { $literal: bookingId }] },
                      { $mergeObjects: ["$$p", { paymentStatus: "refunded" }] },
                      "$$p",
                    ],
                  },
                },
              },
            },
          },
          {
            $set: {
              eventLimit: {
                $switch: {
                  branches: [
                    { case: completedOfType("MULTI_EVENT"), then: -1 },
                    { case: completedOfType("SINGLE_EVENT"), then: 1 },
                  ],
                  default: 0,
                },
              },
            },
          },
        ],
        { returnDocument: "after", updatePipeline: true },
      )
    : null;

  const purchase = bookingId
    ? await PurchaseModel.findOneAndUpdate(
        { "konfhub.bookingId": bookingId },
        {
          $set: {
            status: "CANCELLED",
            "konfhub.cancelledAt": eventAt,
          },
        },
        { returnDocument: "after" },
      )
    : null;

  if (!zonalDoc && !purchase) {
    logger.warn({ msg: "Zonals webhook: cancellation for unknown booking", webhookStatus: "failed", ...logContext });
    return { success: false, error: "Booking not found" };
  }

  if (!zonalDoc) {
    logger.warn({
      msg: "Zonals webhook: cancellation - Purchase cancelled but no zonal pass found for booking",
      webhookStatus: "processed",
      purchaseUserId: purchase?.userId,
      ...logContext,
    });
  }
  if (!purchase) {
    logger.warn({
      msg: "Zonals webhook: cancellation - zonal pass refunded but no Purchase found for booking",
      webhookStatus: "processed",
      ...logContext,
    });
  }

  logger.info({
    msg: "Zonals webhook: cancellation processed (pass refunded, registeredEvents kept)",
    webhookStatus: "processed",
    userId: zonalDoc?.userId ?? purchase?.userId,
    collegeSlug: zonalDoc?.collegeSlug,
    newEventLimit: zonalDoc?.eventLimit,
    registeredEventsKept: zonalDoc?.registeredEvents.length,
    ...logContext,
  });

  return {
    success: true,
    cancelled: true,
    collegeSlug: zonalDoc?.collegeSlug,
    eventLimit: zonalDoc?.eventLimit,
  };
}

/**
 * Main webhook handler
 */
export const handleZonalsKonfhubWebhook = async (
  req: Request,
  res: Response
): Promise<void> => {
  // Extract basic info for logging (no PII)
  const rawBody = req.body as Record<string, unknown>;
  const webhookId = String(rawBody.Id || "");
  const rawEventType = String(rawBody["Event Type"] || "").toLowerCase().trim();
  
  logger.info({ 
    msg: "Zonals KonfHub webhook received",
    webhookId,
    eventType: rawEventType,
  });
  
  try {
    const eventAt = new Date(Number(rawBody["Event At"]) || Date.now());
    
    // Extract attendee details - same structure as main webhook
    const data = rawBody.Data as Record<string, unknown> | undefined;
    const details = (data?.["Attendee Details"] || {}) as Record<string, unknown>;
    const ticketDetails = (details["Ticket Details"] || {}) as Record<string, unknown>;
    const amountDetails = (details["Amount Details"] || {}) as Record<string, unknown>;
    
    const attendee: ZonalAttendee = {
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
    };

    logger.info({
      msg: "Zonals webhook processing",
      webhookId,
      eventType: rawEventType,
      bookingId: attendee.bookingId,
      ticketName: attendee.ticketName,
    });

    // Cancellations (same event type parsing as main webhook)
    if (rawEventType === "cancel" || rawEventType === "cancelled") {
      const cancelResult = await handleCancellation(attendee, webhookId, eventAt);
      if (cancelResult.success) {
        metrics.recordWebhook("accepted", "zonal");
      }
      logger.info({ msg: "Zonals KonfHub webhook processed", webhookId, eventType: "cancel", result: cancelResult });
      res.status(200).json({ webhookId, ...cancelResult });
      return;
    }

    // Otherwise only process registration events
    if (rawEventType !== "registration") {
      logger.info({ msg: "Zonals webhook: ignoring event type", webhookId, rawEventType });
      res.status(200).json({ webhookId, status: "ignored", event_type: rawEventType });
      return;
    }

    // Map ticket name to college + pass type (same pattern as main webhook)
    const zonalDetails = mapTicketToZonalDetails(attendee.ticketName);
    
    if (!zonalDetails) {
      logger.error({
        msg: "Zonals webhook: unknown ticket name, cannot determine college/pass type",
        webhookId,
        ticketName: attendee.ticketName,
        hint: "Add keywords to KONFHUB_ZONALS_<COLLEGE>_SINGLE_KEYWORDS or KONFHUB_ZONALS_<COLLEGE>_MULTI_KEYWORDS env vars",
      });
      res.status(400).json({ 
        webhookId,
        success: false,
        error: "Unknown ticket name - college/pass type mapping not found",
        ticketName: attendee.ticketName,
      });
      return;
    }

    const { college, passType } = zonalDetails;
    
    const result = await handleRegistration(attendee, college, passType, webhookId, eventAt);

    // Record metrics (if not a repeat)
    if (!result.skipped) {
      metrics.recordWebhook("accepted", "zonal");
      metrics.recordPayment("zonal", attendee.amountPaid);
    } else {
      metrics.recordWebhook("repeat", "zonal");
    }

    logger.info({
      msg: "Zonals KonfHub webhook processed",
      webhookId,
      college,
      passType,
      result,
    });

    res.status(200).json({
      webhookId,
      college,
      passType,
      ...result,
    });
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    
    // Record failed webhook
    metrics.recordWebhook("failed", "zonal");
    
    logger.error({
      msg: "Zonals KonfHub webhook: error processing",
      webhookStatus: "failed",
      webhookId,
      error: errorMsg,
      stack: error instanceof Error ? error.stack : undefined,
    });

    // Return 500 for transient errors so KonfHub retries
    // Pass writes are idempotent per bookingId, so retries are safe
    res.status(500).json({
      webhookId,
      success: false,
      error: "Internal server error - please retry",
    });
  }
};
