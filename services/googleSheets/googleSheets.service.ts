import { auth, sheets as createSheetsClient, type sheets_v4 } from "@googleapis/sheets";
import { env } from "@lib/env/environment.js";
import { logger } from "@logger/logger.js";

// ═══════════════════════════════════════════════════════════════════
// GOOGLE SHEETS EXPORT SERVICE
//
// Appends one row per completed user profile to a Google Sheet using a
// service account. All GOOGLE_SHEETS_* env vars are OPTIONAL: when any
// required one is missing the server runs normally but no exports happen.
//
// Safety notes:
// - Rows are written with valueInputOption "RAW" so user-supplied text
//   (e.g. a college named "=HYPERLINK(...)") is stored as text, never
//   interpreted as a formula.
// - The kyId column is checked before appending, so a BullMQ retry after
//   a lost response does not create a duplicate row.
// - Nothing in this file logs the private key, email or phone number.
// ═══════════════════════════════════════════════════════════════════

/** Column order in the sheet. Row 1 of the tab must contain exactly these headers. */
export const SHEET_COLUMNS = [
  "kyId",
  "name",
  "email",
  "phone",
  "college",
  "isIITBHU",
  "profileCompletedAt",
] as const;

export interface UserSheetRow {
  kyId: string;
  name: string;
  email: string;
  phone: string;
  college: string;
  isIITBHU: boolean;
  /** ISO-8601 timestamp */
  profileCompletedAt: string;
}

export const PAYMENT_SHEET_COLUMNS = [
  "purchaseId",
  "kyId",
  "email",
  "phone",
  "passType",
  "amountPaid",
  "source",
  "paymentMethod",
  "verifiedBy",
  "bookingId",
  "paymentId",
  "verifiedAt",
] as const;

export interface PaymentSheetRow {
  purchaseId: string;
  kyId: string;
  email: string;
  phone?: string;
  passType: string;
  amountPaid: number;
  source: string;
  paymentMethod: string;
  verifiedBy: string;
  bookingId: string;
  paymentId: string;
  /** ISO-8601 timestamp */
  verifiedAt: string;
}

export const ZONAL_SHEET_COLUMNS = [
  "registrationId",
  "kyId",
  "email",
  "phone",
  "collegeSlug",
  "passType",
  "amount",
  "paymentSource",
  "paymentId",
  "purchasedAt",
] as const;

export interface ZonalSheetRow {
  registrationId: string;
  kyId: string;
  email: string;
  phone?: string;
  collegeSlug: string;
  passType: string;
  amount: number;
  paymentSource: string;
  paymentId: string;
  /** ISO-8601 timestamp */
  purchasedAt: string;
}

export const ZONAL_EVENT_SHEET_COLUMNS = [
  "eventRegistrationId",
  "kyId",
  "email",
  "phone",
  "collegeSlug",
  "eventId",
  "eventName",
  "registeredAt",
] as const;

export const CA_SHEET_COLUMNS = [
  "kyId",
  "name",
  "college",
  "phone",
] as const;

export interface CaSheetRow {
  kyId: string;
  name: string;
  college: string;
  phone: string;
}

export interface ZonalEventSheetRow {
  eventRegistrationId: string;
  kyId: string;
  email: string;
  phone?: string;
  collegeSlug: string;
  eventId: string;
  eventName: string;
  /** ISO-8601 timestamp */
  registeredAt: string;
}

export type AppendResult = "appended" | "duplicate";

const REQUEST_TIMEOUT_MS = 15_000;

interface SheetsConfig {
  clientEmail: string;
  privateKey: string;
  spreadsheetId: string;
  tabName: string;
}

/** Treat empty / whitespace-only values the same as unset. */
function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Env files and parameter stores often store the PEM with literal "\n"
 * sequences and sometimes wrap it in quotes - normalise both.
 */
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

/** Names of required GOOGLE_SHEETS_* vars that are not set. */
export function getMissingSheetsEnvVars(): string[] {
  const missing: string[] = [];
  if (!clean(env.GOOGLE_SHEETS_CLIENT_EMAIL)) missing.push("GOOGLE_SHEETS_CLIENT_EMAIL");
  if (!clean(env.GOOGLE_SHEETS_PRIVATE_KEY)) missing.push("GOOGLE_SHEETS_PRIVATE_KEY");
  if (!clean(env.GOOGLE_SHEETS_SPREADSHEET_ID)) missing.push("GOOGLE_SHEETS_SPREADSHEET_ID");
  return missing;
}

export function isSheetsExportConfigured(): boolean {
  return getMissingSheetsEnvVars().length === 0;
}

function getConfig(): SheetsConfig {
  const clientEmail = clean(env.GOOGLE_SHEETS_CLIENT_EMAIL);
  const privateKey = clean(env.GOOGLE_SHEETS_PRIVATE_KEY);
  const spreadsheetId = clean(env.GOOGLE_SHEETS_SPREADSHEET_ID);

  if (!clientEmail || !privateKey || !spreadsheetId) {
    // Callers are expected to check isSheetsExportConfigured() first.
    throw new Error(
      `Google Sheets export is not configured (missing: ${getMissingSheetsEnvVars().join(", ")})`,
    );
  }

  return {
    clientEmail,
    privateKey: normalisePrivateKey(privateKey),
    spreadsheetId,
    tabName: clean(env.GOOGLE_SHEETS_TAB_NAME) ?? "Users",
  };
}

let cachedClient: sheets_v4.Sheets | null = null;

function getClient(config: SheetsConfig): sheets_v4.Sheets {
  if (!cachedClient) {
    const jwt = new auth.JWT({
      email: config.clientEmail,
      key: config.privateKey,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    cachedClient = createSheetsClient({ version: "v4", auth: jwt });
  }
  return cachedClient;
}

/** A1 range for a tab. Tab names are quoted; embedded quotes are doubled. */
function tabRange(tabName: string, cells: string): string {
  return `'${tabName.replace(/'/g, "''")}'!${cells}`;
}

function toSheetValues(row: UserSheetRow): (string | boolean)[] {
  return [
    row.kyId,
    row.name,
    row.email,
    row.phone,
    row.college,
    row.isIITBHU,
    row.profileCompletedAt,
  ];
}

/** Safe error summary: never include request config, which could carry credentials. */
export function describeSheetsError(error: unknown): { message: string; code?: number | string } {
  if (error && typeof error === "object") {
    const e = error as { message?: unknown; code?: unknown };
    return {
      message: typeof e.message === "string" ? e.message : String(error),
      code: typeof e.code === "number" || typeof e.code === "string" ? e.code : undefined,
    };
  }
  return { message: String(error) };
}

function toPaymentSheetValues(row: PaymentSheetRow): (string | number)[] {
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

/**
 * Shared helper: append a row to a tab unless dedupKey already exists in column A.
 * Throws on any API failure so the caller (BullMQ) can retry.
 */
async function appendRowIfMissing(
  spreadsheetId: string,
  tabName: string,
  columnCount: number,
  dedupKey: string,
  values: (string | number | boolean)[],
  logContext: Record<string, unknown>,
): Promise<AppendResult> {
  const config = getConfig();
  const client = getClient(config);

  const existing = await client.spreadsheets.values.get(
    {
      spreadsheetId,
      range: tabRange(tabName, "A:A"),
      majorDimension: "COLUMNS",
    },
    { timeout: REQUEST_TIMEOUT_MS },
  );
  const existingKeys = existing.data.values?.[0] ?? [];
  if (existingKeys.includes(dedupKey)) {
    return "duplicate";
  }

  const res = await client.spreadsheets.values.append(
    {
      spreadsheetId,
      range: tabRange(tabName, `A:${String.fromCharCode(64 + columnCount)}`),
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: [values] },
    },
    { timeout: REQUEST_TIMEOUT_MS },
  );

  logger.debug("Google Sheets row appended", {
    ...logContext,
    tabName,
    updatedRange: res.data.updates?.updatedRange,
    updatedRows: res.data.updates?.updatedRows,
  });

  return "appended";
}

/**
 * Append the row unless a row with the same kyId already exists.
 * Throws on any API failure so the caller (BullMQ) can retry.
 */
export async function appendUserRowIfMissing(row: UserSheetRow): Promise<AppendResult> {
  const config = getConfig();
  return appendRowIfMissing(
    config.spreadsheetId,
    config.tabName,
    SHEET_COLUMNS.length,
    row.kyId,
    toSheetValues(row),
    { kyId: row.kyId },
  );
}

const DEFAULT_VERIFIED_PAYMENTS_SPREADSHEET_ID = "131gpNsWNYS19lWeUMopbl8ricouCA5poeVPyNGFkJ7U";
const DEFAULT_MANUAL_PAYMENTS_SPREADSHEET_ID = "1Of4gca8DJ8xd7uWgce8NBO7NWaVLrvHYKvC2C8U_Ur8";

/**
 * Append a verified manual payment row to:
 * 1. The Manual Payments spreadsheet ("Manual Payments" tab)
 * 2. The All Verified Payments spreadsheet ("Verified Payments" tab)
 */
export async function appendManualPaymentRowIfMissing(row: PaymentSheetRow): Promise<AppendResult> {
  const manualSpreadsheetId =
    clean(env.GOOGLE_SHEETS_MANUAL_PAYMENTS_SPREADSHEET_ID) ?? DEFAULT_MANUAL_PAYMENTS_SPREADSHEET_ID;
  const manualTabName = clean(env.GOOGLE_SHEETS_MANUAL_PAYMENTS_TAB_NAME) ?? "Manual Payments";

  const manualResult = await appendRowIfMissing(
    manualSpreadsheetId,
    manualTabName,
    PAYMENT_SHEET_COLUMNS.length,
    row.purchaseId,
    toPaymentSheetValues(row),
    { purchaseId: row.purchaseId, kyId: row.kyId },
  );

  const verifiedResult = await appendWebsitePaymentRowIfMissing(row);
  return manualResult === "appended" || verifiedResult === "appended" ? "appended" : "duplicate";
}

/**
 * Append a verified payment row to the All Verified Payments spreadsheet ("Verified Payments" tab).
 */
export async function appendWebsitePaymentRowIfMissing(row: PaymentSheetRow): Promise<AppendResult> {
  const spreadsheetId =
    clean(env.GOOGLE_SHEETS_PAYMENTS_SPREADSHEET_ID) ?? DEFAULT_VERIFIED_PAYMENTS_SPREADSHEET_ID;
  const tabName = clean(env.GOOGLE_SHEETS_WEBSITE_PAYMENTS_TAB_NAME) ?? "Verified Payments";
  return appendRowIfMissing(
    spreadsheetId,
    tabName,
    PAYMENT_SHEET_COLUMNS.length,
    row.purchaseId,
    toPaymentSheetValues(row),
    { purchaseId: row.purchaseId, kyId: row.kyId },
  );
}

function toZonalSheetValues(row: ZonalSheetRow): (string | number)[] {
  return [
    row.registrationId,
    row.kyId,
    row.email,
    row.phone ?? "",
    row.collegeSlug,
    row.passType,
    row.amount,
    row.paymentSource,
    row.paymentId,
    row.purchasedAt,
  ];
}

/**
 * Append a zonals event registration row to the Zonals Registrations tab.
 */
export async function appendZonalRegistrationRowIfMissing(row: ZonalSheetRow): Promise<AppendResult> {
  const config = getConfig();
  const spreadsheetId = clean(env.GOOGLE_SHEETS_PAYMENTS_SPREADSHEET_ID) ?? config.spreadsheetId;
  const tabName = clean(env.GOOGLE_SHEETS_ZONALS_TAB_NAME) ?? "Zonals Registrations";
  return appendRowIfMissing(
    spreadsheetId,
    tabName,
    ZONAL_SHEET_COLUMNS.length,
    row.registrationId,
    toZonalSheetValues(row),
    { registrationId: row.registrationId, kyId: row.kyId, collegeSlug: row.collegeSlug },
  );
}

function toZonalEventSheetValues(row: ZonalEventSheetRow): string[] {
  return [
    row.eventRegistrationId,
    row.kyId,
    row.email,
    row.phone ?? "",
    row.collegeSlug,
    row.eventId,
    row.eventName,
    row.registeredAt,
  ];
}

/**
 * Append a zonals event registration row to the Events tab.
 */
export async function appendZonalEventRowIfMissing(row: ZonalEventSheetRow): Promise<AppendResult> {
  const config = getConfig();
  const spreadsheetId = clean(env.GOOGLE_SHEETS_PAYMENTS_SPREADSHEET_ID) ?? config.spreadsheetId;
  const tabName = clean(process.env.GOOGLE_SHEETS_ZONAL_EVENTS_TAB_NAME) ?? "Events";
  return appendRowIfMissing(
    spreadsheetId,
    tabName,
    ZONAL_EVENT_SHEET_COLUMNS.length,
    row.eventRegistrationId,
    toZonalEventSheetValues(row),
    { eventRegistrationId: row.eventRegistrationId, kyId: row.kyId, collegeSlug: row.collegeSlug },
  );
}

/**
 * Delete a zonals event registration row from the Events tab by eventRegistrationId.
 */
export async function deleteZonalEventRow(eventRegistrationId: string): Promise<boolean> {
  if (!clean(env.GOOGLE_SHEETS_CLIENT_EMAIL) || !clean(env.GOOGLE_SHEETS_PRIVATE_KEY)) {
    return false;
  }

  const config = getConfig();
  const spreadsheetId = clean(env.GOOGLE_SHEETS_PAYMENTS_SPREADSHEET_ID) ?? config.spreadsheetId;
  const tabName = clean(process.env.GOOGLE_SHEETS_ZONAL_EVENTS_TAB_NAME) ?? "Events";
  const sheets = getClient(config);

  const colRes = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: tabRange(tabName, "A:A"),
  });
  const values = colRes.data.values ?? [];
  const rowIndex = values.findIndex((r: unknown[]) => r[0] === eventRegistrationId);
  if (rowIndex <= 0) return false; // 0 is header, -1 is not found

  const meta = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: "sheets(properties(sheetId,title))",
  });
  const sheetId = meta.data.sheets?.find((s: sheets_v4.Schema$Sheet) => s.properties?.title === tabName)?.properties?.sheetId;
  if (sheetId === undefined || sheetId === null) return false;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: rowIndex,
              endIndex: rowIndex + 1,
            },
          },
        },
      ],
    },
  });

  logger.info({ msg: "Deleted zonal event row from Google Sheet", eventRegistrationId, tabName, rowIndex });
  return true;
}

/**
 * Append a CA Accepted row to the CA Accepted tab.
 */
export async function appendCaAcceptedRowIfMissing(row: CaSheetRow): Promise<AppendResult> {
  const config = getConfig();
  const spreadsheetId = clean(process.env.GOOGLE_SHEETS_CA_SPREADSHEET_ID) ?? config.spreadsheetId;
  const tabName = clean(process.env.GOOGLE_SHEETS_CA_TAB_NAME) ?? "CA Accepted";
  return appendRowIfMissing(
    spreadsheetId,
    tabName,
    CA_SHEET_COLUMNS.length,
    row.kyId,
    [row.kyId, row.name, row.college, row.phone],
    { kyId: row.kyId, name: row.name },
  );
}
