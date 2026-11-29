/**
 * Direct (Redis-free) backfill: write every completed-profile user to Google Sheets
 * without enqueuing jobs. Respects the same 25 users/min rate limit.
 *
 * Run with:
 *   npx tsx scripts/backfillSheetsDirect.ts --dry-run   # count only
 *   npx tsx scripts/backfillSheetsDirect.ts             # write everyone
 */
import { prisma } from "@root/prisma";
import { logger } from "@logger/logger.js";
import { appendUserRowIfMissing, describeSheetsError, isSheetsExportConfigured, getMissingSheetsEnvVars } from "@services/googleSheets/googleSheets.service.js";

const BATCH_SIZE = 500;
const DELAY_MS = 2500; // 25/min

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  if (!isSheetsExportConfigured()) {
    logger.error("Backfill aborted - Google Sheets export is NOT configured", { missingEnvVars: getMissingSheetsEnvVars() });
    process.exitCode = 1;
    return;
  }

  const total = await prisma.user.count({ where: { kyId: { not: null } } });
  logger.info("Direct sheets backfill starting", { totalUsersWithKyId: total, dryRun });

  let cursor: string | undefined;
  let seen = 0;
  let appended = 0;
  let duplicates = 0;
  let failed = 0;

  for (;;) {
    const users = await prisma.user.findMany({
      where: { kyId: { not: null } },
      orderBy: { id: "asc" },
      take: BATCH_SIZE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true, kyId: true, firstName: true, lastName: true, email: true, phone: true, college: true, isFromIITBhu: true, updatedAt: true },
    });
    if (users.length === 0) break;

    for (const user of users) {
      seen++;
      if (!user.kyId) continue;
      if (dryRun) continue;

      try {
        const result = await appendUserRowIfMissing({
          kyId: user.kyId,
          name: `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim(),
          email: user.email,
          phone: user.phone ?? "",
          college: user.college ?? "",
          isIITBHU: user.isFromIITBhu,
          profileCompletedAt: user.updatedAt.toISOString(),
        });
        if (result === "appended") appended++;
        else duplicates++;
      } catch (error) {
        failed++;
        logger.error("Direct backfill: failed to write user", { kyId: user.kyId, ...describeSheetsError(error) });
      }
      await sleep(DELAY_MS);
    }

    cursor = users[users.length - 1]!.id;
    logger.info("Direct backfill progress", { seen, appended, duplicates, failed, total });
  }

  logger.info("Direct backfill finished", { seen, appended, duplicates, failed, total, dryRun });
}

main()
  .catch((error) => {
    logger.error("Direct backfill crashed", { error: error instanceof Error ? error.message : String(error) });
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    setTimeout(() => process.exit(process.exitCode ?? 0), 1000);
  });
