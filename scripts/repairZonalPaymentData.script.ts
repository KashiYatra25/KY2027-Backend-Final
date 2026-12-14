/**
 * One-time REPAIR script for two zonal payment bugs.
 *
 * Bug 1: Approving a MANUAL zonal payment request set User.isPaidUser = true,
 *        which wrongly unlocked MAIN Kashiyatra fest events for zonal buyers.
 * Bug 2: The zonals KonfHub webhook stored Purchase.amountPaid in paise
 *        (x100) while everything else stores rupees, inflating revenue on the
 *        admin Payments page and the user's Purchases page by 100x.
 *
 * DEFAULT MODE IS A READ-ONLY DRY RUN. It only prints what it would change.
 * Nothing is written unless you pass one of the explicit flags below.
 *
 *   node ./JS/scripts/repairZonalPaymentData.script.js
 *       -> dry run (reads only)
 *
 *   node ./JS/scripts/repairZonalPaymentData.script.js --apply-amounts
 *       -> divides amountPaid by 100 on zonal Purchase records that are still in paise
 *
 *   node ./JS/scripts/repairZonalPaymentData.script.js --apply-revoke
 *       -> sets isPaidUser = false for the listed candidate users
 *
 * Nothing is ever deleted. Every write is conditional on the record still
 * holding the exact value that was read, so re-running is safe (idempotent).
 *
 * IMPORTANT for --apply-revoke: review the dry-run list first. A user whose
 * isPaidUser was turned on by hand via "Toggle paid status" (which leaves no
 * purchase record) cannot be told apart from a wrongly-flagged zonal buyer,
 * and would also be listed.
 */

import { prisma } from "@root/prisma";
import {
  PurchaseModel,
  ManualPaymentRequestModel,
  MAIN_FEST_PURCHASE_FILTER,
  ZONAL_PURCHASE_PASS_TYPE_REGEX,
} from "@root/databaseManagers/mongoose/index.js";
import { invalidateProfileCache } from "@services/redis/entityCache.service.js";

const applyAmounts = process.argv.includes("--apply-amounts");
const applyRevoke = process.argv.includes("--apply-revoke");

// A zonal purchase is treated as "still in paise" when amountPaid is more
// than twice the KonfHub ticket price (rupees). Real rupee amounts (incl.
// fees/taxes) are never 2x the ticket price; paise amounts are ~100x.
const PAISE_THRESHOLD_MULTIPLIER = 2;

async function repairZonalAmounts(): Promise<void> {
  console.log("\n━━━ Bug 2: zonal Purchase amounts stored in paise ━━━");

  const zonalPurchases = await PurchaseModel.find({
    passType: { $regex: ZONAL_PURCHASE_PASS_TYPE_REGEX },
    source: "konfhub",
  })
    .select("_id userId passType amountPaid konfhub.ticketPrice konfhub.bookingId")
    .lean();

  const toFix: { id: unknown; bookingId: string; from: number; to: number }[] = [];
  const skipped: string[] = [];

  for (const p of zonalPurchases) {
    const ticketPrice = Number(p.konfhub?.ticketPrice ?? 0);
    const amount = Number(p.amountPaid ?? 0);
    const bookingId = String(p.konfhub?.bookingId ?? p._id);

    if (amount <= 0) continue;
    if (ticketPrice <= 0) {
      skipped.push(`${bookingId}: amountPaid=${amount}, no ticketPrice to compare - check manually`);
      continue;
    }
    if (amount > ticketPrice * PAISE_THRESHOLD_MULTIPLIER) {
      toFix.push({ id: p._id, bookingId, from: amount, to: amount / 100 });
    }
  }

  console.log(`Zonal purchases found: ${zonalPurchases.length}`);
  console.log(`Still in paise (to fix): ${toFix.length}`);
  for (const f of toFix) console.log(`  ${f.bookingId}: ₹${f.from} -> ₹${f.to}`);
  if (skipped.length > 0) {
    console.log(`Skipped (needs manual check): ${skipped.length}`);
    for (const s of skipped) console.log(`  ${s}`);
  }

  if (!applyAmounts) {
    console.log("Dry run: no amounts changed. Pass --apply-amounts to fix.");
    return;
  }

  let fixed = 0;
  for (const f of toFix) {
    // Native collection update: only matches if the amount is still the
    // value we read (no double division), and records a marker field.
    const result = await PurchaseModel.collection.updateOne(
      { _id: f.id as never, amountPaid: f.from },
      { $set: { amountPaid: f.to, zonalAmountUnitFixedAt: new Date() } },
    );
    fixed += result.modifiedCount;
  }
  console.log(`Amounts fixed: ${fixed}`);
}

async function revokeWronglyPaidZonalUsers(): Promise<void> {
  console.log("\n━━━ Bug 1: users marked paid by a manual ZONAL approval ━━━");

  const zonalRequests = await ManualPaymentRequestModel.find({
    status: "APPROVED",
    passType: { $in: ["ZONAL_SINGLE", "ZONAL_MULTI"] },
  })
    .select("users.userId")
    .lean();

  const zonalUserIds = [
    ...new Set(zonalRequests.flatMap((r) => r.users.map((u) => u.userId))),
  ];
  console.log(`Users in approved manual zonal requests: ${zonalUserIds.length}`);
  if (zonalUserIds.length === 0) return;

  // Users who legitimately hold a main fest pass keep isPaidUser.
  const mainFestHolders = await PurchaseModel.distinct("userId", {
    userId: { $in: zonalUserIds },
    status: { $in: ["VERIFIED", "CHECKED_IN"] },
    ...MAIN_FEST_PURCHASE_FILTER,
  });
  const mainFestHolderSet = new Set(mainFestHolders.map(String));

  const candidates = await prisma.user.findMany({
    where: {
      id: { in: zonalUserIds.filter((id) => !mainFestHolderSet.has(id)) },
      isPaidUser: true,
      isFromIITBhu: false, // IIT BHU students get the main fest pass free
      // Admins (MASTER_ADMIN/MANAGER/OPERATOR) are organisers: leave them as they are.
      OR: [{ role: null }, { role: { level: "USER" } }],
    },
    select: { id: true, email: true, kyId: true },
  });

  console.log(`Kept (have a main fest pass): ${mainFestHolderSet.size}`);
  console.log(`Candidates to set isPaidUser = false: ${candidates.length}`);
  for (const u of candidates) console.log(`  ${u.kyId ?? "-"}  ${u.email}  (${u.id})`);

  if (!applyRevoke) {
    console.log("Dry run: no users changed. Review the list, then pass --apply-revoke.");
    return;
  }

  let revoked = 0;
  for (const u of candidates) {
    // Conditional update: only flips users who are still isPaidUser = true.
    const result = await prisma.user.updateMany({
      where: { id: u.id, isPaidUser: true, isFromIITBhu: false },
      data: { isPaidUser: false },
    });
    if (result.count > 0) {
      revoked += result.count;
      try {
        await invalidateProfileCache(u.id);
      } catch {
        console.log(`  (cache invalidation failed for ${u.email}; it expires on its own or via admin "invalidate cache")`);
      }
    }
  }
  console.log(`Users revoked: ${revoked}`);
}

async function main(): Promise<void> {
  const mode = applyAmounts || applyRevoke
    ? `APPLY (${[applyAmounts && "amounts", applyRevoke && "revoke"].filter(Boolean).join(", ")})`
    : "DRY RUN (read-only)";
  console.log(`Zonal payment repair - mode: ${mode}`);

  await repairZonalAmounts();
  await revokeWronglyPaidZonalUsers();
}

main()
  .catch((error) => {
    console.error("Repair script failed:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    setTimeout(() => process.exit(process.exitCode ?? 0), 1000);
  });
