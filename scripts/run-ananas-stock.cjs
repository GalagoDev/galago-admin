#!/usr/bin/env node
"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Hostinger cron runs as CommonJS. */

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const LEASE_MS = 30 * 60_000;
const DEADLINE_MS = 5 * 60_000;

function sixHourSlot(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Sarajevo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now).filter(part => part.type !== "literal").map(part => [part.type, part.value]));
  const hour = String(Math.floor(Number(parts.hour) / 6) * 6).padStart(2, "0");
  return `${parts.year}-${parts.month}-${parts.day}T${hour}`;
}

function openState(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ananas_stock_cron_runs (
    slot TEXT PRIMARY KEY, owner TEXT NOT NULL, status TEXT NOT NULL,
    lease_until INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 1,
    started_at TEXT NOT NULL, completed_at TEXT, result_json TEXT
  )`);
  return {
    claim(slot, owner, now, force) {
      return db.transaction(() => {
        const active = db.prepare("SELECT slot FROM ananas_stock_cron_runs WHERE status = 'running' AND lease_until > ? LIMIT 1").get(now);
        if (active) return "already-running";
        const previous = db.prepare("SELECT * FROM ananas_stock_cron_runs WHERE slot = ?").get(slot);
        if (previous?.status === "succeeded" && !force) return "already-succeeded";
        db.prepare(`INSERT INTO ananas_stock_cron_runs (slot, owner, status, lease_until, started_at)
          VALUES (?, ?, 'running', ?, ?) ON CONFLICT(slot) DO UPDATE SET owner = excluded.owner,
          status = 'running', lease_until = excluded.lease_until, started_at = excluded.started_at,
          attempts = ananas_stock_cron_runs.attempts + 1, completed_at = NULL, result_json = NULL`)
          .run(slot, owner, now + LEASE_MS, new Date(now).toISOString());
        return null;
      }).immediate();
    },
    assert(slot, owner, now) {
      const row = db.prepare("SELECT owner, status, lease_until FROM ananas_stock_cron_runs WHERE slot = ?").get(slot);
      if (!row || row.owner !== owner || row.status !== "running" || row.lease_until <= now) {
        throw new Error("Stock worker lease expired or was replaced");
      }
    },
    finish(slot, owner, result, now) {
      const changed = db.prepare(`UPDATE ananas_stock_cron_runs SET status = ?, lease_until = 0,
        completed_at = ?, result_json = ? WHERE slot = ? AND owner = ? AND status = 'running' AND lease_until > ?`)
        .run(result.ok ? "succeeded" : "failed", new Date(now).toISOString(), JSON.stringify(result), slot, owner, now).changes;
      if (changed !== 1) throw new Error("Stock worker completion lost its lease");
    },
  };
}

function errorText(error) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1500);
}

async function runStockSync(runtime, options = {}) {
  const clock = runtime.now || Date.now;
  const started = clock();
  const thresholdOnly = options.thresholdOnly === true;
  const slot = thresholdOnly ? "threshold" : sixHourSlot(new Date(started));
  const owner = randomUUID();
  const state = openState(runtime.db);
  const skipped = state.claim(slot, owner, started, thresholdOnly || Boolean(options.force));
  if (skipped) return { ok: true, skipped, slot };
  const result = { ok: true, slot, startedAt: new Date(started).toISOString(), sources: [], failures: [] };
  const recordInventory = runtime.db.prepare(`UPDATE ananas_product_links SET last_inventory = ?, last_synced_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP WHERE shopify_variant_id = ? AND ean = ? AND ananas_product_id = ?`);
  const assertLease = () => {
    if (clock() - started >= DEADLINE_MS) throw new Error("Stock sync exceeded five-minute deadline");
    state.assert(slot, owner, clock());
  };

  for (const source of ["galago", "bedly"]) {
    const audit = { source, products: 0, linked: 0, unchanged: 0, unlisted: [], skipped: [], updated: [], failures: [] };
    result.sources.push(audit);
    try {
      assertLease();
      if (source === "bedly" && runtime.bedlyEnabled === false) {
        audit.skipped.push({ reason: "Bedly source is disabled" });
        continue;
      }
      if (source === "bedly" && !thresholdOnly) await runtime.syncBedlyOrders(true);
      const products = await runtime.products(source);
      if (!Array.isArray(products) || (source === "galago" && products.length === 0)) {
        throw new Error("Incomplete or empty source catalog");
      }
      const mapped = products.flatMap(product => runtime.map(product));
      audit.products = mapped.length;
      const candidates = [];
      const eans = new Set();
      for (const item of mapped) {
        if (!item.importProduct) {
          const saved = runtime.db.prepare("SELECT ananas_product_id FROM ananas_product_links WHERE shopify_variant_id = ?").get(item.shopifyVariantId);
          if (!saved?.ananas_product_id && item.validationErrors?.includes("Missing EAN/barcode")) {
            audit.skipped.push({ variantId: item.shopifyVariantId, reason: "Unlisted product has no EAN" });
            continue;
          }
          audit.failures.push({ variantId: item.shopifyVariantId, error: (item.validationErrors || []).join("; ") || "Invalid source product" });
          continue;
        }
        const product = item.importProduct;
        if (eans.has(product.ean)) throw new Error(`Duplicate source EAN ${product.ean}`);
        eans.add(product.ean);
        if (!Number.isSafeInteger(product.stockLevel) || product.stockLevel < 0) throw new Error("Invalid source stock level");
        candidates.push(item);
      }

      const live = new Map();
      const liveIds = new Set();
      for (let index = 0; index < candidates.length; index += 100) {
        assertLease();
        const wanted = new Set(candidates.slice(index, index + 100).map(item => item.importProduct.ean));
        const rows = await runtime.getAnanasProducts({ eans: [...wanted] });
        if (!Array.isArray(rows)) throw new Error("Invalid Ananas product snapshot");
        for (const row of rows) {
          if (!wanted.has(row.ean)) continue;
          if (live.has(row.ean)) throw new Error(`Ambiguous Ananas EAN ${row.ean}`);
          if (!Number.isSafeInteger(row.id) || row.id <= 0) throw new Error("Invalid Ananas merchant product ID");
          if (liveIds.has(row.id)) throw new Error("Ananas merchant ID is shared by multiple EANs");
          liveIds.add(row.id);
          live.set(row.ean, row);
        }
      }

      const updates = [];
      for (const item of candidates) {
        const product = item.importProduct;
        const remote = live.get(product.ean);
        if (!remote) {
          audit.unlisted.push({ variantId: item.shopifyVariantId, ean: product.ean });
          continue;
        }
        if (remote.sku && remote.sku !== product.sku) {
          audit.failures.push({ variantId: item.shopifyVariantId, error: `Ananas SKU does not match EAN ${product.ean}` });
          continue;
        }
        if (thresholdOnly && (!Number.isSafeInteger(remote.stockLevel) || remote.stockLevel < 0)) {
          audit.failures.push({ variantId: item.shopifyVariantId, error: "Invalid live Ananas stock level" });
          continue;
        }
        const link = runtime.db.prepare("SELECT ean, ananas_product_id, last_inventory FROM ananas_product_links WHERE shopify_variant_id = ?").get(item.shopifyVariantId);
        if (!link || link.ean !== product.ean) {
          audit.failures.push({ variantId: item.shopifyVariantId, error: "Missing or conflicting saved EAN mapping" });
          continue;
        }
        assertLease();
        runtime.db.prepare(`UPDATE ananas_product_links SET
          last_inventory = CASE WHEN ananas_product_id IS ? THEN last_inventory ELSE NULL END,
          ananas_product_id = ?, merchant_inventory_id = ?,
          updated_at = CURRENT_TIMESTAMP WHERE shopify_variant_id = ? AND ean = ?`)
          .run(remote.id, remote.id, remote.id, item.shopifyVariantId, product.ean);
        audit.linked++;
        if (remote.stockLevel === product.stockLevel) {
          if (link.last_inventory !== remote.stockLevel || link.ananas_product_id !== remote.id) {
            recordInventory.run(remote.stockLevel, item.shopifyVariantId, product.ean, remote.id);
          }
          audit.unchanged++;
          continue;
        }
        if (thresholdOnly && product.stockLevel > 0) {
          const previouslyHeld = link.last_inventory === 0 && link.ananas_product_id === remote.id;
          if (remote.stockLevel > 0) {
            // A manual restock also ends our hold. A later marketplace sellout must stay sold out.
            if (previouslyHeld) recordInventory.run(remote.stockLevel, item.shopifyVariantId, product.ean, remote.id);
            audit.skipped.push({ variantId: item.shopifyVariantId, reason: "Positive quantity change waits for full sync" });
            continue;
          }
          if (!previouslyHeld) {
            audit.skipped.push({ variantId: item.shopifyVariantId, reason: "No recorded zero-stock hold for this listing" });
            continue;
          }
        }
        updates.push({ item, payload: { id: remote.id, stockLevel: product.stockLevel } });
      }

      for (let index = 0; index < updates.length; index += 100) {
        assertLease();
        const batch = updates.slice(index, index + 100);
        const responses = await runtime.updateAnanasProducts(batch.map(plan => plan.payload));
        if (!Array.isArray(responses)) throw new Error("Invalid Ananas stock update response");
        const byId = new Map();
        for (const response of responses) {
          if (byId.has(response.myProductId)) throw new Error("Duplicate Ananas update result");
          byId.set(response.myProductId, response);
        }
        assertLease();
        for (const plan of batch) {
          const response = byId.get(plan.payload.id);
          if (response?.status !== "SUCCESS") {
            audit.failures.push({ variantId: plan.item.shopifyVariantId, id: plan.payload.id,
              error: response?.errors?.join("; ") || "Ananas did not confirm the stock update" });
            continue;
          }
          recordInventory.run(plan.payload.stockLevel, plan.item.shopifyVariantId, plan.item.importProduct.ean, plan.payload.id);
          audit.updated.push({ variantId: plan.item.shopifyVariantId, ...plan.payload });
        }
      }
    } catch (error) {
      audit.failures.push({ error: errorText(error) });
    }
    if (audit.failures.length) result.failures.push({ source, count: audit.failures.length });
  }
  result.ok = result.failures.length === 0;
  result.completedAt = new Date(clock()).toISOString();
  state.finish(slot, owner, result, clock());
  return result;
}

function loadRuntime(root, options = {}) {
  const { parseEnv } = require("node:util");
  const { registerHooks } = require("node:module");
  const { pathToFileURL } = require("node:url");
  if (typeof registerHooks !== "function") throw new Error("Node 22.15+ is required");
  const source = path.join(root, "last-source");
  const deployment = path.join(root, "current/nodejs");
  Object.assign(process.env, parseEnv(fs.readFileSync(path.join(root, "config/.env"), "utf8")));
  const store = process.env.SHOPIFY_STORE_DOMAIN?.trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
  const api = process.env.ANANAS_API_BASE_URL?.trim().replace(/\/$/, "") || "https://api.ananas.rs";
  if (store !== "wktcnu-i5.myshopify.com") throw new Error("Stock cron requires the Galago Shopify source");
  if (api !== "https://api.ananas.rs") throw new Error("Stock cron requires the Ananas production API");
  process.chdir(source);
  const sqliteModule = require.resolve("better-sqlite3", { paths: [deployment] });
  registerHooks({ resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(pathToFileURL(path.join(source, "src", `${specifier.slice(2)}.ts`)).href, context);
    if (specifier === "better-sqlite3") return next(pathToFileURL(sqliteModule).href, context);
    return next(specifier, context);
  } });
  const load = name => require(path.join(source, "src/lib", `${name}.ts`));
  const databasePath = path.resolve(root, "..", process.env.DATABASE_PATH || path.join(process.env.STORAGE_DIR || "storage", "data/store.db"));
  const db = options.readonly
    ? new (require(sqliteModule))(databasePath, { readonly: true, fileMustExist: true })
    : load("db").getDb();
  const client = load("ananas-client");
  const mapper = load("ananas-mapping");
  const bedly = load("bedly-ananas");
  const shopify = load("shopify-admin");
  const orders = load("bedly-ananas-orders");
  return {
    db,
    bedlyEnabled: process.env.ANANAS_BEDLY_ENABLED?.trim().toLowerCase() !== "false",
    products: sourceName => sourceName === "galago" ? shopify.getShopifyProductsForAnanas() : bedly.getBedlyProductsForAnanas(),
    map: product => mapper.mapShopifyProductToAnanas(product, {
      vat: Number(process.env.ANANAS_VAT) || 17,
      defaultWeightKg: Number(process.env.ANANAS_DEFAULT_PACKAGE_WEIGHT_KG) || 1,
      defaultBrand: process.env.ANANAS_DEFAULT_BRAND || "Galago",
      untrackedStockLevel: Number(process.env.ANANAS_UNTRACKED_STOCK_LEVEL) || 0,
    }),
    syncBedlyOrders: orders.syncBedlyAnanasOrders,
    getAnanasProducts: client.getAnanasProducts,
    updateAnanasProducts: client.updateAnanasProducts,
  };
}

async function main(args = process.argv.slice(2), createRuntime = loadRuntime) {
  let root;
  let force = false;
  let thresholdOnly = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--root") root = args[++index];
    else if (args[index] === "--force") force = true;
    else if (args[index] === "--threshold") thresholdOnly = true;
    else throw new Error(`Unsupported argument ${args[index]}`);
  }
  if (!root || !path.isAbsolute(root)) throw new Error("--root must name the absolute Hostinger hbuilds directory");
  const timer = setTimeout(() => {
    console.error(JSON.stringify({ ok: false, error: "Stock worker exceeded five-minute deadline; lease will expire" }));
    process.exit(1);
  }, DEADLINE_MS);
  timer.unref();
  try {
    const runtime = createRuntime(root);
    let result = await runStockSync(runtime, { thresholdOnly, force });
    if (!thresholdOnly && !force && result.skipped === "already-succeeded") {
      result = await runStockSync(runtime, { thresholdOnly: true });
    }
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
    return result;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { sixHourSlot, runStockSync, openState, loadRuntime, main };
if (require.main === module) main().catch(error => {
  console.error(JSON.stringify({ ok: false, error: errorText(error) }));
  process.exitCode = 1;
});
