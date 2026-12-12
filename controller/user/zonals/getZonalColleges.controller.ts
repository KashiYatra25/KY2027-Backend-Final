import type { Request, Response } from "express";
import { catchAsync } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { ZONAL_COLLEGES } from "./zonalColleges.config.js";

// ═══════════════════════════════════════════════════════════════════
// GET ZONAL COLLEGES
// 
// Returns list of colleges with their events and pass info.
// Config lives in ./zonalColleges.config.ts (shared with registration
// validation).
// ═══════════════════════════════════════════════════════════════════

/**
 * GET /zonals/colleges
 * Returns list of all zonal colleges with events and pass info
 */
export const getZonalColleges = catchAsync(
  async (_req: Request, res: Response): Promise<void> => {
    new OkResponseStrategy().handleResponse(res, {
      info: "Zonal colleges fetched successfully",
      colleges: ZONAL_COLLEGES,
    });
  }
);
