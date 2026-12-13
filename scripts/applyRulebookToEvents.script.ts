/**
 * Safely apply the official rulebook (scripts/data/rulebook.data.ts) to the
 * LIVE events table, in place.
 *
 *   node ./JS/scripts/applyRulebookToEvents.script.js           -> dry run (read-only report)
 *   node ./JS/scripts/applyRulebookToEvents.script.js --apply   -> write the changes
 *
 * Safety guarantees:
 * - Never creates or deletes events. Only UPDATEs existing rows matched by slug.
 * - Only touches: participationType, minTeamSize, maxTeamSize, tagline,
 *   description, rules. Ids, slugs, names, prizes, venues, coordinators and
 *   registrationOpen are never changed.
 * - Never touches registrations or teams (MongoDB is only read).
 * - If an event has active registrations and its participation type would
 *   change (e.g. TEAM -> INDIVIDUAL), the type and size change for that event
 *   is SKIPPED and reported, so existing registrations stay consistent.
 * - Before applying, the current values of every changed event are written to
 *   scripts/backups/events-before-<timestamp>.json so they can be restored.
 * - All updates run in one transaction: either all succeed or none do.
 *
 * After applying, invalidate caches (admin panel -> Settings -> invalidate all
 * caches) so the site shows the new data immediately.
 */

import { mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import { prisma } from "@root/prisma.js";
import { EventRegistrationModel, TeamModel } from "@root/databaseManagers/mongoose/index.js";
import { RULEBOOK_EVENTS, type RulebookEventDetails } from "./data/rulebook.data.js";

const apply = process.argv.includes("--apply");

type ManagedFields = {
  participationType: string;
  minTeamSize: number | null;
  maxTeamSize: number | null;
  tagline: string;
  description: string;
  rules: string[];
};

function sameArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function desiredChanges(current: ManagedFields, rb: RulebookEventDetails): Partial<ManagedFields> {
  const changes: Partial<ManagedFields> = {};
  if (rb.participationType && rb.participationType !== current.participationType) {
    changes.participationType = rb.participationType;
  }
  if (rb.minTeamSize !== undefined && rb.minTeamSize !== current.minTeamSize) {
    changes.minTeamSize = rb.minTeamSize;
  }
  if (rb.maxTeamSize !== undefined && rb.maxTeamSize !== current.maxTeamSize) {
    changes.maxTeamSize = rb.maxTeamSize;
  }
  if (rb.tagline && rb.tagline !== current.tagline) changes.tagline = rb.tagline;
  if (rb.description && rb.description !== current.description) changes.description = rb.description;
  if (!sameArray(rb.rules, current.rules)) changes.rules = rb.rules;
  return changes;
}

async function main(): Promise<void> {
  console.log(`Apply rulebook to events - mode: ${apply ? "APPLY" : "DRY RUN (read-only)"}\n`);

  const events = await prisma.event.findMany({
    select: {
      id: true, slug: true, name: true, participationType: true,
      minTeamSize: true, maxTeamSize: true, tagline: true, description: true, rules: true,
    },
    orderBy: [{ category: "asc" }, { slug: "asc" }],
  });
  const bySlug = new Map(events.map((e) => [e.slug, e]));

  const missingInDb = Object.keys(RULEBOOK_EVENTS).filter((s) => !bySlug.has(s));
  const notInRulebook = events.filter((e) => !RULEBOOK_EVENTS[e.slug]).map((e) => e.slug);

  const plan: { slug: string; changes: Partial<ManagedFields>; before: ManagedFields }[] = [];
  const skippedTypeChanges: string[] = [];
  const sizeWarnings: string[] = [];

  for (const event of events) {
    const rb = RULEBOOK_EVENTS[event.slug];
    if (!rb) continue;

    const before: ManagedFields = {
      participationType: event.participationType,
      minTeamSize: event.minTeamSize,
      maxTeamSize: event.maxTeamSize,
      tagline: event.tagline,
      description: event.description,
      rules: event.rules,
    };
    const changes = desiredChanges(before, rb);
    if (Object.keys(changes).length === 0) continue;

    const activeRegs = await EventRegistrationModel.find({
      eventSlug: event.slug,
      status: { $ne: "cancelled" },
    })
      .select("teamId userId participationType")
      .lean();

    // Type change with existing registrations -> keep type and sizes as they are.
    if (changes.participationType && activeRegs.length > 0) {
      skippedTypeChanges.push(
        `${event.slug}: ${before.participationType} -> ${changes.participationType} skipped (${activeRegs.length} active registrations). Sizes kept too.`,
      );
      delete changes.participationType;
      delete changes.minTeamSize;
      delete changes.maxTeamSize;
    }

    // Report (never modify) existing team registrations outside the new size range.
    const newMin = changes.minTeamSize !== undefined ? changes.minTeamSize : before.minTeamSize;
    const newMax = changes.maxTeamSize !== undefined ? changes.maxTeamSize : before.maxTeamSize;
    const teamIds = activeRegs.map((r) => r.teamId).filter((t): t is string => !!t);
    if (teamIds.length > 0 && (changes.minTeamSize !== undefined || changes.maxTeamSize !== undefined)) {
      const teams = await TeamModel.find({ teamId: { $in: teamIds } }).select("teamId members").lean();
      for (const t of teams) {
        const size = t.members.length;
        if ((newMin !== null && size < newMin) || (newMax !== null && size > newMax)) {
          sizeWarnings.push(`${event.slug}: team ${t.teamId} has ${size} members (new range ${newMin ?? "-"}-${newMax ?? "-"}). Registration is kept as is.`);
        }
      }
    }

    if (Object.keys(changes).length > 0) plan.push({ slug: event.slug, changes, before });
  }

  // ── Report ──────────────────────────────────────────────────────────
  console.log(`Events in DB: ${events.length}. Events to update: ${plan.length}.\n`);
  for (const p of plan) {
    const parts: string[] = [];
    const c = p.changes;
    if (c.participationType) parts.push(`type ${p.before.participationType} -> ${c.participationType}`);
    if (c.minTeamSize !== undefined || c.maxTeamSize !== undefined) {
      const min = c.minTeamSize !== undefined ? c.minTeamSize : p.before.minTeamSize;
      const max = c.maxTeamSize !== undefined ? c.maxTeamSize : p.before.maxTeamSize;
      parts.push(`size ${p.before.minTeamSize ?? "-"}-${p.before.maxTeamSize ?? "-"} -> ${min ?? "-"}-${max ?? "-"}`);
    }
    if (c.tagline) parts.push(`tagline -> "${c.tagline}"`);
    if (c.description) parts.push("description");
    if (c.rules) parts.push(`rules (${c.rules.length})`);
    console.log(`  ${p.slug.padEnd(20)} ${parts.join(", ")}`);
  }
  if (skippedTypeChanges.length) {
    console.log("\nSkipped type changes (events already have registrations):");
    skippedTypeChanges.forEach((s) => console.log(`  ${s}`));
  }
  if (sizeWarnings.length) {
    console.log("\nExisting team registrations outside the new size range (not changed):");
    sizeWarnings.forEach((s) => console.log(`  ${s}`));
  }
  if (missingInDb.length) console.log(`\nIn rulebook data but not in DB (not created): ${missingInDb.join(", ")}`);
  if (notInRulebook.length) console.log(`In DB but not in rulebook (not touched): ${notInRulebook.join(", ")}`);

  if (!apply) {
    console.log("\nDry run: nothing was written. Re-run with --apply to update.");
    return;
  }
  if (plan.length === 0) {
    console.log("\nNothing to update.");
    return;
  }

  // ── Backup current values, then update in one transaction ───────────
  const here = dirname(fileURLToPath(import.meta.url));
  const backupDir = join(here, "..", "..", "scripts", "backups");
  mkdirSync(backupDir, { recursive: true });
  const backupFile = join(backupDir, `events-before-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(
    backupFile,
    JSON.stringify(plan.map((p) => ({ slug: p.slug, before: p.before })), null, 2),
  );
  console.log(`\nBackup of current values written to ${backupFile}`);

  await prisma.$transaction(
    plan.map((p) =>
      prisma.event.update({
        where: { slug: p.slug },
        data: {
          ...(p.changes.participationType && {
            participationType: p.changes.participationType as never,
          }),
          ...(p.changes.minTeamSize !== undefined && { minTeamSize: p.changes.minTeamSize }),
          ...(p.changes.maxTeamSize !== undefined && { maxTeamSize: p.changes.maxTeamSize }),
          ...(p.changes.tagline && { tagline: p.changes.tagline }),
          ...(p.changes.description && { description: p.changes.description }),
          ...(p.changes.rules && { rules: p.changes.rules }),
        },
      }),
    ),
  );
  console.log(`Updated ${plan.length} events.`);
  console.log("Now invalidate caches from the admin panel (Settings) so the site shows the new data.");
}

main()
  .catch((error) => {
    console.error("Failed:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await mongoose.disconnect().catch(() => undefined);
    setTimeout(() => process.exit(process.exitCode ?? 0), 500);
  });
