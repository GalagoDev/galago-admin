import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { compactDecrypt, exportSPKI, generateKeyPair } from "jose";
import { receiveExpressOne } from "../src/lib/expressone-inbox.ts";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "expressone-inbox-"));
const token = randomBytes(32).toString("base64url");
const key = await generateKeyPair("RSA-OAEP-256");
const body = JSON.stringify({ shipment: "synthetic-shipment", code: "TOUR" });
const post = async (data, auth = token, type = "application/json") => {
  const request = new Request("https://example.invalid/api/integrations/expressone/webhook", {
    method: "POST", body: data, headers: { "Content-Type": type, Authorization: "Bearer " + auth },
  });
  const response = await receiveExpressOne(request, directory);
  assert.deepEqual(await response.json(), { ok: response.status === 200 });
  return response.status;
};
try {
  assert.equal(await post(body), 503);
  const config = path.join(directory, "receiver.json");
  fs.writeFileSync(config, JSON.stringify({
    tokenSha256: createHash("sha256").update(token).digest("hex"), publicKey: await exportSPKI(key.publicKey),
  }), { mode: 0o600 });
  assert.equal(await post(body, ""), 401);
  assert.equal(await post(body, randomBytes(32).toString("base64url")), 401);
  assert.equal(await post(body, token, "text/plain"), 415);
  assert.equal(await post("{"), 400);
  assert.equal(await post("null"), 422);
  assert.equal(await post("x".repeat(256 * 1024 + 1)), 413);
  assert.deepEqual(fs.readdirSync(directory), ["receiver.json"]);
  assert.deepEqual(await Promise.all([post(body), post(body)]), [200, 200]);
  assert.equal(await post("[" + body + "]", token, "application/json; charset=utf-8"), 200);
  const file = path.join(directory, "inbox.sqlite");
  const db = new Database(file, { readonly: true });
  const records = db.prepare("SELECT sealed FROM receipts").all();
  db.close();
  assert.equal(records.length, 2);
  assert.ok(!fs.readFileSync(file).includes("synthetic-shipment"));
  const opened = await Promise.all(records.map(async ({sealed}) =>
    Buffer.from((await compactDecrypt(sealed, key.privateKey)).plaintext).toString()));
  assert.deepEqual(opened.sort(), [body, "[" + body + "]"].sort());
  fs.renameSync(file, file + ".backup");
  fs.mkdirSync(file);
  assert.equal(await post(body), 503, "failed persistence must not acknowledge");
  console.log("Express One: bearer authentication, validation, replay, encrypted persistence, decryption and failed-write checks passed.");
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
