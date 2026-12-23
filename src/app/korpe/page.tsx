import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { isAuthenticated } from "@/lib/auth";
import { readCartMetrics } from "@/lib/cart-metrics";

export const dynamic = "force-dynamic";

const periods = [[1,"Danas"],[7,"7 dana"],[30,"30 dana"]] as const;
const number = new Intl.NumberFormat("bs-BA", {minimumFractionDigits:2,maximumFractionDigits:2});
const amount = (cents: number, missing: number, total: number) =>
  total > 0 && missing === total ? "Nepoznato" : number.format(cents / 100) + " KM";

function ProductRanking({stats,abandoned=false}:{stats:ReturnType<typeof readCartMetrics>;abandoned?:boolean}) {
  const {rows, quantity, missingOrders} = abandoned ? stats.abandonedProducts : stats.products;
  const id = abandoned ? "abandoned-products" : "purchased-products";
  const total = abandoned ? stats.abandoned : stats.returnedOrders;
  const people = abandoned ? "Posjetioci" : "Kupci";
  const secondary = abandoned ? "Komada" : "Narudžbe";
  return <section className="mt-6 border-t border-white/10 pt-5" aria-labelledby={id}>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id={id} className="text-base font-semibold">{abandoned ? "Artikli u napuštenim korpama" : "Artikli kupljeni nakon povratka"}</h2>
      {rows.length > 0 && <p className="text-sm tabular-nums text-neutral-300">
        Artikli: {rows.length} · Komada: {quantity}
      </p>}
    </div>
    {!total && <p className="mt-3 text-sm text-neutral-400">{abandoned ? "U ovom periodu nema napuštenih korpi." : "U ovom periodu nema narudžbi nakon povratka."}</p>}
    {abandoned && missingOrders > 0 && <p className="mt-2 text-sm text-neutral-400">
      {rows.length ? `Poznat sadržaj: ${total-missingOrders} od ${total} korpi.` : "Za ove korpe nije zabilježen sadržaj."}
    </p>}
    {rows.length > 0 && <>
      <div aria-hidden="true" className="mt-5 hidden grid-cols-[1fr_6rem_6rem_6rem_9rem] gap-3 text-right text-xs text-neutral-400 md:grid">
        <span className="text-left">Artikal</span><span>{abandoned ? "Korpe" : "Komada"}</span><span>{people}</span><span>{secondary}</span><span>Vrijednost</span>
      </div>
      <ol className="mt-2 divide-y divide-white/10">
        {rows.map(row => <li key={row.title} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 py-3 text-sm tabular-nums md:grid-cols-[1fr_6rem_6rem_6rem_9rem] md:text-right">
          <div className="min-w-0 text-left font-medium [overflow-wrap:anywhere]">{row.title}</div>
          {abandoned ? <span className="text-right font-semibold text-orange-300"><span className="md:sr-only">Korpe: </span>{row.orders}</span>
            : <span className="text-right font-semibold text-emerald-300">{row.quantity}<span className="md:sr-only"> kom.</span></span>}
          <span className="text-xs text-neutral-300 md:text-sm"><span className="md:sr-only">{people}: </span>{row.buyers}</span>
          <span className="col-start-1 text-xs text-neutral-300 md:col-auto md:text-sm"><span className="md:sr-only">{secondary}: </span>{abandoned ? row.quantity : row.orders}</span>
          <span className="col-start-2 row-start-2 row-end-4 text-right md:col-auto md:row-auto">
            <span className="sr-only">Vrijednost: </span>{row.cents === null ? "Nepoznato" : amount(row.cents,0,1)}
          </span>
        </li>)}
      </ol>
    </>}
    {!abandoned && missingOrders > 0 && <p className="mt-3 text-sm text-amber-200">Narudžbe bez podataka o artiklima: {missingOrders} od {total}.</p>}
  </section>;
}

export default async function Baskets({searchParams}:{searchParams:Promise<{days?:string}>}) {
  if (!await isAuthenticated()) redirect("/login");
  const requested = Number((await searchParams).days);
  const days = periods.find(([value]) => value === requested)?.[0] ?? 7;
  let stats;
  try { stats = readCartMetrics(days); } catch { stats = null; }
  const metrics = stats && [
    ["Posjetioci",stats.visitors],["Dodavanja u korpu",stats.added],
    ["Otvorene korpe",stats.baskets],["Korpe s pokrenutom naplatom",stats.started],
    ["Završene narudžbe",stats.orders],
  ] as const;
  const sections = stats && [
    ["Napuštene korpe",stats.abandoned,amount(stats.abandonedCents,stats.missing,stats.abandoned),
      stats.missing, "Od toga na naplati: " + stats.checkoutAbandoned],
    ["Kupci koji su se vratili i naručili",stats.recovered,amount(stats.revenue,stats.unpricedOrders,stats.returnedOrders),
      stats.unpricedOrders, "Narudžbe nakon povratka: " + stats.returnedOrders],
  ] as const;
  return <main className="min-h-screen lg:pl-60">
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-8">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Korpe i narudžbe</h1>
        <a className="rounded-md p-3 hover:bg-white/10" href={"/korpe?days="+days} aria-label="Osvježi" title="Osvježi"><RefreshCw size={18}/></a>
      </div>
      <nav aria-label="Period" className="flex gap-6 border-b border-white/10 text-sm">
        {periods.map(([n,label])=><Link key={n} href={"/korpe?days="+n} aria-current={days===n?"page":undefined}
          className={"border-b-2 px-1 py-3 "+(days===n?"border-sky-300 text-sky-200":"border-transparent text-neutral-400 hover:text-white")}>{label}</Link>)}
      </nav>
      {!stats ? <p role="alert" className="py-8 text-amber-200">Pregled korpi trenutno nije dostupan.</p> :
        !stats.lastEvent ? <p className="py-8 text-neutral-300">Još nema zabilježenih posjeta.</p> :
        <>
          <p className="my-4 text-sm text-neutral-400">Zadnji događaj: {new Date(stats.lastEvent).toLocaleString("bs-BA",{timeZone:"Europe/Sarajevo"})} · Sarajevo</p>
          <dl className="grid gap-4 border-b border-white/10 py-5 sm:grid-cols-3 xl:grid-cols-5">
            {metrics?.map(([label,value])=><div key={label} className="flex items-center justify-between gap-3 sm:flex-col sm:items-start">
              <dt className="text-sm text-neutral-300">{label}</dt><dd className="text-xl font-semibold tabular-nums">{value}</dd>
            </div>)}
          </dl>
          <section className="grid gap-5 border-b border-white/10 py-6 md:grid-cols-2">
            {sections?.map(([title,count,value,missing,detail],i)=><div key={title}>
              <h2 className="text-base font-semibold">{title}</h2>
              <p className={"my-2 text-2xl font-semibold tabular-nums "+(i?"text-emerald-300":"text-orange-300")}>{count} <span className="text-neutral-500">/</span> {value}</p>
              <p className="text-sm text-neutral-300">{detail}</p>
              {missing>0 && <p className="mt-1 text-sm text-amber-200">Bez poznate vrijednosti: {missing}. Iznos obuhvata samo poznate vrijednosti.</p>}
            </div>)}
          </section>
          <h2 className="mt-6 text-base font-semibold">Stopa napuštanja: {stats.rate===null?"Nema dovoljno podataka":stats.rate.toFixed(1).replace(".",",")+"%"}</h2>
          <div className="mt-3 h-2 overflow-hidden rounded bg-neutral-800" aria-hidden="true">
            <div className="h-full bg-orange-400" style={{width:(stats.rate??0)+"%"}}/>
          </div>
          <p className="my-3 text-sm text-neutral-300">Napuštene: {stats.abandoned} · Završene iz otvorenih korpi: {stats.converted} · Još aktivne: {stats.pending}</p>
          <ProductRanking stats={stats}/>
          <ProductRanking stats={stats} abandoned/>
          <details className="my-5 text-sm leading-relaxed text-neutral-400">
            <summary className="cursor-pointer text-neutral-200">Obračun i obuhvat</summary>
            <p className="mt-3">Artikli u napuštenim korpama rangirani su po broju korpi, ne po broju komada. Računa se posljednji zabilježeni sadržaj. Starije korpe bez stavki nisu uključene u rangiranje.</p>
            <p className="mt-3">Jedan preglednik računa se kao jedan posjetilac. Mjerenje počinje povezivanjem sa Shopifyjem. Događaji koje preglednik ne pošalje nisu uključeni.</p>
            <p className="mt-2">Stopa je udio napuštenih među napuštenim i završenim korpama otvorenim u periodu. Prazne korpe se isključuju. Nakon 60 minuta bez promjene nezavršena korpa je napuštena. Iznos je vrijednost artikala bez dostave.</p>
            <p className="mt-2">Narudžbe se broje po danu kupovine. Povratak je kupovina u istom pregledniku nakon pauze od najmanje sat vremena, uz povezivanje do sedam dana od zadnje aktivnosti u korpi. Iznos je vrijednost artikala, ne potvrđena naplata. Povratak nije nužno rezultat emaila ili oglasa.</p>
          </details>
        </>}
      <div className="flex flex-wrap gap-5 border-t border-white/10 pt-4 text-sm text-sky-200">
        {([["Shopify izvještaj","https://admin.shopify.com/store/wktcnu-i5/analytics/reports/conversion_rate_breakdown"],
          ["Omnisend izvještaj","https://app.omnisend.com/reports/automation"]]).map(([label,url])=>
          <a key={label} href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1">{label}<ArrowUpRight size={15}/></a>)}
      </div>
    </div>
  </main>;
}
