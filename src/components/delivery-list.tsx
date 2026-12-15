"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, RefreshCw, Search, X } from "lucide-react";
import { deliveryLabels, outcomeRates, scanLabel, type Stage } from "@/lib/delivery-events";

export type DeliveryRow = {
  id:string; ref:string; first:string; last:string; stage:Stage; name?:string; product?:string;
  expected?:number; conflict:boolean;
  parcels:{ number:string;stage:Stage;events:{at:string;code:number}[] }[];
};
const date = (s:string)=>s.slice(0,10).split("-").reverse().join(".") + (s.length>10 ? " "+s.slice(11,16) : "");
const tone = (s:Stage)=>({
  delivered:"text-emerald-300", returned:"text-rose-300", refused:"text-rose-200", failed:"text-amber-300",
  review:"text-amber-300",partial:"text-amber-200",out:"text-sky-300",registered:"text-neutral-400",
  transit:"text-sky-100",cancelled:"text-neutral-400",
})[s];
const field="min-h-10 min-w-0 rounded-lg border border-white/15 bg-neutral-900 px-3 text-sm text-neutral-100 [color-scheme:dark]";
const button="inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-white/15 hover:bg-white/10 disabled:opacity-30";
const perPage=30;

export function DeliveryList({rows,ledger}:{rows:DeliveryRow[];ledger:boolean}) {
  const router=useRouter();
  const [busy,start]=useTransition();
  const [from,setFrom]=useState(""),[to,setTo]=useState(""),[stage,setStage]=useState(""),[query,setQuery]=useState("");
  const [page,setPage]=useState(0);
  useEffect(()=>{
    if (ledger) return;
    const timer=setInterval(()=>{ if (document.visibilityState==="visible") start(()=>router.refresh()); },60000);
    return ()=>clearInterval(timer);
  },[router,ledger]);
  const period=rows.filter(r=>(!from||r.first.slice(0,10)>=from)&&(!to||r.first.slice(0,10)<=to));
  const stats=outcomeRates(period);
  const search=query.trim().toLocaleLowerCase("bs");
  const filtered=period.filter(r=>(!stage||r.stage===stage) && (!search ||
    [r.id,r.ref,r.name,r.product,...r.parcels.map(p=>p.number)].some(v=>v?.toLocaleLowerCase("bs").includes(search))));
  const pages=Math.max(1,Math.ceil(filtered.length/perPage)), current=Math.min(page,pages-1);
  const choices=(Object.keys(deliveryLabels) as Stage[]).filter(s=>!ledger||["returned","delivered"].includes(s));
  const rate=stats.rate===null?"—":stats.rate.toLocaleString("bs-BA",{maximumFractionDigits:1})+"%";
  return <>
    <div className="flex flex-wrap items-end gap-3 py-5">
      <label className="grid gap-1 text-xs text-neutral-400">{ledger?"Datum narudžbe od":"Prvi sken od"}
        <input type="date" className={field} value={from} max={to} onChange={e=>{setFrom(e.target.value);setPage(0)}}/>
      </label>
      <label className="grid gap-1 text-xs text-neutral-400">Do
        <input type="date" className={field} value={to} min={from} onChange={e=>{setTo(e.target.value);setPage(0)}}/>
      </label>
      {(from||to) && <button className={button} title="Ukloni datume" aria-label="Ukloni datume" onClick={()=>{setFrom("");setTo("");setPage(0)}}><X size={17}/></button>}
      <button className={button+" ml-auto"} title="Osvježi" aria-label="Osvježi" disabled={busy} onClick={()=>start(()=>router.refresh())}>
        <RefreshCw className={busy?"animate-spin":""} size={16}/>
      </button>
    </div>
    <div className="grid grid-cols-2 gap-x-4 gap-y-5 border-y border-white/10 py-5 md:grid-cols-4">
      {[[ledger?"Završene narudžbe":"Pošiljke",period.length,"text-white"],["Isporučeno",stats.delivered,"text-emerald-300"],
        ["Povrati",stats.returned,"text-rose-300"],["Stopa povrata",rate,"text-white"]].map(([label,v,color])=>
        <div key={label}><p className="text-xs text-neutral-400">{label}</p><p className={"mt-1 text-2xl font-semibold tabular-nums "+color}>{v}</p></div>)}
    </div>
    <p className="mt-3 text-xs text-neutral-400">{stats.finished ? `${stats.returned} povrata od ${stats.finished} završenih ${ledger?"narudžbi":"pošiljki"}`:"Još nema završenih "+(ledger?"narudžbi":"pošiljki")}{!ledger && ` · ${period.reduce((n,r)=>n+r.parcels.length,0)} paketa · Bez Ref 2: ${period.filter(r=>!r.ref).length}`}</p>
    <div className="my-5 flex flex-wrap gap-3">
      <label className="relative min-w-0 flex-1 basis-60"><Search size={16} className="absolute top-3 left-3 text-neutral-400"/>
        <input type="search" aria-label="Pretraga" placeholder={ledger?"Kupac ili artikal":"Pošiljka, paket, Ref 2 ili kupac"} value={query} className={field+" w-full pl-10"} onChange={e=>{setQuery(e.target.value);setPage(0)}}/>
      </label>
      <select className={field} aria-label="Status" value={stage} onChange={e=>{setStage(e.target.value);setPage(0)}}>
        <option value="">Svi statusi ({period.length})</option>
        {choices.map(s=><option key={s} value={s}>{deliveryLabels[s]} ({period.filter(r=>r.stage===s).length})</option>)}
      </select>
    </div>
    <div className="divide-y divide-white/10 border-y border-white/10">
      {!filtered.length && <p className="py-8 text-center text-neutral-400">Nema rezultata za odabrane filtere.</p>}
      {filtered.slice(current*perPage,(current+1)*perPage).map(row=>{
        const title=row.name|| (row.conflict?"Provjeriti vezu":row.ref||"Bez reference");
        const summary=<div className="grid min-w-0 grid-cols-2 items-center gap-2 py-4 text-sm md:grid-cols-[1.2fr_1.7fr_1fr_1fr] md:gap-4">
          <span className="break-all font-medium tabular-nums">{ledger?"Red "+row.id:row.id}
            {!ledger&&<small className="block text-neutral-400">Paketi: {row.parcels.length}{row.expected?" / "+row.expected:""}</small>}
          </span>
          <div className="order-3 min-w-0 break-words md:order-2">{title}{row.product&&<p className="text-xs text-neutral-400">{row.product}</p>}</div>
          <strong className={"order-2 text-right text-xs md:order-3 md:text-left "+tone(row.stage)}>{deliveryLabels[row.stage]}</strong>
          <time className="order-4 text-right text-xs text-neutral-400">{date(row.last)}</time>
        </div>;
        return ledger?<div key={row.id}>{summary}</div>:<details key={row.id}>
          <summary className="flex cursor-pointer list-none items-center gap-1 hover:bg-white/5 [&::-webkit-details-marker]:hidden [&:has(+div)]:relative in-open:[&>svg]:rotate-90">
            <ChevronRight className="shrink-0 text-neutral-500" size={15}/><div className="min-w-0 flex-1">{summary}</div>
          </summary>
          <div className="space-y-4 border-l-2 border-sky-300/30 px-4 pb-4">
            {row.ref&&<p className="text-xs text-neutral-400">Ref 2: {row.ref}</p>}
            {row.parcels.map(p=><div key={p.number} className="text-xs">
              <p className="mb-2 font-semibold">Paket {p.number} · <span className={tone(p.stage)}>{deliveryLabels[p.stage]}</span></p>
              {p.events.slice().reverse().map(e=><p key={e.at+":"+e.code} className="flex flex-wrap gap-x-4 py-1">
                <time className="text-neutral-400">{date(e.at)}</time><span>{scanLabel(e.code)} ({e.code})</span>
              </p>)}
            </div>)}
          </div>
        </details>;
      })}
    </div>
    <div className="mt-4 flex items-center justify-end gap-3 text-xs text-neutral-400">
      <span className="mr-auto">Rezultati: {filtered.length}</span>
      <button className={button} disabled={!current} onClick={()=>setPage(current-1)} aria-label="Prethodna stranica" title="Prethodna stranica"><ChevronLeft size={16}/></button>
      {current+1} / {pages}
      <button className={button} disabled={current+1>=pages} onClick={()=>setPage(current+1)} aria-label="Sljedeća stranica" title="Sljedeća stranica"><ChevronRight size={16}/></button>
    </div>
  </>;
}
