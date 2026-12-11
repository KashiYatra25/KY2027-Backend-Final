/**
 * Direct (Redis-free) backfill: write every completed ZonalUserCollegeModel
 * pass to the "Zonals Registrations" Google Sheet tab.
 *
 * Rate limit: Google Sheets API v4 allows 60 requests/min per user per project.
 * Each row makes 2 requests (get + append), so 28 rows/min (DELAY_MS = 2150)
 * stays just below the 30 rows/min (60 req/min) boundary.
 *
 * Run with:
 *   npx tsx scripts/backfillZonalsDirect.ts --dry-run   # count only
 *   npx tsx scripts/backfillZonalsDirect.ts             # sync zonals
 */
import { prisma } from "@root/prisma.js";
import { ZonalUserCollegeModel } from "@root/databaseManagers/mongoose/index.js";
import { logger } from "@logger/logger.js";
import {
  appendZonalRegistrationRowIfMissing,
  describeSheetsError,
  getMissingSheetsEnvVars,
  isSheetsExportConfigured,
} from "@services/googleSheets/googleSheets.service.js";

const DELAY_MS = 2150; // ~28 rows/min (56 req/min, just below 60 req/min limit)

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  if (!isSheetsExportConfigured()) {
    logger.error("Zonals backfill aborted - Google Sheets export is NOT configured", {
      missingEnvVars: getMissingSheetsEnvVars(),
    });
    process.exitCode = 1;
    return;
  }

  const docs = await ZonalUserCollegeModel.find({ collegeSlug: "ogi" }).lean();
  logger.info("Zonals direct backfill starting", { totalDocs: docs.length, dryRun });

  let seen = 0;
  let appended = 0;
  let duplicates = 0;
  let failed = 0;

  for (const doc of docs) {
    let kyId = doc.userSnapshot?.kyId ?? "";
    let email = doc.userSnapshot?.email ?? "";
    let phone = (doc.userSnapshot as { phone?: string } | undefined)?.phone ?? "";
    const uid = String(doc.userId || "");
    const isUnmatched = uid.toLowerCase().startsWith("unmatched:");
    if (!email && isUnmatched) {
      email = uid.slice("unmatched:".length);
    }
    if (!kyId || !email || !phone) {
      let u =
        uid && !isUnmatched
          ? await prisma.user.findUnique({ where: { id: uid }, select: { kyId: true, email: true, phone: true } })
          : null;
      if (!u && kyId) {
        u = await prisma.user.findFirst({ where: { kyId }, select: { kyId: true, email: true, phone: true } });
      }
      if (!u && email) {
        u = await prisma.user.findFirst({
          where: { email: { equals: email, mode: "insensitive" } },
          select: { kyId: true, email: true, phone: true },
        });
      }
      kyId = u?.kyId || kyId;
      email = u?.email || email;
      phone = u?.phone || phone;
    }

    for (const pass of doc.passes ?? []) {
      if (pass.paymentStatus !== "completed" || !(pass.amount > 0)) continue;
      seen++;
      if (dryRun) continue;

      const row = {
        registrationId: `${String(doc._id)}-${String(pass._id ?? pass.paymentId ?? pass.purchasedAt)}`,
        kyId,
        email,
        phone,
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
        logger.error("Zonals backfill: failed to write row", {
          registrationId: row.registrationId,
          ...describeSheetsError(error),
        });
      }
      await sleep(DELAY_MS);
    }
  }

  logger.info("Zonals direct backfill finished", { seen, appended, duplicates, failed, dryRun });
}

main().catch((error) => {
  logger.error("Zonals backfill crashed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
});
