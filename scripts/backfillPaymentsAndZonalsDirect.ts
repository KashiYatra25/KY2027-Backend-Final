/**
 * Direct (Redis-free) backfill: sync verified manual payments, verified website
 * (KonfHub) payments, and zonals event registrations to their respective Google
 * Sheets tabs. Respects the 25 rows/min rate limit.
 *
 * Run with:
 *   npx tsx scripts/backfillPaymentsAndZonalsDirect.ts --dry-run   # count only
 *   npx tsx scripts/backfillPaymentsAndZonalsDirect.ts             # sync all
 */
import { PurchaseModel, ZonalUserCollegeModel } from "@root/databaseManagers/mongoose/index.js";
import { logger } from "@logger/logger.js";
import {
  appendManualPaymentRowIfMissing,
  appendWebsitePaymentRowIfMissing,
  appendZonalRegistrationRowIfMissing,
  describeSheetsError,
  getMissingSheetsEnvVars,
  isSheetsExportConfigured,
} from "@services/googleSheets/googleSheets.service.js";

const DELAY_MS = 2500; // 25/min

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function syncVerifiedPurchases(dryRun: boolean): Promise<void> {
  const purchases = await PurchaseModel.find({ status: "VERIFIED" }).lean();
  logger.info("Syncing verified purchases to Google Sheets", { total: purchases.length, dryRun });

  let appended = 0;
  let duplicates = 0;
  let failed = 0;

  for (const p of purchases) {
    if (dryRun) continue;

    const isManual = p.source === "manual_other";
    const row = {
      purchaseId: String(p._id),
      kyId: p.userSnapshot?.kyId ?? "",
      email: p.userSnapshot?.email ?? "",
      passType: p.passType,
      amountPaid: p.amountPaid,
      source: p.source,
      paymentMethod: isManual ? (p.manualVerification?.paymentMethod ?? "") : "konfhub",
      verifiedBy: isManual ? (p.manualVerification?.verifiedBy ?? "") : "konfhub_webhook",
      bookingId: p.konfhub?.bookingId ?? "",
      paymentId: p.konfhub?.paymentId ?? "",
      verifiedAt: (p.manualVerification?.verifiedAt ?? p.konfhub?.registeredAt ?? p.createdAt ?? new Date()).toISOString(),
    };

    try {
      const result = isManual
        ? await appendManualPaymentRowIfMissing(row)
        : await appendWebsitePaymentRowIfMissing(row);
      if (result === "appended") appended++;
      else duplicates++;
    } catch (error) {
      failed++;
      logger.error("Backfill: failed to write purchase", {
        purchaseId: row.purchaseId,
        source: row.source,
        ...describeSheetsError(error),
      });
    }
    await sleep(DELAY_MS);
  }

  logger.info("Verified purchases sync finished", { total: purchases.length, appended, duplicates, failed, dryRun });
}

async function syncZonalRegistrations(dryRun: boolean): Promise<void> {
  const docs = await ZonalUserCollegeModel.find({}).lean();
  logger.info("Syncing zonals registrations to Google Sheets", { totalDocs: docs.length, dryRun });

  let appended = 0;
  let duplicates = 0;
  let failed = 0;

  for (const doc of docs) {
    for (const pass of doc.passes ?? []) {
      if (pass.paymentStatus !== "completed") continue;
      if (dryRun) continue;

      const row = {
        registrationId: `${String(doc._id)}-${String(pass._id ?? pass.paymentId ?? pass.purchasedAt)}`,
        kyId: doc.userSnapshot?.kyId ?? "",
        email: doc.userSnapshot?.email ?? "",
        collegeSlug: doc.collegeSlug,
        passType: pass.passType,
        amount: pass.amount,
        paymentSource: pass.paymentSource,
        paymentId: pass.paymentId ?? "",
        purchasedAt: (pass.purchasedAt ?? new Date()).toISOString(),
      };

      try {
        const result = await appendZonalRegistrationRowIfMissing(row);
        if (result === "appended") appended++;
        else duplicates++;
      } catch (error) {
        failed++;
        logger.error("Backfill: failed to write zonal registration", {
          registrationId: row.registrationId,
          ...describeSheetsError(error),
        });
      }
      await sleep(DELAY_MS);
    }
  }

  logger.info("Zonals registrations sync finished", { appended, duplicates, failed, dryRun });
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  if (!isSheetsExportConfigured()) {
    logger.error("Backfill aborted - Google Sheets export is NOT configured", {
      missingEnvVars: getMissingSheetsEnvVars(),
    });
    process.exitCode = 1;
    return;
  }

  await syncVerifiedPurchases(dryRun);
  await syncZonalRegistrations(dryRun);
}

main().catch((error) => {
  logger.error("Payments & zonals backfill crashed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
});
