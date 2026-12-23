"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { deliveryLabels, type Stage } from "@/lib/delivery-events";
import type { DeliveryScan } from "@/lib/delivery-overview";
import { ReturnOrderForm } from "@/components/order-list-client";

// Chromium builds without Bosnian locale data must use the same separators as the server.
const money = new Intl.NumberFormat(["bs-BA", "de-DE"], { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amount = (cents: number | null) => cents == null ? "Nepoznato" : money.format(cents / 100) + " KM";
const labels = { ...deliveryLabels, out: "Na vozilu", registered: "Najavljeno", failed: "Pokušaj dostave" };

function subtotal(rows: DeliveryScan[]) {
  const priced = rows.filter(r => r.cents != null);
  return priced.length ? amount(priced.reduce((sum, r) => sum + r.cents!, 0)) +
    (priced.length < rows.length ? " (dio)" : "") : "Nepoznato";
}

function DeliveryRows({ rows }: { rows: DeliveryScan[] }) {
  return <ul className="divide-y divide-white/10 border-t border-white/10 text-sm tabular-nums">
    {rows.map(({ id, numbers, stage, at, carrier, order, cents }) =>
      <li key={id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 py-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_8rem]">
        <div className="min-w-0 break-words">
          <p className="font-medium">{carrier?.name || order?.primalac || "Pošiljka " + id}</p>
          <p className="mt-0.5 text-neutral-300">{carrier?.product || order?.artikal}</p>
          {order && <p className="mt-1 text-xs text-neutral-400">{order.brojTelefona} · {order.grad} · {order.adresa}</p>}
        </div>
        <div className="col-start-1 row-start-2 lg:col-start-2 lg:row-start-1">
          <p className={stage === "registered" ? "text-amber-200" : stage === "out" ? "text-emerald-300" : "text-sky-200"}>
            {labels[stage]}
          </p>
          <time dateTime={at} className="text-xs text-neutral-400">{at.slice(0,10).split("-").reverse().join(".")}. · {at.slice(11,16)}</time>
        </div>
        <div className="min-w-0 break-words text-right text-xs leading-5 text-neutral-300 lg:text-left">
          {numbers.map(number => <p key={number}>{number}</p>)}
        </div>
        <div className="col-start-2 row-start-1 text-right lg:col-start-4">
          <p className="font-medium text-emerald-300">{amount(cents)}</p>
          {order && <div className="mt-2"><ReturnOrderForm order={order} /></div>}
        </div>
      </li>)}
  </ul>;
}

export function OpenDeliveryList({ active, older }: { active: DeliveryScan[]; older: DeliveryScan[] }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Stage | "all">("all");
  const [expanded, setExpanded] = useState(false);
  const q = query.trim().toLowerCase();
  const matches = ({ id, numbers, carrier, order }: DeliveryScan) => !q ||
    [id, ...numbers, carrier?.name, carrier?.product, order?.primalac, order?.artikal,
      order?.brojTelefona, order?.grad, order?.adresa].join(" ").toLowerCase().includes(q);
  const results = active.filter(matches);
  const archived = older.filter(matches);
  const stages = [...new Set(active.map(r => r.stage))].sort();
  const current = filter !== "all" && stages.includes(filter) ? filter : "all";
  const visible = current === "all" ? results : results.filter(r => r.stage === current);
  if (!active.length && !older.length) return null;
  return <section className="mt-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold">Otvorene pošiljke</h2>
      <input type="search" value={query} onChange={e => { setQuery(e.target.value); setFilter("all"); setExpanded(!!e.target.value.trim()); }}
        placeholder="Kupac, artikal ili broj paketa" aria-label="Pretraži pošiljke"
        className="min-h-11 w-full rounded-lg border border-white/15 bg-white/[0.03] px-3 text-base focus:border-sky-300 focus:outline-none lg:w-80 lg:text-sm" />
    </div>
    <div className="my-3 flex flex-wrap gap-x-5 gap-y-1" role="group" aria-label="Status pošiljke">
      {(["all", ...stages] as const).map(stage => {
        const rows = stage === "all" ? results : results.filter(r => r.stage === stage);
        return <button type="button" key={stage} onClick={() => setFilter(stage)} aria-pressed={current === stage}
          className="min-h-11 border-b-2 border-transparent py-2 text-left text-sm text-neutral-300 hover:text-white aria-pressed:border-sky-300 aria-pressed:text-sky-200">
          {stage === "all" ? "Sve" : labels[stage]} · {rows.length}
          {rows.length > 0 && <span className="mt-0.5 block text-xs tabular-nums text-neutral-400">{subtotal(rows)}</span>}
        </button>;
      })}
    </div>
    {visible.length ? <DeliveryRows rows={visible} /> : <p className="text-sm text-neutral-400">Nema aktivnih pošiljki za ovaj prikaz.</p>}
    {archived.length > 0 && <div className="mt-4 border-t border-white/10">
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className="flex min-h-12 w-full flex-wrap items-center justify-between gap-2 py-3 text-left text-sm text-neutral-200">
        <span>Starije najave bez potvrde preuzimanja ({archived.length})</span>
        <span className="flex items-center gap-2 tabular-nums">{subtotal(archived)}
          <ChevronDown aria-hidden="true" size={16} className={expanded ? "rotate-180" : ""} /></span>
      </button>
      <p className="mb-3 text-xs text-neutral-400">Bez skena preuzimanja najmanje 7 dana. Nisu uključene u gornji zbir.</p>
      {expanded && <DeliveryRows rows={archived} />}
    </div>}
  </section>;
}
