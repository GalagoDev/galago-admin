"use server";
import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/auth";
import { runExpressPilot } from "@/lib/expressone-pilot";
import { pilotDir, pilotKey } from "@/lib/expressone-pilot-storage";
import { ExpressValidation, installLiveKey, liveClient } from "@/lib/expressone-live";
import { commitDispatch, confirmation, createDispatch, dispatchHistory, reconcileDispatch } from "@/lib/expressone-dispatch";
import { prepareExpressCycle } from "@/lib/expressone-preparation";
import { getOperationalExportWindow } from "@/lib/order-workday";
import { isActiveOrderRow } from "@/lib/google-sheets";
import { courierOrderKey } from "@/lib/courier-status";

export async function testPilot() {
  if (!await requireAuth()) redirect("/login");
  let failed=false;
  try { await runExpressPilot(pilotDir,pilotKey()); } catch { failed=true; }
  redirect("/orders/express-one"+(failed?"?error=pilot":""));
}

const page="/orders/express-one";
export async function connectAccount(form:FormData) {
  if (!await requireAuth()) redirect("/login");
  try {
    await installLiveKey(String(form.get("key")||"").trim());
  } catch {
    redirect(page+"?error=account");
  }
  redirect(page);
}

export async function submitOrders(token:string) {
  if (!await requireAuth()) redirect("/login");
  try {
    const [client,{period,ready}]=await Promise.all([liveClient(),prepareExpressCycle()]);
    if (!ready.length || confirmation(period.marker,client,ready)!==token) return {error:"changed"};
    const group=ready.slice(0,6);
    for(const row of group) await createDispatch(row,client,period.marker);
    const remaining=ready.slice(group.length);
    return {sent:group.length,next:remaining.length ? confirmation(period.marker,client,remaining) : ""};
  } catch(error) {
    return {error:error instanceof ExpressValidation ? "rejected" : "dispatch"};
  }
}

export async function checkShipment(form:FormData) {
  if (!await requireAuth()) redirect("/login");
  try {
    await reconcileDispatch(String(form.get("ref")),await liveClient());
  } catch {
    redirect(page+"?error=uncertain");
  }
  redirect(page);
}

export async function printLabels(form:FormData) {
  if (!await requireAuth()) redirect("/login");
  const reprint=form.get("mode")==="reprint";
  const refs=form.getAll("ref").map(String);
  let error="labels";
  try {
    const client=await liveClient();
    if (!reprint) {
      const {rows}=await prepareExpressCycle();
      const current=dispatchHistory(getOperationalExportWindow().marker);
      const active=new Set(rows.filter(isActiveOrderRow).map(courierOrderKey));
      if (refs.some(ref=>!active.has(current.find(r=>r.ref===ref)?.row_key||""))) {
        error="changed";
        throw new Error("Order no longer active");
      }
    }
    await commitDispatch(refs,client,reprint);
  } catch {
    redirect(page+"?error="+error);
  }
  redirect(page);
}
