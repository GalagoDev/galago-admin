import "server-only";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { carrierDirectory, type Place } from "@/lib/expressone-pilot";
import { pilotKey } from "@/lib/expressone-pilot-storage";
import { ensureStorage } from "@/lib/storage";

const HOUR = 3_600_000;
let cached: { until: number; data: Promise<Place[]> } | undefined;

function usable(rows: Place[]) {
  return Array.isArray(rows) && rows.length >= 500 &&
    rows.every(r => typeof r?.name === "string" && r.name.trim() && /^\d{5}$/.test(r.zip));
}

async function load() {
  const file = path.join(ensureStorage().data, "expressone-delivery-places.json");
  let fallback: Place[] | undefined;
  try {
    const age = Date.now() - fs.statSync(file).mtimeMs;
    const places: Place[] = JSON.parse(fs.readFileSync(file, "utf8"));
    if (usable(places) && age < 7*24*HOUR) {
      if (age < HOUR) return places;
      fallback = places;
    }
  } catch { /* First run or unreadable snapshot. */ }
  try {
    // Only fetch /places. No customer data is sent to the test service.
    const places = await carrierDirectory(pilotKey());
    if (!usable(places)) throw new Error("Incomplete directory");
    const temp = file + "." + randomUUID();
    try {
      fs.writeFileSync(temp, JSON.stringify(places), {mode:0o600});
      fs.renameSync(temp, file);
    } catch { /* The live response can still be used. */ }
    return places;
  } catch {
    if (fallback) return fallback;
    throw new Error("Imenik Express One nije dostupan.");
  }
}

export function deliveryDirectory() {
  if (!cached || Date.now() >= cached.until) {
    cached = { until: Date.now() + HOUR, data: load().catch(err => { cached = undefined; throw err; }) };
  }
  return cached.data;
}
