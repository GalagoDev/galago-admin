import * as XLSX from "xlsx";

import { markLastExportedOrder } from "@/lib/google-orders";
import { getOrdersSheetRows, getReturnedSheetRows, type SheetOrderRow } from "@/lib/google-sheets";
import { assessOrderRisks, unresolvedOrderRisks } from "@/lib/order-risk";
import { getExpressOneReturnRiskContacts } from "@/lib/expressone-returns";
import { getOperationalExportWindow } from "@/lib/order-workday";
import { exportPlan, exportSelectionKey, finishExport } from "@/lib/order-exports";
import { sheetPostalReview } from "@/lib/sheet-postal-review";
import { runPostalBatch } from "@/lib/auto-postal-batch";
import { pendingPostal } from "@/lib/postal-automation";
import { deliveryDirectory } from "@/lib/postal-directory";
import { courierStreet, deliveryProblem } from "@/lib/postal-validation";
import { isUsableOrderPhone, normalizeOrderPhone } from "@/lib/order-phone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXPORT_HEADERS = [
  "Naziv primaoca",
  "Adresa",
  "Postanski broj",
  "Broj telefona",
  "Otkupnina",
  "Broj paketa",
  "Vrijednost posiljke",
  "Ref br. 1",
  "Dozvoljeno otvaranje",
  "zamjenaska posiljka",
];

function toNumberOrOriginal(value: string) {
  const normalized = value.trim().replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return value;

  const number = Number(normalized);
  return Number.isFinite(number) ? number : value;
}

function toExportRow(order: SheetOrderRow) {
  return [
    order.primalac,
    courierStreet(order),
    toNumberOrOriginal(order.grad),
    normalizeOrderPhone(order.brojTelefona),
    toNumberOrOriginal(order.otkupnina),
    toNumberOrOriginal(order.brojPaketa),
    toNumberOrOriginal(order.vrijednostPosiljke),
    order.artikal,
    toNumberOrOriginal(order.dop),
    Number(order.zamjena.trim().replace(",", ".")) === 0 ? "" : toNumberOrOriginal(order.zamjena),
  ];
}

const RESPONSE_HEADERS = { "Cache-Control": "private, no-store", Vary: "Accept" };
const REVIEW_PATH = "/orders?view=export&exportError=review&refresh=1#risk-alerts";

function exportError(request: Request, error: string, status: number) {
  return request.headers.get("Accept")?.includes("application/json")
    ? Response.json({ error }, { status, headers: RESPONSE_HEADERS })
    : new Response(error, { status, headers: RESPONSE_HEADERS });
}

async function createExport(request: Request, retry?: Set<string>, scanned?: string): Promise<Response> {
  const window = getOperationalExportWindow();
  const [rows, returnedRows] = await Promise.all([
    getOrdersSheetRows({ fresh: true }),
    getReturnedSheetRows({ fresh: true }),
  ]);
  const plan = exportPlan(rows, window, !retry);
  const orders = retry ? plan.pending.filter(row => retry.has(exportSelectionKey(row))) : [...plan.cycle, ...plan.carried];
  if (retry && (orders.length !== retry.size || new Set(orders.map(exportSelectionKey)).size !== retry.size)) {
    return exportError(request, "Lista zadržanih narudžbi se promijenila. Dopuna nije izvezena.", 422);
  }

  if (orders.length === 0) {
    return exportError(request, `Nema aktivnih narudžbi za ciklus ${window.startLabel} 08:00 - ${window.endLabel} 08:00.`, 404);
  }

  const places = await deliveryDirectory().catch(() => null);
  if (!places) return exportError(request,"Imenik Express One je privremeno nedostupan. Narudžbe su sačuvane za ponovnu provjeru.",503);
  const invalidPhones = orders.filter(order => !isUsableOrderPhone(order.brojTelefona) && !plan.carried.includes(order));
  if (invalidPhones.length) {
    const buyers = invalidPhones.map(order => `${order.primalac} (red ${order.sheetRowNumber})`);
    return exportError(request, `Provjeri telefon: ${buyers.join(", ")}. Ispravi broj u Orders sheetu pa ponovi export.`, 422);
  }
  const retryHeld = !!retry && scanned === undefined;
  const pending = orders.find(row => pendingPostal(row) || (retryHeld && sheetPostalReview(row).reason));
  if (pending) {
    const next = sheetPostalReview(pending).stamp;
    if (scanned === undefined) {
      let previous = next;
      try { await runPostalBatch(orders, rows, retryHeld); }
      catch {
        // Re-read after a failed batch: some corrections may already be saved.
        previous = "offline";
      }
      return createExport(request, retry, previous);
    }
    if (scanned !== "offline" && next !== scanned) {
      return request.headers.get("Accept")?.includes("application/json")
        ? Response.json({ processing:true, next }, { status:409, headers:RESPONSE_HEADERS })
        : new Response(null, {status:303, headers:{...RESPONSE_HEADERS, Location:"/orders?view=export&refresh=1#postal-review"}});
    }
  }

  const ready: SheetOrderRow[] = [];
  const held = [];
  const risks = assessOrderRisks(orders, rows, returnedRows, new Date(), getExpressOneReturnRiskContacts(), undefined, plan.carried);
  for (const row of orders) {
    const reason = deliveryProblem(row, places);
    if (reason || pendingPostal(row) || !isUsableOrderPhone(row.brojTelefona) ||
        (plan.carried.includes(row) && risks[row.sheetRowNumber]?.unresolved)) {
      held.push({ key: exportSelectionKey(row), name: row.primalac, row: row.sheetRowNumber });
    } else ready.push(row);
  }
  if (!ready.length) return exportError(request,
    `Nijedna adresa još nije potvrđena. Nisu izvezeni: ${held.map(o => o.name).join(", ")}.`, 422);

  const unresolvedRisks = unresolvedOrderRisks(risks).filter(risk => ready.some(row=>row.sheetRowNumber === risk.sheetRowNumber));
  if (unresolvedRisks.length > 0) {
    return request.headers.get("Accept")?.includes("application/json")
      ? Response.json({ redirect: REVIEW_PATH }, { status: 409, headers: RESPONSE_HEADERS })
      : new Response(null, { status: 303, headers: { ...RESPONSE_HEADERS, Location: REVIEW_PATH } });
  }

  const worksheet = XLSX.utils.aoa_to_sheet([EXPORT_HEADERS, ...ready.map(toExportRow)]);
  // Phone identifiers must survive Excel display, resaving and courier import as literal digits.
  for (let i = 0; i < ready.length; i++) worksheet[`D${i + 2}`].z = "@";
  worksheet["!cols"] = [
    { width: 21.85546875 },
    { width: 27.7109375 },
    { width: 17.85546875 },
    { width: 33.28515625 },
    { width: 12 },
    { width: 10.7109375 },
    { width: 17.42578125 },
    { width: 46.28515625 },
    { width: 22.140625 },
    { width: 27 },
  ];
  worksheet["!rows"] = [{ hpt: 21 }, ...ready.map(() => ({ hpt: 15.75 }))];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Sheet1");

  const output = XLSX.write(workbook, {
    bookType: "xlsx",
    type: "buffer",
    compression: true,
  });
  const carried = ready.filter(row => plan.carried.includes(row));
  const last = ready.filter(row => !plan.carried.includes(row)).at(-1) || ready.at(-1)!;
  if (request.signal.aborted) throw new Error("Download interrupted");
  await markLastExportedOrder(
    last.sheetRowNumber,
    retry ? `supplement:${window.marker}` : window.marker,
    (retry ? `${[...new Set(ready.map(row => row.dateLabel))].join(", ")} (dopuna)`
      : `${window.startLabel} 08:00 - ${window.endLabel} 08:00` + (carried.length ? ` (ranije zadržano: ${carried.length})` : "")) +
      (held.length ? ` (izvezeno ${ready.length} od ${orders.length})` : ""),
  );
  if (request.signal.aborted) throw new Error("Download interrupted");
  finishExport(ready, window, !!retry);

  const filenameDate = window.endLabel.split("/").reverse().join("-");
  const suffix = held.length ? `-DIO-${ready.length}-od-${orders.length}` : "";
  const filename = `IMPORT-ELKO-${filenameDate}${retry ? "-DOPUNA" : ""}${suffix}.xlsx`;
  // Keep buyer names out of HTTP headers, filenames and the courier worksheet.
  if (held.length && request.headers.get("X-Export-Report") === "1") {
    return Response.json({ filename, held, count: ready.length, workbook: output.toString("base64") },
      { headers: RESPONSE_HEADERS });
  }

  return new Response(new Uint8Array(output), {
    headers: {
      ...RESPONSE_HEADERS,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
  });
}

export async function GET(request: Request) {
  const startedAt = Date.now();
  try {
    let retry: Set<string> | undefined;
    if (request.method === "POST") {
      const keys = await request.json().catch(() => null);
      if (!Array.isArray(keys) || !keys.length || !keys.every(k => typeof k === "string" && /^[0-9a-f]{64}$/.test(k))) {
        return exportError(request, "Nevažeća lista za dopunu.", 400);
      }
      retry = new Set(keys);
    }
    const response = await createExport(request, retry);
    console.info("Order export response", { status: response.status, durationMs: Date.now() - startedAt });
    return response;
  } catch (error) {
    // Google errors can contain credentials and sheet data; log only safe diagnostics.
    const failure = error as { code?: string | number; response?: { status?: number } } | null;
    console.error("Order export failed", {
      status: failure?.response?.status,
      code: failure?.code,
      durationMs: Date.now() - startedAt,
    });
    return exportError(request, "Excel nije preuzet jer priprema ili upis oznake u Google Sheets nije uspio. Pokušajte ponovo.", 503);
  }
}

export const POST = GET;
