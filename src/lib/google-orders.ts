import { google, sheets_v4 } from "googleapis";

import { getGoogleServiceAccountCredentials } from "@/lib/google-auth";
import { cacheOrdersSheetSnapshot, invalidateSheetCache, isActiveOrderRow } from "@/lib/google-sheets";
import { planOrderRiskDecisions, type OrderRiskDecision, type OrderRiskReference } from "@/lib/order-risk-decisions";
import { parseSheetOrderRows } from "@/lib/sheet-order-parser";
import { getTargetWorkdayLabel } from "@/lib/order-workday";
import { postalOwner, type PostalSource } from "@/lib/order-postal";
import { canConfirmPostal, postalStamp, sheetPostalReview } from "@/lib/sheet-postal-review";
import { isDirectoryZip } from "@/lib/bih-postal";
import type { PostalUpdate } from "@/lib/postal-automation";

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
const TRAILING_EMPTY_ROWS = 5;
const EXPORT_MARKER_COLUMN = 14;
const RISK_REVIEW_COLUMN = 15;
const INTERNAL_HEADERS = ["Received at", "Export marker", "Risk review"];
let trackingColumnsReady = false;

type OrderSheetInput = {
  postalSource?: PostalSource;
  primalac: string;
  brojTelefona: string;
  grad: string;
  adresa: string;
  artikal: string;
  brojPaketa?: string;
  otkupnina?: string;
  vrijednostPosiljke?: string;
  dop?: string;
  zamjena?: string;
};

type AppendOrderOptions = {
  sourceId?: string;
};

export type { OrderRiskDecision, OrderRiskReference } from "@/lib/order-risk-decisions";

function indexIsSheetDateRow(index: number, value: string) {
  return index > 0 && /^\d{2}\/\d{2}\/\d{4}$/.test(value);
}

function rowHasValue(row: unknown[]) {
  return row.some((cell) => (cell ?? "").toString().trim() !== "");
}

function findNextDateRowIndex(rows: unknown[][], dateRowIndex: number) {
  return rows.findIndex((row, index) => index > dateRowIndex && indexIsSheetDateRow(index, (row[0] ?? "").toString().trim()));
}

function analyzeDateBlock(rows: unknown[][], dateRowIndex: number) {
  const nextDateRowIndex = findNextDateRowIndex(rows, dateRowIndex);
  const blockEndIndex = nextDateRowIndex === -1 ? Math.max(rows.length - 1, dateRowIndex) : nextDateRowIndex - 1;
  let lastFilledIndex = dateRowIndex;

  for (let index = dateRowIndex + 1; index <= blockEndIndex; index += 1) {
    const row = rows[index] ?? [];
    if (rowHasValue(row)) lastFilledIndex = index;
  }

  let trailingEmptyRows = 0;
  for (let index = blockEndIndex; index > lastFilledIndex; index -= 1) {
    const row = rows[index] ?? [];
    if (!rowHasValue(row)) {
      trailingEmptyRows += 1;
    } else {
      break;
    }
  }

  return {
    nextDateRowIndex,
    blockEndIndex,
    lastFilledIndex,
    trailingEmptyRows,
  };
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

async function getOrdersSheetId(sheets: ReturnType<typeof google.sheets>, spreadsheetId: string) {
  const spreadsheet = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: "sheets.properties.sheetId,sheets.properties.title",
  });

  const sheet = spreadsheet.data.sheets?.find((entry) => entry.properties?.title === SHEET_NAME);
  const sheetId = sheet?.properties?.sheetId;
  if (sheetId === undefined || sheetId === null) {
    throw new Error(`Sheet not found: ${SHEET_NAME}`);
  }

  return sheetId;
}

async function ensureOrderTrackingColumns(
  sheets: ReturnType<typeof google.sheets>,
  spreadsheetId: string,
  sheetId: number,
) {
  if (trackingColumnsReady) return;

  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${SHEET_NAME}'!M1:R1`,
  });
  const current = response.data.values?.[0] ?? [];

  INTERNAL_HEADERS.forEach((header, index) => {
    const value = String(current[index] ?? "").trim();
    if (value && value !== header) throw new Error(`${SHEET_NAME} column ${["M", "N", "O"][index]} is already in use.`);
  });
  const postalHeaders = ["Postal source", "Postal confirmation"];
  if (postalHeaders.some((h, i) => current[4 + i] && current[4 + i] !== h)) throw new Error("Orders postal columns already in use.");

  await Promise.all([
    sheets.spreadsheets.values.update({ spreadsheetId, range: "'Orders'!Q1:R1", valueInputOption: "RAW", requestBody: { values: [postalHeaders] } }),
    sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `'${SHEET_NAME}'!M1:O1`,
      valueInputOption: "RAW",
      requestBody: { values: [INTERNAL_HEADERS] },
    }),
    sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [{
          updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: 16, endIndex: 18 },
            properties: { hiddenByUser: true }, fields: "hiddenByUser" },
        }, {
          updateDimensionProperties: {
            range: { sheetId, dimension: "COLUMNS", startIndex: 10, endIndex: RISK_REVIEW_COLUMN },
            properties: { hiddenByUser: true },
            fields: "hiddenByUser",
          },
        }],
      },
    }),
  ]);
  trackingColumnsReady = true;
}

async function insertRows(sheets: ReturnType<typeof google.sheets>, spreadsheetId: string, sheetId: number, rowIndex: number, count: number) {
  if (count <= 0) return;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          insertDimension: {
            range: {
              sheetId,
              dimension: "ROWS",
              startIndex: rowIndex,
              endIndex: rowIndex + count,
            },
            inheritFromBefore: rowIndex > 0,
          },
        },
      ],
    },
  });
}

async function createOrdersDateBlock(sheets: ReturnType<typeof google.sheets>, spreadsheetId: string, sheetId: number, dateLabel: string) {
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
              endIndex: 8,
            },
            inheritFromBefore: true,
          },
        },
        {
          updateCells: {
            range: {
              sheetId,
              startRowIndex: 1,
              endRowIndex: 8,
              startColumnIndex: 0,
              endColumnIndex: HEADER.length,
            },
            fields: "userEnteredValue",
          },
        },
        {
          mergeCells: {
            range: {
              sheetId,
              startRowIndex: 2,
              endRowIndex: 3,
              startColumnIndex: 0,
              endColumnIndex: HEADER.length,
            },
            mergeType: "MERGE_ALL",
          },
        },
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: 2,
              endRowIndex: 3,
              startColumnIndex: 0,
              endColumnIndex: HEADER.length,
            },
            cell: {
              userEnteredValue: { stringValue: dateLabel },
              userEnteredFormat: {
                backgroundColor: { red: 0.85882354, green: 0.91764706, blue: 0.99607843 },
                horizontalAlignment: "LEFT",
                textFormat: {
                  bold: true,
                  fontSize: 11,
                  foregroundColor: { red: 0.2, green: 0.25490198, blue: 0.33333334 },
                },
              },
            },
            fields: "userEnteredValue,userEnteredFormat(backgroundColor,horizontalAlignment,textFormat)",
          },
        },
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: 3,
              endRowIndex: 8,
              startColumnIndex: 0,
              endColumnIndex: HEADER.length,
            },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 1, green: 1, blue: 1 },
                textFormat: {
                  bold: false,
                  fontSize: 10,
                  foregroundColor: { red: 0.06666667, green: 0.09411765, blue: 0.15294118 },
                },
              },
            },
            fields: "userEnteredFormat(backgroundColor,textFormat)",
          },
        },
        {
          updateBorders: {
            range: {
              sheetId,
              startRowIndex: 3,
              endRowIndex: 8,
              startColumnIndex: 0,
              endColumnIndex: HEADER.length,
            },
            top: { style: "SOLID", color: { red: 0.81960785, green: 0.8352941, blue: 0.85882354 } },
            bottom: { style: "SOLID", color: { red: 0.81960785, green: 0.8352941, blue: 0.85882354 } },
            left: { style: "SOLID", color: { red: 0.81960785, green: 0.8352941, blue: 0.85882354 } },
            right: { style: "SOLID", color: { red: 0.81960785, green: 0.8352941, blue: 0.85882354 } },
          },
        },
      ],
    },
  });
}

export async function appendOrderToOrdersSheet(input: OrderSheetInput, options: AppendOrderOptions = {}) {
  const { sheets, spreadsheetId } = getSheetsClient();
  const targetDate = getTargetWorkdayLabel();
  const sourceId = String(options.sourceId || "").trim().slice(0, 220);

  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${SHEET_NAME}'!A:Z`,
  });

  const rows = response.data.values ?? [];
  if (rows.length === 0) {
    throw new Error("Orders sheet is empty. Run Apps Script layout first.");
  }

  const header = rows[0] ?? [];
  const headerOk = HEADER.every((value, index) => (header[index] ?? "") === value);
  if (!headerOk) {
    throw new Error("Orders sheet header does not match expected layout.");
  }

  if (sourceId) {
    const existingRowIndex = rows.findIndex((row, index) => index > 0 && String(row[10] || "").trim() === sourceId);
    if (existingRowIndex !== -1) {
      return { created: false, sheetRowNumber: existingRowIndex + 1, sheetOrderId: sourceId };
    }
  }

  const sheetId = await getOrdersSheetId(sheets, spreadsheetId);
  await ensureOrderTrackingColumns(sheets, spreadsheetId, sheetId);
  let sheetRows = rows;
  let dateRowIndex = sheetRows.findIndex((row, index) => index > 0 && (row[0] ?? "").toString().trim() === targetDate);
  if (dateRowIndex === -1) {
    await createOrdersDateBlock(sheets, spreadsheetId, sheetId, targetDate);

    const refreshed = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `'${SHEET_NAME}'!A:Z`,
    });
    sheetRows = refreshed.data.values ?? [];
    dateRowIndex = sheetRows.findIndex((row, index) => index > 0 && (row[0] ?? "").toString().trim() === targetDate);
    if (dateRowIndex === -1) {
      throw new Error(`Workday block (${targetDate}) was not found in Orders sheet.`);
    }
  }

  const block = analyzeDateBlock(sheetRows, dateRowIndex);
  let targetRowIndex = block.lastFilledIndex + 1;
  let insertedTargetRow = false;

  if (block.nextDateRowIndex !== -1 && targetRowIndex >= block.nextDateRowIndex) {
    await insertRows(sheets, spreadsheetId, sheetId, block.nextDateRowIndex, 1);
    targetRowIndex = block.nextDateRowIndex;
    insertedTargetRow = true;
  }

  const targetInsideCurrentBlock = targetRowIndex <= block.blockEndIndex;
  const blankRowsAfterTarget = targetInsideCurrentBlock ? block.blockEndIndex - targetRowIndex : 0;
  const missingEmptyRows = TRAILING_EMPTY_ROWS - blankRowsAfterTarget;

  if (targetInsideCurrentBlock || insertedTargetRow) {
    const insertAt = targetInsideCurrentBlock ? block.blockEndIndex + 1 : targetRowIndex + 1;
    await insertRows(sheets, spreadsheetId, sheetId, insertAt, missingEmptyRows);
  } else {
    await insertRows(sheets, spreadsheetId, sheetId, targetRowIndex, TRAILING_EMPTY_ROWS + 1);
  }

  const otkupnina = String(input.otkupnina || input.vrijednostPosiljke || "").trim();
  const vrijednostPosiljke = String(input.vrijednostPosiljke || input.otkupnina || "").trim();
  const values = [[
    input.primalac || "",
    input.brojTelefona || "",
    input.grad || "",
    input.adresa || "",
    input.artikal || "",
    input.brojPaketa || "",
    otkupnina,
    vrijednostPosiljke,
    input.dop || "",
    input.zamjena || "",
    sourceId,
    "",
    new Date().toISOString(),
    null, null, null,
    input.postalSource ? JSON.stringify({ ...input.postalSource, owner: postalOwner(input.primalac, input.brojTelefona, input.adresa, sourceId) }) : "",
    "",
  ]];

  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `'${SHEET_NAME}'!A${targetRowIndex + 1}:R${targetRowIndex + 1}`,
    valueInputOption: "RAW",
    requestBody: { values },
  });

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [{
        setDataValidation: {
          range: { sheetId, startRowIndex: targetRowIndex, endRowIndex: targetRowIndex + 1, startColumnIndex: 15, endColumnIndex: 16 },
          rule: { condition: { type: "BOOLEAN" }, strict: true, showCustomUi: true },
        },
      }],
    },
  });

  invalidateSheetCache(SHEET_NAME);
  return { created: true, sheetRowNumber: targetRowIndex + 1, sheetOrderId: sourceId };
}

export async function deleteOrderFromOrdersSheet(sheetOrderId: string) {
  const orderId = String(sheetOrderId || "").trim();
  if (!orderId) throw new Error("Telegram order ID is missing.");

  const { sheets, spreadsheetId } = getSheetsClient();
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${SHEET_NAME}'!A:K`,
  });
  const rows = response.data.values ?? [];
  const rowIndex = rows.findIndex((row, index) => index > 0 && String(row[10] || "").trim() === orderId);
  if (rowIndex === -1) return false;

  await sheets.spreadsheets.values.clear({
    spreadsheetId,
    range: `'${SHEET_NAME}'!A${rowIndex + 1}:R${rowIndex + 1}`,
  });
  invalidateSheetCache(SHEET_NAME);
  return true;
}

export async function setOrderRiskDecisions(references: OrderRiskReference[], decision: OrderRiskDecision) {
  const { sheets, spreadsheetId } = getSheetsClient();
  const response = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `'${SHEET_NAME}'!A:R`,
  });
  const rows = response.data.values ?? [];
  const orders = parseSheetOrderRows(SHEET_NAME, rows);
  const updates = planOrderRiskDecisions(orders, references, decision);
  const header = String(rows[0]?.[RISK_REVIEW_COLUMN - 1] ?? "").trim();
  if (header && header !== "Risk review") throw new Error("Orders column O is already in use.");

  const data: sheets_v4.Schema$ValueRange[] = [];
  if (!header) data.push({ range: `'${SHEET_NAME}'!O1`, values: [["Risk review"]] });
  for (const update of updates) {
    if (update.changeStatus) data.push({ range: `'${SHEET_NAME}'!L${update.sheetRowNumber}`, values: [[update.appStatus]] });
    if (update.changeReview) data.push({ range: `'${SHEET_NAME}'!O${update.sheetRowNumber}`, values: [[update.riskReview]] });
  }
  if (data.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "RAW", data },
    });
  }

  const byRow = new Map(updates.map((update) => [update.sheetRowNumber, update]));
  cacheOrdersSheetSnapshot(orders.map((order) => {
    const update = byRow.get(order.sheetRowNumber);
    return update ? { ...order, appStatus: update.appStatus, riskReview: update.riskReview } : order;
  }));
  return { count: updates.length, decision };
}

export async function setOrderRiskDecision(reference: OrderRiskReference, decision: OrderRiskDecision) {
  return setOrderRiskDecisions([reference], decision);
}

export async function confirmSheetPostal(stamp: string, zip: string) {
  if (!isDirectoryZip(zip) || !/^[a-f0-9]{64}$/.test(stamp)) throw new Error("Invalid ZIP review.");
  const { sheets, spreadsheetId } = getSheetsClient();
  const result = await sheets.spreadsheets.values.get({ spreadsheetId, range: "'Orders'!A:R" });
  const rows = parseSheetOrderRows(SHEET_NAME, result.data.values || []);
  const matches = rows.filter(row => postalStamp(row) === stamp);
  if (matches.length !== 1 || matches[0].appStatus || matches[0].deliveredChecked) throw new Error("Order changed.");
  const row = matches[0];
  const { source, candidates } = sheetPostalReview(row);
  if (!canConfirmPostal(zip, source, candidates)) throw new Error("ZIP does not match delivery locality.");
  await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data: [
    { range: `'Orders'!C${row.sheetRowNumber}`, values: [[zip]] },
    { range: `'Orders'!R${row.sheetRowNumber}`, values: [[postalStamp(row, zip)]] },
  ] } });
  invalidateSheetCache(SHEET_NAME);
}

export async function persistPostalBatch(updates: PostalUpdate[]) {
  if (!updates.length) return 0;
  const { sheets, spreadsheetId } = getSheetsClient();
  const result = await sheets.spreadsheets.values.get({ spreadsheetId, range: "'Orders'!A:R" });
  const values = result.data.values || [];
  if (values[0]?.[16] !== "Postal source" || values[0]?.[17] !== "Postal confirmation") throw new Error("Postal columns changed.");
  const fresh = new Map(parseSheetOrderRows("Orders", values).map(row => [row.sheetRowNumber, row]));
  const data: sheets_v4.Schema$ValueRange[] = [];
  let count = 0;
  for (const update of updates) {
    const row = fresh.get(update.number);
    if (!row || !isActiveOrderRow(row) || postalStamp(row) !== update.before || (row.postalReview || "") !== update.previousReview) continue;
    if (row.grad !== update.zip) data.push({ range: "'Orders'!C" + update.number, values: [[update.zip]] });
    data.push({ range: "'Orders'!Q" + update.number + ":R" + update.number, values: [[update.evidence, update.review]] });
    count++;
  }
  if (data.length) {
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId, requestBody: { valueInputOption: "RAW", data } });
    invalidateSheetCache(SHEET_NAME);
  }
  return count;
}

export async function markLastExportedOrder(sheetRowNumber: number, marker: string, label: string) {
  if (!Number.isInteger(sheetRowNumber) || sheetRowNumber < 2) throw new Error("Invalid exported order row.");

  const { sheets, spreadsheetId } = getSheetsClient();
  const [sheetId, markerResponse] = await Promise.all([
    getOrdersSheetId(sheets, spreadsheetId),
    sheets.spreadsheets.values.get({ spreadsheetId, range: `'${SHEET_NAME}'!N:N` }),
  ]);
  await ensureOrderTrackingColumns(sheets, spreadsheetId, sheetId);
  const previousRows = (markerResponse.data.values ?? [])
    .map((row, index) => (String(row[0] ?? "").trim() === marker ? index + 1 : 0))
    .filter((rowNumber) => rowNumber >= 2 && rowNumber !== sheetRowNumber);

  const requests: sheets_v4.Schema$Request[] = previousRows.flatMap((rowNumber) => [
    {
      repeatCell: {
        range: { sheetId, startRowIndex: rowNumber - 1, endRowIndex: rowNumber, startColumnIndex: 0, endColumnIndex: 10 },
        cell: { userEnteredFormat: { backgroundColor: { red: 1, green: 1, blue: 1 } } },
        fields: "userEnteredFormat.backgroundColor",
      },
    },
    {
      updateCells: {
        range: { sheetId, startRowIndex: rowNumber - 1, endRowIndex: rowNumber, startColumnIndex: EXPORT_MARKER_COLUMN - 1, endColumnIndex: EXPORT_MARKER_COLUMN },
        fields: "userEnteredValue",
      },
    },
  ]);

  requests.push(
    {
      repeatCell: {
        range: { sheetId, startRowIndex: sheetRowNumber - 1, endRowIndex: sheetRowNumber, startColumnIndex: 0, endColumnIndex: 10 },
        cell: { userEnteredFormat: { backgroundColor: { red: 0.733, green: 0.949, blue: 0.827 } } },
        fields: "userEnteredFormat.backgroundColor",
      },
    },
    {
      updateCells: {
        range: { sheetId, startRowIndex: sheetRowNumber - 1, endRowIndex: sheetRowNumber, startColumnIndex: 0, endColumnIndex: 1 },
        rows: [{ values: [{ note: `Posljednja narudžba izvezena za ciklus ${label}.` }] }],
        fields: "note",
      },
    },
    {
      updateCells: {
        range: { sheetId, startRowIndex: sheetRowNumber - 1, endRowIndex: sheetRowNumber, startColumnIndex: EXPORT_MARKER_COLUMN - 1, endColumnIndex: EXPORT_MARKER_COLUMN },
        rows: [{ values: [{ userEnteredValue: { stringValue: marker } }] }],
        fields: "userEnteredValue",
      },
    },
  );

  await sheets.spreadsheets.batchUpdate({ spreadsheetId, requestBody: { requests } });
  invalidateSheetCache(SHEET_NAME);
}
