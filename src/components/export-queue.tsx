import { AlertTriangle } from "lucide-react";
import { OrderExportButton } from "@/components/order-export-button";
import { RiskDecisionButton, RiskDetails } from "@/components/order-list-client";
import type { SheetOrderRow } from "@/lib/google-sheets";
import type { OrderRiskAssessment } from "@/lib/order-risk";
import { exportSelectionKey } from "@/lib/order-exports";
import { isUsableOrderPhone } from "@/lib/order-phone";
import { sheetPostalReview } from "@/lib/sheet-postal-review";
import { pendingPostal } from "@/lib/postal-automation";
import type { Place } from "@/lib/expressone-pilot";
import { deliveryProblem } from "@/lib/postal-validation";

export function ExportQueue({ pending, cancelled, risks, exportReview, places }: {
  places: Place[] | null;
  pending: SheetOrderRow[];
  cancelled: SheetOrderRow[];
  risks: Record<number, OrderRiskAssessment>;
  exportReview: boolean;
}) {
  if (!pending.length && !cancelled.length) return null;
  const view = exportReview ? "export" : undefined;
  const items = pending.map(row => {
    const check = sheetPostalReview(row);
    const risk = risks[row.sheetRowNumber];
    const phone = isUsableOrderPhone(row.brojTelefona);
    const reason = !phone ? "Nepotpun telefon" : risk?.unresolved ? "Provjeri kupca" :
      !places ? "Čeka imenik kurira" : deliveryProblem(row,places) || (pendingPostal(row) ? "Provjera ZIP-a" : "");
    return { row, risk, reason, city: check.source?.city, retry: phone && !risk?.unresolved && !check.missingStreet && !!row.adresa.trim() };
  });
  const keys = items.filter(item => item.retry).map(item => exportSelectionKey(item.row));
  return <section id="export-queue" className="mt-5 scroll-mt-24 border-y border-white/10 text-sm">
    {items.length > 0 && <>
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold text-amber-200">
            <AlertTriangle size={17}/> Neizvezene narudžbe ({items.length})
          </h2>
          <p className="mt-1 text-xs text-neutral-400">Spremno za sljedeći Excel: {items.filter(item => !item.reason).length}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OrderExportButton keys={keys} label="Ponovo provjeri i izvezi samo neizvezene narudžbe"/>
        </div>
      </div>
      <ul className="max-h-[28rem] divide-y divide-white/10 overflow-auto">
        {items.map(({row, reason, city, risk}) => <li key={row.sheetRowNumber} className="border-t border-white/5 py-3">
          <div className="grid items-center gap-2 break-words lg:grid-cols-[1fr_1.5fr_1fr_auto]">
            <div className="min-w-0"><strong>{row.primalac}</strong>
              <p className="text-xs text-neutral-400">{row.dateLabel} · red {row.sheetRowNumber}</p></div>
            <div className="min-w-0">{row.artikal} · {row.otkupnina} KM
              <p className="text-xs text-neutral-400">{[row.adresa, city, row.grad].filter(Boolean).join(" · ")}</p></div>
            <p className={reason ? "text-amber-200" : "text-emerald-200"}>{reason || "Spremno"}</p>
            <details className="text-xs">
              <summary className="cursor-pointer py-2 text-neutral-300">Otkaži</summary>
              <RiskDecisionButton order={row} decision="cancel" tone="duplicate" riskView={view}>Otkaži slanje</RiskDecisionButton>
            </details>
          </div>
          {risk?.unresolved && <RiskDetails order={row} risk={risk} riskView={view}/>}
        </li>)}
      </ul>
    </>}
    {cancelled.length > 0 && <details className="py-3 text-neutral-400">
      <summary className="cursor-pointer">Otkazana slanja ({cancelled.length})</summary>
      {cancelled.map(row => <div key={row.sheetRowNumber} className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span>{row.dateLabel} · {row.primalac} · {row.artikal}</span>
        <RiskDecisionButton order={row} decision="restore" tone="restore" riskView={view}>Vrati</RiskDecisionButton>
      </div>)}
    </details>}
  </section>;
}
