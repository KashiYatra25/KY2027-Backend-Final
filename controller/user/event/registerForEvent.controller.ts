import type { NextFunction, Response } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { NotFound, BadRequest } from "zodex-axon/errors";
import type { Types } from "mongoose";
import { prisma } from "@root/prisma.js";
import {
  EventRegistrationModel,
  TeamModel,
} from "@root/databaseManagers/mongoose/index.js";
import type { AuthenticatedUserRequestWithVerifiedEmail } from "@helper/types/auth.types.js";
import type {
  EventSlugParamRequestSchemaType,
  RegisterForEventRequestSchemaType,
} from "@schemas/event/event.schema.js";

/**
 * Get all team IDs that any of the given users belong to
 */
async function getTeamIdsForUsers(userIds: string[]): Promise<string[]> {
  const teams = await TeamModel.find({
    "members.userId": { $in: userIds },
  })
    .select("teamId")
    .lean();
  return teams.map((t) => t.teamId);
}

/**
 * MongoDB duplicate key error (E11000)
 */
function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Event capacity check (Event.maxParticipants, null = unlimited).
 * Counts non-cancelled registrations (one per individual or per team).
 *
 * NOTE: best-effort only. This is count-then-insert, so concurrent
 * registrations can briefly overshoot maxParticipants by a few entries.
 */
async function isEventFull(slug: string, maxParticipants: number | null): Promise<boolean> {
  if (maxParticipants === null) return false;
  const activeCount = await EventRegistrationModel.countDocuments({
    eventSlug: slug,
    status: { $ne: "cancelled" },
  });
  return activeCount >= maxParticipants;
}

/**
 * Find team members that already have an active registration for this event
 * (individually or via another team). Optionally excludes one registration
 * (the cancelled team registration being reactivated).
 * Returns the conflicting member IDs (empty = no conflict).
 */
async function findMemberConflicts(
  slug: string,
  memberIds: string[],
  excludeRegistrationId?: Types.ObjectId,
): Promise<string[]> {
  const memberTeamIds = await getTeamIdsForUsers(memberIds);

  const existingMemberRegs = await EventRegistrationModel.find({
    eventSlug: slug,
    status: { $ne: "cancelled" },
    ...(excludeRegistrationId ? { _id: { $ne: excludeRegistrationId } } : {}),
    $or: [
      { userId: { $in: memberIds } },
      { teamId: { $in: memberTeamIds } },
    ],
  });

  if (existingMemberRegs.length === 0) return [];

  // Find which members are already registered
  const regUserIds = existingMemberRegs
    .filter((r) => r.userId)
    .map((r) => r.userId as string);

  const regTeamIds = existingMemberRegs
    .filter((r) => r.teamId)
    .map((r) => r.teamId as string);

  // Get members who are in those teams
  const conflictingTeams = await TeamModel.find({
    teamId: { $in: regTeamIds },
  }).lean();
  const teamMemberIds = conflictingTeams.flatMap((t) =>
    t.members.map((m) => m.userId),
  );

  const conflicting = [
    ...new Set([...regUserIds, ...teamMemberIds]),
  ].filter((id) => memberIds.includes(id));

  // A registration matched, so there is a conflict even if the member
  // breakdown came back empty (e.g. team doc changed concurrently)
  return conflicting.length > 0 ? conflicting : memberIds;
}

/**
 * POST /events/:slug/register
 * Register for an event
 * - INDIVIDUAL: type="individual"
 * - DUO/TEAM: type="team" with teamId
 */
const registerForEvent = catchAsync(
  async (
    req: VerifiedRequest<
      { body: RegisterForEventRequestSchemaType; params: EventSlugParamRequestSchemaType },
      AuthenticatedUserRequestWithVerifiedEmail
    >,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const { slug } = req.validatedParams;
    const { id: userId } = req.user;
    const body = req.validatedData;

    // 1. Check event exists and registration is open
    const event = await prisma.event.findUnique({
      where: { slug },
    });

    if (!event) {
      return next(
        new NotFound().handleResponse(res, {
          info: "Event not found",
        }),
      );
    }

    if (!event.registrationOpen) {
      return next(
        new BadRequest().handleResponse(res, {
          info: "Registration is closed for this event",
        }),
      );
    }

    // 1.5. Check registration deadline
    if (event.registrationDeadline && new Date() > event.registrationDeadline) {
      return next(
        new BadRequest().handleResponse(res, {
          info: "Registration deadline has passed for this event",
        }),
      );
    }

    // 2. Handle based on request type (discriminated union)
    if (body.type === "individual") {
      // Validate event allows individual participation
      if (event.participationType !== "INDIVIDUAL") {
        return next(
          new BadRequest().handleResponse(res, {
            info: `This is a ${event.participationType.toLowerCase()} event. Please register with a team.`,
          }),
        );
      }

      // Note: isPaidUser check is handled by checkUserHasPaidMiddleware

      // Single query - check existing registration regardless of status
      const existingReg = await EventRegistrationModel.findOne({
        eventSlug: slug,
        userId,
      });

      if (existingReg && existingReg.status !== "cancelled") {
        // Already active
        return next(
          new BadRequest().handleResponse(res, {
            info: "You are already registered for this event",
          }),
        );
      }

      // Capacity (best-effort, see isEventFull)
      if (await isEventFull(slug, event.maxParticipants)) {
        return next(
          new BadRequest().handleResponse(res, {
            info: "Event is full",
          }),
        );
      }

      if (existingReg) {
        // Reactivate cancelled registration
        existingReg.status = "confirmed";
        await existingReg.save();

        new OkResponseStrategy().handleResponse(res, {
          info: "Successfully re-registered for event",
          registrationId: existingReg._id,
          eventSlug: event.slug,
          eventName: event.name,
          status: existingReg.status,
        });
        return;
      }

      // Create new registration
      let registration;
      try {
        registration = await EventRegistrationModel.create({
          eventSlug: slug,
          participationType: "individual",
          userId,
          status: "confirmed",
        });
      } catch (error) {
        // Concurrent request already created it (unique eventSlug+userId)
        if (isDuplicateKeyError(error)) {
          return next(
            new BadRequest().handleResponse(res, {
              info: "Already registered",
            }),
          );
        }
        throw error;
      }

      new OkResponseStrategy().handleResponse(res, {
        info: "Successfully registered for event",
        registrationId: registration._id,
        eventSlug: event.slug,
        eventName: event.name,
        status: registration.status,
      });
    } else {
      // body.type === "team"
      // Validate event allows team/duo participation
      if (event.participationType === "INDIVIDUAL") {
        return next(
          new BadRequest().handleResponse(res, {
            info: "This is an individual event. Please register without a team.",
          }),
        );
      }

      const teamId = body.teamId;

      // 1. Find team
      const team = await TeamModel.findOne({ teamId });
      if (!team) {
        return next(
          new NotFound().handleResponse(res, {
            info: "Team not found",
          }),
        );
      }

      // 2. Check user is in team
      const userInTeam = team.members.some((m) => m.userId === userId);
      if (!userInTeam) {
        return next(
          new BadRequest().handleResponse(res, {
            info: "You are not a member of this team",
          }),
        );
      }

      // 3. Check team size fits event requirements
      const teamSize = team.members.length;
      const minSize = event.minTeamSize ?? 1;
      const maxSize = event.maxTeamSize ?? 100;

      // DUO must be exactly 2
      if (event.participationType === "DUO" && teamSize !== 2) {
        return next(
          new BadRequest().handleResponse(res, {
            info: `This is a duo event. Team must have exactly 2 members, but has ${teamSize}.`,
          }),
        );
      }

      // TEAM must be within range
      if (event.participationType === "TEAM") {
        if (teamSize < minSize || teamSize > maxSize) {
          return next(
            new BadRequest().handleResponse(res, {
              info: `Team size must be between ${minSize} and ${maxSize}, but has ${teamSize} members.`,
            }),
          );
        }
      }

      // 3.5. Check all team members have paid passes
      const memberIds = team.members.map((m) => m.userId);
      const paidMembers = await prisma.user.findMany({
        where: {
          id: { in: memberIds },
          isPaidUser: true,
        },
        select: { id: true },
      });

      if (paidMembers.length !== memberIds.length) {
        const paidIds = new Set(paidMembers.map((p) => p.id));
        const unpaidMemberIds = memberIds.filter((id) => !paidIds.has(id));
        return next(
          new BadRequest().handleResponse(res, {
            info: "All team members must have purchased a pass before registering for events",
            unpaidMemberCount: unpaidMemberIds.length,
          }),
        );
      }

      // 4. Single query - check existing team registration regardless of status
      const existingTeamReg = await EventRegistrationModel.findOne({
        eventSlug: slug,
        teamId,
      });

      if (existingTeamReg && existingTeamReg.status !== "cancelled") {
        // Already active
        return next(
          new BadRequest().handleResponse(res, {
            info: "This team is already registered for this event",
          }),
        );
      }

      // 5. Check no team member is already registered (individually or via another team)
      // Exclude cancelled registrations, and the cancelled registration we may reactivate.
      // Runs for BOTH new registrations and reactivations.
      const conflictingMemberIds = await findMemberConflicts(
        slug,
        memberIds,
        existingTeamReg?._id,
      );

      if (conflictingMemberIds.length > 0) {
        return next(
          new BadRequest().handleResponse(res, {
            info: "Some team members are already registered for this event",
            conflictingMemberIds,
          }),
        );
      }

      // 5.5. Capacity (best-effort, see isEventFull)
      if (await isEventFull(slug, event.maxParticipants)) {
        return next(
          new BadRequest().handleResponse(res, {
            info: "Event is full",
          }),
        );
      }

      if (existingTeamReg) {
        // Reactivate cancelled registration (conflict + capacity checked above)
        existingTeamReg.status = "confirmed";
        await existingTeamReg.save();

        new OkResponseStrategy().handleResponse(res, {
          info: "Team successfully re-registered for event",
          registrationId: existingTeamReg._id,
          eventSlug: event.slug,
          eventName: event.name,
          teamId: team.teamId,
          teamName: team.name,
          memberCount: teamSize,
          status: existingTeamReg.status,
        });
        return;
      }

      // 6. Create registration
      const participationType =
        event.participationType === "DUO" ? "duo" : "team";

      let registration;
      try {
        registration = await EventRegistrationModel.create({
          eventSlug: slug,
          participationType,
          teamId,
          status: "confirmed",
        });
      } catch (error) {
        // Concurrent request already created it (unique eventSlug+teamId)
        if (isDuplicateKeyError(error)) {
          return next(
            new BadRequest().handleResponse(res, {
              info: "Already registered",
            }),
          );
        }
        throw error;
      }

      new OkResponseStrategy().handleResponse(res, {
        info: "Team successfully registered for event",
        registrationId: registration._id,
        eventSlug: event.slug,
        eventName: event.name,
        teamId: team.teamId,
        teamName: team.name,
        memberCount: teamSize,
        status: registration.status,
      });
    }
  },
);

export { registerForEvent };
