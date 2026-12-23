import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { BadRequest } from "zodex-axon/errors";
import { ManualPaymentRequestModel } from "@root/databaseManagers/mongoose/index.js";
import { prisma } from "@root/prisma.js";
import { logger } from "@logger/logger.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";
import type { CreateManualPaymentRequestSchemaType } from "@schemas/admin/manualPayment.schema.js";
import { priceGroup, roundMoney, type PricedGroup } from "./passPricing.helper.js";
import crypto from "crypto";

// ═══════════════════════════════════════════════════════════════════
// CREATE MANUAL PAYMENT REQUEST
//
// Admin creates a bulk payment request for users who paid offline.
// Request goes to PENDING status, MASTER_ADMIN must approve.
//
// Kashiyatra passes are sent as `groups` (each with its own pass and an
// optional discount); the server prices every group from env pass prices.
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
 * - groups: Array<{ passType: YATRI|DARBAR|SWARNIM, users, discount?: { type: PERCENT|FLAT, value, reason? } }>
 * - paymentMethod, bonafides? (none for CASH, at least one otherwise)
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
    let groups: (PricedGroup & { users: ManualPaymentUser[] })[] | undefined;

    if (body.groups) {
      groups = [];
      for (const g of body.groups) {
        const groupUsers = g.users.map((u) => verified.get(u.userId)!);
        const priced = priceGroup(g.passType, groupUsers.length, g.discount);
        if ("error" in priced) {
          new BadRequest().handleResponse(res, { info: priced.error });
          return;
        }
        groups.push({ ...priced.group, users: groupUsers });
      }
      requestUsers = groups.flatMap((g) => g.users);
      passType = groups.length === 1 ? groups[0]!.passType : "MIXED";
      amount = roundMoney(groups.reduce((sum, g) => sum + g.total, 0));
    } else {
      // Single-pass shape: zonal passes (and older admin panels).
      requestUsers = [...verified.values()];
      passType = body.passType!;
      const isZonal = passType === "ZONAL_SINGLE" || passType === "ZONAL_MULTI";
      collegeSlug = isZonal ? body.collegeSlug ?? null : null;
      if (isZonal) {
        amount = body.amount!;
      } else {
        // Older admin panels send a Kashiyatra pass without groups: still
        // price it on the server (count x env price); the client amount is ignored.
        const priced = priceGroup(passType as "YATRI" | "DARBAR" | "SWARNIM", requestUsers.length, undefined);
        if ("error" in priced) {
          new BadRequest().handleResponse(res, { info: priced.error });
          return;
        }
        amount = priced.group.total;
        if (body.amount !== amount) {
          logger.warn({
            msg: "Legacy manual payment request: client amount ignored, priced on server",
            requestedBy: adminEmail,
            passType,
            clientAmount: body.amount,
            serverAmount: amount,
          });
        }
      }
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
      ...(groups && { groups }),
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
        createdAt: request.createdAt,
      },
    });
  },
);
