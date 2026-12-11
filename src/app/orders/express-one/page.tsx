import Link from "next/link";
import { ArrowLeft, Download, FlaskConical } from "lucide-react";
import { getOrdersSheetRows,getReturnedSheetRows,isActiveOrderRow } from "@/lib/google-sheets";
import { getOperationalExportWindow,isOrderInOperationalExportWindow } from "@/lib/order-workday";
import { assessOrderRisks } from "@/lib/order-risk";
import { orderHistoryReader } from "@/lib/order-risk-history";
import { getExpressOneReturnRiskContacts } from "@/lib/expressone-returns";
import { isUsableOrderPhone } from "@/lib/order-phone";
import { pendingPostal } from "@/lib/postal-automation";
import { sheetPostalReview } from "@/lib/sheet-postal-review";
import { carrierDirectory,deliveryPlace,pilotOrders,pilotRecord } from "@/lib/expressone-pilot";
import { pilotDir,pilotKey } from "@/lib/expressone-pilot-storage";
import { lookupPlaceByPostalCode } from "@/lib/bih-postal";
import { testPilot } from "./actions";

export const dynamic="force-dynamic";
const stateLabel={creating:"Kreiranje nije potvrđeno",created:"Kreirana",committing:"Etiketa nije potvrđena",label:"Etiketa spremna",held:"Zadržana",rejected:"Odbijena"};
const money=new Intl.NumberFormat("bs-BA",{minimumFractionDigits:2,maximumFractionDigits:2});
export default async function ExpressOnePage({searchParams}:{searchParams:Promise<{error?:string}>}) {
  const period=getOperationalExportWindow();
  const preview=await Promise.all([getOrdersSheetRows({fresh:true}),getReturnedSheetRows({fresh:true}),
    Promise.resolve().then(()=>carrierDirectory(pilotKey())).catch(()=>null)]).then(([rows,returns,places])=>{
    const orders=rows.filter(isActiveOrderRow).filter(r=>isOrderInOperationalExportWindow(r,period));
    const risks=assessOrderRisks(orders,rows,returns,new Date(),getExpressOneReturnRiskContacts(),orderHistoryReader(rows));
    return orders.map(r=>{
      const count=Number(r.brojPaketa.replace(",",".")),cod=Number(r.otkupnina.replace(",","."));
      const postal=sheetPostalReview(r);
      const place=places && [postal.source?.city,lookupPlaceByPostalCode(r.grad)].filter(Boolean)
        .map(city=>deliveryPlace(places,city!,r.grad)).find(Boolean);
      const problems=[!r.primalac.trim()&&"Nedostaje primalac",!r.adresa.trim()&&"Nedostaje adresa",
        !isUsableOrderPhone(r.brojTelefona)&&"Telefon", (postal.reason||pendingPostal(r))?"Provjera ZIP-a":
          !places?"Imenik kurira nedostupan":!place?"ZIP nije potvrđen kod kurira":"",
        risks[r.sheetRowNumber]?.unresolved&&"Provjera kupca",(!Number.isSafeInteger(count)||count<1)&&"Broj paketa",
        (!r.otkupnina.trim()||!Number.isFinite(cod)||cod<0)&&"Otkupnina"];
      return {row:r.sheetRowNumber,name:r.primalac,place:place?`${place.zip} · ${place.name}`:"",count,cod,problem:problems.filter(Boolean).join(" · ")};
    });
  }).catch(()=>null);
  const ready=(preview||[]).filter(r=>!r.problem);
  const tests=pilotOrders.map(o=>({o,s:pilotRecord(pilotDir,o)}));
  return <main className="min-h-screen lg:pl-60"><div className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-8">
    <Link href="/orders" className="inline-flex items-center gap-2 text-sm text-sky-200"><ArrowLeft size={16}/> Nove narudžbe</Link>
    <header className="border-b border-white/10 pb-4"><h1 className="text-xl font-semibold">Priprema za Express One</h1>
      <p className="mt-1 text-sm text-neutral-400">{period.startLabel} 08:00 do {period.endLabel} 08:00</p></header>
    <section><h2 className="font-semibold">Narudžbe za slanje</h2>
      <p className="my-2 text-sm text-amber-200">Testni režim. Stvarne narudžbe nisu poslane kuriru.</p>
      {preview===null?<p role="alert">Lista se nije učitala. Osvježi stranicu.</p>:<>
        <p className="mb-2 text-sm">{ready.length} spremnih za pripremu · {ready.reduce((s,r)=>s+r.count,0)} paketa · {money.format(ready.reduce((s,r)=>s+r.cod,0))} KM</p>
        <details className="border-y border-white/10 py-2"><summary className="cursor-pointer text-sm">Sve narudžbe ({preview.length})</summary>
        {preview.map(r=><div key={r.row} className="flex flex-wrap justify-between gap-2 border-t border-white/10 py-2 text-sm"><span>{r.name}<small className="block text-neutral-400">{r.place}</small></span>
          <span className={r.problem?"text-amber-200":"text-neutral-400"}>{r.problem||`${r.count} pak. · ${money.format(r.cod)} KM`}</span></div>)}</details>
      </>}
    </section>
    <section><h2 className="font-semibold">Tri probne narudžbe</h2>
      {tests.map(({o,s})=><div key={o.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 py-3 text-sm"><div>
        <strong>{o.name}</strong><p className="text-neutral-400">{o.city} · {o.count} pak. · {money.format(o.cod)} KM</p>
      </div><div className="text-right"><p>{s?stateLabel[s.phase]:"Nije testirano"}{s?.shipment?` · #${s.shipment}`:""}</p>
        {s?.note&&<p className="text-xs text-amber-200">{s.note}</p>}
        {s?.phase==="label"&&<a className="inline-flex items-center gap-1 py-1 text-sky-200" href={`/orders/express-one/labels/${o.id}`}><Download size={14}/> Testna PDF etiketa</a>}</div></div>)}
      {(await searchParams).error&&<p role="alert" className="py-2 text-sm text-amber-200">Test nije završen. Provjeri status prije ponovnog pokušaja.</p>}
      {tests.some(({s})=>!s||s.phase==="created")&&<form action={testPilot}><button className="mt-3 inline-flex items-center gap-2 rounded-lg border border-sky-300/30 px-3 py-2 text-sm text-sky-200"><FlaskConical size={16}/> Pokreni probu</button></form>}
    </section>
  </div></main>;
}
