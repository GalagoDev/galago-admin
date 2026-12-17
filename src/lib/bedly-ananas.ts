import { ananasStockLevel, getNaltoStock } from "@/lib/ananas-nalto";
import { getDb } from "@/lib/db";
import type { ShopifyProductWebhook } from "@/lib/ananas-types";

// Deliberate allowlist: other Bedly products must never enter Ananas implicitly.
export const BEDLY_ANANAS_PRODUCTS = [
  {
    productId: 9401370804412,
    variantId: 46984210251964,
    handle: "bedly-ergonomski-jastuk",
    inventorySku: "16",
    inventoryName: "Bedly ergonomski jastuk",
    unitsPerPack: 1,
    category: "Jastuci",
  },
  {
    productId: 9409184596156,
    variantId: 47011719217340,
    handle: "bedly-cloud",
    inventorySku: "17",
    inventoryName: "Bedly cloud jastuk",
    unitsPerPack: 2,
    category: "Jastuci",
  },
] as const;

// Import 03, invoice and packing list p. 2. Code 28 received 924 units on 2026-09-04.
export const BEDLY_ANANAS_PAJAMAS = [
  {
    productId: 15277358416060,
    handle: "bedly-sarena-pidzama-za-djecake",
    merchantSkuPrefix: "BEDLY-28-BOYS",
    variants: [
      { variantId: 71431312244924, size: "3", received: 120 },
      { variantId: 71431312277692, size: "5", received: 192 },
      { variantId: 71431312310460, size: "7", received: 118 },
      { variantId: 71431312343228, size: "8", received: 43 },
    ],
  },
  {
    productId: 15277358448828,
    handle: "bedly-sarena-pidzama-za-djevojcice",
    merchantSkuPrefix: "BEDLY-28-GIRLS",
    variants: [
      { variantId: 71431312375996, size: "3", received: 112 },
      { variantId: 71431312408764, size: "5", received: 168 },
      { variantId: 71431312441532, size: "7", received: 126 },
      { variantId: 71431312474300, size: "8", received: 45 },
    ],
  },
] as const;

export const pajamaSizes = BEDLY_ANANAS_PAJAMAS.flatMap(model => model.variants.map(variant => ({
  sku: `${model.merchantSkuPrefix}-${variant.size}`, variantId: variant.variantId, received: variant.received,
})));

export function bedlyAvailability(
  stock: ReadonlyMap<string, number>, booked: ReadonlyMap<string, number>, confirmed: ReadonlyMap<string, number>,
) {
  const available = new Map(stock);
  for (const { inventorySku } of BEDLY_ANANAS_PRODUCTS) {
    const quantity = stock.get(inventorySku);
    if (quantity == null) throw new Error(`Missing Nalto stock for ${inventorySku}`);
    const reserved = Math.max(0, (confirmed.get(inventorySku) ?? 0) - (booked.get(inventorySku) ?? 0));
    available.set(inventorySku, Math.max(0, quantity - reserved));
  }
  const total = stock.get("28");
  if (total == null) throw new Error("Missing Nalto stock for pajamas");
  if (pajamaSizes.some(size => stock.has(size.sku))) return available;

  // A confirmed sale identifies the size even after Nalto books it under 28.
  // For other stock loss the size is unknown. Limit each offer to its guaranteed
  // minimum until the warehouse reports a size breakdown. Never invent restocks.
  const received = pajamaSizes.reduce((sum, size) => sum + size.received, 0);
  const sold = pajamaSizes.reduce((sum, size) => sum + (confirmed.get(size.sku) ?? 0), 0);
  const matched = Math.min(sold, booked.get("28") ?? 0);
  const unknown = Math.max(0, received - total - matched);
  for (const size of pajamaSizes) {
    available.set(size.sku, Math.max(0, size.received - (confirmed.get(size.sku) ?? 0) - unknown));
  }
  return available;
}

type BedlyProductConfig = (typeof BEDLY_ANANAS_PRODUCTS)[number];
type BedlyPajamaConfig = (typeof BEDLY_ANANAS_PAJAMAS)[number];
type StorefrontVariant = {
  id: number;
  title?: string;
  price: number;
  compare_at_price: number | null;
  weight: number;
  available: boolean;
};
type StorefrontProduct = {
  id: number;
  title: string;
  description: string;
  handle: string;
  images: string[];
  variants: StorefrontVariant[];
};
type InventoryRow = { sku: string; name: string; quantity: number; active: number };

// Same merchant-internal EAN convention used for Galago; not a GS1 allocation.
export function bedlyEan(variantId: number) {
  const body = `20${String(variantId).slice(-10)}`;
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  return `${body}${(10 - sum % 10) % 10}`;
}

function sourceImages(config: { productId: number; handle: string }, product: StorefrontProduct) {
  if (product.id !== config.productId || product.handle !== config.handle) {
    throw new Error(`Bedly product identity changed: ${config.handle}`);
  }
  if (!product.title?.trim() || !product.description?.trim() || !product.images?.length) {
    throw new Error(`Incomplete Bedly catalog: ${config.handle}`);
  }
  return product.images.map((url) => url.startsWith("//") ? `https:${url}` : url);
}

function validatePrice(variant: StorefrontVariant, handle: string) {
  if (!Number.isInteger(variant.price) || variant.price <= 0) throw new Error(`Invalid Bedly price: ${handle}`);
  if (variant.compare_at_price != null && (!Number.isInteger(variant.compare_at_price) || variant.compare_at_price < 0)) {
    throw new Error(`Invalid Bedly compare-at price: ${handle}`);
  }
}

export function mapBedlySource(
  config: BedlyProductConfig,
  product: StorefrontProduct,
  inventory: InventoryRow | undefined,
): ShopifyProductWebhook {
  const images = sourceImages(config, product);
  if (!inventory || inventory.sku !== config.inventorySku || inventory.name !== config.inventoryName) {
    throw new Error(`Bedly Lager mapping is missing or ambiguous: ${config.inventorySku}`);
  }
  if (!Number.isFinite(inventory.quantity)) throw new Error(`Invalid Bedly Lager quantity: ${config.inventorySku}`);
  const variant = product.variants.find((item) => item.id === config.variantId);
  if (!variant || product.variants.length !== 1) throw new Error(`Bedly variants changed: ${config.handle}`);
  validatePrice(variant, config.handle);
  const pack = config.unitsPerPack;
  return {
    source_store: "bedly",
    id: config.productId,
    title: pack > 1 ? `${product.title} – set od ${pack} jastuka` : product.title,
    body_html: pack > 1
      ? `<p>Pakovanje sadrži ${pack} Bedly Cloud jastuka. Navedena cijena odnosi se na cijeli set.</p>${product.description}`
      : product.description,
    vendor: "Bedly",
    product_type: config.category,
    status: "active",
    handle: product.handle,
    image: { src: images[0] },
    images: images.map((src) => ({ src })),
    variants: [{
      id: config.variantId,
      product_id: config.productId,
      title: "Default Title",
      sku: `BEDLY-${config.inventorySku}${pack > 1 ? `-SET${pack}` : ""}`,
      barcode: bedlyEan(config.variantId),
      // Ajax monetary values are minor units, already VAT-inclusive. Do not add VAT.
      price: variant.price / 100,
      compare_at_price: variant.compare_at_price ? variant.compare_at_price / 100 : null,
      inventory_tracked: true,
      inventory_quantity: inventory.active === 1
        ? Math.floor(ananasStockLevel(inventory.quantity) / pack) : 0,
      weight: variant.weight > 0 ? variant.weight : null,
      weight_unit: "g",
      selected_options: pack > 1 ? [{ name: "Broj komada u pakovanju", value: String(pack) }] : [],
    }],
  };
}

export function mapBedlyPajamaSource(
  config: BedlyPajamaConfig,
  product: StorefrontProduct,
  stock: ReadonlyMap<string, number>,
): ShopifyProductWebhook {
  const images = sourceImages(config, product);
  const expectedIds = new Set<number>(config.variants.map((variant) => variant.variantId));
  if (product.variants.length !== config.variants.length
    || new Set(product.variants.map((variant) => variant.id)).size !== expectedIds.size
    || product.variants.some((variant) => !expectedIds.has(variant.id))) {
    throw new Error(`Bedly variants changed: ${config.handle}`);
  }
  const total = stock.get("28") ?? 0;
  if (!Number.isFinite(total)) throw new Error("Invalid Bedly Nalto quantity: 28");
  let allocated = 0;
  for (const model of BEDLY_ANANAS_PAJAMAS) {
    for (const variant of model.variants) {
      const sku = `${model.merchantSkuPrefix}-${variant.size}`;
      const quantity = stock.get(sku) ?? 0;
      if (!Number.isSafeInteger(quantity) || quantity < 0) throw new Error(`Invalid Bedly size allocation: ${sku}`);
      allocated += quantity;
    }
  }
  if (allocated > Math.floor(Math.max(0, total))) throw new Error("Bedly size allocations exceed Nalto quantity: 28");
  return {
    source_store: "bedly",
    id: config.productId,
    title: product.title,
    body_html: product.description,
    vendor: "Bedly",
    product_type: "Dječije pidžame",
    status: "active",
    handle: product.handle,
    image: { src: images[0] },
    images: images.map((src) => ({ src })),
    variants: config.variants.map((expected) => {
      const variant = product.variants.find((item) => item.id === expected.variantId)!;
      validatePrice(variant, config.handle);
      const sku = `${config.merchantSkuPrefix}-${expected.size}`;
      const size = variant.title?.trim() || expected.size;
      if (!new RegExp(`^${expected.size}(?:\\s|$)`).test(size)) throw new Error(`Bedly size changed: ${sku}`);
      return {
        id: variant.id,
        product_id: config.productId,
        title: `Veličina ${size}`,
        sku,
        barcode: bedlyEan(variant.id),
        price: variant.price / 100,
        compare_at_price: variant.compare_at_price ? variant.compare_at_price / 100 : null,
        inventory_tracked: true,
        inventory_quantity: ananasStockLevel(stock.get(sku) ?? 0),
        weight: variant.weight > 0 ? variant.weight : null,
        weight_unit: "g",
        selected_options: [{ name: "Veličina", value: size }],
      };
    }),
  };
}

async function storefrontJson<T>(path: string): Promise<T> {
  const response = await fetch(`https://bedly.ba${path}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Bedly storefront ${path} failed (${response.status})`);
  return response.json() as Promise<T>;
}

export async function getBedlyProductsForAnanas() {
  if (process.env.ANANAS_BEDLY_ENABLED?.trim().toLowerCase() === "false") return [];
  const cart = await storefrontJson<{ currency: string }>("/cart.js");
  if (cart.currency !== "BAM") throw new Error(`Bedly storefront currency must be BAM; received ${cart.currency}`);
  const warehouse = await getNaltoStock();
  const deductions = getDb().prepare(`SELECT inventory_sku, SUM(applied_units) AS units
    FROM bedly_ananas_order_stock GROUP BY inventory_sku`).all() as Array<{ inventory_sku: string; units: number }>;
  const stock = bedlyAvailability(warehouse.stock, warehouse.booked,
    new Map(deductions.map(row => [row.inventory_sku, row.units])));
  const products = await Promise.all(BEDLY_ANANAS_PRODUCTS.map(async (config) => {
    const product = await storefrontJson<StorefrontProduct>(`/products/${config.handle}.js`);
    const quantity = stock.get(config.inventorySku);
    return mapBedlySource(config, product, quantity == null ? undefined : {
      sku: config.inventorySku, name: config.inventoryName, quantity, active: 1,
    });
  }));
  const pajamas = await Promise.all(BEDLY_ANANAS_PAJAMAS.map(async (config) => {
    const product = await storefrontJson<StorefrontProduct>(`/products/${config.handle}.js`);
    return mapBedlyPajamaSource(config, product, stock);
  }));
  return [...products, ...pajamas];
}
