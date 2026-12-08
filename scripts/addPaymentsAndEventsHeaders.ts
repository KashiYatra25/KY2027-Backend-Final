import { auth, sheets } from "@googleapis/sheets";
import { env } from "@lib/env/environment.js";
import { ZONAL_EVENT_SHEET_COLUMNS, ZONAL_SHEET_COLUMNS } from "@services/googleSheets/googleSheets.service.js";

async function main() {
  const rawKey = env.GOOGLE_SHEETS_PRIVATE_KEY!.trim().replace(/^["']|["']$/g, "").replace(/\\n/g, "\n");
  const jwt = new auth.JWT({
    email: env.GOOGLE_SHEETS_CLIENT_EMAIL,
    key: rawKey,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const client = sheets({ version: "v4", auth: jwt });
  const spreadsheetId = "1kVikG8AlI1-vTBGi4JWKAreOkR_TPzqSOTGoPTSTaUY";

  if (process.argv.includes("--clear-payments")) {
    await client.spreadsheets.values.clear({
      spreadsheetId,
      range: "'Payments'!A2:J",
    });
  }
  await client.spreadsheets.values.update({
    spreadsheetId,
    range: "'Payments'!A1:J1",
    valueInputOption: "RAW",
    requestBody: { values: [[...ZONAL_SHEET_COLUMNS]] },
  });
  await client.spreadsheets.values.update({
    spreadsheetId,
    range: "'Events'!A1:H1",
    valueInputOption: "RAW",
    requestBody: { values: [[...ZONAL_EVENT_SHEET_COLUMNS]] },
  });
  console.log("Headers written to Payments and Events tabs");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
