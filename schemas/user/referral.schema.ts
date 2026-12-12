import { z } from "zod";

/**
 * Schema for validating referral ID (query param / body)
 * Referral IDs are case-sensitive base62 (services/referral/utils/base62.ts):
 * only surrounding whitespace is trimmed, case is preserved.
 */
export const addReferralIdRequestSchema = z.object({
  referralId: z.string().trim().min(1, "Referral ID is required"),
});

export type AddReferralIdRequestSchemaType = z.infer<typeof addReferralIdRequestSchema>;
