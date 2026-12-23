import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { BadRequest } from "zodex-axon/errors";
import { ManualPaymentRequestModel } from "@root/databaseManagers/mongoose/index.js";
import { prisma } from "@root/prisma.js";
import { logger } from "@logger/logger.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";
import type { CreateManualPaymentRequestSchemaType } from "@schemas/admin/manualPayment.schema.js";
import { allocateReceivedAmount, roundMoney, type AllocatedGroup } from "./passPricing.helper.js";
import crypto from "crypto";

// ═══════════════════════════════════════════════════════════════════
// CREATE MANUAL PAYMENT REQUEST
//
// Admin creates a bulk payment request for users who paid offline.
// Request goes to PENDING status, MASTER_ADMIN must approve.
//
// Kashiyatra passes are sent as `groups` (users split by pass) plus the
// total amount actually received. The server records the list value
// (count x env price) and splits the received amount across groups by it.
// Zonal passes use the single-pass shape (users + passType + amount).
// ═══════════════════════════════════════════════════════════════════

interface ManualPaymentUser {
  userId: string;
  kyId: string;
  email: string;
}

type InvalidUser = ManualPaymentUser & { reason: string };

type StoredPassType = NonNullable<CreateManualPaymentRequestSchemaType["passType"]> | "MIXED";

/**
 * Check client-supplied users against Postgres. Returns DB values for valid
 * users and a reason for every invalid one.
 */
async function verifyUsers(users: ManualPaymentUser[]): Promise<{
  verified: Map<string, ManualPaymentUser>;
  invalid: InvalidUser[];
}> {
  const ids = [...new Set(users.map((u) => u.userId))];
  const dbUsers = await prisma.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, kyId: true, email: true, isSuspended: true },
  });
  const dbUserMap = new Map(dbUsers.map((u) => [u.id, u]));

  const verified = new Map<string, ManualPaymentUser>();
  const invalid: InvalidUser[] = [];

  for (const clientUser of users) {
    if (verified.has(clientUser.userId)) continue;
    const dbUser = dbUserMap.get(clientUser.userId);

    if (!dbUser) {
      invalid.push({ ...clientUser, reason: "User not found" });
    } else if (dbUser.isSuspended) {
      invalid.push({ ...clientUser, reason: "User is suspended" });
    } else if (
      !dbUser.kyId ||
      dbUser.kyId !== clientUser.kyId ||
      dbUser.email.toLowerCase() !== clientUser.email.toLowerCase()
    ) {
      invalid.push({ ...clientUser, reason: "kyId/email does not match user record" });
    } else {
      verified.set(dbUser.id, { userId: dbUser.id, kyId: dbUser.kyId, email: dbUser.email });
    }
  }

  return { verified, invalid };
}

/**
 * POST /admin/manual-payment/request
 *
 * Body (Kashiyatra passes):
 * - groups: Array<{ passType: YATRI|DARBAR|SWARNIM, users }>
 * - amount: total actually received, paymentMethod, bonafides? (none for CASH, at least one otherwise)
 *
 * Body (zonal passes):
 * - users, passType: ZONAL_SINGLE|ZONAL_MULTI, collegeSlug, amount, paymentMethod, bonafides?
 */
export const createManualPaymentRequest = catchAsync(
  async (
    req: VerifiedRequest<{ body: CreateManualPaymentRequestSchemaType }, AdminRequestWithVerifiedCreds>,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    const body = req.validatedData;
    const { paymentMethod } = body;
    const bonafides = paymentMethod === "CASH" ? [] : body.bonafides ?? [];
    const adminEmail = req.admin.email;
    const adminRole = req.admin.role;

    const adminUser = await prisma.user.findUnique({
      where: { id: req.admin.userId },
      select: { firstName: true, lastName: true },
    });
    const adminName = adminUser?.firstName
      ? `${adminUser.firstName}${adminUser.lastName ? ` ${adminUser.lastName}` : ""}`
      : null;

    // ─── Collect every user in the request ───────────────────────────
    const allClientUsers: ManualPaymentUser[] = body.groups
      ? body.groups.flatMap((g) => g.users)
      : body.users ?? [];

    if (allClientUsers.length === 0) {
      new BadRequest().handleResponse(res, { info: "At least one user is required" });
      return;
    }

    // Never trust client-supplied user objects.
    const { verified, invalid } = await verifyUsers(allClientUsers);
    if (invalid.length > 0) {
      logger.warn({
        msg: "Manual payment request rejected - invalid users",
        requestedBy: adminEmail,
        invalidCount: invalid.length,
      });
      new BadRequest().handleResponse(res, {
        info: "Some users are invalid. Fix or remove them and try again.",
        invalidUsers: invalid,
      });
      return;
    }

    // ─── Build the stored request ────────────────────────────────────
    let requestUsers: ManualPaymentUser[];
    let passType: StoredPassType;
    let collegeSlug: string | null = null;
    let amount: number;
    let expectedAmount: number | null = null;
    let groups: (AllocatedGroup & { users: ManualPaymentUser[] })[] | undefined;

    if (body.groups) {
      amount = roundMoney(body.amount!);
      const groupUsers = body.groups.map((g) => g.users.map((u) => verified.get(u.userId)!));
      const allocation = allocateReceivedAmount(
        body.groups.map((g, i) => ({ passType: g.passType, quantity: groupUsers[i]!.length })),
        amount,
      );
      groups = allocation.groups.map((g, i) => ({ ...g, users: groupUsers[i]! }));
      expectedAmount = allocation.expectedAmount;
      requestUsers = groups.flatMap((g) => g.users);
      passType = groups.length === 1 ? groups[0]!.passType : "MIXED";
    } else {
      // Single-pass shape: zonal passes (and older admin panels).
      requestUsers = [...verified.values()];
      passType = body.passType!;
      const isZonal = passType === "ZONAL_SINGLE" || passType === "ZONAL_MULTI";
      collegeSlug = isZonal ? body.collegeSlug ?? null : null;
      amount = body.amount!;
    }

    const requestId = `MPR-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

    const request = await ManualPaymentRequestModel.create({
      requestId,
      requestedBy: adminEmail,
      requestedByName: adminName,
      requestedByRole: adminRole,
      users: requestUsers,
      numberOfPasses: requestUsers.length,
      passType,
      collegeSlug,
      paymentMethod,
      amount,
      bonafides,
      ...(groups && { groups, expectedAmount }),
      status: "PENDING",
    });

    logger.info({
      msg: "Manual payment request created",
      requestId,
      requestedBy: adminEmail,
      numberOfPasses: requestUsers.length,
      passType,
      groups: groups?.length ?? 0,
      amount,
      expectedAmount,
    });

    new OkResponseStrategy().handleResponse(res, {
      info: "Manual payment request created successfully",
      request: {
        requestId: request.requestId,
        status: request.status,
        numberOfPasses: request.numberOfPasses,
        passType: request.passType,
        amount: request.amount,
        groups: groups ?? null,
        expectedAmount,
        createdAt: request.createdAt,
      },
    });
  },
);
