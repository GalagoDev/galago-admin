/* eslint-disable @typescript-eslint/no-require-imports -- Isolated HTTP contract tests. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  return resolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, parent, ...rest);
};
Module._extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, file);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "galago-bazzar-tests-"));
process.env.STORAGE_DIR = temp;
process.env.ANANAS_SYNC_SECRET = "admin-test-secret";
const token = "x".repeat(43);
const data = path.join(temp, "data");
fs.mkdirSync(data);
fs.writeFileSync(path.join(data, "bazzar-withdrawal-secret"), token);
const route = require("../src/app/api/integrations/bazzar/feed.xml/route.ts");
const status = require("../src/app/api/integrations/bazzar/status/route.ts");
const url = "https://example.invalid/api/integrations/bazzar/feed.xml";
let calls = 0;
global.fetch = async () => { calls++; throw new Error("Unexpected network access"); };

(async () => {
  assert.equal((await route.GET(new Request(url))).status, 401);
  assert.equal((await route.GET(new Request(url + "?token=invalid"))).status, 401);
  for (const enabled of ["true", "false"]) {
    process.env.BAZZAR_FEED_ENABLED = enabled;
    const result = await route.GET(new Request(url + "?token=" + token));
    assert.equal(result.status, 200);
    assert.match(result.headers.get("content-type"), /application\/xml/);
    assert.match(result.headers.get("cache-control"), /no-store/);
    assert.equal(await result.text(), '<?xml version="1.0" encoding="utf-8"?>\n<products></products>\n');
  }
  const response = await status.GET(new Request(url, { headers: { "x-integration-secret": "admin-test-secret" } }));
  assert.deepEqual(await response.json(), { ok: true, enabled: false, offerCount: 0, feedUrl: null });
  assert.equal(calls, 0);
  console.log("Bazzar withdrawal verified: no offers, no network access.");
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  fs.rmSync(temp, { recursive: true });
});
