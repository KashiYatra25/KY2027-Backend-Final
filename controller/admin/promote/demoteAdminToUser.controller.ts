import { prisma } from "@root/prisma.js";
import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import {
  BadRequest,
  ForbiddenErrorResponse,
  NotFound,
} from "zodex-axon/errors";
import { logger } from "@logger/logger.js";
import { CryptoService } from "@helper/functions/crypto.helper.js";
import { revokeAdminRefreshTokens } from "@services/redis/adminToken.service.js";
import { invalidateProfileCache } from "@services/redis/entityCache.service.js";
import type { DemoteAdminToUserRequestSchemaType } from "@schemas/admin/admin.schema.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";

// ═══════════════════════════════════════════════════════════════════
// DEMOTE ADMIN TO USER
//
// Completely removes admin privileges from a user:
// - Changes role level from MANAGER/OPERATOR to USER
// - Scrambles the Admin record's password (random, unknown value)
// - Revokes all admin sessions (refresh tokens in Redis)
//
// NOTE: The Admin row is intentionally NOT deleted.
// AccountSuspension.suspendedBy references Admin with ON DELETE RESTRICT,
// so deleting the row fails for any admin who ever suspended someone and
// would also destroy the audit trail. A user with an Admin row but role
// USER is treated as a non-admin everywhere (login, session, onboarding,
// forgot/reset password and admin listings all gate on role level).
//
// Restrictions:
// - MASTER_ADMIN can demote MANAGER or OPERATOR
// - MANAGER can demote OPERATOR only
// - Cannot demote MASTER_ADMIN
// - Cannot demote yourself
// - Cannot demote someone of equal or higher rank
// ═══════════════════════════════════════════════════════════════════

export const demoteAdminToUser = catchAsync(
  async (
    req: VerifiedRequest<
      { body: DemoteAdminToUserRequestSchemaType },
      AdminRequestWithVerifiedCreds
    >,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const { targetEmail } = req.validatedData;
    const { adminId: performedById, userId: performedByUserId, role: incumbentRole } = req.admin;

    // ─────────────────────────────────────────────────────────────────
    // Only MASTER_ADMIN or MANAGER can demote admins to users
    // ─────────────────────────────────────────────────────────────────
    if (incumbentRole !== "MASTER_ADMIN" && incumbentRole !== "MANAGER") {
      return next(
        new ForbiddenErrorResponse().handleResponse(res, {
          info: "Only Master Admins or Managers can demote admins to users",
        }),
      );
    }

    // ─────────────────────────────────────────────────────────────────
    // Find target user with their admin record
    // ─────────────────────────────────────────────────────────────────
    const targetUser = await prisma.user.findUnique({
      where: { email: targetEmail },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        slugName: true,
        isSuspended: true,
        admin: {
          select: { id: true },
        },
        role: {
          select: { id: true, level: true },
        },
      },
    });

    if (!targetUser) {
      return next(
        new NotFound().handleResponse(res, {
          info: "User not found with this email",
        }),
      );
    }

    // ─────────────────────────────────────────────────────────────────
    // Verify target is an admin
    // An Admin row with role USER means a previously demoted admin,
    // which is NOT an admin.
    // ─────────────────────────────────────────────────────────────────
    if (!targetUser.admin || !targetUser.role || targetUser.role.level === "USER") {
      return next(
        new BadRequest().handleResponse(res, {
          info: "User is not an admin",
        }),
      );
    }

    const currentRole = targetUser.role.level;

    // ─────────────────────────────────────────────────────────────────
    // Cannot demote MASTER_ADMIN
    // ─────────────────────────────────────────────────────────────────
    if (currentRole === "MASTER_ADMIN") {
      return next(
        new ForbiddenErrorResponse().handleResponse(res, {
          info: "Cannot demote a Master Admin",
        }),
      );
    }

    // ─────────────────────────────────────────────────────────────────
    // MANAGER can only demote OPERATOR, not other MANAGERs
    // ─────────────────────────────────────────────────────────────────
    if (incumbentRole === "MANAGER" && currentRole !== "OPERATOR") {
      return next(
        new ForbiddenErrorResponse().handleResponse(res, {
          info: "Managers can only demote Operators",
        }),
      );
    }

    // ─────────────────────────────────────────────────────────────────
    // Cannot demote yourself
    // ─────────────────────────────────────────────────────────────────
    if (targetUser.id === performedByUserId) {
      return next(
        new ForbiddenErrorResponse().handleResponse(res, {
          info: "Cannot demote yourself",
        }),
      );
    }

    // ─────────────────────────────────────────────────────────────────
    // Perform the demotion in a transaction:
    // 1. Update role level to USER
    // 2. Overwrite the admin password with a hash of a fresh random value
    //    (Admin row kept for FK/audit reasons, see header comment)
    // ─────────────────────────────────────────────────────────────────
    const scrambledPasswordHash = await CryptoService.hash(
      CryptoService.generateRandomToken(32),
    );

    await prisma.$transaction([
      // Update role to USER
      prisma.role.update({
        where: { id: targetUser.role.id },
        data: { level: "USER" },
      }),
      // Scramble admin password so old credentials can never be used
      prisma.admin.update({
        where: { id: targetUser.admin.id },
        data: { password: scrambledPasswordHash },
      }),
    ]);

    // ─────────────────────────────────────────────────────────────────
    // Revoke all admin sessions and drop the cached profile
    // ─────────────────────────────────────────────────────────────────
    await revokeAdminRefreshTokens(targetUser.id);
    await invalidateProfileCache(targetUser.id);

    logger.info("Admin demoted to user", {
      targetUserId: targetUser.id,
      targetEmail,
      previousRole: currentRole,
      newRole: "USER",
      performedBy: performedById,
    });

    new OkResponseStrategy().handleResponse(res, {
      info: "Admin demoted to user successfully",
      userId: targetUser.id,
      previousRole: currentRole,
      newRole: "USER",
      performedBy: performedById,
    });
  },
);
