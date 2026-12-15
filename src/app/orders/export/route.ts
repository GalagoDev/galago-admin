import { createCourierWorkbook } from "@/lib/courier-workbook";

import { markLastExportedOrder, persistPostalBatch } from "@/lib/google-orders";
import { getOrdersSheetRows, getReturnedSheetRows, type SheetOrderRow } from "@/lib/google-sheets";
import { assessOrderRisks, unresolvedOrderRisks } from "@/lib/order-risk";
import { getExpressOneReturnRiskContacts } from "@/lib/expressone-returns";
import { getOperationalExportWindow } from "@/lib/order-workday";
import { deliveryRefs, exportPlan, finishExport } from "@/lib/order-exports";
import { addressKey, deliveredAddressIndex, planPostal, pendingPostal } from "@/lib/postal-automation";
import { deliveryDirectory } from "@/lib/postal-directory";
import { courierZip, deliveryProblem } from "@/lib/postal-validation";
import { isUsableOrderPhone } from "@/lib/order-phone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RESPONSE_HEADERS = { "Cache-Control": "private, no-store", Vary: "Accept" };
const REVIEW_PATH = "/orders?view=export&exportError=review&refresh=1#risk-alerts";

function exportError(request: Request, error: string, status: number) {
  return request.headers.get("Accept")?.includes("application/json")
    ? Response.json({ error }, { status, headers: RESPONSE_HEADERS })
    : new Response(error, { status, headers: RESPONSE_HEADERS });
}

async function createExport(request: Request, checked = false): Promise<Response> {
  const window = getOperationalExportWindow();
  const [rows, returnedRows, places] = await Promise.all([
    getOrdersSheetRows({fresh:true}),
    getReturnedSheetRows({fresh:true}),
    deliveryDirectory().catch(() => null),
  ]);
  const plan = exportPlan(rows, window);
  const orders = [...plan.cycle,...plan.carried];
  if (!orders.length) {
    return exportError(request, `Nema aktivnih narudžbi za ciklus ${window.startLabel} 08:00 - ${window.endLabel} 08:00.`, 404);
  }

  // Resolve all deterministic corrections in a single pass, independently
  // of the background AI batch size. No external service filters rows.
  let outputRows: SheetOrderRow[] = orders;
  if (places) {
    const history = deliveredAddressIndex(rows);
    const changes = orders.flatMap(row => {
      if (row.repeatReason || (!pendingPostal(row) && !deliveryProblem(row,places))) return [];
      const update = planPostal(row,undefined,history.get(addressKey(row)) || new Set(),undefined,places);
      return update.review.startsWith("zip3:fixed:") && update.zip !== row.grad ? [update] : [];
    });
    if (changes.length) {
      if (!checked) {
        const count = await persistPostalBatch(changes).catch(() => 0);
        if (count) return createExport(request,true);
      }
      const fixes = new Map(changes.map(u=>[u.number,u]));
      outputRows = orders.map(row=>{
        const fix = fixes.get(row.sheetRowNumber);
        return fix ? {...row,grad:fix.zip,postalReview:fix.review} : row;
      });
    }
  }
  const risks = assessOrderRisks(orders, rows, returnedRows, new Date(), getExpressOneReturnRiskContacts(), undefined, plan.carried);
  const unresolvedRisks = unresolvedOrderRisks(risks);
  if (unresolvedRisks.length > 0) {
    return request.headers.get("Accept")?.includes("application/json")
      ? Response.json({ redirect: REVIEW_PATH }, { status: 409, headers: RESPONSE_HEADERS })
      : new Response(null, { status: 303, headers: { ...RESPONSE_HEADERS, Location: REVIEW_PATH } });
  }

  const output = createCourierWorkbook(outputRows, deliveryRefs(orders));
  const warnings = outputRows.flatMap(row => {
    const issues = [];
    if (row.primalac.trim().length < 2) issues.push("ime");
    if (!isUsableOrderPhone(row.brojTelefona)) issues.push("telefon");
    if (!row.adresa.trim()) issues.push("adresa");
    if (!/^\d{5}$/.test(courierZip(row)) || (places && row.adresa.trim() && deliveryProblem(row,places))) issues.push("ZIP/adresa");
    return issues.length ? [`${row.sheetRowNumber} (${issues.join(", ")})`] : [];
  });
  const last = plan.cycle.at(-1) ?? orders.at(-1)!;
  if (request.signal.aborted) throw new Error("Download interrupted");
  await markLastExportedOrder(last.sheetRowNumber, window.marker,
    `${window.startLabel} 08:00 - ${window.endLabel} 08:00 (${orders.length} narudžbi)`);
  if (request.signal.aborted) throw new Error("Download interrupted");
  finishExport(orders,window);

  const filename = `IMPORT-ELKO-${window.endLabel.split("/").reverse().join("-")}.xlsx`;
  return new Response(new Uint8Array(output), {
    headers: {
      ...RESPONSE_HEADERS,
      "X-Order-Count": String(orders.length),
      "X-Check-Rows": warnings.slice(0, 40).join(", ") + (warnings.length > 40 ? ` +${warnings.length - 40}` : ""),
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
  });
}

export async function GET(request: Request) {
  const startedAt = Date.now();
  try {
    const response = await createExport(request);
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
