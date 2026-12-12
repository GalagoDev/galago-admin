import { getDb } from "@/lib/db";
import { getOrdersSheetRows } from "@/lib/google-sheets";
import { exportPlan } from "@/lib/order-exports";
import { getOperationalExportWindow, getTargetWorkdayLabel } from "@/lib/order-workday";
import { needsPostalReview, runPostalBatch } from "@/lib/auto-postal-batch";
import { POSTAL_BATCH_SIZE } from "@/lib/postal-automation";
import { deliveryDirectory } from "@/lib/postal-directory";

const MINUTE = 60_000;

export async function runPostalSweep(now = new Date()) {
  const db = getDb();
  // Multiple Next processes share one schedule. A crashed process loses its lease.
  db.exec(`CREATE TABLE IF NOT EXISTS postal_sync (
    id INTEGER PRIMARY KEY, next_at INTEGER NOT NULL, retry_at INTEGER NOT NULL, last_ok INTEGER
  ); INSERT OR IGNORE INTO postal_sync(id,next_at,retry_at) VALUES (1,0,0)`);
  const start = now.getTime();
  const lease = start + 10 * MINUTE;
  const claim = db.prepare("UPDATE postal_sync SET next_at=? WHERE id=1 AND next_at<=? RETURNING retry_at")
    .get(lease, start) as {retry_at:number} | undefined;
  if (!claim) return;
  const retry = claim.retry_at <= start;
  const [rows] = await Promise.all([getOrdersSheetRows({fresh:true}), deliveryDirectory()]);
  const plan = exportPlan(rows, getOperationalExportWindow(now));
  const target = getTargetWorkdayLabel(now);
  const open = new Set([...plan.pending, ...plan.cycle]);
  const selected = plan.reviewable.filter(r => (open.has(r) || r.dateLabel === target) && needsPostalReview(r,retry));
  let failed = false;
  for (let i = 0; i < selected.length; i += POSTAL_BATCH_SIZE) {
    try {
      await runPostalBatch(selected.slice(i,i+POSTAL_BATCH_SIZE), rows, retry);
    } catch { failed = true; }
  }
  if (failed) throw new Error("Postal sweep incomplete");
  db.prepare("UPDATE postal_sync SET last_ok=?,retry_at=? WHERE id=1 AND next_at=?")
    .run(start, retry ? start + 180 * MINUTE : claim.retry_at, lease);
}

export function startPostalScheduler() {
  const tick = () => runPostalSweep().catch(() => console.warn("Postal sweep deferred; will retry automatically."));
  setTimeout(tick, 3000).unref();
  setInterval(tick, MINUTE).unref();
}
