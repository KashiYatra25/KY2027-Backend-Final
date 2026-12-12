import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { BadRequest } from "zodex-axon/errors";
import { ManualPaymentRequestModel } from "@root/databaseManagers/mongoose/index.js";
import { prisma } from "@root/prisma.js";
import { logger } from "@logger/logger.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";
import crypto from "crypto";

// ═══════════════════════════════════════════════════════════════════
// CREATE MANUAL PAYMENT REQUEST
// 
// Admin creates a bulk payment request for users who paid offline.
// Request goes to PENDING status, MASTER_ADMIN must approve.
// ═══════════════════════════════════════════════════════════════════

interface ManualPaymentUser {
  userId: string;
  kyId: string;
  email: string;
}

interface CreateManualPaymentBody {
  users: ManualPaymentUser[];
  passType: "DARBAR" | "YATRI" | "SWARNIM" | "ZONAL_SINGLE" | "ZONAL_MULTI";
  collegeSlug?: string;
  paymentMethod: "UPI" | "NETBANKING" | "WALLET" | "CASH";
  amount: number;
  bonafides?: string[]; // R2 keys
}

/**
 * POST /admin/manual-payment/request
 * Create a manual payment request for bulk user passes
 * 
 * Body:
 * - users: Array<{ userId, kyId, email }>
 * - passType: "DARBAR" | "YATRI" | "SWARNIM" | "ZONAL_SINGLE" | "ZONAL_MULTI"
 * - collegeSlug?: string (required for zonal passes)
 * - paymentMethod: "UPI" | "NETBANKING" | "WALLET" | "CASH"
 * - amount: number
 * - bonafides?: string[] (R2 keys for uploaded files)
 */
export const createManualPaymentRequest = catchAsync(
  async (
    req: VerifiedRequest<{ body: CreateManualPaymentBody }, AdminRequestWithVerifiedCreds>,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    const { users, passType, collegeSlug, paymentMethod, amount, bonafides } = req.validatedData;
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

    // Validate users array
    if (!users || users.length === 0) {
      new BadRequest().handleResponse(res, {
        info: "At least one user is required",
      });
      return;
    }

    // Validate zonal passes require collegeSlug
    const isZonal = passType === "ZONAL_SINGLE" || passType === "ZONAL_MULTI";
    if (isZonal && !collegeSlug) {
      new BadRequest().handleResponse(res, {
        info: "College slug is required for zonal passes",
      });
      return;
    }

    // ─────────────────────────────────────────────────────────────────
    // Do not trust client-supplied user objects:
    // 1. Dedupe by userId
    // 2. Load users from Postgres by id
    // 3. Reject any that don't exist, are suspended, or whose kyId/email
    //    don't match the DB
    // 4. Store DB values only
    // ─────────────────────────────────────────────────────────────────
    const dedupedUsers = [...new Map(users.map((u) => [u.userId, u])).values()];
    const dedupedIds = dedupedUsers.map((u) => u.userId);

    const dbUsers = await prisma.user.findMany({
      where: { id: { in: dedupedIds } },
      select: { id: true, kyId: true, email: true, isSuspended: true },
    });
    const dbUserMap = new Map(dbUsers.map((u) => [u.id, u]));

    const invalidUsers: Array<{ userId: string; kyId: string; email: string; reason: string }> = [];
    const verifiedUsers: ManualPaymentUser[] = [];

    for (const clientUser of dedupedUsers) {
      const dbUser = dbUserMap.get(clientUser.userId);

      if (!dbUser) {
        invalidUsers.push({ ...clientUser, reason: "User not found" });
        continue;
      }
      if (dbUser.isSuspended) {
        invalidUsers.push({ ...clientUser, reason: "User is suspended" });
        continue;
      }
      if (
        !dbUser.kyId ||
        dbUser.kyId !== clientUser.kyId ||
        dbUser.email.toLowerCase() !== clientUser.email.toLowerCase()
      ) {
        invalidUsers.push({ ...clientUser, reason: "kyId/email does not match user record" });
        continue;
      }

      verifiedUsers.push({ userId: dbUser.id, kyId: dbUser.kyId, email: dbUser.email });
    }

    if (invalidUsers.length > 0) {
      logger.warn({
        msg: "Manual payment request rejected - invalid users",
        requestedBy: adminEmail,
        invalidCount: invalidUsers.length,
      });
      new BadRequest().handleResponse(res, {
        info: "Some users are invalid. Fix or remove them and try again.",
        invalidUsers,
      });
      return;
    }

    // Generate unique request ID
    const requestId = `MPR-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    // Create the request
    const request = await ManualPaymentRequestModel.create({
      requestId,
      requestedBy: adminEmail,
      requestedByName: adminName,
      requestedByRole: adminRole,
      users: verifiedUsers,
      numberOfPasses: verifiedUsers.length,
      passType,
      collegeSlug: isZonal ? collegeSlug : null,
      paymentMethod,
      amount,
      bonafides: bonafides || [],
      status: "PENDING",
    });

    logger.info({
      msg: "Manual payment request created",
      requestId,
      requestedBy: adminEmail,
      numberOfPasses: verifiedUsers.length,
      passType,
      amount,
    });

    new OkResponseStrategy().handleResponse(res, {
      info: "Manual payment request created successfully",
      request: {
        requestId: request.requestId,
        status: request.status,
        numberOfPasses: request.numberOfPasses,
        passType: request.passType,
        amount: request.amount,
        createdAt: request.createdAt,
      },
    });
  },
);
