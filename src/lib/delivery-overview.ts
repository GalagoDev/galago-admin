import { isActiveOrderRow, type SheetOrderRow } from "./google-sheets";
import { courierOrderKey, courierPackageCount, type CourierOrderState } from "./courier-status";
import type { Shipment, Stage } from "./delivery-events";
import { parseOrderAmount } from "./order-amount";

export type DeliveryScan = {
  id: string; numbers: string[]; at: string; stage: Stage;
  carrier?: Shipment["carrier"]; cents: number | null; order?: SheetOrderRow;
};

function outgoingNumber(number: string) {
  // The barcode includes a leading zero, carrier prefix and two trailing check digits.
  const tracking = /^070(00[15])(\d{8})\d{2}$/.exec(number);
  return tracking ? tracking[1] + "-" + tracking[2] : number;
}

const closed = new Set<Stage>(["delivered", "returned", "cancelled", "refused"]);
const day = 86_400_000;

export function deliveryOverview(orders: SheetOrderRow[], shipments: Shipment[],
  states: Record<number, CourierOrderState>, priorLinks: Record<string, string> = {}, now = Date.now()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sarajevo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const oldAnnouncement = new Date(Date.parse(today) - 7 * day).toISOString().slice(0, 10);
  const byKey = new Map<string, SheetOrderRow | null>();
  const byParcel = new Map<string, string | null>();
  for (const order of orders) {
    const key = courierOrderKey(order);
    byKey.set(key, byKey.has(key) ? null : order);
    for (const parcel of states[order.sheetRowNumber]?.parcels || []) {
      byParcel.set(parcel.tracking, byParcel.has(parcel.tracking) ? null : key);
    }
  }

  const candidates = [];
  for (const shipment of shipments) {
    if (shipment.conflict || shipment.stage === "cancelled") continue;
    // The 005 series is also used for pickups. Only trust it after the API
    // verified Galago as the sender or an exact export link identified it.
    if (!shipment.link && !shipment.carrier && !shipment.parcels.every(p => outgoingNumber(p.number).startsWith("001-"))) continue;
    const open = shipment.parcels.filter(p => !closed.has(p.stage));
    if (!open.length) continue;
    const numbers = open.map(p => outgoingNumber(p.number)).sort();
    const at = open.map(p => p.events.at(-1)!.at).sort().at(-1)!;
    // Only an uncollected label can age out of the main subtotal. A real scan
    // stays visible across midnight, weekends and delays until a terminal event.
    const announced = open.every(p => p.events.every(e => e.code === 0 || e.code === 8));
    const older = announced && at.slice(0, 10) <= oldAnnouncement;
    const stage = announced ? "registered" : open.length < shipment.parcels.length ? "partial" : shipment.stage;
    const scan: DeliveryScan = { id: shipment.id, numbers, at, stage, carrier: shipment.carrier,
      cents: shipment.carrier?.cents ?? null };
    const keys = new Set<string | null>();
    if (shipment.link) keys.add(shipment.link.order_key);
    // Never use a customer name, product or a partial parcel number for this join.
    for (const number of numbers) {
      const tracking = /^001-(\d{8})$/.exec(number)?.[1];
      if (tracking && byParcel.has(tracking)) keys.add(byParcel.get(tracking)!);
    }
    if (!shipment.ref && priorLinks[shipment.id]) keys.add(priorLinks[shipment.id]);
    const key = keys.size === 1 ? [...keys][0] : null;
    const order = key ? byKey.get(key) : null;
    candidates.push({ scan, order, older, complete: open.length === shipment.parcels.length && stage !== "partial" });
  }

  const active: DeliveryScan[] = [], older: DeliveryScan[] = [];
  const used = new Set<number>(), repeated = new Set<number>();
  for (const { order } of candidates) {
    if (!order) continue;
    if (used.has(order.sheetRowNumber)) repeated.add(order.sheetRowNumber);
    used.add(order.sheetRowNumber);
  }
  for (const { scan, order, older: isOld, complete } of candidates) {
    if (order && complete && !repeated.has(order.sheetRowNumber) && courierPackageCount(order) === scan.numbers.length) {
      const status = states[order.sheetRowNumber]?.category;
      if (isActiveOrderRow(order) && status !== "delivered" && status !== "returned") {
        if (!scan.carrier && order.otkupnina.trim()) scan.cents = Math.round(parseOrderAmount(order.otkupnina) * 100);
        scan.order = scan.cents != null ? { ...order, otkupnina: (scan.cents / 100).toFixed(2) } : order;
      } else if (!scan.carrier) continue;
    }
    (isOld ? older : active).push(scan);
  }
  return { active, older, included: active.flatMap(s => s.order ? [s.order] : []),
    count: active.length, packages: active.reduce((sum, s) => sum + s.numbers.length, 0),
    priced: active.filter(s => s.cents != null).length,
    cents: active.reduce((sum, s) => sum + (s.cents ?? 0), 0) };
}
