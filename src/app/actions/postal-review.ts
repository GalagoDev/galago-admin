"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isAuthenticated } from "@/lib/auth";
import { confirmSheetPostal } from "@/lib/google-orders";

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
