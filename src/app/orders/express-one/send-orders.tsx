"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Send } from "lucide-react";
import { submitOrders } from "./actions";

export function SendOrders({token,count,amount}:{token:string;count:number;amount:string}) {
  const [busy,start]=useTransition();
  const [accepted,setAccepted]=useState(0);
  const router=useRouter();
  function send() {
    if(!window.confirm(`Kreirati pošiljke u Express One?\nNarudžbi: ${count}\nOtkupnina: ${amount} KM\n\nEtikete se potvrđuju zasebno.`)) return;
    start(async()=>{
      let next=token;
      try {
        while(next) {
          const result=await submitOrders(next);
          if(result.error || !result.sent) {
            router.replace("/orders/express-one?error="+(result.error||"dispatch"));
            router.refresh();
            return;
          }
          setAccepted(n=>n+(result.sent||0));
          next=result.next||"";
        }
        router.replace("/orders/express-one");
        router.refresh();
      } catch {
        router.replace("/orders/express-one?error=dispatch");
        router.refresh();
      }
    });
  }
  return <button type="button" onClick={send} disabled={busy || count===0}
    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-sky-300 px-4 text-sm font-semibold text-black disabled:opacity-60">
    {busy?<><LoaderCircle className="animate-spin" size={16}/>Slanje {accepted}/{count}</>:<><Send size={16}/>Pošalji u Express One ({count})</>}
  </button>;
}
