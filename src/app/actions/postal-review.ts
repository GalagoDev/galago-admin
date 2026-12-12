"use server";

import { redirect } from "next/navigation";
import { isAuthenticated } from "@/lib/auth";
import { getOrdersSheetRows } from "@/lib/google-sheets";
import { getOperationalExportWindow } from "@/lib/order-workday";
import { exportPlan } from "@/lib/order-exports";
import { getLatestSheetDateLabel } from "@/lib/sheet-dates";
import { runPostalBatch } from "@/lib/auto-postal-batch";

export async function autoPostalAction(exportCycle: boolean) {
  if (!await isAuthenticated()) redirect("/login");
  try {
    const rows = await getOrdersSheetRows({fresh:true});
    const date = getLatestSheetDateLabel(rows), window = getOperationalExportWindow();
    const plan = exportPlan(rows,window);
    const selected = plan.reviewable.filter(r=>plan.pending.includes(r) || (exportCycle ? plan.cycle.includes(r) : r.dateLabel === date));
    await runPostalBatch(selected, rows);
    return { ok:true };
  } catch { return { ok:false }; }
}
