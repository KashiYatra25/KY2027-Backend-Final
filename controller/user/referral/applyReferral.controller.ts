import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { BadRequest } from "zodex-axon/errors";
import { prisma } from "@root/prisma.js";
import { logger } from "@logger/logger.js";
import { invalidateProfileCache } from "@root/services/redis/entityCache.service.js";
import type { AuthenticatedUserRequestWithVerifiedEmail } from "@helper/types/auth.types.js";
import type { AddReferralIdRequestSchemaType } from "@schemas/user/referral.schema.js";

/**
 * POST /user/apply-referral
 * Apply a CA's referral code to the current user
 *
 * Rules:
 * - User can only apply referral once (cannot change after)
 * - Referral ID must exist (valid CA)
 * - User cannot refer themselves
 * - Increments the CA's referral count
 */
export const applyReferral = catchAsync(
  async (
    req: VerifiedRequest<
      { body: AddReferralIdRequestSchemaType },
      AuthenticatedUserRequestWithVerifiedEmail
    >,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const { id: userId } = req.user;
    // Exact, case-sensitive lookup (base62, trim only). Same lookup as /ca/validate.
    const referralId = req.validatedData.referralId.trim();

    // Check if user already has a referral applied OR is a CA themselves
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { 
        referredByCaId: true,
        caProfile: { select: { id: true } },
      },
    });

    // CAs cannot apply referral codes (they ARE the referrers)
    if (user?.caProfile) {
      return next(
        new BadRequest().handleResponse(res, {
          info: "Campus Ambassadors cannot apply referral codes",
        }),
      );
    }

    if (user?.referredByCaId) {
      return next(
        new BadRequest().handleResponse(res, {
          info: "You have already applied a referral code",
        }),
      );
    }

    // Find the CA profile with this referral ID
    const caProfile = await prisma.caProfile.findUnique({
      where: { referralId },
      select: {
        id: true,
        userId: true,
        user: {
          select: { firstName: true },
        },
      },
    });

    if (!caProfile) {
      return next(
        new BadRequest().handleResponse(res, {
          info: "Invalid referral code",
        }),
      );
    }

    // User cannot refer themselves
    if (caProfile.userId === userId) {
      return next(
        new BadRequest().handleResponse(res, {
          info: "You cannot use your own referral code",
        }),
      );
    }

    // Apply referral and increment CA's count in a transaction.
    // Race-safe: the user row is only updated if referredByCaId is still null
    // (conditional updateMany). The CA count is only incremented if that
    // update actually changed exactly one row, so two concurrent requests
    // can't both increment.
    const applied = await prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: userId, referredByCaId: null },
        data: {
          referredByCaId: caProfile.id,
          referredAt: new Date(),
        },
      });

      if (count !== 1) {
        return false;
      }

      await tx.caProfile.update({
        where: { id: caProfile.id },
        data: {
          numberOfReferrals: { increment: 1 },
        },
      });

      return true;
    });

    if (!applied) {
      return next(
        new BadRequest().handleResponse(res, {
          info: "You have already applied a referral code",
        }),
      );
    }

    logger.info("Referral applied successfully", {
      userId,
      caProfileId: caProfile.id,
      referralId,
    });

    await invalidateProfileCache(userId);

    new OkResponseStrategy().handleResponse(res, {
      info: "Referral applied successfully",
      referredBy: caProfile.user.firstName ?? "Campus Ambassador",
    });
  },
);
