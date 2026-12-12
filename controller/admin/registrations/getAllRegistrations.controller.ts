import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { prisma } from "@root/prisma.js";
import {
  EventRegistrationModel,
  TeamModel,
} from "@root/databaseManagers/mongoose/index.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";
import type { GetRegistrationsQuerySchemaType } from "@schemas/admin/admin.schema.js";

/**
 * Escape special regex characters to prevent ReDoS / regex injection
 */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Max users matched by a search term (bounds the $in list) */
const SEARCH_USER_MATCH_LIMIT = 500;

/**
 * GET /admin/registrations
 * Get all event registrations with details
 * 
 * Query params (validated by getRegistrationsQuerySchema → req.validatedQuery):
 * - page: number (default 1)
 * - limit: number (default 20, max 50)
 * - eventSlug: string (filter by event)
 * - status: single value or comma-separated list (pending, confirmed, cancelled, waitlisted)
 * - participationType: single value or comma-separated list (individual, duo, team)
 * - search: string (matches user email/name/kyId or team name/teamId)
 * 
 * Requires: MASTER_ADMIN or MANAGER role
 */
const getAllRegistrations = catchAsync(
  async (
    req: VerifiedRequest<
      { query: GetRegistrationsQuerySchemaType },
      AdminRequestWithVerifiedCreds
    >,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    const {
      page,
      limit,
      eventSlug: eventSlugParam,
      status: statuses,
      participationType: participationTypes,
      search: searchParam,
    } = req.validatedQuery;
    const eventSlug = eventSlugParam?.trim() || "";
    const search = searchParam?.trim() || "";

    // Build query
    const query: Record<string, unknown> = {};
    if (eventSlug) {
      query.eventSlug = eventSlug;
    }
    // Multi-select filters (schema already split + validated the CSV values)
    if (statuses && statuses.length > 0) {
      query.status = statuses.length === 1 ? statuses[0] : { $in: statuses };
    }
    if (participationTypes && participationTypes.length > 0) {
      query.participationType =
        participationTypes.length === 1 ? participationTypes[0] : { $in: participationTypes };
    }

    // Search: match users (Postgres) and teams (Mongo), then filter
    // registrations by either the matched userIds or teamIds.
    if (search) {
      const safeSearch = escapeRegex(search);

      const [matchedUsers, matchedTeams] = await Promise.all([
        prisma.user.findMany({
          where: {
            OR: [
              { email: { contains: search, mode: "insensitive" } },
              { firstName: { contains: search, mode: "insensitive" } },
              { lastName: { contains: search, mode: "insensitive" } },
              { kyId: { contains: search, mode: "insensitive" } },
            ],
          },
          select: { id: true },
          take: SEARCH_USER_MATCH_LIMIT,
        }),
        TeamModel.find({
          $or: [
            { name: { $regex: safeSearch, $options: "i" } },
            { teamId: { $regex: safeSearch, $options: "i" } },
          ],
        })
          .select("teamId")
          .lean(),
      ]);

      const matchedUserIds = matchedUsers.map((u) => u.id);
      const matchedTeamIds = matchedTeams.map((t) => t.teamId);

      if (matchedUserIds.length === 0 && matchedTeamIds.length === 0) {
        new OkResponseStrategy().handleResponse(res, {
          info: "Registrations fetched successfully",
          registrations: [],
          pagination: {
            totalCount: 0,
            totalPages: 0,
            currentPage: page,
            limit,
            hasNextPage: false,
            hasPrevPage: page > 1,
          },
          stats: await getRegistrationStats(),
        });
        return;
      }

      query.$or = [
        { userId: { $in: matchedUserIds } },
        { teamId: { $in: matchedTeamIds } },
      ];
    }

    // Get total count
    const totalCount = await EventRegistrationModel.countDocuments(query);

    // Get paginated registrations
    const registrations = await EventRegistrationModel.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    // Get all unique event slugs, user IDs, and team IDs
    const eventSlugs = [...new Set(registrations.map(r => r.eventSlug))];
    const userIds = [...new Set(registrations.filter(r => r.userId).map(r => r.userId as string))];
    const teamIds = [...new Set(registrations.filter(r => r.teamId).map(r => r.teamId as string))];

    // Fetch event details from Prisma
    const events = await prisma.event.findMany({
      where: { slug: { in: eventSlugs } },
      select: {
        slug: true,
        name: true,
        tagline: true,
        category: true,
        participationType: true,
        imageUrl: true,
        startsAt: true,
        venue: true,
        minTeamSize: true,
        maxTeamSize: true,
      },
    });
    const eventMap = new Map(events.map(e => [e.slug, e]));

    // Fetch user details for individual registrations
    const users = userIds.length > 0 ? await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        googleAvatarUrl: true,
        candidatePhotoUrl: true,
        college: true,
        isPaidUser: true,
        kyId: true,
      },
    }) : [];
    const userMap = new Map(users.map(u => [u.id, u]));

    // Fetch team details
    const teams = teamIds.length > 0 ? await TeamModel.find({ teamId: { $in: teamIds } }).lean() : [];
    const teamMap = new Map(teams.map(t => [t.teamId, t]));

    // Get all member user IDs from teams
    const teamMemberIds = [...new Set(teams.flatMap(t => t.members.map(m => m.userId)))];
    const teamMemberUserIds = teamMemberIds.filter(id => !userMap.has(id));
    
    // Fetch team member details
    const teamMembers = teamMemberUserIds.length > 0 ? await prisma.user.findMany({
      where: { id: { in: teamMemberUserIds } },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        googleAvatarUrl: true,
        candidatePhotoUrl: true,
        college: true,
        isPaidUser: true,
        kyId: true,
      },
    }) : [];
    
    // Merge into userMap
    teamMembers.forEach(u => userMap.set(u.id, u));

    // Transform registrations with details
    const registrationsWithDetails = registrations.map(reg => {
      const event = eventMap.get(reg.eventSlug);
      const user = reg.userId ? userMap.get(reg.userId) : null;
      const team = reg.teamId ? teamMap.get(reg.teamId) : null;

      return {
        registrationId: reg._id.toString(),
        eventSlug: reg.eventSlug,
        event: event ? {
          slug: event.slug,
          name: event.name,
          tagline: event.tagline,
          category: event.category,
          participationType: event.participationType,
          imageUrl: event.imageUrl,
          startsAt: event.startsAt,
          venue: event.venue,
          minTeamSize: event.minTeamSize,
          maxTeamSize: event.maxTeamSize,
        } : null,
        participationType: reg.participationType,
        status: reg.status,
        user: user ? {
          userId: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          googleAvatarUrl: user.googleAvatarUrl,
          candidatePhotoUrl: user.candidatePhotoUrl,
          college: user.college,
          isPaidUser: user.isPaidUser,
          kyId: user.kyId,
        } : null,
        team: team ? {
          teamId: team.teamId,
          name: team.name,
          memberCount: team.members.length,
          members: team.members.map(m => {
            const member = userMap.get(m.userId);
            return {
              userId: m.userId,
              firstName: member?.firstName,
              lastName: member?.lastName,
              email: member?.email,
              googleAvatarUrl: member?.googleAvatarUrl,
              college: member?.college,
              isPaidUser: member?.isPaidUser,
              kyId: member?.kyId,
            };
          }),
        } : null,
        createdAt: reg.createdAt,
        updatedAt: reg.updatedAt,
      };
    });

    const totalPages = Math.ceil(totalCount / limit);

    // Also get stats
    const stats = await getRegistrationStats();

    new OkResponseStrategy().handleResponse(res, {
      info: "Registrations fetched successfully",
      registrations: registrationsWithDetails,
      pagination: {
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      stats,
    });
  },
);

/**
 * Global registration stats (unfiltered), shown on the dashboard header.
 */
async function getRegistrationStats() {
  const [totalRegistrations, individualCount, duoCount, teamCount, confirmedCount, pendingCount] = await Promise.all([
    EventRegistrationModel.countDocuments({}),
    EventRegistrationModel.countDocuments({ participationType: "individual" }),
    EventRegistrationModel.countDocuments({ participationType: "duo" }),
    EventRegistrationModel.countDocuments({ participationType: "team" }),
    EventRegistrationModel.countDocuments({ status: "confirmed" }),
    EventRegistrationModel.countDocuments({ status: "pending" }),
  ]);

  return {
    total: totalRegistrations,
    individual: individualCount,
    duo: duoCount,
    team: teamCount,
    confirmed: confirmedCount,
    pending: pendingCount,
  };
}

export { getAllRegistrations };
