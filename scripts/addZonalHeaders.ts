import { auth, sheets } from "@googleapis/sheets";
import { env } from "@lib/env/environment.js";
import { ZONAL_SHEET_COLUMNS } from "@services/googleSheets/googleSheets.service.js";

async function main() {
  const rawKey = env.GOOGLE_SHEETS_PRIVATE_KEY!.trim().replace(/^["']|["']$/g, "").replace(/\\n/g, "\n");
  const jwt = new auth.JWT({
    email: env.GOOGLE_SHEETS_CLIENT_EMAIL,
    key: rawKey,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const client = sheets({ version: "v4", auth: jwt });
  const tabName = env.GOOGLE_SHEETS_ZONALS_TAB_NAME || "Zonals Registrations";
  await client.spreadsheets.values.update({
    spreadsheetId: "1kVikG8AlI1-vTBGi4JWKAreOkR_TPzqSOTGoPTSTaUY",
    range: `'${tabName}'!A1:I1`,
    valueInputOption: "RAW",
    requestBody: { values: [[...ZONAL_SHEET_COLUMNS]] },
  });
  console.log("Headers written to", tabName);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
