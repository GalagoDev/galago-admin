"use client";

import { useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Circle, Clock3, FileText, LoaderCircle, Save, Upload, X, Plus, Trash2 } from "lucide-react";
import { invoiceAdjustment, parseImportMoney, type ImportItem } from "@/lib/import-payments-types";
import type { ImportCommand } from "@/app/actions/imports";
import { invoiceKey, type PendingImport } from "@/lib/import-ledger";
import { formatImportMoney, importInvoiceProgress, importSuppliers, type ImportCurrency, type ImportInvoice, type ImportInvoiceDraft, type ImportsOverview, type ImportSupplier } from "@/lib/import-payments-types";

const inputClass = "min-h-11 w-full min-w-0 rounded-md border border-white/15 bg-neutral-950 px-3 py-2 text-sm text-neutral-100 focus:border-sky-300 focus:outline-none";
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-white/15 px-3 py-2 text-sm hover:bg-white/5 disabled:opacity-40";

export function ImportInvoiceProgress({ invoice, data }: { invoice: ImportInvoice; data: ImportsOverview }) {
  const progress = importInvoiceProgress(invoice, data);
  const adjustment = invoiceAdjustment(invoice);
  const difference = progress.paidMinor - progress.creditedMinor;
  const money = (amount:number)=>formatImportMoney(amount,invoice.currency);
  const overpaid = progress.overpaidMinor > 0;
  const paid = progress.remainingMinor === 0 && !overpaid;
  const StatusIcon = overpaid ? AlertCircle : paid ? CheckCircle2 : progress.paidMinor > 0 ? Clock3 : Circle;
  const status = overpaid ? "Preplaćeno" : paid ? "Plaćeno u cijelosti" : progress.paidMinor > 0 ? "Djelimično plaćeno" : "Nije plaćeno";
  const statusColor = overpaid ? "text-amber-300" : paid ? "text-emerald-300" : "text-sky-200";
  const percent = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(progress.percent);
  const metrics = [
    { label: adjustment < 0 ? "Iznos nakon odbitka" : adjustment > 0 ? "Iznos s provizijom" : "Iznos fakture", amount: invoice.totalMinor, color: "text-neutral-100" },
    { label: difference ? "Dobavljač primio" : "Uplaćeno", amount: progress.creditedMinor, color: "text-neutral-100" },
    { label: overpaid ? "Preplaćeno" : "Preostalo za uplatu", amount: overpaid ? progress.overpaidMinor : progress.remainingMinor, color: overpaid ? "text-amber-300" : paid ? "text-emerald-300" : "text-sky-200" },
  ];
  return <div className="w-full min-w-0 border-t border-white/10 pt-4">
    <dl className="grid min-w-0 gap-x-6 gap-y-3 sm:grid-cols-3">
      {metrics.map(metric => <div key={metric.label} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 sm:block">
        <dt className="text-xs text-neutral-400">{metric.label}</dt>
        <dd className={`min-w-0 break-words text-lg font-semibold tabular-nums [overflow-wrap:anywhere] sm:mt-1 sm:text-xl ${metric.color}`}>{formatImportMoney(metric.amount, invoice.currency)}</dd>
      </div>)}
    </dl>
    {adjustment !== 0 && <p className="mt-2 text-xs text-neutral-400">Faktura: {money(invoice.totalMinor-adjustment)} · {adjustment<0?"Odbitak":"Provizija dobavljača"}: {money(Math.abs(adjustment))}</p>}
    {difference > 0 && <p className="mt-2 text-xs text-amber-200">Poslano po izvodu: {money(progress.paidMinor)} · Razlika: {money(difference)}</p>}
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${statusColor}`}><StatusIcon size={15} className="shrink-0" />{status}</span>
      <div role="progressbar" aria-label="Plaćenost fakture" aria-valuenow={Math.min(100, progress.percent)} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${percent}%`} className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-white/10"><div style={{ width: `${Math.min(100, progress.percent)}%` }} className={`h-full transition-[width] ${overpaid ? "bg-amber-400" : paid ? "bg-emerald-400" : "bg-sky-400"}`} /></div>
      <span className={`text-xs font-medium tabular-nums ${statusColor}`}>{percent}%</span>
    </div>
    {progress.excluded > 0 && <p className="mt-3 flex items-start gap-1.5 text-xs text-amber-200"><AlertCircle size={14} className="shrink-0" />Uplate koje nisu uračunate u fakturu: {progress.excluded}</p>}
  </div>;
}

const extras = {freight:"Prevoz",customs:"Carina",forwarding:"Špedicija",other:"Ostalo"};
function ItemFields({initial}:{initial:ImportItem[]}) {
  const [rows,setRows]=useState(()=>initial.map((r,k)=>({...r,key:String(k)})));
  return <details className="min-w-0 border-y border-white/10 py-3 sm:col-span-2">
    <summary className="cursor-pointer text-sm">Stavke robe ({rows.length})</summary>
    {rows.map((r,i)=><div key={r.key} className="mt-3 grid min-w-0 grid-cols-2 items-end gap-2 text-xs text-neutral-400 sm:grid-cols-[minmax(0,2fr)_minmax(0,0.7fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
      <label className="col-span-2 min-w-0 sm:col-span-1">Artikal {i+1}<input required name="itemName" defaultValue={r.name} maxLength={140} className={inputClass}/></label>
      <label>Komada<input required type="number" min={1} max={1000000} name="qty" defaultValue={r.quantity} className={inputClass}/></label>
      <label>Cijena / kom.<input required inputMode="decimal" name="unit" defaultValue={r.unitMinor?(r.unitMinor/100).toFixed(2):""} className={inputClass}/></label>
      <label>Iznos stavke<input inputMode="decimal" placeholder="Automatski" name="lineTotal" defaultValue={r.valueMinor?(r.valueMinor/100).toFixed(2):""} className={inputClass}/></label>
      <button type="button" className={buttonClass+" text-red-200"} title="Ukloni stavku" aria-label="Ukloni stavku" onClick={()=>setRows(rows.filter(row=>row!==r))}><Trash2 size={15}/></button>
    </div>)}
    <button type="button" className={buttonClass+" mt-3"} onClick={()=>setRows([...rows,{key:crypto.randomUUID(),name:"",quantity:1,unitMinor:0,valueMinor:0}])}><Plus size={14}/>Dodaj stavku</button>
  </details>
}

function invoiceDetails(form:FormData){
  const names=form.getAll("itemName"),qty=form.getAll("qty"),unit=form.getAll("unit"),values=form.getAll("lineTotal");
  const items=names.map((n,k)=>{
    const quantity=Number(qty[k]),unitMinor=parseImportMoney(String(unit[k]));
    const valueMinor=values[k]?parseImportMoney(String(values[k])):unitMinor*quantity;
    return {name:String(n),quantity,unitMinor,valueMinor};
  });
  const cost=(key:string)=>{const value=String(form.get(key)||"").trim();return !value||/^0([.,]0{1,2})?$/.test(value)?0:parseImportMoney(value)};
  const rateText=String(form.get("rate")||"").trim().replace(",",".");
  if(rateText && (!/^\d+(\.\d{1,8})?$/.test(rateText)||Number(rateText)<=0)) throw new Error("Unesite pozitivan kurs u KM.");
  return {items,costs:{rate:Number(rateText),freight:cost("freight"),customs:cost("customs"),forwarding:cost("forwarding"),other:cost("other")}};
}

export function ImportInvoiceEditor({ containerId, invoice, run, pending, close, choices=[], advance }: {
  advance?: PendingImport;
  choices?: ImportsOverview["containers"];
  containerId: string; invoice?: ImportInvoice; run: (command: ImportCommand) => Promise<boolean>; pending: boolean; close: () => void;
}) {
  const [draft, setDraft] = useState<ImportInvoiceDraft | null>(invoice || null);
  const [target,setTarget]=useState(containerId);
  const [uploading, setUploading] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  async function upload(file: File | undefined) {
    if (!file || busy.current) return;
    if (file.size > 10 * 1024 * 1024) { setError("PDF može imati najviše 10 MB."); return; }
    busy.current = true; setUploading(true); setError("");
    try {
      const form = new FormData(); form.set("containerId", containerId); form.set("file", file);
      const response = await fetch("/api/imports/invoice", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok || !result.draft) throw new Error(result.error || "Faktura nije učitana.");
      if (advance && ((result.draft.supplier && result.draft.supplier!==advance.supplier) ||
        (result.draft.currency && result.draft.currency!==advance.currency))) {
        throw new Error("Dobavljač ili valuta fakture ne odgovara uplati.");
      }
      setTarget(containerId);
      setDraft({...result.draft, supplier:result.draft.supplier || advance?.supplier || null,
        currency:result.draft.currency || advance?.currency || null, number:result.draft.number || advance?.reference || ""});
    } catch (e) { setError(e instanceof Error ? e.message : "Veza je prekinuta."); }
    finally { setUploading(false); busy.current = false; }
  }
  return <div className="border-y border-white/10 py-4">
    <div className="mb-3 flex items-center justify-between gap-3"><h3 className="text-sm font-medium">Faktura dobavljača</h3><button type="button" aria-label="Zatvori fakturu" title="Zatvori fakturu" className={buttonClass} disabled={uploading || pending} onClick={close}><X size={16} /></button></div>
    {advance && <p className="mb-3 break-words text-sm text-sky-200">{importSuppliers[advance.supplier]} · {advance.reference || "Bez reference"} · {formatImportMoney(advance.amount,advance.currency)}</p>}
    {advance?.reference && draft && invoiceKey(draft.number)!==advance.reference && <p className="mb-3 text-xs text-amber-200">Broj fakture se razlikuje od reference. Ova uplata neće se automatski povezati.</p>}
    <label className="block text-xs text-neutral-400"><span className="mb-2 flex items-center gap-2">{uploading ? <LoaderCircle size={16} className="animate-spin" /> : <Upload size={16} />}{uploading ? "Čitam fakturu..." : invoice ? "Zamijeni PDF fakturu" : "PDF faktura"}</span><input aria-label="PDF faktura" type="file" accept=".pdf,application/pdf" className={`${inputClass} file:mr-3 file:border-0 file:bg-transparent file:text-neutral-200`} disabled={pending || uploading} onChange={e => { void upload(e.target.files?.[0]); e.target.value = ""; }} /></label>
    {error && <p role="alert" className="mt-3 text-sm text-red-200">{error}</p>}
    {draft && <form key={draft.fileId} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2" onSubmit={async event => {
      event.preventDefault(); const form = new FormData(event.currentTarget);
      setError("");
      try {
      if (await run({ action: "saveInvoice", containerId:target, fileId: draft.fileId, name:String(form.get("name")||""), ...invoiceDetails(form), number: String(form.get("number")), amount: String(form.get("amount")),
        currency: String(form.get("currency")) as ImportCurrency, supplier: String(form.get("supplier")) as ImportSupplier })) close();
      } catch(e) {setError(e instanceof Error ? e.message : "Provjerite iznose.");}
    }}>
      <a href={`/api/imports/invoice/${draft.fileId}`} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-2 break-all text-sm text-sky-200 sm:col-span-2"><FileText size={16} className="shrink-0" />{draft.filename}</a>
      {draft.warning && <p className="text-xs text-amber-200 sm:col-span-2">{draft.warning}</p>}
      {containerId==="new" && choices.length>0 && <label className="min-w-0 text-xs text-neutral-400 sm:col-span-2">Poveži s kontejnerom
        <select className={inputClass} value={target} onChange={e=>setTarget(e.target.value)}>
          <option value="new">Novi kontejner</option>
          {choices.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>}
      {target==="new" && <label className="space-y-1 text-xs text-neutral-400 sm:col-span-2">Naziv kontejnera<input className={inputClass} name="name" maxLength={80} required defaultValue={draft.containerNumber||draft.filename.replace(/\.pdf$/i,"").slice(0,80)}/></label>}
      <label className="space-y-2 text-xs text-neutral-400"><span>Dobavljač fakture</span><select className={inputClass} name="supplier" required defaultValue={draft.supplier || ""}><option value="">Odaberi dobavljača</option>{Object.entries(importSuppliers).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label className="space-y-2 text-xs text-neutral-400"><span>Broj fakture</span><input className={inputClass} name="number" maxLength={100} defaultValue={draft.number} /></label>
      <label className="space-y-2 text-xs text-neutral-400"><span>Ukupan iznos fakture</span><input className={inputClass} name="amount" inputMode="decimal" required defaultValue={draft.totalMinor ? (draft.totalMinor / 100).toFixed(2) : ""} /></label>
      <label className="space-y-2 text-xs text-neutral-400"><span>Valuta fakture</span><select className={inputClass} name="currency" required defaultValue={draft.currency || ""}><option value="">Odaberi valutu</option><option>USD</option><option>EUR</option><option value="BAM">KM</option></select></label>
      <ItemFields initial={draft.items||[]}/>
      <details className="sm:col-span-2">
        <summary className="cursor-pointer text-sm">Kurs i dodatni troškovi van fakture (KM)</summary>
        <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-neutral-400 md:grid-cols-5">
          <label>Kurs (KM)<input className={inputClass} name="rate" inputMode="decimal" placeholder="Po izvodu" defaultValue={invoice?.costs?.rate||""}/></label>
          {Object.entries(extras).map(([key,label])=><label key={key}>{label}<input className={inputClass} name={key} inputMode="decimal" placeholder="0,00" defaultValue={invoice?.costs?(invoice.costs[key as keyof typeof extras]/100).toFixed(2):""}/></label>)}
        </div>
      </details>
      <div className="flex flex-wrap gap-2 sm:col-span-2"><button disabled={pending || uploading} className={`${buttonClass} border-sky-300/30 bg-sky-300 text-neutral-950 hover:bg-sky-200`}><Save size={16} />Potvrdi fakturu</button>{invoice && (remove ? <><button type="button" disabled={pending || uploading} className={`${buttonClass} text-red-200`} onClick={async () => { if (await run({ action: "removeInvoice", containerId })) close(); }}>Potvrdi uklanjanje</button><button type="button" className={buttonClass} onClick={() => setRemove(false)}>Odustani</button></> : <button type="button" className={buttonClass} disabled={pending || uploading} onClick={() => setRemove(true)}>Ukloni fakturu</button>)}</div>
    </form>}
  </div>;
}
