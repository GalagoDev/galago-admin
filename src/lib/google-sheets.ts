import { isNotForShipping } from "./order-risk-decisions.ts";
import { google, sheets_v4 } from "googleapis";

import { getGoogleServiceAccountCredentials } from "@/lib/google-auth";
import { findCopiedOrderRows } from "@/lib/copied-orders";
import { parseSheetOrderRows } from "@/lib/sheet-order-parser";
import { getOperationalExportWindow, getTargetWorkdayLabel } from "@/lib/order-workday";

export type SheetOrderRow = {
  repeatReason?: string;
  postalEvidence?: string;
  postalReview?: string;
  rowNumber: number;
  sheetRowNumber: number;
  fingerprint: string;
  dateLabel: string;
  primalac: string;
  brojTelefona: string;
  grad: string;
  adresa: string;
  artikal: string;
  brojPaketa: string;
  otkupnina: string;
  vrijednostPosiljke: string;
  dop: string;
  zamjena: string;
  sourceId: string;
  appStatus: string;
  receivedAt: string;
  riskReview: string;
  deliveredChecked: boolean;
};

const SHEET_NAME = "Orders";
const HEADER = [
  "Primalac",
  "Broj telefona",
  "Grad",
  "Adresa",
  "Artikal",
  "Broj paketa",
  "Otkupnina",
  "Vrijednost posiljke",
  "DOP",
  "Zamjena",
];

const SHEET_CACHE_TTL_MS = 300_000;
const sheetRowsCache = new Map<string, { expiresAt: number; data: SheetOrderRow[] }>();
const sheetRowsInFlight = new Map<string, Promise<SheetOrderRow[]>>();

function isInactiveOrderStatus(value: string) {
  return value.startsWith("delivered:") || value.startsWith("returned:") || isNotForShipping(value);
}

export function isActiveOrderRow(order: Pick<SheetOrderRow, "appStatus"> & { deliveredChecked?: boolean }) {
  return !isInactiveOrderStatus(order.appStatus) && !order.deliveredChecked;
}

export function invalidateSheetCache(sheetName?: string) {
  if (sheetName) {
    for (const key of sheetRowsCache.keys()) {
      if (key === sheetName || key.startsWith(`${sheetName}:`)) sheetRowsCache.delete(key);
    }
    for (const key of sheetRowsInFlight.keys()) {
      if (key === sheetName || key.startsWith(`${sheetName}:`)) sheetRowsInFlight.delete(key);
    }
    return;
  }

  sheetRowsCache.clear();
  sheetRowsInFlight.clear();
}

function getCachedSheetRows(sheetName: string) {
  const cached = sheetRowsCache.get(sheetName);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    sheetRowsCache.delete(sheetName);
    return null;
  }
  return cached.data;
}

function setCachedSheetRows(sheetName: string, data: SheetOrderRow[]) {
  sheetRowsCache.set(sheetName, {
    expiresAt: Date.now() + SHEET_CACHE_TTL_MS,
    data,
  });
}

export function cacheOrdersSheetSnapshot(orders: SheetOrderRow[]) {
  invalidateSheetCache(SHEET_NAME);
  // Copied tracking must still go through the normal read/repair path.
  const copied = findCopiedOrderRows(orders, new Set([
    getOperationalExportWindow().endLabel,
    getTargetWorkdayLabel(),
  ]));
  if (copied.length === 0) setCachedSheetRows(`${SHEET_NAME}:all`, orders);
}

function getTodayLabel() {
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date());
}

function getSheetsClient() {
  const spreadsheetId = process.env.GOOGLE_SHEETS_ID;

  if (!spreadsheetId) {
    throw new Error("Google Sheets is not configured.");
  }

  const credentials = getGoogleServiceAccountCredentials();

  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });

  return {
    spreadsheetId,
    sheets: google.sheets({ version: "v4", auth }),
  };
}

async function getSheetId(sheets: sheets_v4.Sheets, spreadsheetId: string) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId });
  const sheet = meta.data.sheets?.find((s) => s.properties?.title === SHEET_NAME);
  return sheet?.properties?.sheetId ?? 0;
}

async function styleSheetHeader(sheets: sheets_v4.Sheets, spreadsheetId: string, sheetId: number) {
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          updateSheetProperties: {
            properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
            fields: "gridProperties.frozenRowCount",
          },
        },
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: 0,
              endRowIndex: 1,
              startColumnIndex: 0,
              endColumnIndex: 10,
            },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.94, green: 0.96, blue: 0.99 },
                textFormat: {
                  foregroundColor: { red: 0.20, green: 0.24, blue: 0.30 },
                  bold: true,
                  fontSize: 11,
                },
                horizontalAlignment: "CENTER",
              },
            },
            fields: "userEnteredFormat(backgroundColor,textFormat,horizontalAlignment)",
          },
        },
      ],
    },
  });
}

async function styleDateRow(sheets: sheets_v4.Sheets, spreadsheetId: string, sheetId: number, rowNumber: number) {
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          mergeCells: {
            range: {
              sheetId,
              startRowIndex: rowNumber - 1,
              endRowIndex: rowNumber,
              startColumnIndex: 0,
              endColumnIndex: 10,
            },
            mergeType: "MERGE_ALL",
          },
        },
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: rowNumber - 1,
              endRowIndex: rowNumber,
              startColumnIndex: 0,
              endColumnIndex: 10,
            },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.80, green: 0.87, blue: 0.97 },
                textFormat: {
                  foregroundColor: { red: 0.18, green: 0.22, blue: 0.30 },
                  bold: true,
                  fontSize: 11,
                },
              },
            },
            fields: "userEnteredFormat(backgroundColor,textFormat)",
          },
        },
      ],
    },
  });
}

export async function ensureTodayBlockAtTop() {
  invalidateSheetCache(SHEET_NAME);
  const { sheets, spreadsheetId } = getSheetsClient();
  const today = getTodayLabel();
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${SHEET_NAME}'!A:Z`,
  });
  const rows = response.data.values ?? [];

  const existingDateRow = rows.findIndex((row, index) => index > 0 && (row[0] ?? "").toString().trim() === today);
  const sheetId = await getSheetId(sheets, spreadsheetId);

  if (rows.length === 0) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `'${SHEET_NAME}'!A1:J2`,
      valueInputOption: "RAW",
      requestBody: { values: [HEADER, [today, "", "", "", "", "", "", "", "", ""]] },
    });
    await styleSheetHeader(sheets, spreadsheetId, sheetId);
    await styleDateRow(sheets, spreadsheetId, sheetId, 2);
    return;
  }

  const firstHeader = rows[0] ?? [];
  const headerOk = HEADER.every((value, index) => (firstHeader[index] ?? "") === value);
  if (!headerOk) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `'${SHEET_NAME}'!A1:J1`,
      valueInputOption: "RAW",
      requestBody: { values: [HEADER] },
    });
  }
  await styleSheetHeader(sheets, spreadsheetId, sheetId);

  if (existingDateRow === 1) {
    await styleDateRow(sheets, spreadsheetId, sheetId, 2);
    return;
  }

  if (existingDateRow > 1) {
    // leave existing historic block in place; just style header/top. user wants newest on top moving forward
    return;
  }

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          insertDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: 1,
              endIndex: 2,
            },
            inheritFromBefore: false,
          },
        },
      ],
    },
  });

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `'${SHEET_NAME}'!A2:J2`,
    valueInputOption: "RAW",
    requestBody: { values: [[today, "", "", "", "", "", "", "", "", ""]] },
  });
  await styleDateRow(sheets, spreadsheetId, sheetId, 2);
}

export async function getSheetRowsByName(
  sheetName: string,
  options: { fresh?: boolean; activeOnly?: boolean } = {},
): Promise<SheetOrderRow[]> {
  if (sheetName === SHEET_NAME && options.activeOnly) {
    const rows = await getSheetRowsByName(sheetName, { fresh: options.fresh });
    return rows.filter(isActiveOrderRow).map((order, index) => ({ ...order, rowNumber: index + 1 }));
  }

  const cacheKey = `${sheetName}:${options.activeOnly ? "active" : "all"}`;
  // A refresh bypasses saved data, but shares a read already in progress.
  // Mutations still invalidate both maps so pre-write requests cannot refill the cache.
  if (options.fresh) sheetRowsCache.delete(cacheKey);
  const cached = getCachedSheetRows(cacheKey);
  if (cached) return cached;

  const existingRequest = sheetRowsInFlight.get(cacheKey);
  if (existingRequest) return existingRequest;

  const request: Promise<SheetOrderRow[]> = (async () => {
    const { sheets, spreadsheetId } = getSheetsClient();
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${sheetName}'!A:${sheetName === SHEET_NAME ? "R" : "O"}`,
    });

    const rows = response.data.values ?? [];
    const result = parseSheetOrderRows(sheetName, rows);

    if (sheetName === SHEET_NAME) {
      const copied = findCopiedOrderRows(result, new Set([
        getOperationalExportWindow().endLabel,
        getTargetWorkdayLabel(),
      ]));
      if (copied.length > 0) {
        const receivedAt = new Date().toISOString();
        await sheets.spreadsheets.values.batchUpdate({
          spreadsheetId,
          requestBody: {
            valueInputOption: "RAW",
            data: copied.map((order) => ({
              range: `'${SHEET_NAME}'!K${order.sheetRowNumber}:R${order.sheetRowNumber}`,
              values: [["", "", receivedAt, "", "", false, "", ""]],
            })),
          },
        });
        for (const order of copied) {
          order.sourceId = "";
          order.appStatus = "";
          order.receivedAt = receivedAt;
          order.riskReview = "";
          order.deliveredChecked = false;
          order.postalEvidence = "";
          order.postalReview = "";
        }
      }
    }

    return result;
  })();

  sheetRowsInFlight.set(cacheKey, request);

  try {
    const result = await request;
    if (sheetRowsInFlight.get(cacheKey) === request) setCachedSheetRows(cacheKey, result);
    return result;
  } finally {
    if (sheetRowsInFlight.get(cacheKey) === request) sheetRowsInFlight.delete(cacheKey);
  }
}

export async function getActiveOrdersSheetRows(options: { fresh?: boolean } = {}) {
  return getSheetRowsByName("Orders", { ...options, activeOnly: true });
}

export async function getOrdersSheetRows(options: { fresh?: boolean } = {}) {
  return getSheetRowsByName("Orders", options);
}

export async function getReturnedSheetRows(options: { fresh?: boolean } = {}) {
  return getSheetRowsByName("Povrati", options);
}
