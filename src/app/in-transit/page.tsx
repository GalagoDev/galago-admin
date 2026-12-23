import { OrderListPage } from "@/components/order-list-page";
import { DeliveryReconciliation } from "@/components/delivery-reconciliation";
import Link from "next/link";
import { readFile } from "node:fs/promises";
import { deliveryDashboard } from "@/lib/delivery-dashboard";
import { resolveRuntimePath } from "@/lib/storage";
import { DeliveryRefresh } from "@/components/delivery-refresh";
import { getOrdersSheetRows } from "@/lib/google-sheets";
import { courierTrackingSnapshot } from "@/lib/courier-tracking-store";
import { deliveryOverview } from "@/lib/delivery-overview";
import { getSettlementScanStatus } from "@/lib/expressone-settlements";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

function getNotice(params: { delivered?: string; returned?: string; skipped?: string; error?: string; refresh?: string }) {
  if (params.error === "no-delivery-selection") return { tone: "error", text: "Odaberite najmanje jednu dostavljenu narudžbu." };
  if (params.error === "invalid-order-selection") return { tone: "error", text: "Narudžba više nije važeća. Osvježite stranicu." };
  if (params.error === "delivery-update-failed") return { tone: "error", text: "Dostavljene narudžbe nisu sačuvane. Pokušajte ponovo." };
  if (params.error === "return-update-failed") return { tone: "error", text: "Povrat nije sačuvan. Pokušajte ponovo." };
  if (params.delivered) return { tone: "success", text: `${params.delivered} narudžbi označeno kao dostavljeno.${params.skipped && params.skipped !== "0" ? ` Preskočeno: ${params.skipped}.` : ""}` };
  if (params.returned) return { tone: "success", text: `${params.returned} narudžba premještena u Povrate.` };
  return null;
}

// Only verified shipment ID -> order hash pairs for imports predating Ref br. 2.
async function historicalLinks(): Promise<Record<string, string>> {
  const path = resolveRuntimePath("storage/expressone-inbox-v1/historical-links.json");
  try {
    const data = JSON.parse(await readFile(path, "utf8"));
    return Object.fromEntries(Object.entries(data).filter((entry): entry is [string, string] =>
      /^\d{8,24}$/.test(entry[0]) && typeof entry[1] === "string" && /^[a-f0-9]{64}$/.test(entry[1])));
  } catch {
    return {};
  }
}

export default async function InTransitPage({
  searchParams,
}: {
  searchParams: Promise<{ delivered?: string; returned?: string; skipped?: string; error?: string; refresh?: string; view?: string; sync?: string; courierError?: string }>;
}) {
  const params = await searchParams;
  const [source, feed, links] = await Promise.allSettled([
    getOrdersSheetRows({ fresh: true }),
    Promise.resolve().then(deliveryDashboard),
    historicalLinks(),
  ]);
  const allOrders = source.status === "fulfilled" ? source.value : [];
  const shipments = feed.status === "fulfilled" ? feed.value.shipments : [];
  const stale = feed.status === "fulfilled" && feed.value.stale;
  const unavailable = !shipments.length;
  const overview = deliveryOverview(allOrders, shipments, courierTrackingSnapshot(allOrders).states,
    links.status === "fulfilled" ? links.value : {});
  const orders = overview.included;
  const latest = shipments[0]?.last;
  const settlements = getSettlementScanStatus();
  const date = (value: number) => new Intl.DateTimeFormat("bs-BA", { timeZone: "Europe/Sarajevo", dateStyle: "short", timeStyle: "short" }).format(value);
  const notice = getNotice(params);

  return (
    <OrderListPage
      title="Na dostavi"
      subtitle={latest ? `Express One · Posljednji sken ${latest.slice(0,10).split("-").reverse().join(".")}. u ${latest.slice(11,16)}` : "Express One"}
      orders={orders}
      delivery={{ count: overview.count, scans: overview.scans, amount:overview.priced || !overview.count ? overview.cents/100 : null }}
      listTitle="Pošiljke na dostavi"
      listSubtitle="Express One · Utovareno na dostavno vozilo"
      searchPlaceholder="Traži kupca, artikal ili broj paketa..."
      summaryLabels={{ count: "Pošiljke na dostavi", amount: overview.priced < overview.count
        ? `Otkupnina (${overview.priced} od ${overview.count})` : "Otkupnina" }}
      summaryUnavailable={unavailable}
      summaryExtra={<article className="col-span-2 rounded-lg border border-white/10 bg-white/[0.04] p-4 lg:col-span-1">
        <p className="text-xs text-neutral-200">Broj paketa</p>
        <p className="mt-4 text-3xl font-semibold leading-none">{unavailable ? "-" : overview.packages}</p>
      </article>}
      refreshPath="/in-transit"
      headerAction={<Link href="/dostave" className="mr-2 text-sm text-sky-200 hover:underline">Svi statusi</Link>}
      allowReturns
      workflow={(
        <>
          <DeliveryRefresh />
          {stale && <p className="mt-4 text-sm text-amber-200" role="alert">Provjera Express One API-ja kasni. Prikazani su posljednji dostupni skenovi.</p>}
          {unavailable ? (
            <p className="mt-4 text-sm text-amber-200" role="alert">Nema dostupnih skenova Express Onea. Broj pošiljki nije potvrđen.</p>
          ) : !overview.count ? (
            <p className="mt-4 text-sm text-neutral-300">Nema pošiljki s današnjim potvrđenim statusom „Na dostavi“.</p>
          ) : null}
          {source.status === "rejected" && <p className="mt-4 text-sm text-amber-200" role="alert">Orders tabela nije dostupna. Prikazani su podaci kurira.</p>}
          {notice ? (
            <div className={`mt-5 rounded-lg border px-4 py-3 text-sm ${notice.tone === "success" ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-100" : "border-red-300/20 bg-red-300/10 text-red-100"}`}>
              {notice.text}
            </div>
          ) : null}
        </>
      )}
      afterList={<>
        {overview.unmatched.length > 0 && <section className="mt-5">
          <h2 className="text-sm font-semibold">Na dostavi · Express One ({overview.unmatched.length})</h2>
          <ul className="mt-2 divide-y divide-white/10">
            {overview.unmatched.map(scan => <li key={scan.id} className="flex items-center justify-between gap-3 py-3 text-sm tabular-nums">
              <div className="min-w-0 break-words">
                {scan.carrier?.name && <p className="font-medium">{scan.carrier.name}</p>}
                {scan.carrier?.product && <p className="text-neutral-300">{scan.carrier.product}</p>}
                <p className="text-xs text-neutral-400">{scan.numbers.join(", ")} · {scan.at.slice(11,16)}</p>
              </div>
              <span className="shrink-0 text-emerald-300">{scan.carrier?.cents == null ? "Nepoznato" :
                (scan.carrier.cents/100).toLocaleString("bs-BA",{minimumFractionDigits:2,maximumFractionDigits:2})+" KM"}</span>
            </li>)}
          </ul>
        </section>}
        <details className="mt-5 border-y border-white/10 py-3">
          <summary className="cursor-pointer text-sm text-neutral-300">Uvezi izvještaj dostavljenih pošiljki</summary>
          <div className="mt-3 text-xs text-neutral-400">
            <p>Email izvještaji razduženja: {settlements.scan?.last_success_at ? date(settlements.scan.last_success_at) : "Čeka se prva obrada"} · Dnevno u 15:00</p>
            {settlements.latestReportAt ? <p>Najnoviji obrađeni izvještaj: {date(settlements.latestReportAt)}</p> : null}
            {settlements.running ? <p>Obrada email izvještaja je u toku.</p> : null}
          </div>
          <DeliveryReconciliation />
        </details>
        {settlements.scan?.last_error ? <p role="alert" className="mt-3 border-l-2 border-amber-300 pl-3 text-sm text-amber-200">{settlements.scan.last_error}</p> : null}
      </>}
    />
  );
}
