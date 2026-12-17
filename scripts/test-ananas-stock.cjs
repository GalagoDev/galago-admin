"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Exercises the standalone CommonJS cron. */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const { DatabaseSync } = require("node:sqlite");
const { runStockSync, sixHourSlot, openState } = require("./run-ananas-stock.cjs");
const { mapShopifyProductToAnanas } = require("../src/lib/ananas-mapping.ts");
const bedlyFilename = path.resolve(__dirname, "../src/lib/bedly-ananas.ts");
const bedlyModule = new Module(bedlyFilename, module);
bedlyModule.filename = bedlyFilename;
bedlyModule.require = request => {
  if (request === "@/lib/ananas-nalto") return { getNaltoStock() { throw new Error("Unexpected warehouse read"); } };
  if (request === "@/lib/db") return { getDb() { throw new Error("Fixture must not access production database"); } };
  return require(request);
};
bedlyModule._compile(ts.transpileModule(fs.readFileSync(bedlyFilename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, bedlyFilename);
const { mapBedlySource, BEDLY_ANANAS_PRODUCTS } = bedlyModule.exports;
const stockFilename = path.resolve(__dirname, "../src/lib/ananas-nalto.ts");
const stockModule = new Module(stockFilename, module);
stockModule.filename = stockFilename;
stockModule.require = request => request.startsWith("@/") ? {} : require(request);
stockModule._compile(ts.transpileModule(fs.readFileSync(stockFilename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, stockFilename);
const { parseNaltoStock, withNaltoStock } = stockModule.exports;

function testNaltoWarehouse() {
  const parse = stocks => parseNaltoStock(JSON.stringify({
    companyId: "test", stocks: stocks.map(row => ({ ananasBooked: 0, ...row })),
  }), "test").stock;
  const sango = { code: "41", name: "Ormar Sango", quantity: 84 };
  assert.throws(() => parse([sango, sango]), /duplicate/);
  assert.throws(() => parse([{ ...sango, name: "Other" }]), /identity/);
  assert.throws(() => parse([{ ...sango, quantity: null }]), /Invalid/);
  assert.throws(() => parseNaltoStock('{"companyId":"wrong","stocks":[]}', "test"), /Invalid/);
  const stock = parse([sango, { code: "22", name: "Komoda MARA orah", quantity: -1 }]);
  assert.equal(stock.get("22"), 0);
  const inputs = [product(47067298398293, 98), product(42747065204821, 127),
    product(42747065368661, 96), product(42736368025685, 24), product(42736373923925, 68),
    product(46673383260245, 4)];
  inputs[5].variants[0].barcode = null;
  assert.throws(() => withNaltoStock(inputs, stock), /Missing Nalto/);
  stock.set("9", 185);
  stock.set("2", 24);
  stock.set("18", 68);
  const rows = withNaltoStock(inputs, stock).map(p => p.variants[0]);
  assert.equal(rows[0].inventory_quantity, 84);
  assert.equal(rows[1].inventory_quantity + rows[2].inventory_quantity, 185);
  assert.deepEqual(rows.slice(3).map(v => v.inventory_quantity), [20, 64, 4]);
  assert.equal(rows[5].barcode, "2033832602454");
}

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE ananas_product_links (
    shopify_variant_id TEXT PRIMARY KEY, ean TEXT, ananas_product_id INTEGER,
    merchant_inventory_id INTEGER, last_inventory INTEGER, last_base_price REAL DEFAULT 99,
    last_discount_price REAL DEFAULT 79, last_catalog_hash TEXT DEFAULT 'keep',
    sync_status TEXT DEFAULT 'error', last_error TEXT DEFAULT 'price warning',
    last_synced_at TEXT, updated_at TEXT
  )`);
  db.transaction = operation => {
    const run = () => {
      db.exec("BEGIN IMMEDIATE");
      try { const value = operation(); db.exec("COMMIT"); return value; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    };
    run.immediate = run;
    return run;
  };
  return db;
}

function product(id, stock, ean = String(id).padStart(13, "2")) {
  return { id: id + 1000, title: `Product ${id}`, status: "active", vendor: "Galago.ba",
    body_html: "<p>Complete description</p>", image: { src: "https://example.org/product.jpg" },
    variants: [{ id, inventory_item_id: id + 500, inventory_tracked: true,
      inventory_quantity: stock, barcode: ean, price: "79.00", compare_at_price: "99.00", sku: String(id), weight: 2 }],
  };
}

function harness() {
  const db = database();
  const galago = [product(11, 4), product(12, 0)];
  const config = BEDLY_ANANAS_PRODUCTS[1];
  const bedlySource = { id: config.productId, title: "Cloud", handle: config.handle,
    description: "Two comfortable pillows", images: ["https://example.org/cloud.jpg"],
    variants: [{ id: config.variantId, price: 4900, compare_at_price: null, weight: 0, available: true }],
  };
  let physicalPillows = 8;
  const sequence = [];
  const responses = new Map();
  const calls = [];
  const runtime = {
    db, now: () => Date.parse("2026-12-02T12:15:00Z"),
    products: async source => {
      sequence.push(`read-${source}`);
      if (source === "galago") return galago;
      return [mapBedlySource(config, bedlySource, { sku: config.inventorySku,
        name: config.inventoryName, quantity: physicalPillows, active: 1 })];
    },
    map: p => mapShopifyProductToAnanas(p),
    syncBedlyOrders: async force => { assert.equal(force, true); sequence.push("bedly-orders"); physicalPillows = 6; },
    getAnanasProducts: async ({ eans }) => [...responses.values()].filter(row => eans.includes(row.ean)),
    updateAnanasProducts: async payloads => {
      for (const payload of payloads) assert.deepEqual(Object.keys(payload).sort(), ["id", "stockLevel"]);
      calls.push(...payloads);
      return payloads.map(payload => ({ myProductId: payload.id, status: "SUCCESS", errors: [] }));
    },
  };
  function add(p, remoteId, stock, savedId = remoteId) {
    const item = runtime.map(p)[0];
    db.prepare("INSERT INTO ananas_product_links (shopify_variant_id,ean,ananas_product_id,last_inventory) VALUES (?,?,?,?)")
      .run(item.shopifyVariantId, item.importProduct.ean, savedId, 999);
    responses.set(item.importProduct.ean, { id: remoteId, ean: item.importProduct.ean, sku: item.importProduct.sku, stockLevel: stock });
  }
  galago.forEach((p, i) => add(p, 101 + i, 7));
  add(mapBedlySource(config, bedlySource, { sku: config.inventorySku,
    name: config.inventoryName, quantity: physicalPillows, active: 1 }), 103, 4);
  return { runtime, db, galago, calls, sequence, responses, add };
}

async function main() {
  testNaltoWarehouse();
  assert.equal(sixHourSlot(new Date("2026-12-02T05:00:00Z")), "2026-12-02T06");
  assert.equal(sixHourSlot(new Date("2026-07-02T04:00:00Z")), "2026-07-02T06");
  assert.equal(sixHourSlot(new Date("2026-12-01T23:00:00Z")), "2026-12-02T00");
  assert.equal(sixHourSlot(new Date("2026-10-25T00:30:00Z")), sixHourSlot(new Date("2026-10-25T01:30:00Z")));

  const basic = harness();
  const first = await runStockSync(basic.runtime);
  assert.equal(first.ok, true);
  assert.deepEqual(basic.calls.map(p => p.stockLevel), [4, 0, 3], "Cloud deducts orders before dividing physical pillows into pairs");
  assert.ok(basic.sequence.indexOf("bedly-orders") < basic.sequence.indexOf("read-bedly"));
  const saved = basic.db.prepare("SELECT * FROM ananas_product_links WHERE shopify_variant_id='11'").get();
  assert.equal(saved.last_inventory, 4);
  assert.equal(saved.last_base_price, 99);
  assert.equal(saved.last_discount_price, 79);
  assert.equal(saved.last_catalog_hash, "keep");
  assert.equal(saved.last_error, "price warning");
  assert.equal((await runStockSync(basic.runtime)).skipped, "already-succeeded");
  assert.equal(basic.calls.length, 3);
  assert.equal((await runStockSync(basic.runtime, { force: true })).ok, true);

  const partial = harness();
  partial.runtime.updateAnanasProducts = async payloads => payloads.map(p => ({ myProductId: p.id,
    status: p.id === 101 ? "FAIL" : "SUCCESS", errors: p.id === 101 ? ["Stock rejected"] : [] }));
  const failed = await runStockSync(partial.runtime);
  assert.equal(failed.ok, false);
  assert.equal(partial.db.prepare("SELECT last_inventory FROM ananas_product_links WHERE shopify_variant_id='11'").get().last_inventory, 999);
  assert.equal(partial.db.prepare("SELECT last_inventory FROM ananas_product_links WHERE shopify_variant_id='12'").get().last_inventory, 0);
  partial.runtime.updateAnanasProducts = async payloads => payloads.map(p => ({ myProductId: p.id, status: "SUCCESS" }));
  assert.equal((await runStockSync(partial.runtime)).ok, true, "Failed slots retry without force");

  const stale = harness();
  const state = openState(stale.db);
  const stamp = stale.runtime.now();
  const slot = sixHourSlot(new Date(stamp));
  assert.equal(state.claim(slot, "old-owner", stamp - 31 * 60_000, false), null);
  assert.equal((await runStockSync(stale.runtime)).ok, true);
  assert.throws(() => state.finish(slot, "old-owner", { ok: true }, stamp), /lease/);
  const busy = harness();
  const busyState = openState(busy.db);
  busyState.claim("previous-slot", "active-owner", stamp, false);
  assert.equal((await runStockSync(busy.runtime, { force: true })).skipped, "already-running");
  assert.equal(busy.calls.length, 0);

  const outage = harness();
  const originalProducts = outage.runtime.products;
  outage.runtime.products = async source => { if (source === "galago") throw new Error("Shopify unavailable"); return originalProducts(source); };
  assert.equal((await runStockSync(outage.runtime)).ok, false);
  assert.deepEqual(outage.calls, [{ id: 103, stockLevel: 3 }]);

  const missing = harness();
  missing.galago.push(product(13, 8, null));
  const missingResult = await runStockSync(missing.runtime);
  assert.equal(missingResult.ok, true);
  assert.equal(missingResult.sources[0].skipped.length, 1);
  const unlisted = product(14, 8);
  missing.galago.push(unlisted);
  const unlistedItem = missing.runtime.map(unlisted)[0];
  missing.db.prepare("INSERT INTO ananas_product_links (shopify_variant_id,ean) VALUES (?,?)").run("14", unlistedItem.importProduct.ean);
  assert.equal((await runStockSync(missing.runtime, { force: true })).sources[0].unlisted.length, 1);

  const staleMapping = harness();
  staleMapping.db.prepare("UPDATE ananas_product_links SET ananas_product_id=777 WHERE shopify_variant_id='11'").run();
  await runStockSync(staleMapping.runtime);
  assert.equal(staleMapping.calls[0].id, 101);
  assert.equal(staleMapping.db.prepare("SELECT ananas_product_id FROM ananas_product_links WHERE shopify_variant_id='11'").get().ananas_product_id, 101);

  const mismatch = harness();
  mismatch.responses.values().next().value.sku = "different-product";
  assert.equal((await runStockSync(mismatch.runtime)).ok, false);
  assert.ok(!mismatch.calls.some(p => p.id === 101));
  const missingResponse = harness();
  missingResponse.runtime.updateAnanasProducts = async () => [];
  assert.equal((await runStockSync(missingResponse.runtime)).ok, false);
  console.log("Ananas stock worker checks passed: stock-only payloads, source isolation, Bedly pairs/order deductions, leases, retries, six-hour/DST slots and live EAN identity.");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
