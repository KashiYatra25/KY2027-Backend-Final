import type { Response, NextFunction } from "express";
import { catchAsync } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import {
  PurchaseModel,
  ZonalUserCollegeModel,
  MAIN_FEST_PURCHASE_FILTER,
} from "@root/databaseManagers/mongoose/index.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";

// ═══════════════════════════════════════════════════════════════════
// GET REVENUE ANALYTICS (Admin)
// GET /admin/revenue?days=30
//
// Aggregates Kashiyatra purchases (Purchase) and zonal passes
// (ZonalUserCollege) into:
//   - headline totals (revenue, count, average)
//   - date-wise revenue trend (for a line/area chart)
//   - pass-wise revenue + count breakdown (for a bar chart)
//
// Only "earning" purchases are counted: VERIFIED and CHECKED_IN.
// (PENDING_VERIFICATION / CANCELLED / REJECTED / CHECKED_OUT excluded.)
//
// Requires: MASTER_ADMIN or MANAGER role (enforced at the route).
// ═══════════════════════════════════════════════════════════════════

const EARNING_STATUSES = ["VERIFIED", "CHECKED_IN"] as const;

const MAIN_PASS_LABELS: Record<string, string> = {
  YATRI: "Yatri Pass",
  DARBAR: "Darbar Pass",
  SWARNIM: "Swarnim Pass",
};

/** "SWARNIM" / "Swarnim Pass" / "swarnim pass" -> "Swarnim Pass". */
function normalizeMainPassName(passType: string | null | undefined): string {
  if (!passType) return "Unknown";
  const key = passType.trim().toUpperCase().replace(/\s+PASS$/, "");
  return MAIN_PASS_LABELS[key] ?? passType.trim();
}

const getRevenueAnalytics = catchAsync(
  async (
    req: AdminRequestWithVerifiedCreds,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    // Optional trend window in days (default 30, capped 1..365).
    const days = Math.min(365, Math.max(1, parseInt(req.query.days as string) || 30));

    const now = new Date();
    const since = new Date(now);
    since.setDate(since.getDate() - (days - 1));
    since.setHours(0, 0, 0, 0);

    // Main fest only: zonal purchases are excluded and reported separately
    // below (from ZonalUserCollege, which covers webhook AND manual zonal passes).
    const earningMatch = {
      status: { $in: [...EARNING_STATUSES] },
      ...MAIN_FEST_PURCHASE_FILTER,
    };

    // ─── Headline totals ─────────────────────────────────────────────
    const totalsAgg = await PurchaseModel.aggregate<{
      _id: null;
      totalRevenue: number;
      totalPurchases: number;
    }>([
      { $match: earningMatch },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: "$amountPaid" },
          totalPurchases: { $sum: 1 },
        },
      },
    ]);

    const totalRevenue = totalsAgg[0]?.totalRevenue ?? 0;
    const totalPurchases = totalsAgg[0]?.totalPurchases ?? 0;
    const averageOrderValue =
      totalPurchases > 0 ? Math.round(totalRevenue / totalPurchases) : 0;

    // ─── Main fest: date-wise trend (within the window) ──────────────
    const byDateAgg = await PurchaseModel.aggregate<{
      _id: string;
      revenue: number;
      count: number;
    }>([
      { $match: { ...earningMatch, createdAt: { $gte: since } } },
      {
        $group: {
          _id: {
            $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" },
          },
          revenue: { $sum: "$amountPaid" },
          count: { $sum: 1 },
        },
      },
    ]);

    // ─── Main fest: pass-wise breakdown ──────────────────────────────
    const byPassAgg = await PurchaseModel.aggregate<{
      _id: string | null;
      revenue: number;
      count: number;
    }>([
      { $match: earningMatch },
      {
        $group: {
          _id: "$passType",
          revenue: { $sum: "$amountPaid" },
          count: { $sum: 1 },
        },
      },
    ]);

    // ─── Zonals ──────────────────────────────────────────────────────
    // Source of truth is ZonalUserCollege.passes: it holds BOTH KonfHub and
    // manual zonal passes (Purchase records exist only for KonfHub ones).
    const zonalPassStage = [
      { $unwind: "$passes" },
      { $match: { "passes.paymentStatus": "completed" } },
    ];

    const zonalAgg = await ZonalUserCollegeModel.aggregate<{
      _id: null;
      totalRevenue: number;
      totalPasses: number;
    }>([
      ...zonalPassStage,
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: "$passes.amount" },
          totalPasses: { $sum: 1 },
        },
      },
    ]);

    const zonalByDateAgg = await ZonalUserCollegeModel.aggregate<{
      _id: string;
      revenue: number;
      count: number;
    }>([
      ...zonalPassStage,
      { $addFields: { paidAt: { $ifNull: ["$passes.purchasedAt", "$createdAt"] } } },
      { $match: { paidAt: { $gte: since } } },
      {
        $group: {
          _id: {
            $dateToString: { format: "%Y-%m-%d", date: "$paidAt", timezone: "Asia/Kolkata" },
          },
          revenue: { $sum: "$passes.amount" },
          count: { $sum: 1 },
        },
      },
    ]);

    const zonalByPassAgg = await ZonalUserCollegeModel.aggregate<{
      _id: { college: string; passType: string };
      revenue: number;
      count: number;
    }>([
      ...zonalPassStage,
      {
        $group: {
          _id: { college: "$collegeSlug", passType: "$passes.passType" },
          revenue: { $sum: "$passes.amount" },
          count: { $sum: 1 },
        },
      },
    ]);

    const zonalTotalRevenue = zonalAgg[0]?.totalRevenue ?? 0;
    const zonalTotalPasses = zonalAgg[0]?.totalPasses ?? 0;

    // ─── Combined date series (zero-filled, no gaps) ─────────────────
    const mainByDate = new Map(byDateAgg.map((d) => [d._id, d]));
    const zonalByDate = new Map(zonalByDateAgg.map((d) => [d._id, d]));
    const revenueByDate: {
      date: string;
      revenue: number;
      count: number;
      mainRevenue: number;
      zonalRevenue: number;
    }[] = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(since);
      d.setDate(since.getDate() + i);
      // YYYY-MM-DD in local (IST) terms to match the aggregation timezone.
      const key = d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      const m = mainByDate.get(key);
      const z = zonalByDate.get(key);
      const mainRevenue = m?.revenue ?? 0;
      const zonalRevenue = z?.revenue ?? 0;
      revenueByDate.push({
        date: key,
        revenue: mainRevenue + zonalRevenue,
        count: (m?.count ?? 0) + (z?.count ?? 0),
        mainRevenue,
        zonalRevenue,
      });
    }

    // ─── Combined pass breakdown ─────────────────────────────────────
    // Manual approvals store the enum ("SWARNIM") while KonfHub stores the
    // display name ("Swarnim Pass"); merge them under one label.
    const mainPassTotals = new Map<string, { revenue: number; count: number }>();
    for (const p of byPassAgg) {
      const label = normalizeMainPassName(p._id);
      const prev = mainPassTotals.get(label) ?? { revenue: 0, count: 0 };
      mainPassTotals.set(label, { revenue: prev.revenue + p.revenue, count: prev.count + p.count });
    }
    const revenueByPass = [
      ...[...mainPassTotals].map(([passType, v]) => ({
        passType,
        group: "kashiyatra" as const,
        revenue: v.revenue,
        count: v.count,
      })),
      ...zonalByPassAgg.map((p) => ({
        passType: `Zonals ${String(p._id.college ?? "").toUpperCase()} - ${
          p._id.passType === "MULTI_EVENT" ? "Multi Event" : "Single Event"
        }`,
        group: "zonals" as const,
        revenue: p.revenue,
        count: p.count,
      })),
    ].sort((a, b) => b.revenue - a.revenue);

    const overallRevenue = totalRevenue + zonalTotalRevenue;
    const overallPasses = totalPurchases + zonalTotalPasses;

    new OkResponseStrategy().handleResponse(res, {
      info: "Revenue analytics fetched successfully",
      rangeDays: days,
      currency: "INR",
      // Kashiyatra (main fest) passes only.
      totals: {
        totalRevenue,
        totalPurchases,
        averageOrderValue,
      },
      // Zonal passes only (KonfHub + manual).
      zonals: {
        totalRevenue: zonalTotalRevenue,
        totalPasses: zonalTotalPasses,
      },
      // Kashiyatra + Zonals combined.
      overall: {
        totalRevenue: overallRevenue,
        totalPasses: overallPasses,
        averageOrderValue: overallPasses > 0 ? Math.round(overallRevenue / overallPasses) : 0,
      },
      revenueByDate,
      revenueByPass,
    });
  },
);

export { getRevenueAnalytics };
