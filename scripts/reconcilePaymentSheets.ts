/**
 * Reconcile payment Google Sheets from scratch:
 * 1. Clears both target tabs ("Verified Payments" and "Manual Payments").
 * 2. Writes PAYMENT_SHEET_COLUMNS as row 1 in bold (with row 1 frozen).
 * 3. Appends all VERIFIED purchases in rate-limited batches with 429/503 backoff.
 *
 * Usage:
 *   npx tsx scripts/reconcilePaymentSheets.ts --dry-run   # preview counts only
 *   npx tsx scripts/reconcilePaymentSheets.ts             # execute full reconciliation
 */
import mongoose from "mongoose";
import { auth, sheets as createSheetsClient, type sheets_v4 } from "@googleapis/sheets";
import { env } from "@lib/env/environment.js";
import { logger } from "@logger/logger.js";
import { PurchaseModel } from "@root/databaseManagers/mongoose/purchase/purchase.model.js";
import {
  PAYMENT_SHEET_COLUMNS,
  describeSheetsError,
  getMissingSheetsEnvVars,
  isSheetsExportConfigured,
  type PaymentSheetRow,
} from "@services/googleSheets/googleSheets.service.js";

const BATCH_SIZE = 50;
const BATCH_DELAY_MS = 2500; // ~24 write requests/min max (well below Google's 60/min limit)
const MAX_RETRIES = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalisePrivateKey(raw: string): string {
  let key = raw.trim();
  if (
    (key.startsWith('"') && key.endsWith('"')) ||
    (key.startsWith("'") && key.endsWith("'"))
  ) {
    key = key.slice(1, -1);
  }
  return key.replace(/\\n/g, "\n");
}

function quoteTab(tabName: string): string {
  return `'${tabName.replace(/'/g, "''")}'`;
}

async function withRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err: unknown) {
      attempt++;
      const status = (err as { response?: { status?: number }; status?: number })?.response?.status
        ?? (err as { status?: number })?.status;
      const retryable = status === 429 || status === 503 || status === 500;
      if (!retryable || attempt >= MAX_RETRIES) {
        throw err;
      }
      const waitMs = 5000 * Math.pow(2, attempt - 1);
      logger.warn(`Sheets API rate-limited/transient error on ${label}, retrying in ${waitMs}ms`, {
        attempt,
        status,
      });
      await sleep(waitMs);
    }
  }
}

async function getSheetId(
  client: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string,
): Promise<number> {
  const meta = await withRetry("spreadsheets.get", () =>
    client.spreadsheets.get({ spreadsheetId, fields: "sheets.properties" }),
  );
  const sheet = meta.data.sheets?.find((s) => s.properties?.title === tabName);
  if (sheet?.properties?.sheetId === undefined || sheet.properties.sheetId === null) {
    throw new Error(`Tab "${tabName}" not found in spreadsheet ${spreadsheetId}`);
  }
  return sheet.properties.sheetId;
}

async function resetAndWriteHeaders(
  client: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string,
): Promise<void> {
  const sheetId = await getSheetId(client, spreadsheetId, tabName);
  const quoted = quoteTab(tabName);

  // 1. Clear entire tab
  await withRetry(`clear ${tabName}`, () =>
    client.spreadsheets.values.clear({
      spreadsheetId,
      range: `${quoted}!A:Z`,
    }),
  );
  await sleep(1000);

  // 2. Write headers at row 1
  await withRetry(`headers ${tabName}`, () =>
    client.spreadsheets.values.update({
      spreadsheetId,
      range: `${quoted}!A1`,
      valueInputOption: "RAW",
      requestBody: {
        values: [[...PAYMENT_SHEET_COLUMNS]],
      },
    }),
  );
  await sleep(1000);

  // 3. Make row 1 bold and freeze row 1
  await withRetry(`bold headers ${tabName}`, () =>
    client.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [
          {
            repeatCell: {
              range: {
                sheetId,
                startRowIndex: 0,
                endRowIndex: 1,
                startColumnIndex: 0,
                endColumnIndex: PAYMENT_SHEET_COLUMNS.length,
              },
              cell: {
                userEnteredFormat: {
                  textFormat: { bold: true },
                },
              },
              fields: "userEnteredFormat.textFormat.bold",
            },
          },
          {
            updateSheetProperties: {
              properties: {
                sheetId,
                gridProperties: { frozenRowCount: 1 },
              },
              fields: "gridProperties.frozenRowCount",
            },
          },
        ],
      },
    }),
  );
  await sleep(1000);
}

function toValues(row: PaymentSheetRow): (string | number)[] {
  return [
    row.purchaseId,
    row.kyId,
    row.email,
    row.phone ?? "",
    row.passType,
    row.amountPaid,
    row.source,
    row.paymentMethod,
    row.verifiedBy,
    row.bookingId,
    row.paymentId,
    row.verifiedAt,
  ];
}

async function appendInBatches(
  client: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string,
  rows: PaymentSheetRow[],
): Promise<void> {
  const quoted = quoteTab(tabName);
  const totalBatches = Math.ceil(rows.length / BATCH_SIZE);

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const batchNum = Math.floor(i / BATCH_SIZE) + 1;

    await withRetry(`${tabName} batch ${batchNum}/${totalBatches}`, () =>
      client.spreadsheets.values.append({
        spreadsheetId,
        range: `${quoted}!A:L`,
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: {
          values: batch.map(toValues),
        },
      }),
    );

    logger.info(`Appended batch ${batchNum}/${totalBatches} to "${tabName}"`, {
      rowsInBatch: batch.length,
      totalWritten: Math.min(i + BATCH_SIZE, rows.length),
      totalRows: rows.length,
    });

    if (i + BATCH_SIZE < rows.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const headersOnly = process.argv.includes("--headers-only");

  if (!isSheetsExportConfigured()) {
    logger.error("Google Sheets export is NOT configured", {
      missingEnvVars: getMissingSheetsEnvVars(),
    });
    process.exit(1);
  }

  const clientEmail = env.GOOGLE_SHEETS_CLIENT_EMAIL!.trim();
  const privateKey = normalisePrivateKey(env.GOOGLE_SHEETS_PRIVATE_KEY!);

  const verifiedSpreadsheetId = env.GOOGLE_SHEETS_PAYMENTS_SPREADSHEET_ID.trim();
  const verifiedTabName = env.GOOGLE_SHEETS_WEBSITE_PAYMENTS_TAB_NAME.trim();

  const manualSpreadsheetId = env.GOOGLE_SHEETS_MANUAL_PAYMENTS_SPREADSHEET_ID.trim();
  const manualTabName = env.GOOGLE_SHEETS_MANUAL_PAYMENTS_TAB_NAME.trim();

  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(env.Mongodb_Database_URL);
  }

  const purchases = await PurchaseModel.find({ status: "VERIFIED" })
    .sort({ createdAt: 1 })
    .lean();

  const allVerifiedRows: PaymentSheetRow[] = [];
  const manualRows: PaymentSheetRow[] = [];

  for (const p of purchases) {
    const isManual = p.source !== "konfhub";
    const row: PaymentSheetRow = {
      purchaseId: String(p._id),
      kyId: p.userSnapshot?.kyId ?? "",
      email: p.userSnapshot?.email ?? "",
      phone: p.userSnapshot?.phone ?? "",
      passType: p.passType,
      amountPaid: p.amountPaid,
      source: p.source,
      paymentMethod: isManual ? (p.manualVerification?.paymentMethod ?? "") : "konfhub",
      verifiedBy: isManual ? (p.manualVerification?.verifiedBy ?? "") : "konfhub_webhook",
      bookingId: p.konfhub?.bookingId ?? "",
      paymentId: p.konfhub?.paymentId ?? "",
      verifiedAt: (
        p.manualVerification?.verifiedAt ??
        p.konfhub?.registeredAt ??
        p.createdAt ??
        new Date()
      ).toISOString(),
    };

    allVerifiedRows.push(row);
    if (isManual) {
      manualRows.push(row);
    }
  }

  logger.info("Reconciliation summary", {
    dryRun,
    totalVerifiedRows: allVerifiedRows.length,
    manualRows: manualRows.length,
    verifiedTarget: `${verifiedSpreadsheetId} -> "${verifiedTabName}"`,
    manualTarget: `${manualSpreadsheetId} -> "${manualTabName}"`,
  });

  if (dryRun) {
    process.exit(0);
  }

  const jwt = new auth.JWT({
    email: clientEmail,
    key: privateKey,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  const sheetsClient = createSheetsClient({ version: "v4", auth: jwt });

  try {
    logger.info("Reconciling Verified Payments sheet (headers)...");
    await resetAndWriteHeaders(sheetsClient, verifiedSpreadsheetId, verifiedTabName);

    logger.info("Reconciling Manual Payments sheet (headers)...");
    await resetAndWriteHeaders(sheetsClient, manualSpreadsheetId, manualTabName);

    if (headersOnly) {
      logger.info("Headers-only test completed successfully! Skipping row appends.");
      process.exit(0);
    }

    await appendInBatches(sheetsClient, verifiedSpreadsheetId, verifiedTabName, allVerifiedRows);
    await appendInBatches(sheetsClient, manualSpreadsheetId, manualTabName, manualRows);

    logger.info("Reconciliation completed successfully!");
    process.exit(0);
  } catch (err) {
    logger.error("Reconciliation failed", describeSheetsError(err));
    process.exit(1);
  }
}

main();
