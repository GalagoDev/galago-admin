import { useState } from "react";
import { ArrowUpRight, Banknote, Package, Search, Upload } from "lucide-react";
import { formatImportMoney as money, importSuppliers, invoiceAdjustment, type ImportCurrency, type ImportInvoice, type ImportSupplier, type ImportsOverview } from "@/lib/import-payments-types";
import { allocationConflicts, bankInvoiceNumber, landedCosts, pendingImports, supplierLedger, type PendingImport } from "@/lib/import-ledger";

export const statuses = { planned: "Naručeno", production: "U proizvodnji", in_transit: "Na putu", received: "Zaprimljen" };
const suppliers = Object.keys(importSuppliers) as ImportSupplier[];
const currencies = ["USD","EUR","BAM"] as ImportCurrency[];
const field = "min-h-11 min-w-0 rounded-md border border-white/15 bg-neutral-950 px-3 text-sm";
type Props = { data: ImportsOverview; open: (id:string)=>void };

export function Suppliers({data,open,payments}:Props & {payments:(key:ImportSupplier,reference?:string)=>void}){
  return <section className="divide-y divide-white/10" aria-label="Dobavljači">{suppliers.map(key=>{
    const records = data.payments.filter(p=>p.available && !p.ignored && p.supplier===key);
    const invoices = data.invoices.filter(i=>i.supplier===key);
    const containers = data.containers.filter(c=>c.status!=="received" && (c.supplier===key || invoices.some(i=>i.containerId===c.id)));
    const currenciesUsed=currencies.filter(currency=>invoices.some(i=>i.currency===currency)||records.some(p=>p.kind==="payment" && p.currency===currency));
    const advances = new Map<string,{currency:ImportCurrency;amount:number;count:number;ref:string}>();
    for (const p of records) {
      if(p.kind!=="payment" || p.amountMinor<=p.allocatedMinor) continue;
      const ref=bankInvoiceNumber(p.reference);
      const group=p.currency+":"+ref;
      const entry=advances.get(group) ?? {currency:p.currency,ref,amount:0,count:0};
      entry.amount+=p.amountMinor-p.allocatedMinor;entry.count++;
      advances.set(group,entry);
    }
    return <div key={key} className="py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Banknote size={19} className="text-emerald-300"/>{importSuppliers[key]}</h2>
        <button onClick={()=>payments(key)} className="inline-flex min-h-10 items-center gap-1 text-sm text-sky-200">Sve uplate <ArrowUpRight size={15}/></button>
      </div>
      <p className="text-xs text-neutral-400">Fakture: {invoices.length} · Na putu: {containers.filter(c=>c.status==="in_transit").length}
        {currencies.map(c=>{
          const fees=records.filter(p=>p.currency===c && p.kind==="fee").reduce((s,p)=>s+p.amountMinor,0);
          return fees ? <span key={c}> · Provizije: {money(fees,c)}</span> : null;
        })}
      </p>
      {!currenciesUsed.length && <p className="py-6 text-sm text-neutral-400">Nema evidentiranih uplata ni faktura.</p>}
      {currenciesUsed.map(currency=>{
        const l=supplierLedger(data,key,currency);
        const withInvoice=invoices.some(i=>i.currency===currency);
        const metrics=[
          ["Fakturisano",withInvoice?money(l.invoiced,currency):"Bez fakture",""],
          ["Ukupno uplaćeno",money(l.paid,currency),"text-emerald-200"],
          ["Otvoreno po fakturama",withInvoice?money(l.remaining,currency):"—","text-sky-200"],
          ["Uplate bez fakture",money(l.advances,currency),l.advances?"text-amber-200":""],
          ["Preplaćeno po fakturama",money(l.overpaid,currency),l.overpaid?"text-amber-200":""]
        ];
        return <dl key={currency} className="mt-4 grid grid-cols-1 gap-4 border-y border-white/10 bg-white/[0.025] px-3 py-4 sm:grid-cols-2 xl:grid-cols-5">{metrics.map(([k,v,tone])=><div key={k} className="flex flex-wrap items-baseline justify-between gap-1 sm:block"><dt className="text-xs text-neutral-400">{k}</dt><dd className={"mt-1 text-base font-semibold tabular-nums "+tone}>{v}</dd></div>)}</dl>
      })}
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1">
        {[...advances.entries()].map(([k,a])=><button key={k} className="flex min-h-10 flex-wrap items-center gap-x-2 text-xs text-neutral-300 hover:text-sky-200" onClick={()=>payments(key,a.ref)}><span>{a.ref || "Bez broja fakture"} ({a.count})</span><strong>{money(a.amount,a.currency)}</strong><ArrowUpRight size={14}/></button>)}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-5">{containers.map(c=><button key={c.id} className="flex min-h-10 items-center gap-2 text-sm text-sky-200 hover:underline" onClick={()=>open(c.id)}><Package size={14}/>{c.name}</button>)}</div>
      {invoices.map(i=>{
        if (!containers.some(c=>c.id===i.containerId)) return null;
        const conflicts=allocationConflicts(i,data);
        const different=i.printedTotal && i.printedTotal!==i.totalMinor && !invoiceAdjustment(i);
        if(!different && !conflicts.length) return null;
        return <button key={i.containerId} className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-left text-xs text-amber-200" onClick={()=>open(i.containerId)}>
          <strong>Faktura {i.number}</strong>
          {different ? <span>PDF: {money(i.printedTotal!,i.currency)} · Sačuvano: {money(i.totalMinor,i.currency)}</span> : null}
          {conflicts.map((a,k)=><span key={k}>Raspoređeno s pozivom na {a.number}: {money(a.amount,i.currency)}</span>)}
          <ArrowUpRight size={14}/>
        </button>;
      })}
    </div>
  })}</section>
}

export function InvoiceLines({invoice,data}:{invoice:ImportInvoice;data:ImportsOverview}){
  const {total,rate,extra,shares,goods}=landedCosts(invoice,data);
  const items=invoice.items??[];
  return <div className="border-t border-white/10 py-4">
    {allocationConflicts(invoice,data).map((a,k)=><p key={k} className="mb-2 text-sm text-amber-200">Ručni raspored: {money(a.amount,invoice.currency)} · Izvod: {a.number} · Faktura: {invoice.number}</p>)}
    {invoice.printedTotal && invoice.printedTotal!==invoice.totalMinor && !invoiceAdjustment(invoice) ? <p className="mb-3 text-sm text-amber-200">Iznos na PDF-u: {money(invoice.printedTotal,invoice.currency)} · Sačuvano: {money(invoice.totalMinor,invoice.currency)}</p> : null}
    <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-neutral-400">
      <span>Roba: {items.length?money(goods,invoice.currency):"Nema stavki"}</span>
      <span>Dodatni troškovi: {money(extra,"BAM")}</span>
      <span>{invoice.costs?.rate?"Kurs":"Po izvodu"}: {rate?rate.toFixed(5):"Nema potpunog kursa"}</span>
      <span className="text-emerald-200">Ukupno s troškovima: {total?money(total,"BAM"):"—"}</span>
    </div>
    {invoice.goodsMinor && items.length>0 && Math.abs(goods-invoice.goodsMinor)>items.length ? <p className="mt-2 text-xs text-amber-200">Zbir stavki ne odgovara PDF-u ({money(invoice.goodsMinor,invoice.currency)}). Obračun po komadu nije dostupan.</p>:null}
    {!!items.length && <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[580px] text-right text-xs tabular-nums">
      <thead className="text-neutral-400"><tr><th className="py-2 text-left">Artikal</th><th>Komada</th><th>Po komadu</th><th>Iznos</th><th>S troškovima / kom.</th></tr></thead>
      <tbody>{items.map((item,k)=><tr key={k} className="border-t border-white/10"><td className="max-w-72 break-words py-2 text-left">{item.name}</td><td>{item.quantity}</td><td>{money(item.unitMinor,invoice.currency)}</td><td>{money(item.valueMinor,invoice.currency)}</td><td>{shares[k]==null?"—":money(Math.round(shares[k]!/item.quantity),"BAM")}</td></tr>)}</tbody>
    </table></div>}
  </div>
}

type PreparationActions = { upload: (entry:PendingImport)=>void; transactions:(entry:PendingImport)=>void };
export function Preparations({groups, upload, transactions, history=false}:PreparationActions & {groups:PendingImport[];history?:boolean}) {
  const active=groups.filter(g=>!g.stock.length);
  const prior=groups.filter(g=>g.stock.length);
  const row=(g:PendingImport)=><div key={g.key} className="grid items-center gap-x-4 gap-y-2 border-t border-white/10 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto_auto]">
    <div className="min-w-0 break-words">
      <strong className="font-medium">{importSuppliers[g.supplier]}</strong>
      <span className="ml-2 text-sky-200">{g.reference || "Bez reference"}</span>
      <div className="mt-1 text-xs text-neutral-400">Zadnja uplata: {g.date.split("-").reverse().join(".")} · Uplata: {g.count}</div>
      {!!g.stock.length && <div className="mt-1 text-xs text-amber-200">Nalto: {g.stock.map(r=>r.invoice).join(", ")} · {g.stock.some(r=>!r.confirmed)?"Nepotvrđen ulaz":"Evidentiran ulaz"}</div>}
    </div>
    <strong className="text-emerald-200 tabular-nums">{money(g.amount,g.currency)}</strong>
    <div className="flex flex-wrap items-center gap-4">
      <button onClick={()=>transactions(g)} className="inline-flex min-h-10 items-center gap-1 text-xs text-neutral-300 hover:text-white">Uplate <ArrowUpRight size={14}/></button>
      <button onClick={()=>upload(g)} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-white/15 px-3 text-xs text-sky-200 hover:bg-white/5"><Upload size={14}/>Dodaj fakturu</button>
    </div>
  </div>;
  return <>
    {!!active.length && <section className="mb-5 mt-3" aria-label="U pripremi">
      <h3 className="mb-3 text-sm font-semibold">U pripremi <span className="ml-2 text-xs font-normal text-neutral-400">Bez fakture: {active.length}</span></h3>
      {active.map(row)}
    </section>}
    {history && !!prior.length && <details className="mb-5 border-y border-white/10 text-sm">
      <summary className="cursor-pointer py-3 text-neutral-300">Mogući raniji ulazi u Naltu ({prior.length})</summary>
      {prior.map(row)}
    </details>}
  </>;
}

export function Incoming({data,open,upload,transactions}:Props & PreparationActions){
  const [filter,setFilter]=useState(""),[supplier,setSupplier]=useState(""),[status,setStatus]=useState("");
  const groups=new Map<string,{name:string;qty:number;arrivalIndex:number;containers:Map<string,number>}>();
  const missing=[];
  for(const [arrivalIndex,c] of data.containers.entries()){
    const i=data.invoices.find(i=>i.containerId===c.id);
    if(c.status==="received" || (status && c.status!==status) || (supplier && supplier!==(i?.supplier || c.supplier))) continue;
    if(!i?.items?.length) missing.push(c);
    for(const [index,line] of (i?.items??[]).entries()){
      if(!line.name.toLowerCase().includes(filter.toLowerCase())) continue;
      const key=/^Stavka \d+$/.test(line.name) ? c.id+":"+index : line.name.toLowerCase().trim().replace(/\s+/g," ");
      const g=groups.get(key)??{name:line.name,qty:0,arrivalIndex,containers:new Map<string,number>()};
      g.qty+=line.quantity;
      g.containers.set(c.id,(g.containers.get(c.id)||0)+line.quantity);
      groups.set(key,g);
    }
  }
  const rows=[...groups.values()].sort((a,b)=>a.arrivalIndex-b.arrivalIndex || b.qty-a.qty);
  const preparing=pendingImports(data).filter(g=>(!supplier||g.supplier===supplier) &&
    (g.reference+" "+importSuppliers[g.supplier]).toLowerCase().includes(filter.toLowerCase()));
  return <section className="py-5">
    <div className="grid gap-2 sm:grid-cols-3">
      <label className="relative"><Search size={16} className="absolute left-3 top-3.5 text-neutral-500"/><input value={filter} onChange={e=>setFilter(e.target.value)} className={field+" w-full pl-10"} placeholder="Traži artikal..." aria-label="Traži artikal"/></label>
      <select className={field} value={supplier} aria-label="Dobavljač robe" onChange={e=>setSupplier(e.target.value)}><option value="">Svi dobavljači</option>{suppliers.map(s=><option key={s} value={s}>{importSuppliers[s]}</option>)}</select>
      <select className={field} value={status} aria-label="Status robe" onChange={e=>setStatus(e.target.value)}><option value="">Sva roba u dolasku</option>{Object.entries(statuses).filter(([s])=>s!=="received").map(([s,n])=><option key={s} value={s}>{n}</option>)}</select>
    </div>
    <h2 className="mt-6 text-sm font-semibold">Artikli: {rows.length} · Komada: {rows.reduce((s,r)=>s+r.qty,0)}</h2>
    <div className="mt-4 divide-y divide-white/10">{rows.map((r,k)=><div key={k} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 py-3 text-sm sm:grid-cols-[2fr_1fr_2fr]">
      <div className="break-words">{r.name}</div><strong className="text-emerald-300">{r.qty} kom.</strong>
      <div className="col-span-2 flex flex-wrap gap-3 sm:col-span-1">{[...r.containers].map(([id,num])=>{const c=data.containers.find(c=>c.id===id)!;return <button key={id} className="text-left text-xs text-sky-200" onClick={()=>open(id)}>{c.name} · {num} kom. · {statuses[c.status]}</button>})}</div>
    </div>)}</div>
    {!rows.length && <p className="py-6 text-neutral-400">Nema artikala za ovaj prikaz.</p>}
    {missing.map(c=><button className="mr-3 mt-2 text-xs text-amber-200 underline" onClick={()=>open(c.id)} key={c.id}>Bez stavki: {c.name}</button>)}
    {(!status || status==="planned") && <Preparations groups={preparing} upload={upload} transactions={transactions}/>}
  </section>
}
