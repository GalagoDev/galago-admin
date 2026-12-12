"use client";

import { Download, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

export function OrderExportButton({ label, keys }: { label: string; keys?: string[] }) {
  const router = useRouter();
  // Do not accept clicks on server-rendered HTML before the handler is hydrated.
  const ready = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState("");
  const [download, setDownload] = useState<{ url: string; filename: string } | null>(null);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => {
    if (download) URL.revokeObjectURL(download.url);
  }, [download]);

  async function exportOrders() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    setReport("");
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
          method: keys ? "POST" : "GET",
          body: keys ? JSON.stringify(keys) : undefined,
          headers: { Accept: `${XLSX_TYPE}, application/json`, "X-Export-Report": "1", ...(keys ? { "Content-Type": "application/json" } : {}) },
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
        setReport(`Izvezeno ${result.count} od ${result.count + result.held.length}. Zadržano: ${result.held.length}.`);
      } else if (response.ok && contentType.includes(XLSX_TYPE)) {
        blob = await response.blob();
        filename = response.headers.get("Content-Disposition")?.match(/filename="([^"]+\.xlsx)"/)?.[1] ?? "IMPORT-ELKO.xlsx";
      } else {
        throw new Error("Excel nije preuzet. Server trenutno nije dostupan. Pokušajte ponovo.");
      }

      if (!blob.size) throw new Error("Preuzeta datoteka je prazna. Pokušajte ponovo.");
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
      router.refresh();
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => exportOrders()}
        disabled={!ready || pending || keys?.length === 0}
        aria-busy={!ready || pending}
        aria-label={!ready ? "Učitavam Excel" : pending ? "Pripremam Excel" : label}
        title={label}
        className="inline-flex h-10 w-44 max-w-full items-center justify-center gap-2 rounded-lg border border-emerald-300/20 bg-emerald-400/10 px-3 text-sm font-medium text-emerald-200 transition hover:bg-emerald-400/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/60 disabled:cursor-wait disabled:opacity-70"
      >
        {!ready || pending ? <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /> : <Download className="h-4 w-4 shrink-0" aria-hidden="true" />}
        <span className="whitespace-nowrap text-sm">{!ready ? "Učitavam…" : pending ? "Pripremam Excel…" : keys ? "Excel dopuna" : "Excel do 08:00"}</span>
      </button>
      {error ? <p role="alert" className="order-last basis-full text-sm text-red-200 sm:max-w-72">{error}</p> : null}
      {report ? <p role="alert" className="order-last basis-full text-sm text-amber-200">{report}</p> : null}
      {download ? (
        <p role="status" className="order-last basis-full text-sm text-emerald-200 sm:max-w-72">
          Preuzimanje pokrenuto. <a href={download.url} download={download.filename} className="underline underline-offset-2">Preuzmi ponovo</a>
        </p>
      ) : null}
    </>
  );
}
