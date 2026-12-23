import { z } from "zod";

// ═══════════════════════════════════════════════════════════════════
// MANUAL PAYMENT REQUEST SCHEMAS
// ═══════════════════════════════════════════════════════════════════

/**
 * User object in manual payment request
 */
const manualPaymentUserSchema = z.object({
  userId: z.string().min(1, "User ID is required"),
  kyId: z.string().min(1, "KY ID is required"),
  email: z.string().email("Invalid email address"),
});

const MAX_USERS_PER_REQUEST = 100;
const MAX_GROUPS_PER_REQUEST = 10;

const groupDiscountSchema = z
  .object({
    type: z.enum(["PERCENT", "FLAT"]),
    value: z.number().min(0, "Discount cannot be negative"),
    reason: z.string().trim().max(200).optional(),
  })
  .refine((d) => d.type !== "PERCENT" || d.value <= 100, {
    message: "Percentage discount cannot exceed 100",
    path: ["value"],
  });

/** One Kashiyatra pass group: users + pass + optional discount. No amount: the server prices it. */
const manualPaymentGroupSchema = z.object({
  passType: z.enum(["YATRI", "DARBAR", "SWARNIM"]),
  users: z.array(manualPaymentUserSchema).min(1, "Each group needs at least one user"),
  discount: groupDiscountSchema.optional(),
});

/**
 * Schema for creating a manual payment request.
 *
 * Two shapes:
 * - Kashiyatra passes: `groups` (each group has its own pass and discount;
 *   the server computes all amounts from env pass prices).
 * - Zonal passes: top-level `users`, `passType` (ZONAL_*), `collegeSlug`, `amount`.
 *   (The single-pass shape with a Kashiyatra passType is still accepted for
 *   older admin panels; new panels send `groups`.)
 *
 * Proof: CASH must not include proof files (Master Admin verifies cash by
 * hand); every other method needs at least one proof file.
 */
export const createManualPaymentRequestSchema = z
  .object({
    groups: z.array(manualPaymentGroupSchema).min(1).max(MAX_GROUPS_PER_REQUEST).optional(),
    users: z.array(manualPaymentUserSchema).min(1).max(MAX_USERS_PER_REQUEST).optional(),
    passType: z.enum(["DARBAR", "YATRI", "SWARNIM", "ZONAL_SINGLE", "ZONAL_MULTI"]).optional(),
    collegeSlug: z.string().max(50).optional(),
    paymentMethod: z.enum(["UPI", "NETBANKING", "WALLET", "CASH"]),
    amount: z.number().min(0, "Amount must be non-negative").optional(),
    bonafides: z.array(z.string()).max(10).optional(),
  })
  .superRefine((data, ctx) => {
    const proofCount = data.bonafides?.length ?? 0;
    if (data.paymentMethod === "CASH" && proofCount > 0) {
      ctx.addIssue({ code: "custom", path: ["bonafides"], message: "Cash payments must not include proof files" });
    }
    if (data.paymentMethod !== "CASH" && proofCount === 0) {
      ctx.addIssue({ code: "custom", path: ["bonafides"], message: "Upload at least one payment proof" });
    }

    if (data.groups) {
      if (data.users || data.passType || data.amount !== undefined || data.collegeSlug) {
        ctx.addIssue({
          code: "custom",
          path: ["groups"],
          message: "Send either groups or a single pass (users/passType/amount), not both",
        });
      }
      const ids = data.groups.flatMap((g) => g.users.map((u) => u.userId));
      if (ids.length > MAX_USERS_PER_REQUEST) {
        ctx.addIssue({ code: "custom", path: ["groups"], message: `Maximum ${MAX_USERS_PER_REQUEST} users per request` });
      }
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({ code: "custom", path: ["groups"], message: "A user can only be in one group" });
      }
      return;
    }

    if (!data.users) ctx.addIssue({ code: "custom", path: ["users"], message: "At least one user is required" });
    if (!data.passType) ctx.addIssue({ code: "custom", path: ["passType"], message: "Pass type is required" });
    if (data.amount === undefined) ctx.addIssue({ code: "custom", path: ["amount"], message: "Amount is required" });
    const isZonal = data.passType === "ZONAL_SINGLE" || data.passType === "ZONAL_MULTI";
    if (isZonal && !data.collegeSlug) {
      ctx.addIssue({ code: "custom", path: ["collegeSlug"], message: "College is required for zonal passes" });
    }
  });

/**
 * Schema for approving a manual payment request
 */
export const approveManualPaymentRequestSchema = z.object({
  note: z.string().max(500).optional(),
});

/**
 * Schema for rejecting a manual payment request
 */
export const rejectManualPaymentRequestSchema = z.object({
  reason: z.string().min(1, "Rejection reason is required").max(500),
});

/**
 * Schema for request ID param (approve/reject/bonafides)
 */
export const manualPaymentRequestIdParamRequestSchema = z.object({
  requestId: z.string().min(1, "Request ID is required"),
});

/**
 * Schema for getting presigned upload URLs
 */
export const getPresignedUploadUrlsRequestSchema = z.object({
  files: z
    .array(
      z.object({
        filename: z.string().min(1, "Filename is required").max(255),
        contentType: z.enum([
          "image/jpeg",
          "image/jpg",
          "image/png",
          "application/pdf",
        ]),
      }),
    )
    .min(1, "At least one file is required")
    .max(10, "Maximum 10 files per request"),
});

/**
 * Query schema for listing manual payment requests
 */
export const getManualPaymentRequestsQuerySchema = z.object({
  status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// Export types
export type CreateManualPaymentRequestSchemaType = z.infer<typeof createManualPaymentRequestSchema>;
export type ApproveManualPaymentRequestSchemaType = z.infer<typeof approveManualPaymentRequestSchema>;
export type RejectManualPaymentRequestSchemaType = z.infer<typeof rejectManualPaymentRequestSchema>;
export type ManualPaymentRequestIdParamRequestSchemaType = z.infer<typeof manualPaymentRequestIdParamRequestSchema>;
export type GetPresignedUploadUrlsRequestSchemaType = z.infer<typeof getPresignedUploadUrlsRequestSchema>;
export type GetManualPaymentRequestsQuerySchemaType = z.infer<typeof getManualPaymentRequestsQuerySchema>;
