import Link from "next/link";
import { ArrowLeft, Download, FlaskConical, Link2, Printer, RefreshCw } from "lucide-react";
import { requireAuth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { courierOrderKey } from "@/lib/courier-status";
import { OrderExportButton } from "@/components/order-export-button";
import { getOperationalExportWindow } from "@/lib/order-workday";
import { pilotOrders,pilotRecord } from "@/lib/expressone-pilot";
import { pilotDir } from "@/lib/expressone-pilot-storage";
import { hasLiveKey,liveClient } from "@/lib/expressone-live";
import { confirmation,dispatchHistory,recentLabels } from "@/lib/expressone-dispatch";
import { prepareExpressCycle } from "@/lib/expressone-preparation";
import { checkShipment,connectAccount,printLabels,testPilot } from "./actions";
import { SendOrders } from "./send-orders";

export const dynamic="force-dynamic";
const stateLabel={creating:"Kreiranje nije potvrđeno",created:"Kreirana",committing:"Etiketa nije potvrđena",ready:"Etiketa spremna",label:"Etiketa spremna",held:"Zadržana",rejected:"Odbijena"};
const money=new Intl.NumberFormat("bs-BA",{minimumFractionDigits:2,maximumFractionDigits:2});
const errors:Record<string,string>={
  account:"Produkcijski račun ili pošiljalac nije potvrđen. Provjeri ključ i podatke pošiljaoca.",
  changed:"Narudžbe ili pošiljalac su se promijenili. Provjeri osvježenu listu prije nastavka.",
  rejected:"Express One je odbio podatke. Provjeri označenu narudžbu prije nastavka.",
  dispatch:"Slanje je prekinuto. Provjeri statuse ispod prije nastavka.",
  labels:"Potvrda etiketa nije uspjela. Provjeri status kod kurira prije ponovnog ispisa.",
  uncertain:"Kurir još nije potvrdio jedinstvenu pošiljku. Ne šalji je ponovo.",
  pilot:"Test nije završen. Provjeri status prije ponovnog pokušaja.",
};
const button="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-sky-300/30 px-3 py-2 text-sm text-sky-200 hover:bg-sky-300/10";

export default async function ExpressOnePage({searchParams}:{searchParams:Promise<{error?:string}>}) {
  if(!await requireAuth()) redirect("/login");
  const configured=hasLiveKey();
  const [client,batch,{error}]=await Promise.all([
    configured?liveClient().catch(()=>null):null, prepareExpressCycle().catch(()=>null),searchParams,
  ]);
  const period=batch?.period??getOperationalExportWindow();
  const ready=batch?.ready??[];
  const total=money.format(ready.reduce((sum,r)=>sum+r.body.CODValue,0));
  const history=dispatchHistory(period.marker);
  const archived=recentLabels(period.marker);
  const submitted=history.filter(r=>r.phase!=="rejected");
  const byKey=new Map(batch?.rows.map(r=>[courierOrderKey(r),r.primalac]));
  const tests=pilotOrders.map(o=>({o,s:pilotRecord(pilotDir,o)}));
  return <main className="min-h-screen lg:pl-60"><div className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-8">
    <Link href="/orders" className="inline-flex items-center gap-2 text-sm text-sky-200"><ArrowLeft size={16}/> Nove narudžbe</Link>
    <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
      <div><h1 className="text-xl font-semibold">Priprema za Express One</h1>
        <p className="mt-1 text-sm text-neutral-400">{period.startLabel} 08:00 do {period.endLabel} 08:00</p></div>
      <OrderExportButton key={period.marker} label="Preuzmi Excel za narudžbe koje nisu poslane putem API-ja" />
    </header>
    {error && errors[error] && <p role="alert" className="text-sm text-amber-200">{errors[error]}</p>}
    {client?<div className="text-sm"><p className="font-semibold text-emerald-300">Produkcijski račun · {client.sender.name}</p>
      <p className="mt-1 text-neutral-400">{client.sender.street}, {client.sender.zip} {client.sender.city}</p></div>:
      <section className="border-l-2 border-amber-300 pl-4">
        <p className="text-sm text-amber-200">{configured?"Veza s produkcijskim računom nije potvrđena.":"Produkcijski API nije povezan."}</p>
        {!configured && <details className="mt-2 text-sm"><summary className="cursor-pointer text-sky-200">Poveži Express One</summary>
          <form action={connectAccount} className="mt-3 flex flex-wrap items-center gap-2">
            <input name="key" type="password" required autoComplete="off" aria-label="Produkcijski API ključ" placeholder="Produkcijski API ključ"
              className="h-10 w-full rounded-lg border border-white/15 bg-black px-3 sm:w-72"/>
            <button className={button}><Link2 size={16}/> Poveži račun</button>
          </form>
        </details>}
      </section>}
    <section>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><h2 className="font-semibold">Narudžbe za slanje</h2>
        {batch?<p className="mt-1 text-sm text-neutral-300">Spremno: {ready.length} od {batch.preview.length} · Paketa: {ready.reduce((sum,r)=>sum+r.body.NumberOfCollies,0)} · {total} KM</p>:
          <p role="alert">Lista se nije učitala. Osvježi stranicu.</p>}</div>
        {client && ready.length>0 && <SendOrders token={confirmation(period.marker,client,ready)} count={ready.length} amount={total}/>}
      </div>
      {submitted.length>0 && <p className="mt-2 text-sm text-neutral-400">Pošiljke rezervisane preko API-ja nisu u Excelu.</p>}
      {batch?.preview.some(r=>r.problems.includes("Provjera kupca")) && <Link className="mt-2 inline-block text-sm text-sky-200" href="/orders?view=export#risk-alerts">Provjera kupaca</Link>}
      <div className="mt-4 divide-y divide-white/10 border-y border-white/10">
        {batch?.preview.map(r=><div key={r.order.sheetRowNumber} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
          <div className="min-w-0 break-words"><strong>{r.order.primalac}</strong>
            {r.body.ReturnDelivered && <span className="ml-2 text-xs font-medium text-sky-200">Zamjena</span>}
            <p className="text-neutral-400">{r.body.Cosignee.Zipcode} {r.body.Cosignee.City} · {r.order.artikal}</p></div>
          <div className="sm:text-right">
            {r.problems?<p className="text-amber-200">{r.problems}</p>:<p>{r.body.NumberOfCollies} pak. · {money.format(r.body.CODValue)} KM</p>}
            {history.some(h=>h.order_key===r.id && h.phase==="rejected") && <p className="text-amber-200">Odbijeno kod kurira</p>}
          </div>
        </div>)}
      </div>
    </section>
    {submitted.length>0 && <section><h2 className="font-semibold">Express One · Pošiljke: {submitted.length} · Paketi: {submitted.reduce((sum,r)=>sum+r.expected,0)}</h2>
      {submitted.map(r=><div key={r.ref} className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 py-3 text-sm">
        <div>{byKey.get(r.row_key)||r.ref}<p className="text-xs text-neutral-400">{r.ref}{r.shipment?" · #"+r.shipment:""}</p></div>
        <span className={r.phase==="creating"||r.phase==="committing"?"text-amber-200":"text-emerald-300"}>{stateLabel[r.phase]}</span>
        {client && r.phase==="creating" && <form action={checkShipment}><input type="hidden" name="ref" value={r.ref}/>
          <button className={button}><RefreshCw size={15}/>Provjeri kod kurira</button></form>}
      </div>)}
      <div className="mt-4 flex flex-wrap gap-3">
        {[...new Set(submitted.map(r=>r.label_id||r.cycle))].map(id=>{
          const group=submitted.filter(r=>(r.label_id||r.cycle)===id && r.phase!=="creating").slice(0,250);
          const phase=group[0]?.phase;
          if(!phase) return null;
          if(phase==="ready") return <a className={button} key={id} href={"/orders/express-one/labels/"+id}><Download size={15}/>PDF etikete ({group.reduce((sum,r)=>sum+r.expected,0)})</a>;
          return client && <form key={id} action={printLabels}>
            {group.map(row=><input key={row.ref} type="hidden" name="ref" value={row.ref}/>)}
            <button name="mode" value={phase==="committing"?"reprint":"commit"} className={button}><Printer size={15}/>
              {phase==="committing"?"Ponovo preuzmi etikete":"Potvrdi za otpremu i izradi etikete"} ({group.length})</button>
          </form>;
        })}
      </div>
    </section>}
    {archived.length>0 && <details className="border-t border-white/10 pt-4">
      <summary className="cursor-pointer text-sm text-neutral-300">Ranije etikete · 30 dana</summary>
      <div className="mt-3 flex flex-wrap gap-2">{archived.map(r=>
        <a key={r.id} className={button} href={"/orders/express-one/labels/"+r.id}>
          <Download size={15}/>{r.cycle.slice(7,17).split("-").reverse().join(".")} · {r.total}
        </a>)}</div>
    </details>}
    <details className="border-t border-white/10 pt-4"><summary className="cursor-pointer text-sm text-neutral-400">Testni režim · Tri probne narudžbe</summary>
      {tests.map(({o,s})=><div key={o.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 py-3 text-sm"><div>
        <strong>{o.name}</strong><p className="text-neutral-400">{o.city} · {o.count} pak. · {money.format(o.cod)} KM</p>
      </div><div className="text-right"><p>{s?stateLabel[s.phase]:"Nije testirano"}{s?.shipment?` · #${s.shipment}`:""}</p>
        {s?.note&&<p className="text-xs text-amber-200">{s.note}</p>}
        {s?.phase==="label"&&<a className="inline-flex items-center gap-1 py-1 text-sky-200" href={`/orders/express-one/labels/${o.id}`}><Download size={14}/> Testna PDF etiketa</a>}</div></div>)}
      {tests.some(({s})=>!s||s.phase==="created")&&<form action={testPilot}><button className="mt-3 inline-flex items-center gap-2 rounded-lg border border-sky-300/30 px-3 py-2 text-sm text-sky-200"><FlaskConical size={16}/> Pokreni probu</button></form>}
    </details>
  </div></main>;
}
