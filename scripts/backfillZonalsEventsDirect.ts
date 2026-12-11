/**
 * Direct (Redis-free) backfill: write every ZonalUserCollegeModel.registeredEvents
 * entry to the "Events" Google Sheet tab.
 *
 * Run with:
 *   npx tsx scripts/backfillZonalsEventsDirect.ts --dry-run   # count only
 *   npx tsx scripts/backfillZonalsEventsDirect.ts             # sync all
 */
import { prisma } from "@root/prisma.js";
import { ZonalUserCollegeModel } from "@root/databaseManagers/mongoose/index.js";
import { logger } from "@logger/logger.js";
import {
  appendZonalEventRowIfMissing,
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
    logger.error("Zonals events backfill aborted - Google Sheets export is NOT configured", {
      missingEnvVars: getMissingSheetsEnvVars(),
    });
    process.exitCode = 1;
    return;
  }

  const docs = await ZonalUserCollegeModel.find({ collegeSlug: "ogi" }).lean();
  logger.info("Zonals events backfill starting", { totalDocs: docs.length, dryRun });

  let seen = 0;
  let appended = 0;
  let duplicates = 0;
  let failed = 0;

  for (const doc of docs) {
    const events = doc.registeredEvents ?? [];
    if (events.length === 0) continue;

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

    for (const ev of events) {
      seen++;
      if (dryRun) continue;

      const eventId = typeof ev === "string" ? ev : String((ev as { eventId?: unknown }).eventId ?? "");
      const eventName = typeof ev === "string" ? ev : String((ev as { eventName?: unknown }).eventName ?? eventId);
      const registeredAt = typeof ev === "string" ? new Date() : ((ev as { registeredAt?: Date }).registeredAt ?? new Date());

      const row = {
        eventRegistrationId: `${String(doc._id)}-${eventId}`,
        kyId,
        email,
        phone,
        collegeSlug: doc.collegeSlug,
        eventId,
        eventName,
        registeredAt: new Date(registeredAt).toISOString(),
      };

      try {
        const result = await appendZonalEventRowIfMissing(row);
        if (result === "appended") appended++;
        else duplicates++;
      } catch (error) {
        failed++;
        logger.error("Zonals events backfill: failed to write row", {
          eventRegistrationId: row.eventRegistrationId,
          ...describeSheetsError(error),
        });
      }
      await sleep(DELAY_MS);
    }
  }

  logger.info("Zonals events backfill finished", { seen, appended, duplicates, failed, dryRun });
}

main().catch((error) => {
  logger.error("Zonals events backfill crashed", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
});
