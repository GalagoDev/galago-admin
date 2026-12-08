import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveRuntimePath } from "@/lib/storage";

export const BAZZAR_RESPONSE_HEADERS = {
  "cache-control": "private, no-store, max-age=0",
  "cdn-cache-control": "no-store",
  "surrogate-control": "no-store",
  "x-robots-tag": "noindex, nofollow, noarchive",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export function verifyWithdrawalToken(value: string | null) {
  if (!value || value.length > 512) return false;
  const storage = resolveRuntimePath(process.env.STORAGE_DIR ?? "storage");
  const key = fs.readFileSync(path.join(storage, "data", "bazzar-withdrawal-secret"), "utf8").trim();
  if (key.length < 32) return false;
  return timingSafeEqual(createHash("sha256").update(value).digest(), createHash("sha256").update(key).digest());
}
