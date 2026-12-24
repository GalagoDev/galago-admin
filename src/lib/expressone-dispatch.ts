import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getDb } from "./db";
import { deliveryRefs, exportIdentity } from "./order-exports";
import { courierOrderKey } from "./courier-status";
import { isActiveOrderRow, type SheetOrderRow } from "./google-sheets";
import { type ExpressClient, ExpressValidation } from "./expressone-live";
import { carrierRecords } from "./expressone-tracking";
import { type Place } from "./expressone-pilot";
import { confirmedOffice, courierStreet, deliveryProblem } from "./postal-validation";
import { sheetPostalReview } from "./sheet-postal-review";
import { pendingPostal, planPostal } from "./postal-automation";
import { isUsableOrderPhone, normalizeOrderPhone } from "./order-phone";
import { parseOrderAmount } from "./order-amount";

type Dispatch = {
  order_key:string; row_key:string; ref:string; account:number; sender:number; expected:number;
  cycle:string; phase:"creating"|"created"|"committing"|"ready"|"rejected";
  shipment:number|null; label_id:string|null; created_at:number;
};

export function dispatchHistory(cycle:string) {
  return getDb().prepare("SELECT * FROM express_dispatch WHERE cycle=? OR phase IN ('creating','created','committing') ORDER BY created_at,rowid")
    .all(cycle) as Dispatch[];
}

export function recentLabels(cycle:string) {
  return getDb().prepare(`SELECT l.id, d.cycle, count(*) AS total FROM express_labels l
    JOIN express_dispatch d ON d.label_id=l.id
    WHERE d.cycle<>? AND l.created_at >= unixepoch()-30*86400
    GROUP BY l.id, d.cycle ORDER BY l.created_at DESC`).all(cycle) as {id:string;cycle:string;total:number}[];
}

function money(raw:string) {
  const value=raw.trim();
  if (!/^(?:\d+(?:[,.]\d{1,2})?|\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?)$/.test(value)) return NaN;
  return parseOrderAmount(value);
}

export function prepareDispatch(order:SheetOrderRow, places:Place[], review:boolean) {
  const fix=pendingPostal(order) ? planPostal(order,undefined,undefined,places) : null;
  const row=fix && !fix.review.startsWith("zip3:check:") ?
    {...order,grad:fix.zip,postalEvidence:fix.evidence,postalReview:fix.review} : order;
  const office=confirmedOffice(places,row.grad,sheetPostalReview(row).source?.city);
  const count=Number(row.brojPaketa.replace(",","."));
  const cod=money(row.otkupnina), value=money(row.vrijednostPosiljke);
  const name=row.primalac.trim(), street=courierStreet(row).trim(), item=row.artikal.trim();
  const dop=Number(row.dop.replace(",","."));
  const exchange=Number(row.zamjena.trim().replace(",","."));
  const problems=[
    (review || order.repeatReason || !isActiveOrderRow(order)) && "Provjera kupca",
    (name.length<2 || name.length>35) && "Ime primaoca",
    (!street || street.length>70) && "Adresa (do 70 znakova)",
    !isUsableOrderPhone(row.brojTelefona) && "Telefon",
    !places.length ? "Imenik kurira nedostupan" : deliveryProblem(row,places) || (!office || office.name.length>35 ? "Mjesto" : ""),
    (!Number.isSafeInteger(count) || count<1 || count>999) && "Broj paketa",
    !Number.isFinite(cod) && "Otkupnina",
    !Number.isFinite(value) && "Vrijednost pošiljke",
    (!row.dop.trim() || ![0,1].includes(dop)) && "DOP",
    ![0,1].includes(exchange) && "Zamjena (0 ili 1)",
  ].filter(Boolean).join(" · ");
  const id=exportIdentity(order), key=courierOrderKey(order), ref=deliveryRefs([order])[0];
  const body={
    Cosignee:{ Name:name, CountryCode:"BA", Zipcode:office?.zip, City:office?.name,
      StreetAndNumber:street, Telephone:normalizeOrderPhone(row.brojTelefona) },
    NumberOfCollies:count, Ref1:item.slice(0,35), Ref2:ref, Remark:item.slice(0,150),
    CODValue:cod, CODCurrency:0, InsuranceValue:value, InsuranceCurrency:0,
    DopService:dop===1, IsSenderNonCustomer:false, CosigneeNotifyType:0, ReturnDocument:false, UnitAmount:0,
    ReturnDelivered:exchange===1,
  };
  return {order,id,key,ref,body,problems};
}

type Prepared = ReturnType<typeof prepareDispatch>;

export function dispatchPreview(orders:SheetOrderRow[],places:Place[],risks:Record<number,{unresolved:boolean}>) {
  const db=getDb();
  const previous=db.prepare("SELECT 1 FROM order_exports WHERE order_key=? AND state<>'pending'");
  const exists=db.prepare("SELECT 1 FROM delivery_exports WHERE ref=?");
  const rows=orders.map(order=>prepareDispatch(order,places,!!risks[order.sheetRowNumber]?.unresolved));
  const seen=new Map<string,number>();
  for(const row of rows) seen.set(row.id,(seen.get(row.id)||0)+1);
  for(const row of rows) {
    if(previous.get(row.id) || exists.get(row.ref)) row.problems="Već u Excelu ili kod kurira";
    else if((seen.get(row.id) || 0)>1) row.problems="Isti identifikator narudžbe";
  }
  return rows;
}

export function confirmation(cycle:string, client:ExpressClient, rows:Prepared[]) {
  return createHash("sha256").update(JSON.stringify([cycle,client.clientId,client.sender,rows.map(r=>[r.id,r.ref,r.body])])).digest("hex");
}

function reserve(row:Prepared,client:ExpressClient,cycle:string) {
  const db=getDb();
  db.transaction(()=>{
    if (row.problems || db.prepare("SELECT 1 FROM order_exports WHERE order_key=? AND state<>'pending'").get(row.id) ||
        db.prepare("SELECT 1 FROM delivery_exports WHERE ref=?").get(row.ref)) throw new Error("Order already exported or blocked");
    db.prepare("DELETE FROM express_dispatch WHERE order_key=? AND phase='rejected'").run(row.id);
    db.prepare("INSERT INTO express_dispatch(order_key,row_key,ref,cycle,account,sender,expected,phase) VALUES (?,?,?,?,?,?,?,'creating')")
      .run(row.id,row.key,row.ref,cycle,client.clientId,client.sender.id,row.body.NumberOfCollies);
    const shopify=/^galago:(\d+)$/.exec(row.order.sourceId)?.[1] || null;
    db.prepare("INSERT INTO delivery_exports(ref,order_key,expected,shopify_id) VALUES(?,?,?,?)")
      .run(row.ref,row.key,row.body.NumberOfCollies,shopify);
  }).immediate();
}

function created(ref:string,id:number) {
  if(!Number.isSafeInteger(id) || id<1) throw new Error("Missing shipment ID");
  const update=getDb().prepare("UPDATE express_dispatch SET phase='created',shipment=? WHERE ref=? AND phase='creating'").run(id,ref);
  if(!update.changes) throw new Error("Dispatch changed");
}

// A missing response does not mean the courier failed to create the shipment.
// Keep the reservation until an exact read-only reconciliation can establish the ID.
export async function createDispatch(row:Prepared,client:ExpressClient,cycle:string) {
  if(row.problems) throw new Error("Order blocked");
  const check=await client.call("shipmentsbyanyref?limit=2&ref="+row.ref);
  if (!Array.isArray(check.data) || check.data.length) throw new Error("Reference unavailable");
  reserve(row,client,cycle);
  try {
    const result=await client.call("createshipment",{...row.body, SenderID:client.sender.id});
    created(row.ref,result.shipmentid || 0);
  } catch(error) {
    // Only an explicit validation failure allows a corrected retry or Excel fallback.
    if(error instanceof ExpressValidation) {
      const db=getDb();
      db.transaction(()=>{
        const change=db.prepare("UPDATE express_dispatch SET phase='rejected' WHERE ref=? AND phase='creating'").run(row.ref);
        if(change.changes) db.prepare("DELETE FROM delivery_exports WHERE ref=? AND order_key=?").run(row.ref,row.key);
      }).immediate();
    }
    throw error;
  }
}

export async function reconcileDispatch(ref:string,client:ExpressClient) {
  const row=getDb().prepare("SELECT * FROM express_dispatch WHERE ref=? AND phase='creating' AND account=? AND sender=?")
    .get(ref,client.clientId,client.sender.id) as Dispatch|undefined;
  if (!row || !/^G[A-F0-9]{18}$/.test(ref)) throw new Error("Unknown shipment");
  const result=await client.call("shipmentsbyanyref?limit=2&ref="+ref);
  if (!Array.isArray(result.data) || result.data.length!==1) throw new Error("Uncertain match");
  const hit=result.data[0];
  if ((hit.Ref2??hit.ref2)!==ref || (hit.IsCanceled??hit.isCanceled)!==false ||
      (hit.IsPrinted??hit.isPrinted)!==false || Number(hit.Count??hit.count)!==row.expected) throw new Error("Unconfirmed shipment");
  created(ref,hit.shipmentID??hit.ShipmentID);
}

// Production can return one ID per shipment but no label count. A shipment
// can contain multiple parcels; layout 14 has four labels per A4 page.
async function confirmLabelBatch(rows:Dispatch[],client:ExpressClient,data:unknown,pdf:Buffer,expected:number) {
  if (!Array.isArray(data) || data.length!==rows.length) throw new Error("Missing label IDs");
  const ids=new Set(data.map(entry=>entry?.ShipmentID));
  if (ids.size!==rows.length || rows.some(row=>!ids.has(row.shipment))) throw new Error("Unexpected label IDs");
  const {PDFDocument}=await import("pdf-lib");
  const document=await PDFDocument.load(pdf);
  if (document.getPageCount()!==Math.ceil(expected/4)) throw new Error("Incomplete label PDF");
  const details=await client.call("shipmentsbyid",rows.map(r=>r.shipment));
  if (!Array.isArray(details.data) || details.data.length!==rows.length) throw new Error("Missing shipments");
  const {summaries}=carrierRecords(details.data,client.clientId);
  const printed=new Map(details.data.filter(r=>r.IsPrinted===true).map(r=>[r.ShipmentID,r.Ref2]));
  for (const row of rows) {
    const shipment=summaries.get(String(row.shipment));
    if (printed.get(row.shipment)!==row.ref || !shipment || shipment.cancelled || shipment.expected!==row.expected)
      throw new Error("Unconfirmed shipment labels");
  }
}

export async function commitDispatch(refs:string[],client:ExpressClient,reprint:boolean) {
  if (!refs.length || refs.length>250 || new Set(refs).size!==refs.length) throw new Error("Invalid selection");
  const db=getDb(), batch=randomUUID();
  const rows=db.transaction(()=>{
    const get=db.prepare("SELECT * FROM express_dispatch WHERE ref=? AND account=? AND sender=?");
    const list=refs.map(ref=>get.get(ref,client.clientId,client.sender.id) as Dispatch|undefined);
    const first=list[0];
    if (!first) throw new Error("No shipment");
    const selected=list.map(row=>{
      if(!row || row.cycle!==first.cycle || !row.shipment || row.phase!==(reprint?"committing":"created") ||
        (reprint && row.label_id!==first.label_id)) throw new Error("Invalid shipment");
      return row;
    });
    for(const row of selected) db.prepare("UPDATE express_dispatch SET phase='committing',label_id=? WHERE ref=?").run(batch,row.ref);
    return selected;
  }).immediate();
  const result=await client.call((reprint?"reprintlabels":"commitshipments")+"?layoutid=14",rows.map(r=>r.shipment));
  const pdf=Buffer.from(result.labelsbase64||"","base64");
  const expected=rows.reduce((sum,r)=>sum+r.expected,0);
  if (!pdf.subarray(0,5).equals(Buffer.from("%PDF-")) || !pdf.subarray(-1024).includes(Buffer.from("%%EOF")) ||
      (result.numberOfLabels!=null && result.numberOfLabels!==expected)) throw new Error("Unconfirmed label batch");
  if (result.numberOfLabels==null) await confirmLabelBatch(rows,client,result.data,pdf,expected);
  db.transaction(()=>{
    const update=db.prepare("UPDATE express_dispatch SET phase='ready' WHERE label_id=? AND phase='committing'").run(batch);
    if (update.changes!==rows.length) throw new Error("Label batch changed");
    db.prepare("INSERT INTO express_labels(id,pdf) VALUES (?,?)").run(batch,pdf);
    db.prepare("DELETE FROM express_labels WHERE created_at < unixepoch()-30*86400").run();
  }).immediate();
  return batch;
}
