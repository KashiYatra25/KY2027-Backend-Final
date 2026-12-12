import type { NextFunction, Response } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { NotFound, BadRequest } from "zodex-axon/errors";
import {
  EventRegistrationModel,
  TeamModel,
} from "@root/databaseManagers/mongoose/index.js";
import type { AuthenticatedUserRequestWithVerifiedEmail } from "@helper/types/auth.types.js";
import type { EventSlugParamRequestSchemaType } from "@schemas/event/event.schema.js";

/**
 * DELETE /events/:slug/registration
 * Cancel a registration for an event
 * 
 * - Individual: User can cancel their own registration
 * - Team: Any accepted member of the team can cancel the team's registration
 *   (members are added without consent, so each must be able to withdraw)
 */
const cancelRegistration = catchAsync(
  async (
    req: VerifiedRequest<
      { params: EventSlugParamRequestSchemaType },
      AuthenticatedUserRequestWithVerifiedEmail
    >,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const { slug } = req.validatedParams;
    const { id: userId } = req.user;

    // 1. Find user's individual registration for this event
    let registration = await EventRegistrationModel.findOne({
      eventSlug: slug,
      userId,
    });

    if (registration) {
      // Individual registration - user can cancel
      if (registration.status === "cancelled") {
        return next(
          new BadRequest().handleResponse(res, {
            info: "This registration is already cancelled",
          }),
        );
      }

      // Cancel the registration
      registration.status = "cancelled";
      await registration.save();

      new OkResponseStrategy().handleResponse(res, {
        info: "Registration cancelled successfully",
        registrationId: registration._id,
        eventSlug: slug,
        type: "individual",
      });
      return;
    }

    // 2. Check for team registration
    // Get all teams where user is an accepted member
    const userTeams = await TeamModel.find({
      members: { $elemMatch: { userId, status: "accepted" } },
    })
      .select("teamId createdBy")
      .lean();

    const userTeamIds = userTeams.map((t) => t.teamId);

    // Find the ACTIVE team registration for this event (a user can have a
    // cancelled registration via one team and an active one via another)
    registration = await EventRegistrationModel.findOne({
      eventSlug: slug,
      teamId: { $in: userTeamIds },
      status: { $ne: "cancelled" },
    });

    if (!registration) {
      const cancelledTeamReg = await EventRegistrationModel.exists({
        eventSlug: slug,
        teamId: { $in: userTeamIds },
        status: "cancelled",
      });
      if (cancelledTeamReg) {
        return next(
          new BadRequest().handleResponse(res, {
            info: "This registration is already cancelled",
          }),
        );
      }
      return next(
        new NotFound().handleResponse(res, {
          info: "You are not registered for this event",
        }),
      );
    }

    // Any accepted member of the team may cancel the team's registration.
    // Members are currently added without an invite/consent step, so a
    // member who was added must be able to withdraw the team themselves.
    // (userTeams is already filtered to teams where the user is accepted.)

    // Cancel the team registration
    registration.status = "cancelled";
    await registration.save();

    new OkResponseStrategy().handleResponse(res, {
      info: "Team registration cancelled successfully",
      registrationId: registration._id,
      eventSlug: slug,
      teamId: registration.teamId,
      type: "team",
    });
  },
);

export { cancelRegistration };
