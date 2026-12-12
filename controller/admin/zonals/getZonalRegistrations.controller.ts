import type { Response, NextFunction } from "express";
import { catchAsync, type VerifiedRequest } from "zodex-axon/core";
import { OkResponseStrategy } from "zodex-axon/responses";
import { prisma } from "@root/prisma.js";
import { ZonalUserCollegeModel } from "@root/databaseManagers/mongoose/index.js";
import type { AdminRequestWithVerifiedCreds } from "@controller/admin/helper/types/jwt.types.js";
import type { GetZonalRegistrationsQuerySchemaType } from "@schemas/admin/admin.schema.js";

/**
 * Escape special regex characters to prevent ReDoS / regex injection
 */
function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * GET /admin/zonals/registrations
 * Get all zonal registrations/passes with details
 * 
 * Query params (validated by getZonalRegistrationsQuerySchema → req.validatedQuery):
 * - page: number (default 1)
 * - limit: number (default 20, max 50)
 * - collegeSlug: string (filter by college)
 * - passType: single value or comma-separated list (SINGLE_EVENT, MULTI_EVENT)
 * - paymentStatus: single value or comma-separated list (pending, completed, failed, refunded)
 * - search: string (search by email, name, kyId)
 * 
 * Requires: MASTER_ADMIN or MANAGER role
 */
const getZonalRegistrations = catchAsync(
  async (
    req: VerifiedRequest<
      { query: GetZonalRegistrationsQuerySchemaType },
      AdminRequestWithVerifiedCreds
    >,
    res: Response,
    _next: NextFunction,
  ): Promise<void> => {
    const {
      page,
      limit,
      collegeSlug: collegeSlugParam,
      passType: passTypes,
      paymentStatus: statuses,
      search: searchParam,
    } = req.validatedQuery;
    const collegeSlug = collegeSlugParam?.trim() || "";
    const search = searchParam?.trim() || "";

    // Build query
    const query: Record<string, unknown> = {};
    
    if (collegeSlug) {
      query.collegeSlug = collegeSlug;
    }
    
    // Filter by pass type - multi-select (schema already split + validated CSV)
    if (passTypes && passTypes.length > 0) {
      query["passes.passType"] = passTypes.length === 1 ? passTypes[0] : { $in: passTypes };
    }
    
    // Filter by payment status - multi-select (schema already split + validated CSV)
    if (statuses && statuses.length > 0) {
      query["passes.paymentStatus"] = statuses.length === 1 ? statuses[0] : { $in: statuses };
    }

    // Search by user snapshot fields (escaped to prevent regex injection)
    if (search) {
      const safeSearch = escapeRegex(search);
      query.$or = [
        { "userSnapshot.email": { $regex: safeSearch, $options: "i" } },
        { "userSnapshot.name": { $regex: safeSearch, $options: "i" } },
        { "userSnapshot.kyId": { $regex: safeSearch, $options: "i" } },
        { "userSnapshot.phone": { $regex: safeSearch, $options: "i" } },
      ];
    }

    // Get total count
    const totalCount = await ZonalUserCollegeModel.countDocuments(query);

    // Get paginated registrations
    const zonalPasses = await ZonalUserCollegeModel.find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    // Get all unique user IDs
    const userIds = [...new Set(zonalPasses.map(z => z.userId))];

    // Fetch user details from Prisma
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
        phone: true,
      },
    }) : [];
    const userMap = new Map(users.map(u => [u.id, u]));

    // Transform zonal passes with details
    const zonalRegistrationsWithDetails = zonalPasses.map(zonal => {
      const user = userMap.get(zonal.userId);
      
      const passes = zonal.passes || [];
      const registeredEvents = zonal.registeredEvents || [];

      // Calculate totals
      const totalPasses = passes.length;
      const completedPasses = passes.filter(p => p.paymentStatus === "completed").length;
      const totalAmount = passes
        .filter(p => p.paymentStatus === "completed")
        .reduce((sum, p) => sum + (p.amount || 0), 0);
      
      // Get latest pass purchase
      const latestPass = passes.length > 0 
        ? passes.reduce((latest, p) => 
            new Date(p.purchasedAt || 0) > new Date(latest.purchasedAt || 0) ? p : latest
          )
        : null;

      return {
        id: zonal._id.toString(),
        userId: zonal.userId,
        collegeSlug: zonal.collegeSlug,
        eventLimit: zonal.eventLimit,
        registeredEventsCount: registeredEvents.length,
        registeredEvents,
        passes: passes.map(p => ({
          id: p._id?.toString(),
          passType: p.passType,
          amount: p.amount,
          paymentStatus: p.paymentStatus,
          paymentId: p.paymentId,
          paymentSource: p.paymentSource,
          ticketUrl: p.ticketUrl,
          invoiceUrl: p.invoiceUrl,
          purchasedAt: p.purchasedAt,
        })),
        totalPasses,
        completedPasses,
        totalAmount,
        latestPassType: latestPass?.passType || null,
        latestPaymentStatus: latestPass?.paymentStatus || null,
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
          phone: user.phone,
        } : zonal.userSnapshot ? {
          // Fallback to snapshot if user not found
          userId: zonal.userId,
          firstName: zonal.userSnapshot.name?.split(" ")[0],
          lastName: zonal.userSnapshot.name?.split(" ").slice(1).join(" "),
          email: zonal.userSnapshot.email,
          college: zonal.userSnapshot.college,
          kyId: zonal.userSnapshot.kyId,
          phone: zonal.userSnapshot.phone,
        } : null,
        createdAt: zonal.createdAt,
        updatedAt: zonal.updatedAt,
      };
    });

    const totalPages = Math.ceil(totalCount / limit);

    // Get stats - aggregate across all documents
    const [
      totalZonalPasses,
      uniqueUsers,
      singleEventPasses,
      multiEventPasses,
      completedPayments,
      pendingPayments,
      totalRegisteredEvents,
    ] = await Promise.all([
      ZonalUserCollegeModel.countDocuments({}),
      ZonalUserCollegeModel.distinct("userId").then(ids => ids.length),
      ZonalUserCollegeModel.countDocuments({ "passes.passType": "SINGLE_EVENT" }),
      ZonalUserCollegeModel.countDocuments({ "passes.passType": "MULTI_EVENT" }),
      ZonalUserCollegeModel.countDocuments({ "passes.paymentStatus": "completed" }),
      ZonalUserCollegeModel.countDocuments({ "passes.paymentStatus": "pending" }),
      ZonalUserCollegeModel.aggregate([
        { $project: { count: { $size: { $ifNull: ["$registeredEvents", []] } } } },
        { $group: { _id: null, total: { $sum: "$count" } } },
      ]).then(result => result[0]?.total || 0),
    ]);

    // Get revenue stats
    const revenueStats = await ZonalUserCollegeModel.aggregate([
      { $unwind: "$passes" },
      { $match: { "passes.paymentStatus": "completed" } },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: "$passes.amount" },
          avgAmount: { $avg: "$passes.amount" },
        },
      },
    ]);

    // Get college-wise breakdown
    const collegeStats = await ZonalUserCollegeModel.aggregate([
      {
        $group: {
          _id: "$collegeSlug",
          count: { $sum: 1 },
          registeredEvents: { $sum: { $size: { $ifNull: ["$registeredEvents", []] } } },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 10 },
    ]);

    new OkResponseStrategy().handleResponse(res, {
      info: "Zonal registrations fetched successfully",
      registrations: zonalRegistrationsWithDetails,
      pagination: {
        totalCount,
        totalPages,
        currentPage: page,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      stats: {
        totalPasses: totalZonalPasses,
        uniqueUsers,
        singleEvent: singleEventPasses,
        multiEvent: multiEventPasses,
        completed: completedPayments,
        pending: pendingPayments,
        totalRegisteredEvents,
        totalRevenue: revenueStats[0]?.totalRevenue || 0,
        avgAmount: Math.round(revenueStats[0]?.avgAmount || 0),
      },
      collegeBreakdown: collegeStats.map(c => ({
        collegeSlug: c._id,
        passCount: c.count,
        registeredEvents: c.registeredEvents,
      })),
    });
  },
);

export { getZonalRegistrations };
