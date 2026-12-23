import { isNotForShipping } from "@/lib/order-risk-decisions";
import Link from "next/link";
import type { ReactNode } from "react";

import { OrderListClient } from "@/components/order-list-client";
import { parseOrderAmount, roundOrderAmount } from "@/lib/order-amount";
import type { OrderRiskAssessment } from "@/lib/order-risk";
import { SheetRefreshButton } from "@/components/sheet-refresh-button";
import type { SheetOrderRow } from "@/lib/google-sheets";
import type { CourierOrderState } from "@/lib/courier-status";
import type { DeliveryScan } from "@/lib/delivery-overview";

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4">
      <path d="M15 6l-6 6 6 6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function OrderListPage({
  title,
  subtitle,
  orders,
  workflow,
  allowReturns = false,
  allowRestoreToTransit = false,
  listTitle = "Lista narudžbi",
  listSubtitle = "Pretraga i pregled svih detalja narudžbe",
  searchPlaceholder,
  refreshPath,
  headerAction,
  summaryExtra,
  riskAssessments,
  riskView,
  courierStates,
  summaryUnavailable = false,
  summaryLabels,
  delivery,
  afterList,
}: {
  title: string;
  subtitle: string;
  orders: SheetOrderRow[];
  workflow?: ReactNode;
  allowReturns?: boolean;
  allowRestoreToTransit?: boolean;
  listTitle?: string;
  listSubtitle?: string;
  searchPlaceholder?: string;
  refreshPath?: string;
  headerAction?: ReactNode;
  summaryExtra?: ReactNode;
  riskAssessments?: Record<number, OrderRiskAssessment>;
  riskView?: "export";
  courierStates?: Record<number, CourierOrderState>;
  summaryUnavailable?: boolean;
  summaryLabels?: { count: string; amount: string };
  delivery?: { count: number; scans: Record<number, DeliveryScan>; amount: number|null };
  afterList?: ReactNode;
}) {
  const activeOrders = orders.filter((order) => !isNotForShipping(order.appStatus));
  const totalAmount = delivery?.amount ?? roundOrderAmount(
    activeOrders.reduce((sum, order) => sum + parseOrderAmount(order.otkupnina), 0),
  );

  return (
    <main className="min-h-screen bg-[#09090b] text-neutral-50 lg:pl-60">
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col px-4 pb-8 pt-4 sm:max-w-lg sm:px-5 lg:max-w-[1480px] lg:px-8 lg:pt-8 2xl:px-10">
        <section className="rounded-[2rem] border border-white/10 bg-white/[0.04] p-5 shadow-2xl shadow-black/30 backdrop-blur-xl lg:rounded-lg lg:px-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs uppercase tracking-[0.28em] text-neutral-500">Galago control panel</p>
              <p className="mt-2 text-lg font-semibold text-white">{title}</p>
              <p className="mt-1 text-sm text-neutral-400">{subtitle}</p>
            </div>
            <div className={`flex flex-wrap items-center gap-2 sm:shrink-0 ${headerAction ? "sm:w-72 sm:justify-end" : ""}`}>
              {headerAction}
              {refreshPath ? <SheetRefreshButton path={refreshPath} /> : null}
              <Link
                href="/orders"
                aria-label="Nazad na narudžbe"
                className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-neutral-300 transition hover:bg-white/[0.08]"
              >
                <ArrowIcon />
              </Link>
            </div>
          </div>
        </section>

        <section className={`mt-5 grid grid-cols-2 gap-3 ${summaryExtra ? "lg:max-w-5xl lg:grid-cols-3" : "lg:max-w-2xl"}`}>
          <article className="rounded-[1.5rem] border border-sky-300/20 bg-[linear-gradient(135deg,rgba(56,189,248,0.22),rgba(56,189,248,0.08))] px-4 py-4 shadow-[0_20px_50px_rgba(56,189,248,0.08)] lg:rounded-lg">
            <p className="text-[12px] font-medium leading-4 text-neutral-200">{summaryLabels?.count || "Ukupno narudžbi"}</p>
            <p className="mt-4 text-[30px] font-semibold leading-none tracking-tight text-white">{summaryUnavailable ? "-" : delivery?.count ?? activeOrders.length}</p>
          </article>
          <article className="rounded-[1.5rem] border border-emerald-300/20 bg-[linear-gradient(135deg,rgba(16,185,129,0.22),rgba(16,185,129,0.08))] px-4 py-4 shadow-[0_20px_50px_rgba(16,185,129,0.08)] lg:rounded-lg">
            <p className="text-[12px] font-medium leading-4 text-neutral-200">{summaryLabels?.amount || "Ukupno KM"}</p>
            <p className="mt-4 break-words text-[24px] font-semibold leading-tight tracking-normal text-white lg:text-[30px]">{summaryUnavailable || delivery?.amount === null ? "-" : `${new Intl.NumberFormat("bs-BA", { maximumFractionDigits: 2 }).format(totalAmount)} KM`}</p>
          </article>
          {summaryExtra}
        </section>

        {workflow}

        {(!delivery || orders.length > 0) && <section className="mt-5 rounded-[2rem] border border-white/10 bg-[#111214] p-4 shadow-[0_18px_40px_rgba(0,0,0,0.22)] lg:rounded-lg lg:p-5">
          <div className="flex items-center justify-between gap-4 px-1 pb-3">
            <div>
              <p className="text-lg font-semibold text-white">{listTitle}</p>
              <p className="mt-1 text-sm text-neutral-500">{listSubtitle}</p>
            </div>
          </div>

          <OrderListClient
            orders={orders}
            allowReturns={allowReturns}
            allowRestoreToTransit={allowRestoreToTransit}
            searchPlaceholder={searchPlaceholder}
            riskAssessments={riskAssessments}
            riskView={riskView}
            courierStates={courierStates}
            deliveryScans={delivery?.scans}
          />
        </section>}
        {afterList}
      </div>
    </main>
  );
}
