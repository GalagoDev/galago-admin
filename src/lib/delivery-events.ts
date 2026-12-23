import type Database from "better-sqlite3";

export type Scan = { shipment: string; parcel: string; at: string; code: number; ref: string };
export const deliveryLabels = {
  registered: "Najavljeno", transit: "U transportu", out: "Na dostavi",
  failed: "Neuspjela dostava", refused: "Odbijeno", partial: "Djelimično",
  returned: "Povrat", delivered: "Isporučeno", cancelled: "Otkazano", review: "Za provjeru",
};
export type Stage = keyof typeof deliveryLabels;
export type ExportLink = { ref: string; order_key: string; expected: number; shopify_id: string | null; ambiguous: number };

// Express One sends the Sarajevo calendar day and wall clock in two different ISO fields.
// Keep them as local time; a UTC conversion here would move some scans into the wrong day.
function scanTime(day: unknown, clock: unknown) {
  if (typeof day !== "string" || typeof clock !== "string") return;
  const date = /^(\d{4}-\d\d-\d\d)(?:T00:00:00(?:\.0+)?)?$/.exec(day)?.[1];
  const time = /^(?:0001-01-01T)?([012]\d:[0-5]\d:[0-5]\d)(?:\.\d+)?$/.exec(clock)?.[1];
  if (!date || !time || +time.slice(0,2) > 23) return;
  const local = date + "T" + time;
  const d = new Date(local + "Z");
  if (isFinite(d.valueOf()) && d.toISOString().startsWith(local)) return local;
}

function object(value: unknown): value is Record<string,unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function readScans(input: unknown) {
  const scans: Scan[] = [];
  for (const item of Array.isArray(input) ? input : [input]) {
    if (!object(item) || !Array.isArray(item.Traces)) continue;
    const shipment = String(item.ShipmentId ?? "");
    if (!/^\d{8,24}$/.test(shipment)) continue;
    const token = typeof item.Ref2 === "string" ? item.Ref2.trim().toUpperCase() : "";
    const ref = /^G[A-F0-9]{18}$/.test(token) ? token : "";
    for (const trace of item.Traces) {
      if (!object(trace) || typeof trace.ParcelNumber !== "string" || !/^\d{8,24}$/.test(trace.ParcelNumber)) continue;
      const at = scanTime(trace.ScanDate,trace.ScanTime);
      if (!at || !/^\d{1,4}$/.test(String(trace.StatusNumber))) continue;
      scans.push({ shipment, parcel:trace.ParcelNumber, at, code:Number(trace.StatusNumber), ref });
    }
  }
  return scans;
}

// Raw payloads (including Ref1, free text and customer fields) stay sealed. The index only
// contains the carrier identifiers, scan times, codes and Galago's opaque reference.
export const scanSchema = `CREATE TABLE IF NOT EXISTS delivery_scans (
  shipment TEXT NOT NULL, parcel TEXT NOT NULL, at TEXT NOT NULL, code INTEGER NOT NULL,
  ref TEXT NOT NULL, PRIMARY KEY (shipment,parcel,at,code)
) WITHOUT ROWID;`;
export const recordScan = `INSERT INTO delivery_scans(shipment,parcel,at,code,ref)
  VALUES (@shipment,@parcel,@at,@code,@ref)
  ON CONFLICT(shipment,parcel,at,code) DO UPDATE SET ref =
    CASE WHEN ref='' THEN excluded.ref ELSE 'conflict' END
  WHERE excluded.ref<>'' AND excluded.ref<>ref`;

export function saveScans(db: Database.Database, scans: Scan[]) {
  if (!scans.length) return;
  db.exec(scanSchema);
  const write = db.prepare(recordScan);
  for (const scan of scans) write.run(scan);
}

// Statusi.xlsx: TOUR (30) means out for delivery, TRAS (170) only a transfer.
// RETC (50) is a depot scan, not a return to the sender. DELR confirms a return.
const stages: Partial<Record<number, Stage>> = {
  0:"registered", 8:"registered", 10:"transit", 14:"transit", 20:"transit", 30:"out",
  40:"delivered", 44:"transit", 50:"transit", 60:"transit", 65:"transit", 70:"delivered",
  71:"transit", 72:"transit", 73:"delivered", 80:"failed", 90:"failed", 95:"failed",
  96:"review", 100:"refused", 110:"failed", 120:"failed", 130:"failed", 131:"failed",
  132:"failed", 134:"returned", 140:"failed", 145:"review", 150:"review", 160:"review",
  170:"transit", 171:"transit", 190:"transit", 260:"returned", 275:"review", 280:"transit",
  281:"review", 299:"cancelled", 300:"cancelled", 441:"delivered", 443:"delivered",
  988:"failed", 989:"failed", 995:"refused", 996:"transit",
};

export function scanLabel(code: number) {
  const special: Record<number,string> = { 44:"Preuzeto", 50:"Povrat u centar", 71:"U poslovnici", 72:"U paketomatu",
    100:"Primalac odbio dostavu", 130:"Primalac odsutan", 131:"Dostava odložena", 134:"Povrat uručen pošiljaocu",
    260:"Povrat pošiljaocu", 275:"Ispravka statusa", 988:"Primalac se ne javlja", 989:"Pogrešan broj telefona" };
  return special[code] ?? (stages[code] ? deliveryLabels[stages[code]] : "Događaj kurira");
}

function parcelStage(scans: Scan[]): Stage {
  let state: Stage = "review";
  for (const {code} of scans) {
    const stage = stages[code];
    if (!stage) continue;
    if (code === 275) { state = "review"; continue; }
    if (state === "returned" || (state === "delivered" && stage !== "returned")) continue;
    if ((state === "refused" || state === "failed") && stage === "transit") continue;
    state = stage;
  }
  return state;
}

function group<T>(rows: T[], key: (row:T)=>string) {
  const result = new Map<string,T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!result.has(id)) result.set(id,[]);
    result.get(id)!.push(row);
  }
  return result;
}

export function shipmentsFor(scans: Scan[], exports: ExportLink[]) {
  const refs = new Map(exports.map(row=>[row.ref,row]));
  const owners = new Map<string,string>();
  for (const scan of scans) {
    for (const id of ["p"+scan.parcel,...(scan.ref ? ["r"+scan.ref] : [])]) {
      if (!owners.has(id)) owners.set(id,scan.shipment);
      else if (owners.get(id)!==scan.shipment) owners.set(id,"conflict");
    }
  }
  return Array.from(group(scans, s=>s.shipment), ([id,history])=>{
    history.sort((a,b)=>a.at.localeCompare(b.at) || a.code-b.code);
    const references = [...new Set(history.map(s=>s.ref).filter(Boolean))];
    const ref = references.length===1 ? references[0] : "";
    const registration = refs.get(ref);
    const parcels = Array.from(group(history,s=>s.parcel),([number,events])=>({
      number, events, stage:parcelStage(events),
    }));
    const conflict = references.length>1 || ref==="conflict" || owners.get("r"+ref)==="conflict" ||
      parcels.some(p=>owners.get("p"+p.number)==="conflict") || !!registration?.ambiguous;
    const link = conflict ? undefined : registration;
    const categories = new Set(parcels.map(p=>p.stage));
    let stage: Stage = "partial";
    if (conflict || categories.has("review") || (link && parcels.length>link.expected)) stage="review";
    else if (link && link.expected!==parcels.length) stage="partial";
    else if (categories.size===1) stage=parcels[0].stage;
    else if (categories.has("returned") || categories.has("delivered") || categories.has("cancelled")) stage="partial";
    else if (categories.has("refused")) stage="refused";
    else if (categories.has("failed")) stage="failed";
    else stage="transit";
    return { id,ref,link,conflict,stage,parcels,first:history[0].at,last:history[history.length-1].at };
  }).sort((a,b)=>b.last.localeCompare(a.last));
}

export type Shipment = ReturnType<typeof shipmentsFor>[number] & {
  carrier?: { cents:number|null; name?:string; product?:string };
};

export function outcomeRates(rows: {stage:Stage}[]) {
  const count = (stage: Stage)=>rows.filter(r=>r.stage===stage).length;
  const delivered=count("delivered"), returned=count("returned"), finished=delivered+returned;
  return { delivered,returned,finished,rate:finished ? 100*returned/finished : null };
}
