import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getImportPaymentsConfig } from "@/lib/import-payments-config";
import { runImportProcess } from "@/lib/import-process";
import { ensureStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A notification can only wake the stock worker. All quantities and merchant
// identities come from fresh server-side reads, never from a request body.
export async function POST(request: Request) {
  const stamp = request.headers.get("x-nalto-time") ?? "";
  const signature = request.headers.get("x-nalto-signature") ?? "";
  const deny = () => new Response(null, { status: 401 });
  if (!/^\d{10}$/.test(stamp) || Math.abs(Date.now() / 1000 - Number(stamp)) > 60
    || !/^[a-f0-9]{64}$/.test(signature)) return deny();
  try {
    const config = getImportPaymentsConfig();
    if (!config) return deny();
    const key = readFileSync(path.resolve(config.appPath, "../ananas-stock/wake.key"), "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(key)) return deny();
    const expected = createHmac("sha256", key).update("nalto-stock:" + stamp).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return deny();

    const { root } = ensureStorage();
    const raw = await runImportProcess("/opt/alt/alt-nodejs22/root/usr/bin/node", [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", path.join(root, "scripts/run-ananas-stock.cjs"),
      "--root", path.resolve(root, "../hbuilds"), "--threshold",
    ], {
      timeout: 310_000, maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, NODE_ENV: "production", HOME: process.env.HOME },
    });
    const result = JSON.parse(raw);
    return new Response(null, { status: result.ok && !result.skipped ? 204 : 503 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
