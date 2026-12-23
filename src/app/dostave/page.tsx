import Link from "next/link";
import { deliveryDashboard } from "@/lib/delivery-dashboard";
import { getOrdersSheetRows, type SheetOrderRow } from "@/lib/google-sheets";
import { courierOrderKey } from "@/lib/courier-status";
import { DeliveryList, type DeliveryRow } from "@/components/delivery-list";

export const dynamic = "force-dynamic";

function accountingEntries(orders: SheetOrderRow[]) {
  const rows: DeliveryRow[] = [];
  for (const order of orders) {
    const stage = order.appStatus.startsWith("returned:") ? "returned" :
      order.appStatus.startsWith("delivered:") || order.deliveredChecked ? "delivered" : null;
    if (!stage) continue;
    const day = order.dateLabel.split("/").reverse().join("-");
    rows.push({ id:String(order.sheetRowNumber), first:day, last:day, stage, ref:"",
      name:order.primalac, product:order.artikal, parcels:[], conflict:false });
  }
  return rows.sort((a,b)=>b.last.localeCompare(a.last));
}

export default async function Deliveries({searchParams}:{searchParams:Promise<{view?:string}>}) {
  const ledger = (await searchParams).view === "evidencija";
  let rows:DeliveryRow[] = [];
  let error = "";
  try {
    if (ledger) {
      rows = accountingEntries(await getOrdersSheetRows());
    } else {
      const {shipments,stale} = await deliveryDashboard();
      if (stale) error="Provjera Express One API-ja kasni. Prikazani su posljednji dostupni skenovi.";
      const orders = new Map<string, SheetOrderRow | null>();
      if (shipments.some(s=>s.link)) {
        const source = await getOrdersSheetRows().catch(()=>null);
        if (!source) error="Imena kupaca nisu dostupna. Statusi pošiljki su učitani.";
        for (const row of source ?? []) {
          const key = courierOrderKey(row);
          orders.set(key,orders.has(key) ? null : row);
        }
      }
      rows = shipments.map(({id,first,last,ref,stage,conflict,link,parcels,carrier})=>{
        const order = link && orders.get(link.order_key);
        return {id,first,last,stage,ref:ref==="conflict"?"":ref,conflict,expected:link?.expected,
          name:order?.primalac || carrier?.name, product:order?.artikal || carrier?.product,
          parcels:parcels.map(({number,stage,events})=>({number,stage,events:events.map(({at,code})=>({at,code}))}))};
      });
    }
  } catch {
    error = ledger ? "Evidencija narudžbi nije dostupna." : "Podaci Express One trenutno nisu dostupni.";
  }
  const tab="border-b-2 px-1 py-3 text-sm font-medium ";
  const selected="border-sky-300 text-sky-200", rest="border-transparent text-neutral-400 hover:text-white";
  return <main className="min-h-screen lg:pl-60"><div className="mx-auto max-w-7xl px-4 py-6 sm:px-8">
    <h1 className="text-2xl font-semibold">Dostave i povrati</h1>
    <nav className="mt-3 flex gap-6 border-b border-white/10">
      <Link href="/dostave" className={tab+(ledger?rest:selected)} aria-current={!ledger?"page":undefined}>Express One</Link>
      <Link href="/dostave?view=evidencija" className={tab+(ledger?selected:rest)} aria-current={ledger?"page":undefined}>Evidencija narudžbi</Link>
    </nav>
    {error && <p role="alert" className="my-5 text-sm text-amber-200">{error}</p>}
    {(!error || rows.length>0) && <DeliveryList key={String(ledger)} rows={rows} ledger={ledger}/>}
  </div></main>;
}
