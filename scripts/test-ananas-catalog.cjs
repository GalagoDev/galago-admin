/* eslint-disable @typescript-eslint/no-require-imports -- Real SQLite with isolated marketplace APIs. */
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
Module._extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, filename);

const calls = [];
const client = {
  importAnanasProducts: async (products) => {
    calls.push({ operation: "import", products: structuredClone(products) });
    return { id: `isolated-import-${calls.length}` };
  },
  updateAnanasProducts: async (products) => {
    calls.push({ operation: "update", products: structuredClone(products) });
    return products.map((product) => ({ status: "SUCCESS", errors: [], myProductId: product.id }));
  },
};
for (const operation of ["cancelPendingAnanasDiscount", "lowerActiveAnanasDiscount", "scheduleAnanasDiscounts", "updatePendingAnanasDiscount"]) {
  client[operation] = async () => { throw new Error(`Unexpected discount mutation: ${operation}`); };
}
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/storage") return { ensureStorage: () => ({ data: "/unused" }), resolveRuntimePath: () => ":memory:" };
  if (request === "@/lib/ananas-client") return client;
  if (request === "@/lib/shopify-admin") return {};
  if (request === "@/lib/bedly-ananas") return {};
  if (request === "@/lib/bedly-ananas-orders") return {};
  return load.call(this, request, parent, isMain);
};
global.fetch = async () => { throw new Error("External network is forbidden in catalog tests"); };
process.env.DATABASE_PATH = ":memory:";
process.env.ANANAS_VAT = "17";
process.env.ANANAS_DEFAULT_PACKAGE_WEIGHT_KG = "1";

const { getDb } = require("../src/lib/db.ts");
const store = require("../src/lib/ananas-store.ts");
const { syncShopifyProducts } = require("../src/lib/ananas-sync.ts");
const db = getDb();
const catalogOnly = { submitCatalog: true, refreshIds: false, syncPricesStock: false, syncDiscounts: false };

function product(id, quantity) {
  return {
    id: id + 100,
    title: `Catalog product ${id}`,
    body_html: "<p>Complete catalog description.</p>",
    vendor: "Galago.ba",
    product_type: "Stolice",
    status: "active",
    images: [{ src: "https://example.invalid/product.jpg" }],
    variants: [{
      id,
      sku: `GALAGO-${id}`,
      barcode: String(id).padStart(13, "2"),
      price: "49.00",
      compare_at_price: "69.00",
      weight: 1,
      inventory_tracked: true,
      inventory_quantity: quantity,
    }],
  };
}

function link(item) {
  return store.getAnanasLinkByVariantId(String(item.variants[0].id));
}

function protectedFields(saved) {
  return {
    catalogHash: saved.last_catalog_hash,
    basePrice: saved.last_base_price,
    discountPrice: saved.last_discount_price,
    discountId: saved.active_discount_id,
    discountFrom: saved.discount_date_from,
    discountTo: saved.discount_date_to,
    discountType: saved.discount_type,
  };
}

async function main() {
  const positive = product(11, 5);
  const zero = product(12, 0);
  const negative = product(13, -3);
  const mixed = [positive, zero, negative];
  await syncShopifyProducts(mixed, catalogOnly);
  assert.deepEqual(calls.map((call) => call.operation), ["import"]);
  assert.deepEqual(calls[0].products.map((item) => item.sku), ["GALAGO-11"], "initial catalog POST includes only positive stock");
  assert.equal(calls[0].products[0].stockLevel, 5);
  assert.ok(link(positive).last_catalog_hash);
  assert.equal(link(zero).last_catalog_hash, null, "zero-stock catalog stays eligible for later import");
  assert.equal(link(negative).last_catalog_hash, null, "negative source stock cannot be imported as zero");
  assert.equal(link(zero).catalog_submitted_at, null);
  assert.equal(link(negative).catalog_submitted_at, null);

  zero.variants[0].inventory_quantity = 3;
  calls.length = 0;
  await syncShopifyProducts(mixed, catalogOnly);
  assert.deepEqual(calls.map((call) => call.operation), ["import"]);
  assert.deepEqual(calls[0].products.map((item) => item.sku), ["GALAGO-12"]);
  assert.equal(calls[0].products[0].stockLevel, 3);
  assert.ok(link(zero).last_catalog_hash);
  calls.length = 0;
  await syncShopifyProducts(mixed, catalogOnly);
  assert.equal(calls.length, 0, "same restocked catalog is submitted once");

  const receipt = link(positive).import_progress_id;
  positive.variants[0].inventory_quantity = 0;
  await syncShopifyProducts([positive], catalogOnly);
  assert.equal(calls.length, 0);
  assert.equal(link(positive).sync_status, "waiting_stock");
  assert.equal(link(positive).import_progress_id, receipt, "retain receipt while listing is on hold");
  positive.variants[0].inventory_quantity = 2;
  await syncShopifyProducts([positive], catalogOnly);
  await syncShopifyProducts([positive], catalogOnly);
  assert.equal(calls.length, 1, "retry a held unlisted variant once after restocking");
  assert.equal(calls[0].products[0].stockLevel, 2);

  const linked = product(21, 6);
  await syncShopifyProducts([linked], catalogOnly);
  store.saveAnanasProductId(linked.variants[0].barcode, 401);
  store.markAnanasLinkSynced({
    variantId: "21",
    inventory: 6,
    basePrice: 69,
    discountPrice: 49,
    discountId: "keep-active-sale",
    discountDateFrom: "01/01/2020",
    discountDateTo: "31/12/2099",
    discountType: "SALE",
  });
  const before = protectedFields(link(linked));
  linked.title = "Changed catalog description while sold out";
  linked.body_html = "<p>Deferred product metadata.</p>";
  linked.variants[0].inventory_quantity = 0;
  linked.variants[0].price = "45.00";
  linked.variants[0].compare_at_price = "90.00";
  calls.length = 0;
  await syncShopifyProducts([linked], { refreshIds: false });
  assert.deepEqual(calls, [{ operation: "update", products: [{ id: 401, stockLevel: 0 }] }],
    "linked sellout changes only availability, even when source catalog and prices change");
  assert.equal(link(linked).last_inventory, 0);
  assert.deepEqual(protectedFields(link(linked)), before, "sellout preserves published catalog, price and discount state");

  calls.length = 0;
  await syncShopifyProducts([linked], catalogOnly);
  assert.equal(calls.length, 0);
  assert.deepEqual(protectedFields(link(linked)), before, "catalog-only sold-out pass must not mark deferred metadata as submitted");

  linked.variants[0].inventory_quantity = 4;
  calls.length = 0;
  await syncShopifyProducts([linked], catalogOnly);
  assert.deepEqual(calls.map((call) => call.operation), ["import"]);
  assert.equal(calls[0].products[0].name, linked.title);
  assert.equal(calls[0].products[0].description, linked.body_html);
  assert.equal(calls[0].products[0].stockLevel, 4);
  assert.notEqual(link(linked).last_catalog_hash, before.catalogHash, "restock submits previously deferred catalog change");
  calls.length = 0;
  await syncShopifyProducts([linked], catalogOnly);
  assert.equal(calls.length, 0, "deferred catalog change is submitted once after restock");
  console.log("Ananas catalog checks passed: positive-only imports, deferred zero/negative stock, restock idempotency and linked sellout stock-only updates.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => db.close());
