"use server";
import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/auth";
import { runExpressPilot } from "@/lib/expressone-pilot";
import { pilotDir, pilotKey } from "@/lib/expressone-pilot-storage";

export async function testPilot() {
  if (!await requireAuth()) redirect("/login");
  let failed=false;
  try { await runExpressPilot(pilotDir,pilotKey()); } catch { failed=true; }
  redirect("/orders/express-one"+(failed?"?error=pilot":""));
}
