import type { Request, Response } from "express";
import { catchAsync } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { MAIN_PASS_LABELS } from "@constants/pass.constants.js";
import { getMainPassPrices, MAIN_PASS_TYPES } from "./passPricing.helper.js";

/**
 * GET /admin/manual-payment/pass-prices
 * Kashiyatra pass prices used to price manual payment groups (from env).
 */
export const getPassPrices = catchAsync(async (_req: Request, res: Response) => {
  const prices = getMainPassPrices();
  new OkResponseStrategy().handleResponse(res, {
    info: "Pass prices fetched successfully",
    currency: "INR",
    prices: MAIN_PASS_TYPES.map((passType) => ({
      passType,
      name: MAIN_PASS_LABELS[passType],
      price: prices[passType],
    })),
  });
});
