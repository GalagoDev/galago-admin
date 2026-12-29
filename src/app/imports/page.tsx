import { redirect } from "next/navigation";
import { isAuthenticated } from "@/lib/auth";
import { getImportsOverview } from "@/lib/import-payments";
import { syncImportReceipts } from "@/lib/import-payments-sync";
import { ImportsPanel } from "@/components/imports-panel";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function ImportsPage() {
  if (!await isAuthenticated()) redirect("/login");
  const checked = await syncImportReceipts();
  return <ImportsPanel initial={getImportsOverview()} receiptError={!checked} />;
}
