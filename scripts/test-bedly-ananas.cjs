/* eslint-disable @typescript-eslint/no-require-imports -- Isolated integration checks. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const resolve = Module._resolveFilename;
const load = Module._load;
Module._resolveFilename = function (request, parent, ...rest) {
  return resolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, parent, ...rest);
};
Module._extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, file);
let naltoStock = new Map();
const links = new Map();
const calls = [];
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/bedly-ananas-orders") return { syncBedlyAnanasOrders: async () => ({}), getBedlyOrderSyncStatus: () => ({}) };
  if (request === "@/lib/ananas-nalto") return {
    getNaltoStock: () => ({ stock: naltoStock, booked: new Map() }),
    ananasStockLevel: require("../src/lib/ananas-nalto.ts").ananasStockLevel,
  };
  if (request === "@/lib/db") return { getDb: () => ({ prepare: () => ({ all: () => [] }) }) };
  if (request === "@/lib/ananas-client") return {
    importAnanasProducts: async (products) => { calls.push({ type: "import", products }); return { id: "test-import" }; },
  };
  if (request === "@/lib/ananas-store") return {
    payloadHash: (data) => JSON.stringify(data),
    upsertAnanasProductLink: (data) => links.set(data.shopifyVariantId, data),
    getAnanasLinkByVariantId: (id) => links.get(id),
    markAnanasCatalogSubmitted: (items) => {
      for (const item of items) links.get(item.variantId).last_catalog_hash = item.catalogHash;
    },
  };
  if (request === "@/lib/shopify-admin") return { getShopifyProductsForAnanas: async () => {
    calls.push({ type: "galago" });
    return [{ id: 1, title: "Galago", body_html: "Opis", images: [{ src: "https://example.com/image.jpg" }],
      variants: [{ id: 2, barcode: "2063413525339", price: 45, inventory_quantity: 3, weight: 1 }] }];
  } };
  return load.call(this, request, parent, isMain);
};
const bedly = require("../src/lib/bedly-ananas.ts");
const { mapShopifyProductToAnanas } = require("../src/lib/ananas-mapping.ts");
const sync = require("../src/lib/ananas-sync.ts");
const [ergo, cloud] = bedly.BEDLY_ANANAS_PRODUCTS;
const fixture = (config) => ({
  id: config.productId, handle: config.handle, title: config.inventoryName, description: "<p>Opis</p>",
  images: ["//cdn.shopify.com/test.jpg"],
  variants: [{ id: config.variantId, price: 4900, compare_at_price: config === ergo ? 9800 : null, weight: 0, available: true }],
});
const row = (config, quantity) => ({ sku: config.inventorySku, name: config.inventoryName, quantity, active: 1 });
const mapped = (config, quantity) => mapShopifyProductToAnanas(bedly.mapBedlySource(config, fixture(config), row(config, quantity)))[0];
const pajamaFixture = (config) => ({
  id: config.productId, handle: config.handle, title: `Pidžama ${config.merchantSkuPrefix}`, description: "<p>Pidžama i markeri.</p>",
  images: ["https://cdn.shopify.com/pajama.jpg"],
  variants: config.variants.map((variant) => ({ id: variant.variantId, title: variant.size, price: 4900, compare_at_price: 6900, weight: 0, available: true })),
});
const pajamas = (config, stock = new Map([["28", 120]])) => mapShopifyProductToAnanas(bedly.mapBedlyPajamaSource(config, pajamaFixture(config), stock));

(async () => {
  const c = mapped(cloud, 298);
  assert.equal(c.importProduct.stockLevel, 149);
  assert.equal(mapped(cloud, 296).importProduct.stockLevel, 148);
  assert.equal(mapped(cloud, 297).importProduct.stockLevel, 148, "never offer a partial two-pillow pack");
  assert.equal(mapped(cloud, 1).importProduct.stockLevel, 0);
  assert.equal(mapped(cloud, -1).importProduct.stockLevel, 0);
  assert.equal(mapped(cloud, 10).importProduct.stockLevel, 0);
  assert.equal(mapped(cloud, 11).importProduct.stockLevel, 5, "threshold applies to physical pillows before pack division");
  assert.equal(mapped(cloud, 20).importProduct.stockLevel, 10, "ten two-pillow packs remain available when twenty physical pillows exist");
  assert.equal(c.importProduct.basePrice, 49);
  assert.equal(c.discount, null);
  assert.equal(c.importProduct.vat, 17);
  assert.equal(c.importProduct.sku, "BEDLY-17-SET2");
  assert.match(c.importProduct.name, /set od 2 jastuka/);
  assert.match(c.shopifyVariantId, /^bedly:/);
  assert.equal(c.importProduct.externalId, c.shopifyVariantId);
  assert.equal(c.shopifyInventoryItemId, null);
  assert.equal(c.importProduct.coverImage, "https://cdn.shopify.com/test.jpg");
  const e = mapped(ergo, 295);
  assert.equal(e.importProduct.stockLevel, 295);
  assert.equal(mapped(ergo, 9).importProduct.stockLevel, 0);
  assert.equal(mapped(ergo, 10).importProduct.stockLevel, 0);
  assert.equal(mapped(ergo, 11).importProduct.stockLevel, 11);
  assert.equal(e.importProduct.basePrice, 98);
  assert.equal(e.discount.discountPrice, 49);
  assert.equal(e.discount.discountPriceCurrency, "BAM");
  assert.notEqual(e.importProduct.ean, c.importProduct.ean);
  for (const code of [e.importProduct.ean, c.importProduct.ean]) {
    assert.match(code, /^20\d{11}$/);
    assert.equal([...code].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10, 0);
  }
  assert.throws(() => bedly.mapBedlySource(ergo, fixture(cloud), row(ergo, 1)), /identity/);
  assert.throws(() => bedly.mapBedlySource(ergo, fixture(ergo), undefined), /mapping/);
  assert.throws(() => bedly.mapBedlySource(ergo, fixture(ergo), row(cloud, 1)), /mapping/);
  assert.throws(() => bedly.mapBedlySource(ergo, fixture(ergo), row(ergo, NaN)), /quantity/);
  const p = fixture(ergo); p.variants.push(p.variants[0]);
  assert.throws(() => bedly.mapBedlySource(ergo, p, row(ergo, 1)), /variants/);
  const inactive = row(cloud, 298); inactive.active = 0;
  assert.equal(bedly.mapBedlySource(cloud, fixture(cloud), inactive).variants[0].inventory_quantity, 0);
  const unavailable = fixture(ergo); unavailable.variants[0].available = false;
  assert.equal(bedly.mapBedlySource(ergo, unavailable, row(ergo, 11)).variants[0].inventory_quantity, 11,
    "Nalto physical stock must not be zeroed by untracked Shopify availability");
  const invalidPrice = fixture(ergo); invalidPrice.variants[0].price = 0;
  assert.throws(() => bedly.mapBedlySource(ergo, invalidPrice, row(ergo, 9)), /price/);
  const [boys, girls] = bedly.BEDLY_ANANAS_PAJAMAS;
  const allPajamas = [...pajamas(boys), ...pajamas(girls)];
  assert.equal(allPajamas.length, 8);
  assert.equal(new Set(allPajamas.map((variant) => variant.importProduct.ean)).size, 8);
  assert.equal(new Set(allPajamas.map((variant) => variant.importProduct.sku)).size, 8);
  for (const item of allPajamas) {
    assert.equal(item.importProduct.stockLevel, 0, "shared code 28 must not be copied to each size");
    assert.equal(item.importProduct.basePrice, 69);
    assert.equal(item.importProduct.category, "Dječije pidžame");
    assert.equal(item.discount.discountPrice, 49);
    assert.equal(item.discount.discountPriceCurrency, "BAM");
    assert.match(item.importProduct.name, /Veličina [3578]$/);
    assert.match(item.importProduct.sku, /^BEDLY-28-(BOYS|GIRLS)-[3578]$/);
    assert.equal(item.validationErrors.length, 0, "zero inventory must still map for sellout updates");
    assert.equal([...item.importProduct.ean].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10, 0);
  }
  const allocations = new Map([["28", 32], ["BEDLY-28-BOYS-3", 12], ["BEDLY-28-GIRLS-8", 20]]);
  assert.deepEqual(pajamas(boys, allocations).map((item) => item.importProduct.stockLevel), [12, 0, 0, 0]);
  assert.deepEqual(pajamas(girls, allocations).map((item) => item.importProduct.stockLevel), [0, 0, 0, 20]);
  allocations.set("28", 31);
  assert.throws(() => pajamas(boys, allocations), /allocations exceed/);
  allocations.set("28", 32); allocations.set("BEDLY-28-BOYS-3", -1);
  assert.throws(() => pajamas(girls, allocations), /allocation/);
  allocations.set("BEDLY-28-BOYS-3", 1.5);
  assert.throws(() => pajamas(girls, allocations), /allocation/);
  const lowSizes = new Map([["28", 21], ["BEDLY-28-BOYS-3", 10], ["BEDLY-28-GIRLS-8", 11]]);
  assert.deepEqual(pajamas(boys, lowSizes).map((item) => item.importProduct.stockLevel), [0, 0, 0, 0]);
  assert.deepEqual(pajamas(girls, lowSizes).map((item) => item.importProduct.stockLevel), [0, 0, 0, 11]);
  assert.equal(lowSizes.get("BEDLY-28-BOYS-3"), 10, "display threshold must preserve physical size allocations");
  const changedPajamas = pajamaFixture(boys); changedPajamas.variants[0].id = 123;
  assert.throws(() => bedly.mapBedlyPajamaSource(boys, changedPajamas, new Map()), /variants/);
  const duplicatePajamas = pajamaFixture(boys); duplicatePajamas.variants[0] = duplicatePajamas.variants[1];
  assert.throws(() => bedly.mapBedlyPajamaSource(boys, duplicatePajamas, new Map()), /variants/);
  const zeroPricePajamas = pajamaFixture(boys); zeroPricePajamas.variants[0].price = 0;
  assert.throws(() => bedly.mapBedlyPajamaSource(boys, zeroPricePajamas, new Map()), /price/);
  const wrongSize = pajamaFixture(boys); wrongSize.variants[0].title = "5";
  assert.throws(() => bedly.mapBedlyPajamaSource(boys, wrongSize, new Map()), /size changed/);
  const years = pajamaFixture(boys); years.variants[0].title = "3 godine";
  const yearsMapped = mapShopifyProductToAnanas(bedly.mapBedlyPajamaSource(boys, years, new Map()));
  assert.deepEqual(yearsMapped[0].importProduct.attributes, { Veličina: ["3 godine"] });
  let currency = "BAM";
  naltoStock = new Map([["16", 295], ["17", 298], ["28", 924]]);
  const current = bedly.bedlyAvailability(naltoStock, new Map(), new Map());
  assert.deepEqual(bedly.pajamaSizes.map(s => current.get(s.sku)), [120, 192, 118, 43, 112, 168, 126, 45]);
  const sales = new Map([["BEDLY-28-BOYS-3", 2], ["17", 2]]);
  const reserved = bedly.bedlyAvailability(naltoStock, new Map(), sales);
  assert.equal(reserved.get("BEDLY-28-BOYS-3"), 118);
  assert.equal(reserved.get("17"), 296);
  const lowWarehouse = new Map(naltoStock); lowWarehouse.set("16", 11);
  const lowAvailable = bedly.bedlyAvailability(lowWarehouse, new Map(), new Map([["16", 1]]));
  assert.equal(lowAvailable.get("16"), 10, "reservation calculation preserves raw available stock");
  assert.equal(bedly.mapBedlySource(ergo, fixture(ergo), row(ergo, lowAvailable.get("16"))).variants[0].inventory_quantity, 0);
  assert.equal(lowWarehouse.get("16"), 11, "marketplace threshold must not change Nalto stock");
  assert.equal(lowAvailable.get("16"), 10, "marketplace threshold must not change reserved availability");
  const afterBooking = new Map([["16", 295], ["17", 296], ["28", 922]]);
  const booked = new Map([["17", 2], ["28", 2]]);
  const posted = bedly.bedlyAvailability(afterBooking, booked, sales);
  assert.equal(posted.get("BEDLY-28-BOYS-3"), 118);
  assert.equal(posted.get("17"), 296);
  assert.equal(posted.get("BEDLY-28-GIRLS-3"), 112);
  afterBooking.set("28", 921);
  assert.equal(bedly.bedlyAvailability(afterBooking, booked, sales).get("BEDLY-28-GIRLS-3"), 111);
  global.fetch = async (url) => {
    if (url === "https://bedly.ba/cart.js") return Response.json({ currency });
    const pillow = bedly.BEDLY_ANANAS_PRODUCTS.find((item) => url === `https://bedly.ba/products/${item.handle}.js`);
    if (pillow) return Response.json(fixture(pillow));
    const pajama = bedly.BEDLY_ANANAS_PAJAMAS.find((item) => url === `https://bedly.ba/products/${item.handle}.js`);
    assert.ok(pajama, "only the four approved product endpoints may be fetched");
    return Response.json(pajamaFixture(pajama));
  };
  const opts = { submitCatalog: true, refreshIds: false, syncPricesStock: false, syncDiscounts: false };
  const result = await sync.runFullAnanasReconciliation(undefined, { ...opts, source: "bedly" });
  assert.equal(result.sources[0].submittedForImport, 10);
  assert.equal(calls.filter((call) => call.type === "galago").length, 0, "targeted Bedly import must not touch Galago");
  assert.equal(calls[0].products.length, 10);
  assert.ok(calls[0].products.every((product) => product.externalId.startsWith("bedly:")));
  currency = "EUR";
  await assert.rejects(() => bedly.getBedlyProductsForAnanas(), /currency must be BAM/);
  calls.length = 0;
  await assert.rejects(() => sync.runFullAnanasReconciliation(undefined, opts), /bedly:.*currency/);
  assert.ok(calls.some((call) => call.type === "import" && call.products[0].name === "Galago"), "Galago still completes when Bedly fails");
  currency = "BAM";
  naltoStock.delete("17");
  await assert.rejects(() => bedly.getBedlyProductsForAnanas(), /Missing Nalto stock for 17/);
  naltoStock.set("17", 298);
  process.env.ANANAS_SYNC_SECRET = "isolated-test-secret";
  const statusRoute = require("../src/app/api/integrations/ananas/status/route.ts");
  const statusUrl = "https://admin.example.invalid/api/integrations/ananas/status?source=bedly";
  assert.equal((await statusRoute.GET(new Request(statusUrl))).status, 401);
  const preview = await statusRoute.GET(new Request(statusUrl, { headers: { "x-integration-secret": "isolated-test-secret" } }));
  assert.equal(preview.status, 200);
  const previewData = await preview.json();
  assert.equal(previewData.products.length, 10);
  assert.equal(previewData.inventorySource, "nalto");
  const runRoute = require("../src/app/api/integrations/ananas/run/route.ts");
  assert.equal((await runRoute.POST(new Request("https://admin.example.invalid/run", {
    method: "POST", headers: { "x-integration-secret": "isolated-test-secret" }, body: JSON.stringify({ source: "arbitrary-store" }),
  }))).status, 400);
  console.log("Bedly Ananas checks passed: physical-unit low-stock threshold, pack division, size allocations, Nalto reservations, BAM/VAT prices, stable IDs and source isolation.");
})().catch((error) => { console.error(error); process.exitCode = 1; });
