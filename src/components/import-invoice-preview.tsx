"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, RefreshCw, Scan, ZoomIn, ZoomOut } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";

const control = "inline-flex size-8 sm:size-9 shrink-0 items-center justify-center rounded text-neutral-200 hover:bg-white/10 focus-visible:outline-sky-300 disabled:pointer-events-none disabled:opacity-30";

function InvoicePage({ pdf, page, zoom }: { pdf: PDFDocumentProxy; page: number; zoom: number }) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(frame.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!width) return;
    let disposed = false;
    let task: RenderTask | undefined;
    const target = canvas.current!;
    async function render() {
      const sheet = await pdf.getPage(page);
      if (disposed) return;
      const size = sheet.getViewport({scale:1});
      const scale = Math.min(width, 900) / size.width * zoom / 100;
      const viewport = sheet.getViewport({scale});
      // Bound the backing bitmap on high-density phones and oversized pages.
      const ratio = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(viewport.width, viewport.height),
        Math.sqrt(8_000_000 / (viewport.width * viewport.height)));
      target.width = Math.floor(viewport.width * ratio);
      target.height = Math.floor(viewport.height * ratio);
      target.style.width = Math.floor(viewport.width) + "px";
      target.style.height = Math.floor(viewport.height) + "px";
      task = sheet.render({canvas:target, viewport, transform:[ratio,0,0,ratio,0,0]});
      await task.promise;
      if (!disposed) setStatus("ready");
    }
    render().catch(() => { if (!disposed) setStatus("error"); });
    return () => { disposed = true; task?.cancel(); };
  }, [pdf, page, zoom, width]);

  return <div ref={frame} className="relative max-h-[70dvh] min-h-32 overflow-auto bg-black/30">
    {status==="loading" && <LoaderCircle aria-label="Učitavanje stranice" className="absolute left-1/2 top-12 animate-spin text-sky-300"/>}
    {status==="error" && <p role="alert" className="p-4 text-sm text-amber-200">Pregled stranice nije dostupan.</p>}
    <canvas ref={canvas} role="img" aria-label={"Stranica fakture " + page}
      className={status==="ready" ? "mx-auto block max-w-none bg-white" : "invisible absolute"}/>
  </div>;
}

export function ImportInvoicePreview({ fileId }: { fileId: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let disposed = false;
    let task: PDFDocumentLoadingTask | undefined;
    async function load() {
      // Ship PDF.js and its matching worker as local assets; the library is already bundled.
      const url = new URL("pdfjs-dist/legacy/build/pdf.min.mjs", import.meta.url).href;
      const reader: typeof import("pdfjs-dist") = await import(/* webpackIgnore: true */ url);
      if (disposed) return;
      reader.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).href;
      task = reader.getDocument({url:"/api/imports/invoice/"+fileId, isEvalSupported:false});
      const doc = await task.promise;
      if (!disposed) setPdf(doc);
    }
    load().catch((error) => {
      if (!disposed) {
        if (process.env.NODE_ENV === "development") console.warn("PDF preview:", error);
        setFailed(true);
      }
    });
    return () => { disposed = true; void task?.destroy(); };
  }, [fileId, attempt]);

  return <section aria-label="Pregled fakture" className="mb-4 min-w-0 overflow-hidden rounded-md border border-white/10">
    {failed ? <div className="flex items-center justify-center gap-2 p-4 text-sm text-amber-200">
      Pregled fakture nije dostupan.
      <button type="button" className={control} aria-label="Pokušaj ponovo" title="Pokušaj ponovo" onClick={()=>{setFailed(false);setAttempt(n=>n+1);}}><RefreshCw size={16}/></button>
    </div> : !pdf ? <div className="grid h-32 place-items-center"><LoaderCircle className="animate-spin text-sky-300" aria-label="Učitavanje fakture"/></div> : <>
      <div className="flex flex-wrap items-center justify-between gap-1 border-b border-white/10 bg-white/5 p-1 text-xs tabular-nums">
        <div className="flex items-center">
          <button type="button" className={control} disabled={page===1} aria-label="Prethodna stranica" title="Prethodna stranica" onClick={()=>setPage(page-1)}><ChevronLeft size={17}/></button>
          <span className="min-w-9 text-center" aria-live="polite">{page} / {pdf.numPages}</span>
          <button type="button" className={control} disabled={page===pdf.numPages} aria-label="Sljedeća stranica" title="Sljedeća stranica" onClick={()=>setPage(page+1)}><ChevronRight size={17}/></button>
        </div>
        <div className="flex items-center">
          <button type="button" className={control} disabled={zoom<=50} aria-label="Smanji" title="Smanji" onClick={()=>setZoom(zoom-25)}><ZoomOut size={16}/></button>
          <span className="min-w-9 text-center">{zoom}%</span>
          <button type="button" className={control} disabled={zoom>=300} aria-label="Povećaj" title="Povećaj" onClick={()=>setZoom(zoom+25)}><ZoomIn size={16}/></button>
          <button type="button" className={control} disabled={zoom===100} aria-label="Vrati veličinu" title="Vrati veličinu" onClick={()=>setZoom(100)}><Scan size={16}/></button>
        </div>
      </div>
      <InvoicePage key={page} pdf={pdf} page={page} zoom={zoom}/>
    </>}
  </section>;
}
