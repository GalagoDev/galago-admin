"use client";

import { Download, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

type HeldOrder = { key: string; name: string; row: number };
type PartialExport = { count: number; held: HeldOrder[] };

export function OrderExportButton({ label, cycle }: { label: string; cycle: string }) {
  // Do not accept clicks on server-rendered HTML before the handler is hydrated.
  const ready = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<PartialExport | null>(null);
  const [heldKeys, setHeldKeys] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem("postal-holds") || "null");
      return saved?.cycle === cycle && Array.isArray(saved.keys) ? saved.keys : [];
    } catch { return []; }
  });
  const [download, setDownload] = useState<{ url: string; filename: string } | null>(null);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);

  async function exportOrders(supplement = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    setDownload(null);
    const abort = new AbortController();
    controller.current = abort;
    let timeout: number | undefined;

    try {
      let response: Response;
      let lastBatch = "";
      for (;;) {
        window.clearTimeout(timeout);
        timeout = window.setTimeout(() => abort.abort(), 120_000);
        response = await fetch("/orders/export", {
          cache: "no-store",
          credentials: "same-origin",
          method: supplement ? "POST" : "GET",
          body: supplement ? JSON.stringify(heldKeys) : undefined,
          headers: { Accept: `${XLSX_TYPE}, application/json`, "X-Export-Report": "1", ...(supplement ? { "Content-Type": "application/json" } : {}) },
          signal: abort.signal,
        });
        if (response.status !== 409 || !response.headers.get("Content-Type")?.includes("application/json")) break;
        const batch = await response.clone().json();
        if (batch.processing !== true) break;
        if (!batch.next || batch.next === lastBatch) throw new Error("Lista je izmijenjena tokom provjere. Osvježi narudžbe i pokušaj ponovo.");
        lastBatch = batch.next;
      }

      if (response.redirected && new URL(response.url).pathname === "/login") {
        window.location.assign("/login");
        return;
      }

      const contentType = response.headers.get("Content-Type") ?? "";
      let blob: Blob;
      let filename: string;
      let partial: PartialExport | null = null;
      if (contentType.includes("application/json")) {
        const result = await response.json();
        if (response.status === 409 && typeof result.redirect === "string" && result.redirect.startsWith("/orders?")) {
          window.location.assign(result.redirect);
          return;
        }
        if (!response.ok || !result.workbook || !result.held?.length) {
          throw new Error(typeof result.error === "string" ? result.error : "Excel nije preuzet. Pokušajte ponovo.");
        }
        blob = new Blob([Uint8Array.from(atob(result.workbook), c => c.charCodeAt(0))], { type:XLSX_TYPE });
        filename = result.filename;
        partial = { held: result.held, count: result.count };
      } else if (response.ok && contentType.includes(XLSX_TYPE)) {
        blob = await response.blob();
        filename = response.headers.get("Content-Disposition")?.match(/filename="([^"]+\.xlsx)"/)?.[1] ?? "IMPORT-ELKO.xlsx";
      } else {
        throw new Error("Excel nije preuzet. Server trenutno nije dostupan. Pokušajte ponovo.");
      }

      if (!blob.size) throw new Error("Preuzeta datoteka je prazna. Pokušajte ponovo.");
      const keys = partial?.held.map(row => row.key) ?? [];
      setReport(partial);
      setHeldKeys(keys);
      try {
        if (keys.length) sessionStorage.setItem("postal-holds", JSON.stringify({ cycle, keys }));
        else sessionStorage.removeItem("postal-holds");
      } catch { /* Download still works when browser storage is disabled. */ }
      const url = URL.createObjectURL(blob);
      setDownload({ url, filename });
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (cause) {
      setError(abort.signal.aborted
        ? "Priprema traje predugo. Excel nije preuzet. Pokušajte ponovo."
        : cause instanceof Error && cause.name !== "TypeError"
          ? cause.message
          : "Veza je prekinuta. Excel nije preuzet. Pokušajte ponovo.");
    } finally {
      window.clearTimeout(timeout);
      controller.current = null;
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => exportOrders()}
        disabled={!ready || pending}
        aria-busy={!ready || pending}
        aria-label={!ready ? "Učitavam Excel" : pending ? "Pripremam Excel" : label}
        title={label}
        className="inline-flex h-10 w-44 max-w-full items-center justify-center gap-2 rounded-lg border border-emerald-300/20 bg-emerald-400/10 px-3 text-sm font-medium text-emerald-200 transition hover:bg-emerald-400/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/60 disabled:cursor-wait disabled:opacity-70"
      >
        {!ready || pending ? <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4 shrink-0" aria-hidden="true" />}
        <span className="whitespace-nowrap text-sm">{!ready ? "Učitavam…" : pending ? "Pripremam Excel…" : "Excel do 08:00"}</span>
      </button>
      {error ? <p role="alert" className="order-last basis-full text-sm text-red-200 sm:max-w-72">{error}</p> : null}
      {ready && heldKeys.length > 0 ? (
        <div role="alert" className="order-last min-w-0 basis-full break-words text-sm text-amber-200 sm:max-w-80">
          {report ? <strong>Izvezeno {report.count} od {report.count + heldKeys.length}. </strong> : null}
          Zadržano zbog ZIP-a: {heldKeys.length}.
          {report ? <ul className="mt-1 max-h-40 overflow-auto">
            {report.held.map(o => <li key={o.row}>{o.name} (red {o.row})</li>)}
          </ul> : null}
          <button type="button" disabled={pending} onClick={() => exportOrders(true)}
            className="mt-2 inline-flex items-center gap-2 text-sky-200 underline underline-offset-2 disabled:opacity-60">
            <Download className="h-4 w-4" aria-hidden="true" />Preuzmi samo zadržane
          </button>
        </div>
      ) : null}
      {download ? (
        <p role="status" className="order-last basis-full text-sm text-emerald-200 sm:max-w-72">
          Preuzimanje pokrenuto. <a href={download.url} download={download.filename} className="underline underline-offset-2">Preuzmi ponovo</a>
        </p>
      ) : null}
    </>
  );
}
