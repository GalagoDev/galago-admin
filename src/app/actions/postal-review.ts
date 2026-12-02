"use server";

import { redirect } from "next/navigation";
import { isAuthenticated } from "@/lib/auth";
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
