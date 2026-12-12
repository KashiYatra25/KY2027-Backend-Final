import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { prisma } from "@root/prisma.js";
import type { SearchUsersRequestSchemaType } from "@schemas/user/search.schema.js";
import type { AuthenticatedUserRequestWithVerifiedEmail } from "@helper/types/auth.types.js";

/**
 * Mask an email for display: "abcdef@domain.com" -> "ab***@domain.com".
 * Keeps the first 2 chars of the local part (1 if the local part is short).
 */
function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length > 2 ? 2 : 1;
  return `${local.slice(0, visible)}***@${domain}`;
}

/**
 * GET /user/search?searchQuery=<query>&limit=<limit>
 *
 * Search for users by name or email.
 * Returns users who have completed profile (have firstName).
 * Includes isPaidUser field so frontend can show badge for unpaid users.
 * Results are sorted with paid users first.
 *
 * Anti-harvesting:
 * - query must be >= 3 chars (schema)
 * - email only matches by prefix (startsWith), not substring
 * - returned `email` is masked unless the query is exactly that email
 *   (field name kept so the frontend keeps working)
 *
 * Frontend should debounce this (300ms recommended)
 */
const searchUsers = catchAsync(
  async (
    req: VerifiedRequest<
      { query: SearchUsersRequestSchemaType },
      AuthenticatedUserRequestWithVerifiedEmail
    >,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    const { id: currentUserId } = req.user;
    const { searchQuery, limit = 10 } = req.validatedQuery;

    // Search users who match query (both paid and unpaid, let frontend show badge)
    const users = await prisma.user.findMany({
      where: {
        AND: [
          { id: { not: currentUserId } }, // Exclude current user
          { firstName: { not: null } }, // Only completed profiles
          {
            OR: [
              { firstName: { contains: searchQuery, mode: "insensitive" } },
              { lastName: { contains: searchQuery, mode: "insensitive" } },
              { email: { startsWith: searchQuery, mode: "insensitive" } },
              // slugName is the email local part (authenticateUser), so it is
              // NOT matched separately: a substring match on it would leak the
              // email the same way `email contains` did.
            ],
          },
        ],
      },
      take: limit,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        slugName: true,
        googleAvatarUrl: true,
        candidatePhotoUrl: true,
        college: true,
        isPaidUser: true,
      },
      orderBy: [{ isPaidUser: "desc" }, { firstName: "asc" }, { lastName: "asc" }], // Paid users first
    });

    const normalizedQuery = searchQuery.trim().toLowerCase();
    const safeUsers = users.map((u) => {
      const exactEmailMatch = u.email.toLowerCase() === normalizedQuery;
      return {
        ...u,
        email: exactEmailMatch ? u.email : maskEmail(u.email),
        // slugName == email local part, so it is withheld unless the caller
        // already knows the exact email (frontend doesn't render it here)
        slugName: exactEmailMatch ? u.slugName : null,
      };
    });

    new OkResponseStrategy().handleResponse(res, {
      info: "Users found",
      users: safeUsers,
      count: safeUsers.length,
    });
  },
);

export { searchUsers };
