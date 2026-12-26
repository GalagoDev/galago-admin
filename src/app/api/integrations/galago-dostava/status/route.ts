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

// Without a usable parse tree, require positive AND negative
// membership checks for the same bounded set. A discarded customer filter
// would return the same orders for both sets and fails the comparison.
async function confirmMembership(id: string, candidates: string[]) {
  const confirmed = new Set<string>();
  for (let i = 0; i < candidates.length; i += 20) {
    const chunk = candidates.slice(i, i + 20);
    const ids = "(" + chunk.map(value => "id:" + value).join(" OR ") + ")";
    const proof = await queryOrders(`query AccountMembership($yes: String!, $no: String!, $control: String!) {
      yes: orders(first: 21, query: $yes) { nodes { id cancelledAt } }
      no: orders(first: 21, query: $no) { nodes { id } }
      control: orders(first: 21, query: $control) { nodes { id } }
    }`, { yes: ids + " AND customer_id:" + id, no: ids + " AND -customer_id:" + id,
      control: ids + " AND -customer_id:1" });
    if (proof.errors?.length) throw new DeliveryCheckError("membership-query");
    if (proof.extensions?.search?.some((s: {warnings?:unknown[]})=>s.warnings?.length))
      throw new DeliveryCheckError("membership-warning");
    const {yes, no, control} = proof.data ?? {};
    if (!Array.isArray(no?.nodes) || no.nodes.length) throw new DeliveryCheckError("membership-exclusion");
    if (yes?.nodes?.length !== chunk.length) throw new DeliveryCheckError("membership-inclusion");
    if (control?.nodes?.length !== chunk.length) throw new DeliveryCheckError("membership-control");
    for (const value of chunk) {
      const gid = "gid://shopify/Order/" + value;
      if (!yes.nodes.some((o:{id:string;cancelledAt:string|null})=>o.id === gid && o.cancelledAt === null) ||
          !control.nodes.some((o:{id:string})=>o.id === gid)) throw new DeliveryCheckError("membership-owner");
      confirmed.add(value);
    }
  }
  return confirmed;
}

async function customerOrders(id: string, checks?: Checks) {
  const relation = await queryOrders(
    "query AccountOrderOwners($filter: String!) { orders(first: 100, query: $filter, sortKey: CREATED_AT, reverse: true) { nodes { id cancelledAt customer { id } } } }",
    {filter: "customer_id:" + id},
  );
  const orders = relation.data?.orders?.nodes;
  const hiddenOwners = Array.isArray(orders) && orders.length && orders.every(o => o?.customer === null);
  if (!relation.errors?.length && !hiddenOwners) {
    if (checks) checks.verification = "order-owner";
    return verifiedOrderIds(id, relation);
  }
  // Some shops cannot select customer objects. In that case only accept a
  // separately confirmed exact customer_id filter, never partial results.
  if (relation.errors?.length && !relation.errors.every((error: {extensions?:{code?:string};path?:unknown[];message?:string}) =>
    error.extensions?.code === "ACCESS_DENIED" || error.path?.includes("customer") ||
    error.message?.includes("read_customers"))) {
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
      checks.parser = Object.keys(details?.parsed ?? {}).filter(k=>/^[a-z_]{1,24}$/.test(k)).join(",");
    }
    const nodes = result.data?.orders?.nodes;
    // Shopify may return a redacted search record with no parsed field.
    // Never use that record as proof; reject warnings or contrary evidence.
    const search = result.extensions?.search;
    const invalid = search?.some((s: {warnings?:unknown[]; parsed?:{field?:string}}) =>
      s.warnings?.length || (s.parsed?.field && s.parsed.field !== "customer_id"));
    if (Array.isArray(nodes) && !invalid && !details?.parsed?.field) {
      const candidates = nodes.filter(o=>o.cancelledAt===null).map(o=>/^gid:\/\/shopify\/Order\/([1-9]\d*)$/.exec(o.id)?.[1]);
      if (!candidates.every((value): value is string => !!value)) throw new DeliveryCheckError("membership-data");
      if (checks) checks.verification = "order-membership";
      return confirmMembership(id, candidates);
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
export async function POST(request: NextRequest) {
  if (new URL(request.url).searchParams.get("verify") === "1") return adminComparison(request);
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

// Only a signed-in store operator can compare two known order/account pairs.
// Input is never in the URL, kept on disk or echoed in the result.
async function adminComparison(request: NextRequest) {
  if (!verifySession(request.cookies.get(AUTH_COOKIE)?.value) ||
      request.headers.get("origin") !== "https://magenta-tarsier-949777.hostingersite.com" ||
      request.headers.get("content-type") !== "application/x-www-form-urlencoded" ||
      Number(request.headers.get("content-length") ?? 0) > 256) return empty(401);
  const fields = new URLSearchParams(await request.text());
  const [first,second,a,b] = ["first","second","a","b"].map(k=>fields.get(k) || "");
  if (![first,second,a,b].every(v=>/^[1-9]\d{0,19}$/.test(v)) || first===second || a===b) return empty(400);
  const checks: Checks = {};
  try {
    const left = await customerOrders(first,checks);
    const right = await customerOrders(second,checks);
    checks.first = left.has(a);
    checks.second = right.has(b);
    checks.isolated = !left.has(b) && !right.has(a) && ![...left].some(order=>right.has(order));
    checks.verifiedOwners = checks.first && checks.second && checks.isolated ? 2 : 0;
    if (checks.verifiedOwners === 2) {
      const links = readLinks();
      checks.matched = readStatuses(new Set([a,b]),links).length;
    }
    return Response.json({checks},{headers});
  } catch (error) {
    return Response.json({checks,failed:error instanceof DeliveryCheckError ? error.message : "verification"},{status:503,headers});
  }
}

// App proxies strip session cookies, so this check is available only on the admin host.
export async function GET(request: NextRequest) {
  if (!verifySession(request.cookies.get(AUTH_COOKIE)?.value)) return empty(401);
  if (new URL(request.url).searchParams.get("verify") === "1") {
    const inputs = ["first","second","a","b"].map((key,i) =>
      '<label>' + ["ID kupca A","ID kupca B","ID narudžbe A","ID narudžbe B"][i] +
      '<input required inputmode="numeric" pattern="[0-9]{1,20}" type="text" style="-webkit-text-security:disc" autocomplete="off" name="'+key+'"></label>').join("");
    return new Response(`<!doctype html><html lang="bs"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Galago | Provjera dostave</title><style>body{color-scheme:dark;background:#151515;color:white;font:16px system-ui;margin:36px auto;padding:0 20px;max-width:440px}h1{font-size:23px}input,button{display:block;box-sizing:border-box;border:1px solid #666;border-radius:6px;font:inherit;padding:12px;width:100%;margin:6px 0 18px}button{cursor:pointer;background:#bfe9ff;color:#111;font-weight:600}</style>
      <h1>Provjera veze s narudžbama</h1><form method="post" action="?verify=1" autocomplete="off">${inputs}<button>Provjeri podudaranje</button></form></html>`, {
      headers:{...headers,"Content-Type":"text/html; charset=utf-8","Referrer-Policy":"same-origin",
        "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"},
    });
  }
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
