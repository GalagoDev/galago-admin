import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// This integration is deliberately limited to fixed synthetic recipients. The credential is not a production switch.
export const pilotOrders = [
  { id:"single", name:"TEST GALAGO 1", city:"Sarajevo", zip:"71000", count:1, cod:10 },
  { id:"double", name:"TEST GALAGO 2", city:"Tuzla", zip:"75000", count:2, cod:25 },
  { id:"unclear", name:"TEST GALAGO 3", city:"Nepoznato mjesto", zip:"", count:1, cod:15 },
] as const;
type Pilot = (typeof pilotOrders)[number];
export type Place = { zip: string; name: string };
type Saved = { phase: "creating"|"created"|"committing"|"label"|"held"|"rejected"; shipment?:number; labels?:number; note?:string };
const norm = (s:string) => s.toLowerCase().replace(/đ/g,"dj").normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim();
const ref = (o:Pilot) => "GALAGO-TEST-20261211-" + o.id.toUpperCase();
const file = (dir:string,o:Pilot) => path.join(dir,o.id+".json");
function save(dir:string,o:Pilot,value:Saved) {
  const target=file(dir,o), temp=target+"."+randomUUID();
  fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600,flag:"wx"}); fs.renameSync(temp,target);
}
export function pilotRecord(dir:string,o:Pilot): Saved | null {
  try { return JSON.parse(fs.readFileSync(file(dir,o),"utf8")); }
  catch(e) { if ((e as NodeJS.ErrnoException).code==="ENOENT") return null; throw e; }
}
export function pilotLabel(dir:string,id:string) {
  const o=pilotOrders.find(r=>r.id===id);
  if (!o || pilotRecord(dir,o)?.phase!=="label") return null;
  return fs.readFileSync(path.join(dir,o.id+".pdf"));
}
export function deliveryPlace(places:Place[],city:string,zip:string) {
  const candidates=places.filter(p=>norm(p.name)===norm(city));
  if (zip) return candidates.find(p=>p.zip===zip);
  return new Set(candidates.map(p=>p.zip)).size===1 ? candidates[0] : undefined;
}

class Rejection extends Error {}
type Reply = { status: number|string; error?:{code?: number}; validations?:{code?:number}[]; data?:unknown;
  shipmentid?:number; labelsbase64?:string; numberOfLabels?:number; };
type CarrierCall = (endpoint:string,body?:unknown)=>Promise<Reply>;
async function readPlaces(api:CarrierCall):Promise<Place[]> {
  // The BA API returns no hits for some valid filtered queries. Download the public list, then match locally.
  const data=(await api("places")).data;
  if (!Array.isArray(data)) throw new Error("Imenik kurira nije dostupan.");
  const places=data.flatMap(p=>{
    const zip=p.ZipCode??p.zipCode, name=p.Name??p.name;
    return (p.StandardAvailable??p.standardAvailable)===true && typeof name==="string" && /^\d{5}$/.test(zip) ? [{name,zip}] : [];
  });
  if (!places.length) throw new Error("Imenik kurira nije čitljiv.");
  return places;
}
function client(key:string,send:typeof fetch):CarrierCall {
  return async (endpoint,body)=>{
    const url=new URL(endpoint,"https://api.expressone.ba/");
    url.searchParams.set("apikey",key.trim());
    const res=await send(url,{method:body===undefined?"GET":"POST", redirect:"error",cache:"no-store",
      headers:{Accept:"application/json","Content-Type":"application/json"},
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20_000)});
    const reply:Reply=await res.json();
    if ([1,2,"Error","ValidationFailed"].includes(reply.status) && res.status<500)
      throw new Rejection("Kurir je odbio zahtjev (kod "+(Number(reply.error?.code || reply.validations?.[0]?.code)||res.status)+").");
    if (!res.ok || ![0,"OK"].includes(reply.status)) throw new Error("Nepotvrđen odgovor kurira.");
    return reply;
  };
}
let directory: {expires:number; rows:Promise<Place[]>} | undefined;
export function carrierDirectory(key:string) {
  if (!directory || directory.expires<Date.now()){
    directory={expires:Date.now()+3_600_000,rows:readPlaces(client(key,fetch)).catch(e=>{directory=undefined;throw e;})};
  }
  return directory.rows;
}
export async function runExpressPilot(dir:string,key:string,send:typeof fetch=fetch) {
  if (!key.trim()) throw new Error("Testni ključ nije podešen.");
  const api=client(key,send);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  // Never steal an unresolved lock or repeat a write after an unknown carrier response.
  const lock=path.join(dir,"running");
  try { fs.mkdirSync(lock); } catch(e){ if((e as NodeJS.ErrnoException).code==="EEXIST") throw new Error("Test je pokrenut ili čeka provjeru."); throw e; }
  try {
    if (pilotOrders.every(o=>["label","held"].includes(pilotRecord(dir,o)?.phase||""))) return;
    const places=await readPlaces(api);
    for (const o of pilotOrders) {
      let record=pilotRecord(dir,o);
      if (record && record.phase!=="created") continue;
      const place=deliveryPlace(places,o.city,o.zip);
      if (!place) { save(dir,o,{phase:"held",note:"Nema potvrđenog mjesta i ZIP-a u imeniku kurira."}); continue; }
      if (!record) {
        save(dir,o,{phase:"creating"});
        try {
          const result=await api("createshipment",{Cosignee:{Name:o.name,CountryCode:"BA",Zipcode:place.zip,City:place.name,
            StreetAndNumber:"TESTNA ADRESA BB",Telephone:"061000000"},Sender:{Name:"GALAGO TEST",CountryCode:"BA",Zipcode:"71300",City:"VISOKO",StreetAndNumber:"TESTNA ADRESA BB",Telephone:"061000000"},
            Ref1:ref(o),Ref2:"TEST - NIJE ZA DOSTAVU",CosigneeNotifyType:0,IsSenderNonCustomer:false,NumberOfCollies:o.count,
            CODValue:o.cod,CODCurrency:0,DopService:true,ReturnDocument:false,UnitAmount:0,Remark:"TEST - NE PREUZIMATI"});
          if (!Number.isSafeInteger(result.shipmentid) || !result.shipmentid || result.shipmentid<1) throw new Error("Nije potvrđen ID pošiljke.");
          record={phase:"created",shipment:result.shipmentid}; save(dir,o,record);
        } catch(e) { if(e instanceof Rejection){save(dir,o,{phase:"rejected",note:e.message});continue;} throw e; }
      }
      save(dir,o,{...record,phase:"committing"});
      const result=await api("commitshipments?layoutid=14",[record.shipment]);
      const pdf=Buffer.from(result.labelsbase64||"","base64");
      if(pdf.subarray(0,5).toString()!=="%PDF-" || !pdf.subarray(-1024).includes(Buffer.from("%%EOF"))) throw new Error("Etiketa nije PDF.");
      fs.writeFileSync(path.join(dir,o.id+".pdf"),pdf,{mode:0o600});
      save(dir,o,{...record,phase:"label",labels:result.numberOfLabels});
    }
  } finally { fs.rmdirSync(lock); }
}
