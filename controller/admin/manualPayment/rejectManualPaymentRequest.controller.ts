import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { BadRequest, NotFound } from "zodex-axon/errors";
import { prisma } from "@root/prisma.js";
import { ManualPaymentRequestModel } from "@root/databaseManagers/mongoose/index.js";
import { queueManualPaymentRequestStatusEmail } from "@services/queue/emailQueue.service.js";
import { env } from "@lib/env/environment.js";
import { logger } from "@logger/logger.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";
import { findManualPaymentRequestor } from "./requestorLookup.helper.js";
import { MAIN_PASS_LABELS } from "@constants/pass.constants.js";
import { describeRequestPasses } from "./passPricing.helper.js";
import type {
  RejectManualPaymentRequestSchemaType,
  ManualPaymentRequestIdParamRequestSchemaType,
} from "@schemas/admin/manualPayment.schema.js";

// ═══════════════════════════════════════════════════════════════════
// REJECT MANUAL PAYMENT REQUEST
// 
// MASTER_ADMIN rejects a pending manual payment request.
// Sends email notification to the requestor.
// ═══════════════════════════════════════════════════════════════════

// Pass type display names
const PASS_TYPE_NAMES: Record<string, string> = {
  ...MAIN_PASS_LABELS,
  ZONAL_SINGLE: "Zonal Single Event Pass",
  ZONAL_MULTI: "Zonal Multi Event Pass",
};

/**
 * POST /admin/manual-payment/requests/:requestId/reject
 * Reject a manual payment request (MASTER_ADMIN only)
 * 
 * Body:
 * - reason: string (rejection reason, required)
 */
export const rejectManualPaymentRequest = catchAsync(
  async (
    req: VerifiedRequest<
      { body: RejectManualPaymentRequestSchemaType; params: ManualPaymentRequestIdParamRequestSchemaType },
      AdminRequestWithVerifiedCreds
    >,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    const { requestId } = req.validatedParams;
    const { reason } = req.validatedData;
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
    // can flip PENDING → REJECTED.
    // ─────────────────────────────────────────────────────────────────
    const processedAt = new Date();
    const request = await ManualPaymentRequestModel.findOneAndUpdate(
      { requestId, status: "PENDING" },
      {
        $set: {
          status: "REJECTED",
          processedBy: adminEmail,
          processedByName: adminName,
          processedByRole: adminRole,
          processedAt,
          processNote: reason.trim(),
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

    // Get requestor's info to send email notification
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
          status: "REJECTED",
          passType: describeRequestPasses(request, PASS_TYPE_NAMES),
          numberOfUsers: request.users.length,
          totalAmount: request.amount,
          processedBy: adminEmail,
          rejectionReason: reason.trim(),
          dashboardUrl: env.CLIENT_ADMIN_PANEL_ORIGIN + "/manual-payments",
        });
      }
    } catch (emailError) {
      // Don't fail the request if email queuing fails
      logger.error({
        msg: "Failed to queue rejection email",
        requestId,
        error: emailError instanceof Error ? emailError.message : "Unknown error",
      });
    }

    logger.info({
      msg: "Manual payment request rejected",
      requestId,
      rejectedBy: adminEmail,
      reason: reason.trim(),
    });

    new OkResponseStrategy().handleResponse(res, {
      info: "Manual payment request rejected",
      request: {
        requestId,
        status: "REJECTED",
        processedAt: processedAt.toISOString(),
        processNote: reason.trim(),
      },
    });
  },
);
