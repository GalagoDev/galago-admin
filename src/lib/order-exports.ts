import { createHash } from "node:crypto";
import { getDb } from "@/lib/db";
import { courierOrderKey, courierPackageCount, legacyCourierOrderKey } from "@/lib/courier-status";
import { isActiveOrderRow, type SheetOrderRow } from "@/lib/google-sheets";
import { isOrderInOperationalExportWindow, type getOperationalExportWindow } from "@/lib/order-workday";
import { isNotForShipping } from "@/lib/order-risk-decisions";
import { parseSheetDateLabel } from "@/lib/sheet-dates";
import { postalStamp } from "@/lib/sheet-postal-review";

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
export function exportIdentity(row: SheetOrderRow) {
  if (row.sourceId) return hash(["source", row.sourceId]);
  return hash(["manual", row.receivedAt || row.dateLabel, row.primalac, row.brojTelefona, row.artikal]);
}

// Compare the ten shipment fields, including the ZIP, but not the metadata
// reset on copy. courierOrderKey normalizes numeric cells (1 vs 1.00).
function copyKey(row: SheetOrderRow) {
  return courierOrderKey({ ...row, dateLabel: "", receivedAt: "", sourceId: "" });
}

export function exportPlan(rows: SheetOrderRow[], window: Cycle, attempting = false) {
  const db = getDb();
  const records = new Map((db.prepare("SELECT order_key,state,cycle FROM order_exports").all() as ExportRecord[])
    .map(r => [r.order_key, r]));
  const apiOrders = new Set((db.prepare("SELECT order_key FROM express_dispatch WHERE phase <> 'rejected'").all() as
    {order_key: string}[]).map(r => r.order_key));
  let reserved = 0;
  const linked = new Set((db.prepare(`SELECT DISTINCT order_key FROM courier_order_links
    JOIN courier_order_parcels USING(order_key) WHERE suppressed=0`).all() as {order_key: string}[]).map(r => r.order_key));
  const cycle: SheetOrderRow[] = [], pending: SheetOrderRow[] = [];
  const carried: SheetOrderRow[] = [], reviewable: SheetOrderRow[] = [];
  const currentDay = parseSheetDateLabel(window.endLabel);
  const latest = new Map<string, number>();
  for (const row of rows) {
    if (isNotForShipping(row.appStatus)) continue;
    const day = parseSheetDateLabel(row.dateLabel);
    if (day < firstTrackedDay || day > currentDay) continue;
    const key = copyKey(row);
    latest.set(key, Math.max(day, latest.get(key) || 0));
    // An automatic ZIP correction must not revive the original of a moved row.
    const fixed = /^zip3:fixed:([a-f0-9]{64}):([^:]*)$/.exec(row.postalReview || "");
    if (fixed && fixed[1] === postalStamp(row)) {
      const original = copyKey({ ...row, grad: fixed[2] });
      latest.set(original, Math.max(day, latest.get(original) || 0));
    }
  }
  for (const row of rows) {
    const day = parseSheetDateLabel(row.dateLabel);
    const current = isOrderInOperationalExportWindow(row, window);
    const id = exportIdentity(row);
    if (apiOrders.has(id)) {
      if (current) reserved++;
      continue;
    }
    const record = records.get(id);
    if (row.riskReview === `skip:${row.dateLabel}:${row.fingerprint}`) continue;
    if (isNotForShipping(row.appStatus)) continue;
    if (!current && (day < firstTrackedDay || day < (latest.get(copyKey(row)) || 0))) continue;
    const assigned = row.dateLabel === window.endLabel;
    const confirmed = row.riskReview === `resend:${row.dateLabel}:${row.fingerprint}`;
    const previousFile = record && record.state !== "pending" && record.cycle !== window.marker && !confirmed;
    const tracked = linked.has(courierOrderKey(row)) || linked.has(legacyCourierOrderKey(row));
    const oldIntake = Date.parse(row.receivedAt) < window.start.getTime();
    const moved = assigned && (previousFile || (oldIntake && (!isActiveOrderRow(row) || tracked)));
    if (moved) {
      // A cut/paste has no remaining original for the copy detector to find.
      // Keep terminal status intact until an operator explicitly approves a resend.
      const reason = row.appStatus.startsWith("returned:") ? "raniji povrat" :
        row.deliveredChecked || row.appStatus.startsWith("delivered:") ? "ranija dostava" :
        tracked ? "već ima pošiljku kod kurira" : "ranije izvezena u Excel";
      cycle.push({...row, repeatReason:reason});
      continue;
    }
    if (!isActiveOrderRow(row) || tracked || previousFile || (record?.state === "supplement" && !confirmed)) continue;
    if (current) cycle.push(row);
    else if (day < currentDay && (!record || record.state === "pending" || record.cycle === window.marker)) carried.push(row);
    if (!record || record.state === "pending") {
      reviewable.push(row);
      if (day < currentDay || (current && attempting) || record) pending.push(row);
    }
  }
  return { cycle, pending, carried, reviewable, reserved };
}

// Never use sheet position, product name, customer contact or a raw Shopify ID as Ref2.
export function deliveryRefs(rows: SheetOrderRow[]) {
  const seen = new Map<string, number>();
  return rows.map(row => {
    const key = courierOrderKey(row);
    const index = seen.get(key) || 0;
    seen.set(key, index + 1);
    return "G" + hash([key, String(index)]).slice(0, 18).toUpperCase();
  });
}

// Record the entire file as one unit. A date block can intentionally contain
// a moved order. Its old export must not hide it from the new cycle.
export function finishExport(rows: SheetOrderRow[], window: Cycle) {
  const db = getDb();
  const refs = deliveryRefs(rows);
  const keys = rows.map(courierOrderKey);
  const register = db.prepare(`INSERT INTO delivery_exports(ref,order_key,expected,shopify_id,ambiguous)
    VALUES (?,?,?,?,?) ON CONFLICT(ref) DO UPDATE SET ambiguous=MAX(ambiguous,excluded.ambiguous,order_key<>excluded.order_key)`);
  const update = db.prepare(`INSERT INTO order_exports(order_key,state,cycle) VALUES (?,'excel',?)
    ON CONFLICT(order_key) DO UPDATE SET state='excel',cycle=excluded.cycle,updated_at=CURRENT_TIMESTAMP`);
  const claimed = db.prepare("SELECT 1 FROM express_dispatch WHERE order_key=? AND phase <> 'rejected'");
  db.transaction(() => {
    rows.forEach((row,i) => {
      const id = exportIdentity(row);
      if (claimed.get(id)) {
        throw new Error("Order was claimed by Express One");
      }
      update.run(id,window.marker);
      const shopifyId = /^galago:(\d+)$/.exec(row.sourceId)?.[1] || null;
      register.run(refs[i],keys[i],courierPackageCount(row),shopifyId,Number(keys.indexOf(keys[i])!==keys.lastIndexOf(keys[i]) || !!row.repeatReason));
    });
  }).immediate();
}
