import Database from "better-sqlite3";
import { join } from "node:path";
import { resolveRuntimePath } from "@/lib/storage";
import { deliveryShop, ownedOrders, proxyCustomer, shipmentStatuses } from "@/lib/galago-shipment-status";
import type { ExportLink, Scan } from "@/lib/delivery-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const api = "https://" + deliveryShop + "/admin";
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
const empty = (status: number) => Response.json({ shipments: [] }, { headers, status });
let token: { value: string; until: number } | undefined;

async function customerOrders(id: string, clientId: string, secret: string) {
  if (!token || token.until <= Date.now()) {
    const auth = await fetch(api + "/oauth/access_token", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({grant_type: "client_credentials", client_id: clientId, client_secret: secret}),
    });
    if (!auth.ok) throw new Error("Shopify login failed");
    const payload = await auth.json();
    const scopes = new Set<string>(String(payload.scope).split(",").map(s => s.trim()));
    if (!payload.access_token || !scopes.has("read_orders") || !scopes.has("write_app_proxy") ||
        [...scopes].some(s => !["read_orders", "write_app_proxy", "read_app_proxy"].includes(s))) {
      throw new Error("Unexpected app permissions");
    }
    token = { value: payload.access_token, until: Date.now() + (Number(payload.expires_in || 300) - 90) * 1000 };
  }
  const response = await fetch(api + "/api/2026-10/graphql.json", {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token.value,
      "Shopify-Search-Query-Debug": "1" },
    body: JSON.stringify({
      query: "query AccountOrders($filter: String!) { orders(first: 100, query: $filter, sortKey: CREATED_AT, reverse: true) { nodes { id cancelledAt } } }",
      variables: { filter: "customer_id:" + id },
    }),
  });
  if (response.status === 401) token = undefined;
  if (!response.ok) throw new Error("Shopify order search failed");
  return ownedOrders(id, await response.json());
}

function readStatuses(owned: Set<string>) {
  const opts = { readonly: true, fileMustExist: true, timeout: 1500 };
  const store = new Database(resolveRuntimePath(process.env.DATABASE_PATH ||
    join(process.env.STORAGE_DIR || "storage", "data", "store.db")), opts);
  let links: ExportLink[];
  try {
    links = store.prepare("SELECT ref, order_key, expected, shopify_id, ambiguous FROM delivery_exports WHERE shopify_id IS NOT NULL").all() as ExportLink[];
  } finally {
    store.close();
  }
  if (!links.some(link => link.shopify_id && owned.has(link.shopify_id))) return [];
  const inbox = new Database(resolveRuntimePath("storage/expressone-inbox-v1/inbox.sqlite"), opts);
  try {
    const scans = inbox.prepare("SELECT shipment, parcel, at, code, ref FROM delivery_scans").all() as Scan[];
    const meta = new Map<string,{expected: number; cancelled: number}>();
    if (inbox.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='carrier_shipments'").get()) {
      const rows = inbox.prepare("SELECT shipment, expected, cancelled FROM carrier_shipments").iterate();
      for (const row of rows as Iterable<{shipment:string; expected:number; cancelled:number}>) meta.set(row.shipment, row);
    }
    return shipmentStatuses(owned, scans, links, meta);
  } finally {
    inbox.close();
  }
}

// No body, customer-entered identifiers, or session cookies. Only the Shopify app proxy.
export async function POST(request: Request) {
  const secret = process.env.GALAGO_DELIVERY_CLIENT_SECRET?.trim();
  const client = process.env.GALAGO_DELIVERY_CLIENT_ID?.trim();
  if (!secret || !client) return empty(503);
  const customer = proxyCustomer(new URL(request.url).searchParams, secret);
  if (!customer) return empty(401);
  try {
    const ids = await customerOrders(customer, client, secret);
    return Response.json({ shipments: ids.size ? readStatuses(ids) : [] }, {headers});
  } catch {
    return empty(503);
  }
}
