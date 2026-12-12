import { Router } from "express";
import { RequestGuardMiddleware } from "zodex-axon/core";
import {
  getZonalColleges,
  getMyZonalPasses,
  registerForZonalEvent,
  cancelZonalEventRegistration,
} from "@root/controller/user/zonals/index.js";
import {
  userRoutesRESTProtectMiddleware,
  checkUserAccountStatusMiddleware,
} from "@root/middleware/user/protect/index.js";
import { checkZonalEventRegistrationEligibilityMiddleware } from "@root/middleware/user/zonals/checkZonalEventRegistrationEligibility.middleware.js";
import {
  publicReadRateLimiterMiddleware,
  eventRegistrationRateLimiterMiddleware,
} from "@root/middleware/limiters/index.js";
import { zonalEventParamsRequestSchema } from "@schemas/zonals/zonals.schema.js";

// ═══════════════════════════════════════════════════════════════════
// ZONALS ROUTES
// ═══════════════════════════════════════════════════════════════════

const zonalsRouter = Router();

// ─────────────────────────────────────────────────────────────────────
// PUBLIC ROUTES
// ─────────────────────────────────────────────────────────────────────

// Get all zonal colleges with events and pass info
zonalsRouter.get("/colleges", publicReadRateLimiterMiddleware, getZonalColleges);

// ─────────────────────────────────────────────────────────────────────
// PROTECTED ROUTES (require auth)
// Order: auth -> account status (block suspended) -> rate limiter.
// Auth runs first so user-based limiters key on req.user.id instead of
// the (often shared campus) client IP.
// ─────────────────────────────────────────────────────────────────────

// Get user's zonal passes
zonalsRouter.get(
  "/my-passes",
  userRoutesRESTProtectMiddleware,
  checkUserAccountStatusMiddleware,
  publicReadRateLimiterMiddleware,
  getMyZonalPasses
);

// Register for a zonal event (with eligibility check)
zonalsRouter.post(
  "/:collegeSlug/events/:eventSlug/register",
  userRoutesRESTProtectMiddleware,
  checkUserAccountStatusMiddleware,
  eventRegistrationRateLimiterMiddleware,
  RequestGuardMiddleware({ params: zonalEventParamsRequestSchema }),
  checkZonalEventRegistrationEligibilityMiddleware,
  registerForZonalEvent
);

// Cancel zonal event registration
zonalsRouter.delete(
  "/:collegeSlug/events/:eventSlug/registration",
  userRoutesRESTProtectMiddleware,
  checkUserAccountStatusMiddleware,
  eventRegistrationRateLimiterMiddleware,
  RequestGuardMiddleware({ params: zonalEventParamsRequestSchema }),
  cancelZonalEventRegistration
);

export default zonalsRouter;
