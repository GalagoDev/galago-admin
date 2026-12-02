"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isAuthenticated } from "@/lib/auth";
import { confirmSheetPostal } from "@/lib/google-orders";
import { getOrdersSheetRows, isActiveOrderRow } from "@/lib/google-sheets";
import { getOperationalExportWindow, isOrderInOperationalExportWindow } from "@/lib/order-workday";
import { getLatestSheetDateLabel } from "@/lib/sheet-dates";
import { runPostalBatch } from "@/lib/auto-postal-batch";

export async function autoPostalAction(exportCycle: boolean) {
  if (!await isAuthenticated()) redirect("/login");
  try {
    const rows = await getOrdersSheetRows({fresh:true});
    const date = getLatestSheetDateLabel(rows), window = getOperationalExportWindow();
    const selected = rows.filter(isActiveOrderRow).filter(r=>exportCycle ? isOrderInOperationalExportWindow(r,window) : r.dateLabel === date);
    await runPostalBatch(selected, rows);
    return { ok:true };
  } catch { return { ok:false }; }
}

export async function confirmPostalAction(data: FormData) {
  if (!await isAuthenticated()) redirect("/login");
  const url = data.get("view") === "export" ? "/orders?view=export&" : "/orders?";
  try {
    await confirmSheetPostal(String(data.get("stamp") || ""), String(data.get("zip") || "").trim());
  } catch {
    redirect(url + "refresh=1&error=postal#postal-review");
  }
  revalidatePath("/orders");
  redirect(url + "refresh=1&postal=saved#postal-review");
}
