import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { getDb } from "./db";
import { inboxPath, shipmentInfo, syncCarrier } from "./expressone-tracking";
import { shipmentsFor, type ExportLink, type Scan, type Shipment } from "./delivery-events";

export async function deliveryDashboard() {
  if (!existsSync(inboxPath)) throw new Error("No carrier inbox");
  await syncCarrier();
  const inbox = new Database(inboxPath,{ readonly:true, fileMustExist:true, timeout:3000 });
  try {
    const scans = inbox.prepare("SELECT shipment, parcel, at, code, ref FROM delivery_scans").all() as Scan[];
    const refs = getDb().prepare("SELECT ref, order_key, expected, shopify_id, ambiguous FROM delivery_exports").all() as ExportLink[];
    const {meta,names,stale,historyPending} = shipmentInfo(inbox);
    const shipments:Shipment[] = shipmentsFor(scans,refs);
    for (const shipment of shipments) {
      const info = meta.get(shipment.id);
      if (!info) continue;
      shipment.carrier = {cents:info.cents,...names?.get(shipment.id)};
      if (info.cancelled) shipment.stage = "cancelled";
      else if (shipment.parcels.length !== info.expected && !shipment.conflict) shipment.stage = "partial";
    }
    return {shipments,stale,historyPending};
  } finally {
    inbox.close();
  }
}
