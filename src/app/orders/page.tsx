import Link from "next/link";
import { PackageCheck } from "lucide-react";

import { OrderListPage } from "@/components/order-list-page";
import { OrderExportButton } from "@/components/order-export-button";
import { getOrdersSheetRows, getReturnedSheetRows } from "@/lib/google-sheets";
import { deliveryDirectory } from "@/lib/postal-directory";
import { deliveryProblem } from "@/lib/postal-validation";
import { assessOrderRisks, unresolvedOrderRisks } from "@/lib/order-risk";
import { getExpressOneReturnRiskContacts } from "@/lib/expressone-returns";
import { orderHistoryReader } from "@/lib/order-risk-history";
import { getOperationalExportWindow } from "@/lib/order-workday";
import { exportPlan } from "@/lib/order-exports";
import { ExportQueue } from "@/components/export-queue";
import { getLatestSheetDateLabel } from "@/lib/sheet-dates";
import { sheetPostalReview } from "@/lib/sheet-postal-review";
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
  const [rows, returnedRows, places] = await Promise.all([
    getOrdersSheetRows({ fresh: Boolean(params.refresh) }).catch(() => null),
    getReturnedSheetRows({ fresh: Boolean(params.refresh) }).catch(() => []),
    deliveryDirectory().catch(() => null),
  ]);
  if (!rows) return <main role="alert" className="p-8 lg:pl-72">Nije moguće učitati narudžbe i neizvezene pošiljke. <Link className="underline" href="/orders?refresh=1">Pokušaj ponovo</Link></main>;
  const latestDate = getLatestSheetDateLabel(rows);
  const exportWindow = getOperationalExportWindow();
  const plan = exportPlan(rows, exportWindow);
  const queued = new Set(plan.pending.map(row => row.sheetRowNumber));
  const orders = exportReview
    ? [...plan.cycle, ...plan.carried]
    : latestDate ? rows.filter((row) => row.dateLabel === latestDate) : [];
  const contacts = getExpressOneReturnRiskContacts(true);
  const history = orderHistoryReader(rows);
  const riskAssessments = assessOrderRisks(orders, rows, returnedRows, new Date(), contacts, history, plan.carried);
  const shown = new Set(orders.map(row => row.sheetRowNumber));
  const extraRisks = assessOrderRisks(plan.pending.filter(r => !shown.has(r.sheetRowNumber)), rows, returnedRows, new Date(), contacts, history, plan.carried);
  const pendingRows = new Set(unresolvedOrderRisks(riskAssessments).map((risk) => risk.sheetRowNumber));
  const pendingNames = orders.filter((order) => pendingRows.has(order.sheetRowNumber)).slice(0, 8).map((order) => order.primalac).join(", ");
  const postalChecks = plan.reviewable.filter(row=>shown.has(row.sheetRowNumber) || queued.has(row.sheetRowNumber))
    .map(row => ({ row, check: sheetPostalReview(row), problem: places ? deliveryProblem(row,places) : "" }));
  const postalIssues = postalChecks.filter(x => !queued.has(x.row.sheetRowNumber) && x.problem && !needsPostalBatch(x.row));
  const pendingPostal = postalChecks.filter(x => needsPostalBatch(x.row));
  const notice = params.error
    ? { tone: "error", text: params.error === "invalid-risk-decision" ? "Nevažeći odabir narudžbe." : "Odluka nije sačuvana. Osvježite listu i pokušajte ponovo." }
    : params.risk === "cancel"
      ? { tone: "success", text: "Slanje je otkazano. Narudžba je sačuvana u historiji." }
    : params.risk === "approve-all"
      ? { tone: "success", text: `Potvrđeno za slanje: ${Math.max(0, Math.min(1000, Number(params.count) || 0))} narudžbi.` }
      : params.risk === "approve"
        ? { tone: "success", text: "Narudžba je provjerena i ostaje u exportu." }
        : params.risk === "duplicate"
          ? { tone: "success", text: "Dupla narudžba je sačuvana u historiji i isključena iz slanja." }
          : params.risk === "restore"
            ? { tone: "success", text: "Narudžba je vraćena među aktivne narudžbe." }
            : exportReview && params.exportError === "review" && !unresolvedOrderRisks(extraRisks).length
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
          <ExportQueue places={places} pending={plan.pending} cancelled={plan.cancelled} risks={{...riskAssessments, ...extraRisks}} exportReview={exportReview}/>
          {pendingPostal.length || postalIssues.length ? <section id="postal-review" className="mt-5 border-y border-white/10 py-3">
            {pendingPostal.length ? <AutoPostalProgress batchKey={pendingPostal.map(x=>x.check.stamp).join(":")} count={pendingPostal.length} exportCycle={exportReview}/> : null}
            {postalIssues.length ? <details className="text-sm text-amber-200"><summary className="cursor-pointer">Adresa nije razriješena za izvoz: {postalIssues.length}</summary>
              {postalIssues.map(({row,problem}) => <p key={row.sheetRowNumber}>{row.primalac}: {problem}</p>)}
            </details> : null}
          </section> : null}
        </>
      }
      headerAction={
        <>
          <Link href="/orders/express-one" className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-sky-300/30 px-3 text-sm text-sky-200 hover:bg-sky-400/10">
            <PackageCheck size={17}/> Pripremi za Express One
          </Link>
          <OrderExportButton key={exportWindow.marker} label={`Preuzmi Excel: ${exportWindow.startLabel} 08:00 - ${exportWindow.endLabel} 08:00`} />
        </>
      }
    />
  );
}
