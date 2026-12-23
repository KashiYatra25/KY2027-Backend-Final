import { connInstance } from "@lib/mongo/connection.js";
import { Schema, type HydratedDocument, type InferSchemaType } from "mongoose";

// ═══════════════════════════════════════════════════════════════════
// MANUAL PAYMENT REQUEST MODEL
// 
// Admin-created bulk payment requests for users who paid offline.
// Workflow: Admin creates request → MASTER_ADMIN approves/rejects
// ═══════════════════════════════════════════════════════════════════

/**
 * User details for manual payment
 */
const ManualPaymentUserSchema = new Schema(
  {
    userId: { type: String, required: true },
    kyId: { type: String, required: true },
    email: { type: String, required: true },
  },
  { _id: false }
);

/**
 * One pass group inside a request (Kashiyatra passes only).
 * `subtotal` is the list value; `total` is this group's share of the amount
 * actually received (split by the server in proportion to list price).
 */
const ManualPaymentGroupSchema = new Schema(
  {
    passType: { type: String, required: true, enum: ["YATRI", "DARBAR", "SWARNIM"] },
    users: { type: [ManualPaymentUserSchema], required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    subtotal: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

/**
 * Main Manual Payment Request Schema
 */
export const ManualPaymentRequestSchema = new Schema(
  {
    // Unique request ID (auto-generated)
    requestId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },

    // Admin who created this request (store full info for history)
    requestedBy: {
      type: String,
      required: true,
      index: true,
    },
    requestedByName: {
      type: String,
      default: null,
    },
    requestedByRole: {
      type: String,
      enum: ["MASTER_ADMIN", "MANAGER", "OPERATOR"],
      default: null,
    },

    // Users this payment covers
    users: {
      type: [ManualPaymentUserSchema],
      required: true,
      validate: {
        validator: (v: any[]) => v.length > 0,
        message: "At least one user is required",
      },
    },

    // Number of passes (derived from users.length)
    numberOfPasses: {
      type: Number,
      required: true,
      min: 1,
    },

    // Pass type
    passType: {
      type: String,
      required: true,
      // "MIXED" = request with more than one pass group (see `groups`).
      enum: ["DARBAR", "YATRI", "SWARNIM", "ZONAL_SINGLE", "ZONAL_MULTI", "MIXED"],
    },

    // Pass groups (Kashiyatra passes). Absent on older/zonal requests, which
    // use the top-level passType/users/amount as a single group.
    groups: {
      type: [ManualPaymentGroupSchema],
      default: undefined,
    },

    // College slug (required for zonal passes)
    collegeSlug: {
      type: String,
      default: null,
    },

    // Payment details
    paymentMethod: {
      type: String,
      required: true,
      enum: ["UPI", "NETBANKING", "WALLET", "CASH"],
    },

    // List value of all groups at request time (grouped requests only).
    // amount < expectedAmount means a discount was given.
    expectedAmount: {
      type: Number,
      default: null,
    },

    // Total amount paid
    amount: {
      type: Number,
      required: true,
      min: 0,
    },

    // R2 keys for uploaded bonafide/payment proof files
    bonafides: {
      type: [String],
      default: [],
    },

    // Request status
    status: {
      type: String,
      required: true,
      enum: ["PENDING", "APPROVED", "REJECTED"],
      default: "PENDING",
      index: true,
    },

    // Processing details (who approved/rejected)
    processedBy: {
      type: String,
      default: null,
    },
    processedByName: {
      type: String,
      default: null,
    },
    processedByRole: {
      type: String,
      enum: ["MASTER_ADMIN", "MANAGER", "OPERATOR"],
      default: null,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    processNote: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// ═══════════════════════════════════════════════════════════════════
// INDEXES
// ═══════════════════════════════════════════════════════════════════

// Query by status and date
ManualPaymentRequestSchema.index({ status: 1, createdAt: -1 });

// Query by requestor
ManualPaymentRequestSchema.index({ requestedBy: 1, createdAt: -1 });

// ═══════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════

export type ManualPaymentRequestSchemaType = InferSchemaType<typeof ManualPaymentRequestSchema> & {
  createdAt: Date;
  updatedAt: Date;
};

export type ManualPaymentRequestDoc = HydratedDocument<ManualPaymentRequestSchemaType>;

export const ManualPaymentRequestModel = connInstance.getModel<ManualPaymentRequestDoc>(
  "ManualPaymentRequest",
  ManualPaymentRequestSchema
);
