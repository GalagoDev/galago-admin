import { isActiveOrderRow, type SheetOrderRow } from "./google-sheets";
import { courierOrderKey, courierPackageCount, type CourierOrderState } from "./courier-status";
import type { Shipment } from "./delivery-events";
import { parseOrderAmount } from "./order-amount";

export type DeliveryScan = { id: string; numbers: string[]; at: string; carrier?:Shipment["carrier"] };

function outgoingNumber(number: string) {
  // The barcode includes a leading zero, carrier prefix and two trailing check digits.
  const tracking = /^070001(\d{8})\d{2}$/.exec(number)?.[1];
  return tracking ? "001-" + tracking : number;
}

function onRoute(shipment: Shipment, today: string) {
  if (shipment.conflict || shipment.stage !== "out" || !shipment.parcels.length) return false;
  // Collections at a different address (including inbound returns) also get TOUR.
  // Without an order reference only count our outbound 001 series.
  return shipment.parcels.every(parcel => {
    const last = parcel.events.at(-1);
    return (shipment.link || outgoingNumber(parcel.number).startsWith("001-")) &&
      parcel.stage === "out" && last?.code === 30 && last.at.slice(0, 10) === today &&
      !parcel.events.some(event => event.at === last.at && event.code !== 30);
  });
}

export function deliveryOverview(orders: SheetOrderRow[], shipments: Shipment[],
  states: Record<number, CourierOrderState>, priorLinks: Record<string, string> = {}, now = Date.now()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sarajevo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const byKey = new Map<string, SheetOrderRow | null>();
  const byParcel = new Map<string, string | null>();
  for (const order of orders) {
    const key = courierOrderKey(order);
    byKey.set(key, byKey.has(key) ? null : order);
    for (const parcel of states[order.sheetRowNumber]?.parcels || []) {
      byParcel.set(parcel.tracking, byParcel.has(parcel.tracking) ? null : key);
    }
  }

  const candidates = shipments.filter(s => onRoute(s, today)).map(shipment => {
    const numbers = shipment.parcels.map(p => outgoingNumber(p.number)).sort();
    const scan = { id: shipment.id, numbers, at: shipment.last, carrier:shipment.carrier };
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
    return { scan, order };
  });

  const included: SheetOrderRow[] = [], unmatched: DeliveryScan[] = [];
  const scans: Record<number, DeliveryScan> = {};
  const used = new Set<number>(), repeated = new Set<number>();
  for (const { order } of candidates) {
    if (!order) continue;
    if (used.has(order.sheetRowNumber)) repeated.add(order.sheetRowNumber);
    used.add(order.sheetRowNumber);
  }
  for (const { scan, order } of candidates) {
    if (!order || repeated.has(order.sheetRowNumber) || courierPackageCount(order) !== scan.numbers.length) {
      unmatched.push(scan);
      continue;
    }
    const status = states[order.sheetRowNumber]?.category;
    if (!isActiveOrderRow(order) || status === "delivered" || status === "returned") {
      // A copied or closed sheet row must not suppress a new carrier-confirmed route.
      if (scan.carrier) unmatched.push(scan);
      continue;
    }
    included.push(scan.carrier?.cents != null ? {...order,otkupnina:(scan.carrier.cents/100).toFixed(2)} : order);
    scans[order.sheetRowNumber] = scan;
  }
  const packages = [...Object.values(scans), ...unmatched].reduce((sum, s) => sum + s.numbers.length, 0);
  const values = [
    ...included.map(o=>o.otkupnina.trim() ? Math.round(parseOrderAmount(o.otkupnina)*100) : null),
    ...unmatched.map(s=>s.carrier?.cents ?? null)
  ].filter((c):c is number=>c!==null);
  return { included, scans, unmatched, packages, count: included.length + unmatched.length,
    priced:values.length, cents:values.reduce((sum,c)=>sum+c,0) };
}
