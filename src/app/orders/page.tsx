import Link from "next/link";

import { OrderListPage } from "@/components/order-list-page";
import { OrderExportButton } from "@/components/order-export-button";
import { getOrdersSheetRows, getReturnedSheetRows, isActiveOrderRow } from "@/lib/google-sheets";
import { assessOrderRisks, unresolvedOrderRisks } from "@/lib/order-risk";
import { getExpressOneReturnRiskContacts } from "@/lib/expressone-returns";
import { orderHistoryReader } from "@/lib/order-risk-history";
import { getOperationalExportWindow, isOrderInOperationalExportWindow } from "@/lib/order-workday";
import { getLatestSheetDateLabel } from "@/lib/sheet-dates";
import { sheetPostalReview } from "@/lib/sheet-postal-review";
import { formatPostalLocation } from "@/lib/bih-postal";
import { confirmPostalAction } from "@/app/actions/postal-review";
import { AutoPostalProgress } from "@/components/auto-postal-progress";
import { pendingPostal as needsPostalBatch } from "@/lib/postal-automation";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ refresh?: string; risk?: string; error?: string; count?: string; view?: string; exportError?: string; postal?: string }>;
}) {
  const params = await searchParams;
  const exportReview = params.view === "export";
  const [rows, returnedRows] = await Promise.all([
    getOrdersSheetRows({ fresh: Boolean(params.refresh) }).catch(() => []),
    getReturnedSheetRows({ fresh: Boolean(params.refresh) }).catch(() => []),
  ]);
  const latestDate = getLatestSheetDateLabel(rows);
  const exportWindow = getOperationalExportWindow();
  const orders = exportReview
    ? rows.filter(isActiveOrderRow).filter((row) => isOrderInOperationalExportWindow(row, exportWindow))
    : latestDate ? rows.filter((row) => row.dateLabel === latestDate) : [];
  const riskAssessments = assessOrderRisks(orders, rows, returnedRows, new Date(), getExpressOneReturnRiskContacts(true), orderHistoryReader(rows));
  const pendingRows = new Set(unresolvedOrderRisks(riskAssessments).map((risk) => risk.sheetRowNumber));
  const pendingNames = orders.filter((order) => pendingRows.has(order.sheetRowNumber)).slice(0, 8).map((order) => order.primalac).join(", ");
  const postalChecks = orders.filter(isActiveOrderRow).map(row => ({ row, check: sheetPostalReview(row) }));
  const postalIssues = postalChecks.filter(x => x.check.reason && x.check.automated === "check");
  const pendingPostal = postalChecks.filter(x => needsPostalBatch(x.row));
  const fixed = postalChecks.filter(x => x.check.automated === "fixed").length;
  const kept = postalChecks.filter(x => x.check.automated === "kept").length;
  const notice = params.error === "postal" ? { tone: "error", text: "ZIP nije sačuvan. Provjeri broj u imeniku i pokušaj ponovo na osvježenom redu." }
    : params.postal === "saved" ? { tone: "success", text: "Provjereni ZIP je sačuvan." }
    : params.error
    ? { tone: "error", text: params.error === "invalid-risk-decision" ? "Nevažeći odabir narudžbe." : "Odluka nije sačuvana. Osvježite listu i pokušajte ponovo." }
    : params.risk === "approve-all"
      ? { tone: "success", text: `Potvrđeno za slanje: ${Math.max(0, Math.min(1000, Number(params.count) || 0))} narudžbi.` }
      : params.risk === "approve"
        ? { tone: "success", text: "Narudžba je provjerena i ostaje u exportu." }
        : params.risk === "duplicate"
          ? { tone: "success", text: "Dupla narudžba je sačuvana u historiji i isključena iz slanja." }
          : params.risk === "restore"
            ? { tone: "success", text: "Narudžba je vraćena među aktivne narudžbe." }
            : exportReview && params.exportError === "review"
              ? pendingRows.size > 0
                ? { tone: "error", text: `Excel čeka provjeru (${pendingRows.size}): ${pendingNames}.` }
                : { tone: "success", text: "Kontrola duplih narudžbi je završena." }
              : null;

  return (
    <OrderListPage
      title={exportReview ? "Provjera Excel izvoza" : "Nove narudžbe"}
      subtitle={exportReview
        ? `${exportWindow.startLabel} 08:00 - ${exportWindow.endLabel} 08:00`
        : latestDate ? `Zadnji radni dan iz Orders sheeta: ${latestDate}` : "Orders sheet nema narudžbi"}
      orders={orders}
      riskAssessments={riskAssessments}
      riskView={exportReview ? "export" : undefined}
      refreshPath={exportReview ? "/orders?view=export" : "/orders"}
      workflow={
        <>
          {exportReview ? <Link href="/orders" className="mt-5 self-start text-sm text-sky-200 hover:underline">Nove narudžbe</Link> : null}
          {notice ? (
            <div role="status" className={`mt-5 rounded-lg border px-4 py-3 text-sm ${notice.tone === "success" ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-100" : "border-red-300/20 bg-red-300/10 text-red-100"}`}>
              {notice.text}
            </div>
          ) : null}
          {pendingPostal.length || postalIssues.length || fixed || kept ? <section id="postal-review" className="mt-5 border-y border-white/10 py-3">
            {pendingPostal.length ? <AutoPostalProgress batchKey={pendingPostal.map(x=>x.check.stamp).join(":")} count={pendingPostal.length} exportCycle={exportReview}/> : null}
            {kept ? <p className="text-sm text-neutral-400">Zadržan važeći ZIP bez potvrde mjesta: {kept}</p> : null}
            {fixed ? <details className="text-sm text-neutral-300"><summary className="cursor-pointer">Automatski ispravljeno: {fixed}</summary>
              {postalChecks.filter(x=>x.check.automated === "fixed").map(({row})=><p key={row.sheetRowNumber}>{row.primalac}: {row.postalReview?.split(":")[3] || "bez ZIP-a"} → {formatPostalLocation(row.grad)}</p>)}
            </details> : null}
            {postalIssues.length ? <h2 className="mt-2 font-semibold text-amber-200">Nije moguće pouzdano odrediti ZIP ({postalIssues.length})</h2> : null}
            <ul className="divide-y divide-white/10">{postalIssues.map(({ row, check }) =>
              <li key={row.sheetRowNumber} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <div className="min-w-0 break-words"><strong>{row.primalac}</strong> · red {row.sheetRowNumber}
                  <p>Izvor: {[check.source?.city, check.source?.zip].filter(Boolean).join(" · ") || "provjeri originalnu adresu"} · U tabeli: {row.grad ? formatPostalLocation(row.grad) : "bez ZIP-a"}</p>
                  <p className="text-neutral-400">{row.adresa}</p>
                  <p className="text-amber-200">{check.reason}</p>
                  {check.candidates.length ? <p className="text-neutral-400">Imenik: {check.candidates.join(", ")}</p> : null}
                </div>
                <form action={confirmPostalAction} className="flex flex-wrap items-center gap-2">
                  <input type="hidden" name="stamp" value={check.stamp}/><input type="hidden" name="view" value={exportReview ? "export" : ""}/>
                  <input name="zip" required pattern="[0-9]{5}" inputMode="numeric" maxLength={5} aria-label={`Provjereni ZIP: ${row.primalac}`}
                    defaultValue={check.suggested}
                    className="w-24 rounded border border-white/20 bg-neutral-950 px-3 py-2" />
                  <button className="rounded border border-amber-300/40 px-3 py-2 text-amber-100">Potvrdi ZIP</button>
                </form>
              </li>)}</ul>
          </section> : null}
        </>
      }
      headerAction={
        <OrderExportButton label={`Preuzmi Excel: ${exportWindow.startLabel} 08:00 - ${exportWindow.endLabel} 08:00`} />
      }
    />
  );
}
