import "server-only";
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { z } from "zod";
import { hasLiveKey, liveClient, type ExpressClient } from "./expressone-live";
import { saveScans, scanSchema, type Scan } from "./delivery-events";
import { resolveRuntimePath } from "./storage";

export const inboxPath = resolveRuntimePath("storage/expressone-inbox-v1/inbox.sqlite");
const interval = 10 * 60_000;
const day = 86_400_000;
const firstDispatchDate = "2026-09-07";
const firstDispatch = Date.parse(firstDispatchDate+"T00:00:00+02:00");
const trace = z.object({
  StatusID:z.number().int().min(0).max(9999),
  TimeOfScan:z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/),
});
const parcel = z.object({
  FullCargoID:z.string().regex(/^07000[15]\d{10}$/),
  Events:z.array(trace),
  Ref2:z.string().nullish(),
});
const record = z.object({
  ShipmentID:z.number().int().positive().safe(),
  CreateDate:z.string().nullish(),
  Client:z.object({ClientID:z.number()}),
  Sender:z.object({Name:z.string()}),
  IsPickup:z.boolean(), IsReturnDocument:z.boolean(), IsCanceled:z.boolean(), IsMaster:z.boolean(),
  Ref1:z.string().nullish(), Ref2:z.string().nullish(), Cosignee:z.object({Name:z.string()}).nullish(),
  COD:z.number().nonnegative().nullish(),
  CODDetails:z.object({Currency:z.string().nullish()}).nullish(),
  Events:z.array(trace),
});
const reference = (value?:string|null) => /^G[A-F0-9]{18}$/.test(value || "") ? value! : "";

export function carrierRecords(rows:unknown[], clientId:number) {
  const scans:Scan[] = [];
  const summaries = new Map<string,{cents:number|null; cancelled:boolean; expected:number}>();
  const names = new Map<string,{name?:string; product?:string}>();
  for (const raw of rows) {
    const result = record.safeParse(raw);
    if (!result.success) throw new Error("Invalid carrier shipment");
    const r = result.data;
    if (r.Client.ClientID !== clientId) throw new Error("Unexpected carrier account");
    if (r.CreateDate && r.CreateDate.slice(0,10) < firstDispatchDate) continue;
    if (r.IsPickup || r.IsReturnDocument || !/\bgalago\b/i.test(r.Sender.Name)) continue;
    const shipment = String(r.ShipmentID);
    // Count is a carrier unit, not the number of parcels. A master has no barcode.
    const parts = r.IsMaster ? z.object({Collies:z.array(parcel).min(1)}).parse(raw).Collies : [parcel.parse(raw)];
    const expected = new Set(parts.map(p=>p.FullCargoID)).size;
    if (expected !== parts.length) throw new Error("Duplicate parcel in carrier response");
    const cents = r.COD == null ? 0 : r.CODDetails?.Currency === "BAM" ? Math.round(r.COD*100) : null;
    summaries.set(shipment,{cents,cancelled:r.IsCanceled,expected});
    names.set(shipment,{name:r.Cosignee?.Name.trim(),product:r.Ref1?.trim()});
    for (const part of parts) {
      const ref = reference(part.Ref2) || reference(r.Ref2);
      for (const event of part.Events) {
        scans.push({shipment,parcel:part.FullCargoID,ref,code:event.StatusID,at:event.TimeOfScan.slice(0,19)});
      }
    }
  }
  return {scans,summaries,names};
}

async function getRecent(client:ExpressClient, start:number, end:number):Promise<unknown[]> {
  const limit = 500;
  const reply = await client.call(`recentshipments?starttime=${start}&endtime=${end}&limit=${limit}`);
  if (!Array.isArray(reply.data)) throw new Error("No shipment list");
  if (reply.data.length < limit) return reply.data;
  if (end-start <= day) throw new Error("Carrier result truncated");
  const mid = Math.floor((start+end)/2);
  return [...await getRecent(client,start,mid), ...await getRecent(client,mid,end)];
}

function saveRecords(db:Database.Database, {scans,summaries}:ReturnType<typeof carrierRecords>) {
  saveScans(db,scans);
  const save = db.prepare(`INSERT INTO carrier_shipments VALUES(?,?,?,?)
    ON CONFLICT(shipment) DO UPDATE SET cents=excluded.cents,expected=excluded.expected,cancelled=excluded.cancelled
    WHERE cents IS NOT excluded.cents OR expected<>excluded.expected OR cancelled<>excluded.cancelled`);
  for (const [id,r] of summaries) save.run(id,r.cents,r.expected,Number(r.cancelled));
}

// Contact data is only used in authenticated views, never in the persistent tracking index.
const shared = globalThis as typeof globalThis & {
  galagoTracking?: {names:ReturnType<typeof carrierRecords>["names"]; at:number};
  galagoPoll?: NodeJS.Timeout;
  galagoSync?: Promise<void>;
};

export function shipmentInfo(db:Database.Database) {
  const meta = new Map<string,{cents:number|null;expected:number;cancelled:number}>();
  let stale = false, historyPending = false;
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='carrier_sync'").get()) {
    const state = db.prepare("SELECT success,failed FROM carrier_sync WHERE id=1").get() as {success:number;failed:number};
    stale = !!state.failed || Date.now()-state.success > interval*2;
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='carrier_history'").get()) {
      const history = db.prepare("SELECT until_ms FROM carrier_history WHERE id=1").get() as {until_ms:number}|undefined;
      historyPending = history?.until_ms !== 0;
    }
    for (const row of db.prepare("SELECT shipment,cents,expected,cancelled FROM carrier_shipments").iterate() as
      Iterable<{shipment:string;cents:number|null;expected:number;cancelled:number}>) meta.set(row.shipment,row);
  } else stale = hasLiveKey();
  const cache = shared.galagoTracking;
  return {meta,stale,historyPending,names:cache && Date.now()-cache.at < interval*2 ? cache.names : undefined};
}

async function poll() {
  if (!hasLiveKey() || !existsSync(inboxPath)) return;
  const db = new Database(inboxPath,{fileMustExist:true,timeout:3000});
  try {
    db.exec(scanSchema+`
      CREATE TABLE IF NOT EXISTS carrier_shipments (
        shipment TEXT PRIMARY KEY, cents INTEGER, expected INTEGER NOT NULL, cancelled INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS carrier_sync (
        id INTEGER PRIMARY KEY, next INTEGER NOT NULL, success INTEGER NOT NULL, failed INTEGER NOT NULL, full_scan INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS carrier_history (
        id INTEGER PRIMARY KEY, until_ms INTEGER NOT NULL, next INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO carrier_sync VALUES(1,0,0,0,0);`);
    const now = Date.now();
    // A short lease also covers simultaneous page loads and a background worker.
    const lease = now+180_000;
    const lock = db.prepare("UPDATE carrier_sync SET next=? WHERE id=1 AND next<=? RETURNING full_scan")
      .get(lease,now) as {full_scan:number}|undefined;
    if (!lock) return;
    try {
      const client = await liveClient();
      const full = now-lock.full_scan>=day;
      const rows = await getRecent(client,now-(full ? 30 : 14)*day,now);
      const records = carrierRecords(rows,client.clientId);
      if (!records.scans.length) throw new Error("No confirmed carrier scans");
      db.transaction(()=>{
        const result=db.prepare("UPDATE carrier_sync SET next=?,success=?,failed=0,full_scan=? WHERE id=1 AND next=?")
          .run(now+interval,now,full?now:lock.full_scan,lease);
        if (!result.changes) throw new Error("Sync superseded");
        saveRecords(db,records);
      }).immediate();
      shared.galagoTracking={names:records.names,at:now};
    } catch {
      db.prepare("UPDATE carrier_sync SET failed=1,next=? WHERE id=1 AND next=?").run(Date.now()+120_000,lease);
    }
  } finally {
    db.close();
  }
}

export function syncCarrier() {
  return shared.galagoSync ??= poll().catch(()=>console.warn("Express One tracking unavailable"))
    .finally(()=>{shared.galagoSync=undefined;});
}

// The normal poll is by creation date. Walk older imports separately, never
// from a page request. Commit each window with its cursor so a restart is safe.
export async function syncCarrierHistory() {
  if (!hasLiveKey() || !existsSync(inboxPath)) return;
  const db = new Database(inboxPath,{fileMustExist:true,timeout:3000});
  try {
    const now = Date.now(), lease = now + 180_000;
    db.prepare(`INSERT OR IGNORE INTO carrier_history
      SELECT 1,full_scan-?,0 FROM carrier_sync WHERE id=1 AND full_scan>0`).run(30*day);
    const job = db.prepare("UPDATE carrier_history SET next=? WHERE id=1 AND next<=? RETURNING until_ms")
      .get(lease,now) as {until_ms:number}|undefined;
    if (!job) return;
    try {
      const client = await liveClient();
      let end = job.until_ms || now - 29*day;
      // A deployment may inherit the previous worker's poll lease but not its private name cache.
      if (!shared.galagoTracking) {
        const recent = carrierRecords(await getRecent(client,now-14*day,now),client.clientId);
        shared.galagoTracking = {names:recent.names,at:now};
      }
      while (end > firstDispatch) {
        const start = Math.max(firstDispatch,end-14*day);
        const rows = await getRecent(client,start,end);
        const records = carrierRecords(rows,client.clientId);
        db.transaction(()=>{
          if (!db.prepare("UPDATE carrier_history SET until_ms=? WHERE id=1 AND next=?").run(start,lease).changes)
            throw new Error("History sync superseded");
          saveRecords(db,records);
        }).immediate();
        end = start;
      }
      db.prepare("UPDATE carrier_history SET until_ms=0,next=? WHERE id=1 AND next=?").run(now+7*day,lease);
    } catch {
      db.prepare("UPDATE carrier_history SET next=? WHERE id=1 AND next=?").run(Date.now()+interval,lease);
      console.warn("Express One history sync incomplete");
    }
  } finally {
    db.close();
  }
}

export function startCarrierTracking() {
  if (shared.galagoPoll || !hasLiveKey()) return;
  const run = () => void syncCarrier().then(syncCarrierHistory).catch(()=>console.warn("Express One history unavailable"));
  shared.galagoPoll=setInterval(run,60_000);
  shared.galagoPoll.unref();
  run();
}
