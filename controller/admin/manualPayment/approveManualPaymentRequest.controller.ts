import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { BadRequest, NotFound } from "zodex-axon/errors";
import { prisma } from "@root/prisma.js";
import {
  ManualPaymentRequestModel,
  PurchaseModel,
  ZonalUserCollegeModel,
} from "@root/databaseManagers/mongoose/index.js";
import { queueManualPaymentRequestStatusEmail } from "@services/queue/emailQueue.service.js";
import { queueManualPaymentExport, queueZonalRegistrationExport } from "@services/queue/sheetsQueue.service.js";
import { invalidateProfileCache } from "@services/redis/entityCache.service.js";
import { env } from "@lib/env/environment.js";
import { logger } from "@logger/logger.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";
import { findManualPaymentRequestor } from "./requestorLookup.helper.js";
import { MAIN_PASS_LABELS } from "@constants/pass.constants.js";
import {
  describeRequestPasses,
  mainPassAllocations,
  splitAmount,
  toPurchasePaymentMethod,
} from "./passPricing.helper.js";
import type {
  ApproveManualPaymentRequestSchemaType,
  ManualPaymentRequestIdParamRequestSchemaType,
} from "@schemas/admin/manualPayment.schema.js";

// ═══════════════════════════════════════════════════════════════════
// APPROVE MANUAL PAYMENT REQUEST
// 
// MASTER_ADMIN approves a pending manual payment request.
// Creates purchase records for all users in the request.
// Sends email notification to the requestor.
// ═══════════════════════════════════════════════════════════════════

// Pass type display names
const PASS_TYPE_NAMES: Record<string, string> = {
  ...MAIN_PASS_LABELS,
  ZONAL_SINGLE: "Zonal Single Event Pass",
  ZONAL_MULTI: "Zonal Multi Event Pass",
};

/**
 * POST /admin/manual-payment/requests/:requestId/approve
 * Approve a manual payment request (MASTER_ADMIN only)
 * 
 * Body:
 * - note?: string (optional approval note)
 */
export const approveManualPaymentRequest = catchAsync(
  async (
    req: VerifiedRequest<
      { body: ApproveManualPaymentRequestSchemaType; params: ManualPaymentRequestIdParamRequestSchemaType },
      AdminRequestWithVerifiedCreds
    >,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    const { requestId } = req.validatedParams;
    const { note } = req.validatedData || {};
    const adminEmail = req.admin.email;
    const adminRole = req.admin.role;

    // Look up admin's name from User table
    const adminUser = await prisma.user.findUnique({
      where: { id: req.admin.userId },
      select: { firstName: true, lastName: true },
    });
    const adminName = adminUser?.firstName 
      ? `${adminUser.firstName}${adminUser.lastName ? ` ${adminUser.lastName}` : ""}` 
      : null;

    // ─────────────────────────────────────────────────────────────────
    // Atomically claim the request: only one concurrent approve/reject
    // can flip PENDING → APPROVED. Only the winner processes users.
    // ─────────────────────────────────────────────────────────────────
    const processedAt = new Date();
    const request = await ManualPaymentRequestModel.findOneAndUpdate(
      { requestId, status: "PENDING" },
      {
        $set: {
          status: "APPROVED",
          processedBy: adminEmail,
          processedByName: adminName,
          processedByRole: adminRole,
          processedAt,
          processNote: note || null,
        },
      },
      { new: true },
    );

    if (!request) {
      const existing = await ManualPaymentRequestModel.findOne({ requestId })
        .select("status")
        .lean();

      if (!existing) {
        new NotFound().handleResponse(res, {
          info: "Manual payment request not found",
        });
        return;
      }

      new BadRequest().handleResponse(res, {
        info: `Request is already ${String(existing.status).toLowerCase()}`,
      });
      return;
    }

    const isZonal = request.passType === "ZONAL_SINGLE" || request.passType === "ZONAL_MULTI";

    // Process each user
    const processedUsers: string[] = [];
    const errors: string[] = [];

    const recordError = (kyId: string, userId: string, err: unknown) => {
      const errorMsg = err instanceof Error ? err.message : "Unknown error";
      errors.push(`${kyId}: ${errorMsg}`);
      logger.error({
        msg: "Error processing user in manual payment approval",
        userId,
        kyId,
        error: errorMsg,
      });
    };

    if (isZonal && request.collegeSlug) {
      const zonalPassType = request.passType === "ZONAL_MULTI" ? "MULTI_EVENT" : "SINGLE_EVENT";
      const shares = splitAmount(request.amount, request.users.length);

      for (const [index, user] of request.users.entries()) {
        try {
          const eventLimit = request.passType === "ZONAL_MULTI" ? -1 : 1;
          const share = shares[index] ?? 0;

          const zonalDoc = await ZonalUserCollegeModel.findOneAndUpdate(
            { userId: user.userId, collegeSlug: request.collegeSlug },
            {
              $push: {
                passes: {
                  passType: zonalPassType,
                  amount: share,
                  paymentStatus: "completed",
                  paymentSource: "manual",
                  purchasedAt: new Date(),
                },
              },
              $set: {
                eventLimit,
                userSnapshot: {
                  email: user.email,
                  kyId: user.kyId,
                },
              },
            },
            { upsert: true, new: true },
          );

          const latestPass = zonalDoc?.passes?.[zonalDoc.passes.length - 1];
          queueZonalRegistrationExport({
            registrationId: `${String(zonalDoc?._id ?? user.userId)}-${String(latestPass?._id ?? Date.now())}`,
            kyId: user.kyId,
            email: user.email,
            collegeSlug: request.collegeSlug,
            passType: zonalPassType,
            amount: share,
            paymentSource: "manual",
            paymentId: "",
            purchasedAt: new Date().toISOString(),
          }).catch((err) => {
            logger.warn("Failed to queue manual zonal Sheets export", {
              kyId: user.kyId,
              error: err instanceof Error ? err.message : String(err),
            });
          });

          // NOTE: Zonal passes must NOT set isPaidUser. isPaidUser grants
          // access to main Kashiyatra fest events; a zonal pass only grants
          // access to that college's zonal events (via ZonalUserCollege).

          // Invalidate cached profile so the new zonal pass shows up
          await invalidateProfileCache(user.userId);
          processedUsers.push(user.kyId);
        } catch (err) {
          recordError(user.kyId, user.userId, err);
        }
      }
    } else {
      // Kashiyatra passes: each user gets their own group's pass and share.
      const purchasePaymentMethod = toPurchasePaymentMethod(request.paymentMethod);

      for (const { user, passType, amountPaid } of mainPassAllocations(request)) {
        try {
          const passName = PASS_TYPE_NAMES[passType] ?? passType;
          const purchase = await PurchaseModel.create({
            userId: user.userId,
            source: "manual_other",
            passType: passName,
            amountPaid,
            status: "VERIFIED",
            manualVerification: {
              paymentMethod: purchasePaymentMethod,
              verifiedBy: adminEmail,
              verifiedAt: new Date(),
            },
            userSnapshot: {
              email: user.email,
              kyId: user.kyId,
            },
          });

          // Update user's isPaidUser status (and read phone for Sheets export)
          const updatedUser = await prisma.user.update({
            where: { id: user.userId },
            data: { isPaidUser: true },
            select: { phone: true },
          });

          queueManualPaymentExport({
            purchaseId: String(purchase._id),
            kyId: user.kyId,
            email: user.email,
            phone: updatedUser.phone ?? "",
            passType: passName,
            amountPaid: purchase.amountPaid,
            source: "manual_other",
            paymentMethod: purchasePaymentMethod,
            verifiedBy: adminEmail,
            bookingId: "",
            paymentId: "",
            verifiedAt: new Date().toISOString(),
          }).catch((err) => {
            logger.warn("Failed to queue manual payment Sheets export", {
              purchaseId: String(purchase._id),
              kyId: user.kyId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
          // Invalidate cached profile so user sees updated isPaidUser status
          await invalidateProfileCache(user.userId);
          processedUsers.push(user.kyId);
        } catch (err) {
          recordError(user.kyId, user.userId, err);
        }
      }
    }

    // Get requestor's info to send email notification
    // (request status was already set atomically when claiming above)
    try {
      const requestor = await findManualPaymentRequestor(request.requestedBy);

      if (requestor) {
        const { firstName, lastName, email } = requestor;
        const requestorName = firstName 
          ? `${firstName} ${lastName ?? ""}`.trim()
          : email.split("@")[0] ?? "User";

        await queueManualPaymentRequestStatusEmail({
          requestorName,
          requestorEmail: email,
          requestId,
          status: "APPROVED",
          passType: describeRequestPasses(request, PASS_TYPE_NAMES),
          numberOfUsers: request.users.length,
          totalAmount: request.amount,
          processedBy: adminEmail,
          processNote: note || null,
          dashboardUrl: env.CLIENT_ADMIN_PANEL_ORIGIN + "/manual-payments",
        });
      }
    } catch (emailError) {
      // Don't fail the request if email queuing fails
      logger.error({
        msg: "Failed to queue approval email",
        requestId,
        error: emailError instanceof Error ? emailError.message : "Unknown error",
      });
    }

    logger.info({
      msg: "Manual payment request approved",
      requestId,
      approvedBy: adminEmail,
      processedUsers: processedUsers.length,
      errors: errors.length,
    });

    new OkResponseStrategy().handleResponse(res, {
      info: "Manual payment request approved",
      request: {
        requestId,
        status: "APPROVED",
        processedAt: processedAt.toISOString(),
        processNote: note || null,
      },
      summary: {
        totalUsers: request.users.length,
        processed: processedUsers.length,
        errors: errors.length,
        errorDetails: errors.length > 0 ? errors : undefined,
      },
    });
  },
);
