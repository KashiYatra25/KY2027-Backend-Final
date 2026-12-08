import fs from "node:fs";
import path from "node:path";
import { prisma } from "@root/prisma.js";
import { ZonalUserCollegeModel } from "@root/databaseManagers/mongoose/index.js";
import { appendZonalRegistrationRowIfMissing } from "@services/googleSheets/googleSheets.service.js";

interface ExcelRow {
  Name: string;
  "Email Address": string;
  "Payment ID": string | null;
  "Ticket Name": string;
  "Registered At": string;
  "Booking Id": string;
  "Amount Paid": string | number;
  "Ky Id": string | null;
}

async function main() {
  const jsonPath = path.resolve("scripts/ogi_zonals_import.json");
  const rows: ExcelRow[] = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  console.log(`Importing ${rows.length} OGI zonals attendees...`);

  for (const row of rows) {
    const email = (row["Email Address"] || "").trim().toLowerCase();
    const rawKyId = (row["Ky Id"] || "").trim();
    const kyIdInput = rawKyId && rawKyId.toLowerCase() !== "not assigned" ? rawKyId : null;
    const bookingId = String(row["Booking Id"] || "").trim();
    const ticketName = (row["Ticket Name"] || "").trim();
    const passType = ticketName.toLowerCase().includes("multi") ? "MULTI_EVENT" : "SINGLE_EVENT";
    const amount = Number(row["Amount Paid"] || 0);
    const collegeSlug = "ogi";

    // Match user in Prisma by kyId first, then email
    let user = kyIdInput
      ? await prisma.user.findFirst({ where: { kyId: kyIdInput } })
      : null;
    if (!user && email) {
      user = await prisma.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
      });
    }

    const userId = user?.id ?? `UNMATCHED_${bookingId}`;
    const resolvedKyId = user?.kyId ?? kyIdInput ?? "";
    const resolvedEmail = user?.email ?? email;

    const newPass = {
      passType,
      amount,
      paymentStatus: "completed" as const,
      paymentSource: "konfhub" as const,
      paymentId: bookingId,
      purchasedAt: new Date(),
    };

    let doc;
    try {
      doc = await ZonalUserCollegeModel.findOneAndUpdate(
        {
          userId,
          collegeSlug,
          "passes.paymentId": { $ne: bookingId },
        },
        [
          { $set: { passes: { $concatArrays: [{ $ifNull: ["$passes", []] }, [newPass]] } } },
          {
            $set: {
              eventLimit:
                passType === "MULTI_EVENT"
                  ? -1
                  : { $cond: [{ $in: ["$eventLimit", [0, null]] }, 1, "$eventLimit"] },
            },
          },
          {
            $set: {
              registeredEvents: { $ifNull: ["$registeredEvents", []] },
              userSnapshot: {
                $ifNull: [
                  "$userSnapshot",
                  {
                    email: resolvedEmail,
                    name: row.Name,
                    kyId: resolvedKyId || undefined,
                  },
                ],
              },
            },
          },
        ],
        { upsert: true, new: true, updatePipeline: true },
      );
    } catch (err: unknown) {
      if ((err as { code?: number })?.code === 11000) {
        doc = await ZonalUserCollegeModel.findOne({ "passes.paymentId": bookingId });
        if (!doc) throw err;
      } else {
        throw err;
      }
    }

    const addedPass = doc.passes.find((p) => p.paymentId === bookingId);
    const sheetResult = await appendZonalRegistrationRowIfMissing({
      registrationId: `${String(doc._id)}-${String(addedPass?._id ?? bookingId)}`,
      kyId: resolvedKyId,
      email: resolvedEmail,
      collegeSlug,
      passType,
      amount,
      paymentSource: "konfhub",
      paymentId: bookingId,
      purchasedAt: newPass.purchasedAt.toISOString(),
    });

    console.log(
      `[OK] ${row.Name} (${resolvedEmail}) | matched=${Boolean(user)} | kyId=${resolvedKyId || "NONE"} | sheet=${sheetResult}`,
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Import failed:", err);
    process.exit(1);
  });
