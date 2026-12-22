import path from "node:path";
import { getImportPaymentsConfig } from "@/lib/import-payments-config";
import { runImportProcess } from "@/lib/import-process";
import type { ShopifyProductWebhook, ShopifyVariantInput } from "@/lib/ananas-types";

// Apply this once to the available physical units of each Ananas offer.
// Above the cutoff, send the full quantity. Never subtract a second reserve.
export function ananasStockLevel(units: number) {
  if (!Number.isSafeInteger(units)) throw new Error("Invalid Ananas inventory quantity");
  return units > 10 ? units : 0;
}

// Nalto's product codes and database IDs are different. Validate the code's
// identity before using it, including the two legacy codes for each duplicate.
const warehouseNames: Record<string, string> = {
  "1": "Zuri bijeli - sto za šimkanje",
  "2": "Sto za šimnkanje Imara bijeli",
  "4": "Ormar Jambo bijeli",
  "5": "Komoda Tanzi",
  "6": "Ovalni klub sto Lewa crni",
  "7": "Usiku hrast - noćni ormarić",
  "8": "Komoda SERENA bijela",
  "9": "Klub sto Duma bijeli",
  "10": "Komoda Kibo",
  "11": "Usiku hrast",
  "12": "Usiku bijeli",
  "13": "Tunda bijeli 2 ladice",
  "14": "Tunda bijeli 3 ladice",
  "15": "Klub sto NEXO",
  "16": "Bedly ergonomski jastuk",
  "17": "Bedly cloud jastuk",
  "18": "Stolica LULU",
  "19": "Lewa zlatni klub sto",
  "20": "Komoda MARA hrast",
  "21": "Komoda MARA bijela",
  "22": "Komoda MARA orah",
  "23": "Komoda NORA orah",
  "24": "Komoda NORA bijela",
  "25": "Komoda NORA hrast",
  "26": "Komoda SERENA bijela",
  "27": "Sto za šminkanje ZOLA bijeli",
  "28": "Bedly šarena pidžama",
  "31": "Trpezarijska stolica Nala bež",
  "32": "Trpezarijska stolica Nala Siva",
  "33": "Trpezarijska stolica Nala smeđa",
  "34": "Trpezarijska stolica Nala zelena",
  "35": "Komoda Kaya 160cm",
  "36": "Komoda Kaya 120cm",
  "37": "Cipelar Zani 80cm",
  "38": "Cipelar Zani 100cm",
  "39": "Ormar Bata bijeli",
  "40": "Ormar Bata hrast",
  "41": "Ormar Sango",
};

export function parseNaltoStock(raw: string, companyId: string) {
  const snapshot = JSON.parse(raw);
  if (snapshot?.companyId !== companyId || !Array.isArray(snapshot.stocks) || !snapshot.stocks.length) {
    throw new Error("Invalid Nalto warehouse snapshot");
  }
  const stock = new Map<string, number>();
  const booked = new Map<string, number>();
  for (const row of snapshot.stocks) {
    if (!row || typeof row.code !== "string" || !row.code || stock.has(row.code)
      || typeof row.name !== "string" || !Number.isFinite(row.quantity)
      || !Number.isFinite(row.ananasBooked)
      || !Number.isSafeInteger(Math.trunc(row.quantity))) {
      throw new Error("Invalid or duplicate Nalto stock row");
    }
    const expected = warehouseNames[row.code];
    if (expected && expected.toLowerCase() !== row.name.trim().toLowerCase()) {
      throw new Error(`Nalto product identity changed for code ${row.code}`);
    }
    stock.set(row.code, Math.max(0, Math.floor(row.quantity)));
    booked.set(row.code, Math.max(0, Math.floor(row.ananasBooked)));
  }
  return { stock, booked };
}

export async function getNaltoStock() {
  const config = getImportPaymentsConfig();
  if (!config) throw new Error("Missing Nalto connection for Ananas stock");
  const script = path.join(process.cwd(), "scripts", "read-nalto-ananas-stock.php");
  const raw = await runImportProcess(config.phpBinary, ["-d", "display_errors=stderr", script], {
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
    env: {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      NALTO_APP_PATH: config.appPath,
      NALTO_COMPANY_ID: config.companyId,
    },
  });
  return parseNaltoStock(raw, config.companyId);
}

const singleItems: Record<string, string[]> = {
  "42736341352533": ["1"], "42736368025685": ["2"], "42736373923925": ["18"],
  "42747029291093": ["4"], "42747063435349": ["5"], "42747063468117": ["6"],
  "42747063664725": ["19"], "42747063992405": ["20"], "42747064156245": ["22"],
  "42747064582229": ["21"], "42747064811605": ["23"], "42747064975445": ["24"],
  "42747065040981": ["25"], "42747065598037": ["10"], "42747065630805": ["7", "11"],
  "42747065663573": ["12"], "42747065696341": ["13"], "42747065729109": ["14"],
  "42747065761877": ["15"], "42747065991253": ["8", "26"], "42747066187861": ["27"],
  "46625372897365": ["31"], "46625448886357": ["32"], "46625686061141": ["34"],
  "46625850654805": ["33"], "47017724903509": ["35"], "47051060969557": ["36"],
  "47066017529941": ["37"], "47066039976021": ["38"], "47067090026581": ["39"],
  "47067095367765": ["40"], "47067298398293": ["41"],
};

const imaraLulu = 46673383260245;
const bundles: Record<string, string[]> = {
  [imaraLulu]: ["2", "18"],
  "42984104886357": ["22", "23"],
  "42984174518357": ["21", "24"],
  "42984174878805": ["20", "25"],
};

// A tracked Galago sellout must survive the Nalto override on every sync path.
// Positive Shopify counts do not replace the Nalto balance or its ten-unit cutoff.
function shopifySoldOut(variant: ShopifyVariantInput) {
  return variant.inventory_tracked === true && (
    (variant.inventory_quantity != null && variant.inventory_quantity <= 0)
    || (variant.available_for_sale === false && variant.sellable_online_quantity != null && variant.sellable_online_quantity <= 0)
  );
}

function allocationLimit(variant: ShopifyVariantInput) {
  if (!variant.inventory_tracked || shopifySoldOut(variant)) return 0;
  return Math.max(0, Math.floor(variant.inventory_quantity ?? 0));
}

// Allocate over the complete active assortment before filtering a targeted run.
// Shared codes are never independently offered in full on multiple listings.
export function withNaltoStock(products: ShopifyProductWebhook[], snapshot: ReadonlyMap<string, number>) {
  const remaining = new Map(snapshot);
  const read = (code: string) => {
    const quantity = remaining.get(code);
    if (quantity === undefined) throw new Error(`Missing Nalto warehouse code ${code}`);
    return quantity;
  };
  const variants = products.flatMap(product => product.variants ?? []);
  const allocated = new Map<number, number>();
  for (const variant of variants) {
    const components = bundles[variant.id];
    if (!components) continue;
    const sets = ananasStockLevel(Math.min(allocationLimit(variant), ...components.map(read)));
    allocated.set(variant.id, sets);
    for (const code of components) remaining.set(code, read(code) - sets);
  }

  // Nalto books both Duma finishes against 9. Use tracked color quantities as
  // upper bounds, prorating if their sum exceeds physical warehouse stock.
  const duma = variants.filter(v => v.id === 42747065204821 || v.id === 42747065368661);
  const total = duma.reduce((sum, variant) => sum + allocationLimit(variant), 0);
  if (duma.length) {
    const available = Math.min(total, read("9"));
    let left = available;
    for (const [index, variant] of duma.entries()) {
      const share = index === duma.length - 1 || !total ? left : Math.round(available * allocationLimit(variant) / total);
      allocated.set(variant.id, share);
      left -= share;
    }
  }

  return products.map(product => ({
    ...product,
    variants: product.variants?.map(variant => {
      const codes = singleItems[variant.id];
      const quantity = codes ? codes.reduce((sum, code) => sum + read(code), 0) : allocated.get(variant.id);
      // Unmapped items stay out of catalog submissions until Nalto confirms stock.
      return {
        ...variant,
        barcode: variant.id === imaraLulu ? variant.barcode || "2033832602454" : variant.barcode,
        inventory_tracked: true,
        inventory_quantity: shopifySoldOut(variant) ? 0 : ananasStockLevel(quantity ?? 0),
      };
    }),
  }));
}
