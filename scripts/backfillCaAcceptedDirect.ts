/**
 * Direct (Redis-free) backfill: write every ACCEPTED CA application
 * to the "CA Accepted" Google Sheet tab.
 *
 * Columns: kyId, name, college, phone
 *
 * Run with:
 *   npx tsx scripts/backfillCaAcceptedDirect.ts --dry-run
 *   npx tsx scripts/backfillCaAcceptedDirect.ts
 */
import { prisma } from "@root/prisma.js";
import { logger } from "@logger/logger.js";
import {
  appendCaAcceptedRowIfMissing,
  describeSheetsError,
  getMissingSheetsEnvVars,
  isSheetsExportConfigured,
} from "@services/googleSheets/googleSheets.service.js";

const DELAY_MS = 2150;

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  if (!isSheetsExportConfigured()) {
    logger.error("CA Accepted backfill aborted - Google Sheets export is NOT configured", {
      missingEnvVars: getMissingSheetsEnvVars(),
    });
    process.exitCode = 1;
    return;
  }

  const apps = await prisma.caApplication.findMany({
    where: { status: "ACCEPTED" },
    include: {
      user: {
        select: {
          kyId: true,
          firstName: true,
          lastName: true,
          college: true,
          phone: true,
        },
      },
    },
  });

  logger.info("CA Accepted direct backfill starting", { totalApps: apps.length, dryRun });

  let seen = 0;
  let appended = 0;
  let duplicates = 0;
  let failed = 0;

  for (const app of apps) {
    const kyId = app.user?.kyId ?? "";
    if (!kyId) continue;

    seen++;
    if (dryRun) continue;

    const name = app.user?.firstName
      ? `${app.user.firstName} ${app.user.lastName || ""}`.trim()
      : "Applicant";

    const row = {
      kyId,
      name,
      college: app.user?.college ?? "",
      phone: app.user?.phone ?? "",
    };

    try {
      const result = await appendCaAcceptedRowIfMissing(row);
      if (result === "appended") appended++;
      else duplicates++;
    } catch (error) {
      failed++;
      logger.error("CA Accepted backfill: failed to write row", {
        kyId,
        ...describeSheetsError(error),
      });
    }
    await sleep(DELAY_MS);
  }

  logger.info("CA Accepted direct backfill finished", { seen, appended, duplicates, failed, dryRun });
}

main().catch((error) => {
  logger.error("CA Accepted backfill crashed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
});
