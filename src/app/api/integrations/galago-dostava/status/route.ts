import Database from "better-sqlite3";
import { join } from "node:path";
import type { NextRequest } from "next/server";
import { resolveRuntimePath } from "@/lib/storage";
import { AUTH_COOKIE, verifySession } from "@/lib/session";
import { deliveryShop, ownedOrders, signedProxyId, shipmentStatuses, verifiedOrderIds } from "@/lib/galago-shipment-status";
import type { ExportLink, Scan } from "@/lib/delivery-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const api = "https://" + deliveryShop + "/admin";
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
const empty = (status: number) => Response.json({ shipments: [] }, { headers, status });
let token: { value: string; until: number } | undefined;
class DeliveryCheckError extends Error {}

async function queryOrders(query: string, variables: Record<string, string | string[]>) {
  const clientId = process.env.GALAGO_DELIVERY_CLIENT_ID?.trim();
  const secret = process.env.GALAGO_DELIVERY_CLIENT_SECRET?.trim();
  if (!clientId || !secret) throw new DeliveryCheckError("config");
  if (!token || token.until <= Date.now()) {
    const auth = await fetch(api + "/oauth/access_token", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({grant_type: "client_credentials", client_id: clientId, client_secret: secret}),
    });
    if (!auth.ok) throw new DeliveryCheckError("oauth-" + auth.status);
    const payload = await auth.json();
    const scopes = new Set<string>(String(payload.scope).trim().split(/[,\s]+/));
    if (!payload.access_token || !scopes.has("read_orders") || !scopes.has("write_app_proxy") ||
        [...scopes].some(s => !["read_orders", "write_app_proxy", "read_app_proxy"].includes(s))) {
      throw new DeliveryCheckError(!scopes.has("read_orders") ? "missing-orders" :
        !scopes.has("write_app_proxy") ? "missing-proxy" : "unexpected-scopes");
    }
    token = { value: payload.access_token, until: Date.now() + (Number(payload.expires_in || 300) - 90) * 1000 };
  }
  const response = await fetch(api + "/api/2026-10/graphql.json", {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token.value,
      "Shopify-Search-Query-Debug": "1" },
    body: JSON.stringify({query, variables}),
  });
  if (response.status === 401) token = undefined;
  if (!response.ok) throw new DeliveryCheckError("graphql-" + response.status);
  return response.json();
}

type Checks = Record<string, boolean | number | string>;

async function customerOrders(id: string, checks?: Checks) {
  const relation = await queryOrders(
    "query AccountOrderOwners($filter: String!) { orders(first: 100, query: $filter, sortKey: CREATED_AT, reverse: true) { nodes { id cancelledAt customer { id } } } }",
    {filter: "customer_id:" + id},
  );
  if (!relation.errors?.length) {
    if (checks) checks.verification = "order-owner";
    return verifiedOrderIds(id, relation);
  }
  // Some shops cannot select customer objects. In that case only accept a
  // separately confirmed exact customer_id filter, never partial results.
  if (!relation.errors.every((error: {extensions?:{code?:string}}) => error.extensions?.code === "ACCESS_DENIED")) {
    throw new DeliveryCheckError("orders-query");
  }
  if (checks) checks.verification = "confirmed-filter";
  const result = await queryOrders(
    "query AccountOrders($filter: String!) { orders(first: 100, query: $filter, sortKey: CREATED_AT, reverse: true) { nodes { id cancelledAt } } }",
    {filter: "customer_id:" + id},
  );
  if (result.errors?.length) throw new DeliveryCheckError("orders-read");
  try {
    return ownedOrders(id, result);
  } catch {
    const details = result.extensions?.search?.[0];
    if (checks) {
      checks.search = !!details;
      checks.customerField = details?.parsed?.field === "customer_id";
      checks.warnings = !!details?.warnings?.length;
    }
    throw new DeliveryCheckError("filter");
  }
}

const opts = { readonly: true, fileMustExist: true, timeout: 1500 };
function readLinks() {
  const store = new Database(resolveRuntimePath(process.env.DATABASE_PATH ||
    join(process.env.STORAGE_DIR || "storage", "data", "store.db")), opts);
  try {
    return store.prepare("SELECT ref, order_key, expected, shopify_id, ambiguous FROM delivery_exports WHERE shopify_id IS NOT NULL ORDER BY rowid DESC").all() as ExportLink[];
  } finally {
    store.close();
  }
}

function readStatuses(owned: Set<string>, links = readLinks()) {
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

// Shopify appends a slash at the proxy root. The /status suffix prevents
// a Next.js trailing-slash redirect from forwarding signed parameters.
export async function POST(request: Request) {
  const secret = process.env.GALAGO_DELIVERY_CLIENT_SECRET?.trim();
  const client = process.env.GALAGO_DELIVERY_CLIENT_ID?.trim();
  if (!secret || !client) return empty(503);
  const customer = signedProxyId(new URL(request.url).searchParams, secret);
  if (customer === "") return Response.json({ shipments: [], signedOut: true }, { status: 401, headers });
  if (!customer) return empty(401);
  try {
    const ids = await customerOrders(customer);
    return Response.json({ shipments: ids.size ? readStatuses(ids) : [] }, {headers});
  } catch {
    return empty(503);
  }
}

// Direct, session-protected operational check. No customer identifiers, caller
// supplied lookups, or shipment details are returned. App proxies strip cookies.
export async function GET(request: NextRequest) {
  if (!verifySession(request.cookies.get(AUTH_COOKIE)?.value)) return empty(401);
  let step = "carrier";
  const checks: Checks = {};
  try {
    const links = readLinks();
    const recent = new Set(links.flatMap(link => link.shopify_id && !link.ambiguous ? [link.shopify_id] : []).slice(0, 100));
    const matched = readStatuses(recent, links);
    checks.recentExports = recent.size;
    checks.matched = matched.length;
    step = "orders";
    const probe = await customerOrders("1", checks);
    if (probe.size) throw new DeliveryCheckError("unexpected-result");
    checks.orderFilter = true;
    if (!matched.length) return Response.json({ checks }, {headers});

    step = "ownership";
    const sample = await queryOrders(
      "query Sample($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { id cancelledAt customer { id } } } }",
      {ids: matched.slice(0, 6).map(s => "gid://shopify/Order/" + s.order)},
    );
    const customers = new Map<string,string>();
    checks.sampleAccess = !sample.errors?.length;
    for (const order of sample.data?.nodes || []) {
      const customer = /^gid:\/\/shopify\/Customer\/([1-9]\d*)$/.exec(order?.customer?.id)?.[1];
      const id = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/.exec(order?.id)?.[1];
      if (customer && id && order.cancelledAt === null) customers.set(customer, id);
    }
    checks.verifiedOwners = 0;
    for (const [customer,id] of [...customers].slice(0,2)) {
      const orders = await customerOrders(customer,checks);
      if (!orders.has(id) || [...customers].some(([other,order]) => other !== customer && orders.has(order))) {
        throw new Error("Order scope mismatch");
      }
      checks.verifiedOwners++;
    }
    return Response.json({ checks }, {headers});
  } catch (error) {
    return Response.json({ checks, failed: error instanceof DeliveryCheckError ? error.message : step }, {status: 503, headers});
  }
}
