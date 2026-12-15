import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { getDb } from "./db";
import { resolveRuntimePath } from "./storage";
import { shipmentsFor, type ExportLink, type Scan } from "./delivery-events";

export function deliveryDashboard() {
  const path = resolveRuntimePath("storage/expressone-inbox-v1/inbox.sqlite");
  if (!existsSync(path)) throw new Error("No carrier inbox");
  const inbox = new Database(path,{ readonly:true, fileMustExist:true, timeout:3000 });
  try {
    const scans = inbox.prepare("SELECT shipment, parcel, at, code, ref FROM delivery_scans").all() as Scan[];
    const refs = getDb().prepare("SELECT ref, order_key, expected, shopify_id, ambiguous FROM delivery_exports").all() as ExportLink[];
    return shipmentsFor(scans,refs);
  } finally {
    inbox.close();
  }
}
