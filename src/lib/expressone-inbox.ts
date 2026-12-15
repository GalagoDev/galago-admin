import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { CompactEncrypt, importSPKI } from "jose";
import { readScans, saveScans } from "./delivery-events.ts";

const maxBytes = 256 * 1024;
const retentionMs = 30 * 24 * 60 * 60_000;
const reply = (status: number) => Response.json({ ok: status === 200 }, {
  status, headers: { "Cache-Control": "no-store", ...(status === 401 && { "WWW-Authenticate": "Bearer" }) },
});

async function readPayload(request: Request) {
  if (Number(request.headers.get("content-length")) > maxBytes) return reply(413);
  const reader = request.body?.getReader();
  if (!reader) return reply(400);
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return reply(413);
      }
      chunks.push(value);
    }
    const body = Buffer.concat(chunks);
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (payload === null || typeof payload !== "object") return reply(422);
    return body;
  } catch {
    return reply(400);
  }
}

// Ingestion and the minimal tracking index commit together. No order writes or email here.
export async function receiveExpressOne(request: Request, directory: string) {
  const auth = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
  if (!auth) return reply(401);
  try {
    const config = JSON.parse(readFileSync(path.join(directory, "receiver.json"), "utf8"));
    if (!/^[a-f0-9]{64}$/.test(config.tokenSha256)) return reply(503);
    const supplied = createHash("sha256").update(auth[1]).digest();
    if (!timingSafeEqual(supplied, Buffer.from(config.tokenSha256, "hex"))) return reply(401);
    if (!/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) return reply(415);
    const body = await readPayload(request);
    if (body instanceof Response) return body;

    const key = await importSPKI(config.publicKey, "RSA-OAEP-256");
    const sealed = await new CompactEncrypt(new Uint8Array(body))
      .setProtectedHeader({ alg: "RSA-OAEP-256", enc: "A256GCM" }).encrypt(key);
    const digest = createHash("sha256").update(body).digest();
    const scans = readScans(JSON.parse(new TextDecoder().decode(body)));
    const db = new Database(path.join(directory, "inbox.sqlite"), { timeout: 3000 });
    try {
      db.pragma("synchronous = FULL");
      db.pragma("max_page_count = 65536");
      db.exec(`CREATE TABLE IF NOT EXISTS receipts (
        digest BLOB PRIMARY KEY, received_at INTEGER NOT NULL, sealed TEXT NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS receipts_time ON receipts(received_at)`);
      const now = Date.now();
      db.transaction(() => {
        db.prepare("DELETE FROM receipts WHERE received_at < ?").run(now - retentionMs);
        db.prepare("INSERT INTO receipts (digest, received_at, sealed) VALUES (?, ?, ?) ON CONFLICT(digest) DO NOTHING")
          .run(digest, now, sealed);
        saveScans(db,scans);
      }).immediate();
    } finally {
      db.close();
    }
    return reply(200);
  } catch {
    // Do not expose bodies, authentication headers or storage paths. Failures need a retry.
    return reply(503);
  }
}
