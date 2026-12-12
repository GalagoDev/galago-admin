import { createHash } from "node:crypto";
import { getDb } from "@/lib/db";
import { courierOrderKey, legacyCourierOrderKey } from "@/lib/courier-status";
import { isActiveOrderRow, type SheetOrderRow } from "@/lib/google-sheets";
import { isOrderInOperationalExportWindow, type getOperationalExportWindow } from "@/lib/order-workday";
import { parseSheetDateLabel } from "@/lib/sheet-dates";

type Cycle = ReturnType<typeof getOperationalExportWindow>;
type ExportRecord = { order_key: string; state: "pending" | "excel" | "supplement"; cycle: string };

// Before this workday only the LAST row of an export was marked. An empty
// marker on an older order isn't evidence it was missed.
const firstTrackedDay = parseSheetDateLabel("14/12/2026");

function hash(parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// A correction or a sort must not lose a hold. Copied orders are assigned a
// new intake time and cleared source ID by the normal Sheets reader.
function identity(row: SheetOrderRow) {
  if (row.sourceId) return hash(["source", row.sourceId]);
  return hash(["manual", row.receivedAt || row.dateLabel, row.primalac, row.brojTelefona, row.artikal]);
}

// The client can request only the same buyer and item it saw before revalidation.
export function exportSelectionKey(row: SheetOrderRow) {
  return hash([identity(row), row.dateLabel, row.primalac, row.brojTelefona, row.artikal, row.otkupnina]);
}

export function exportPlan(rows: SheetOrderRow[], window: Cycle, attempting = false) {
  const db = getDb();
  const records = new Map((db.prepare("SELECT order_key,state,cycle FROM order_exports").all() as ExportRecord[])
    .map(r => [r.order_key, r]));
  const linked = new Set((db.prepare(`SELECT DISTINCT order_key FROM courier_order_links
    JOIN courier_order_parcels USING(order_key) WHERE suppressed=0`).all() as {order_key: string}[]).map(r => r.order_key));
  const cycle: SheetOrderRow[] = [], pending: SheetOrderRow[] = [], cancelled: SheetOrderRow[] = [];
  const carried: SheetOrderRow[] = [], reviewable: SheetOrderRow[] = [];
  const remember: string[] = [];
  const currentDay = parseSheetDateLabel(window.endLabel);
  for (const row of rows) {
    const day = parseSheetDateLabel(row.dateLabel);
    const current = isOrderInOperationalExportWindow(row, window);
    const record = records.get(identity(row));
    const missed = day > 0 && day < currentDay && !current &&
      (day >= firstTrackedDay || row.postalReview?.startsWith("zip3:check:"));
    if (!current && !record && !missed && day < currentDay) continue;
    if (row.appStatus.startsWith("cancelled:")) {
      if (record?.state === "pending") cancelled.push(row);
      continue;
    }
    if (!isActiveOrderRow(row) || linked.has(courierOrderKey(row)) || linked.has(legacyCourierOrderKey(row))) continue;
    if (!record || record.state === "pending") reviewable.push(row);
    // A repeat download of today's full file stays possible, but a separate
    // supplement (even from the same morning) must not reappear in it.
    if (current && (!record || record.state === "pending" ||
      (record.state === "excel" && record.cycle === window.marker))) cycle.push(row);
    if (record?.state === "pending" || (!record && (missed || (attempting && current)))) {
      pending.push(row);
      if (!current && day && day < currentDay) carried.push(row);
      if (!record) remember.push(identity(row));
    }
  }
  if (remember.length) {
    const insert = db.prepare("INSERT OR IGNORE INTO order_exports (order_key,state,cycle) VALUES (?,'pending',?)");
    db.transaction(() => { for (const key of remember) insert.run(key, window.marker); })();
  }
  return { cycle, pending, cancelled, carried, reviewable };
}

// Commit only after the workbook and Sheets marker succeed. A stale parallel
// supplement cannot claim a row twice, even in a separate server process.
export function finishExport(rows: SheetOrderRow[], window: Cycle, supplement: boolean) {
  const db = getDb();
  const update = db.prepare(`UPDATE order_exports SET state=?, cycle=?, updated_at=CURRENT_TIMESTAMP
    WHERE order_key=? AND (state='pending' OR (state='excel' AND cycle=? AND ?=0))`);
  db.transaction(() => {
    for (const row of rows) {
      const result = update.run(supplement ? "supplement" : "excel", window.marker, identity(row), window.marker, Number(supplement));
      if (result.changes !== 1) throw new Error("Stale export selection");
    }
  })();
}
