"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, RotateCw } from "lucide-react";
import { autoPostalAction } from "@/app/actions/postal-review";

export function AutoPostalProgress({ batchKey, count, exportCycle }: { batchKey:string; count:number; exportCycle:boolean }) {
  const router = useRouter();
  const request = useRef<{key:string; work:ReturnType<typeof autoPostalAction>} | null>(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    const key = batchKey + ":" + exportCycle + ":" + retry;
    if (request.current?.key !== key) request.current = { key, work:autoPostalAction(exportCycle) };
    request.current.work.then(result => {
      if (!live) return;
      if (result.ok) router.refresh();
      else setError(true);
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [batchKey,exportCycle,retry,router]);
  return <div role="status" className="mt-3 flex items-center gap-2 text-sm text-neutral-300">
    {error ? <><span>Automatska provjera privremeno nije dostupna.</span><button type="button" onClick={()=>{setError(false);setRetry(n=>n+1);}} className="inline-flex items-center gap-1 text-sky-200"><RotateCw size={15}/>Pokušaj ponovo</button></> :
      <><LoaderCircle className="animate-spin" size={16}/> Automatski provjeravam ZIP: {count}</>}
  </div>;
}
