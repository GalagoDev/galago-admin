import { createHmac, timingSafeEqual } from "node:crypto";
import { deliveryLabels, shipmentsFor, type ExportLink, type Scan } from "./delivery-events.ts";

export const deliveryShop = "wktcnu-i5.myshopify.com";
const fields = ["logged_in_customer_id", "path_prefix", "shop", "timestamp"];

// This path has no caller-supplied parameters. Only accept Shopify's four signed fields.
export function signedProxyId(query: URLSearchParams, secret: string, now = Date.now()) {
  if (!secret || query.size !== 5 || query.get("shop") !== deliveryShop ||
      query.get("path_prefix") !== "/apps/galago-dostava") return null;
  const id = query.get("logged_in_customer_id") ?? "";
  const stamp = query.get("timestamp") ?? "";
  const sig = query.get("signature") ?? "";
  if (!query.has("logged_in_customer_id") || (id !== "" && !/^[1-9][0-9]{0,19}$/.test(id)) || !/^[0-9]{10}$/.test(stamp) ||
      Math.abs(now - Number(stamp) * 1000) > 90000 || !/^[a-f0-9]{64}$/.test(sig)) return null;
  const message = fields.map(field => field + "=" + query.get(field)).join("");
  const expected = createHmac("sha256", secret).update(message).digest();
  return timingSafeEqual(expected, Buffer.from(sig, "hex")) ? id : null;
}

type OrderSearch = {
  errors?: unknown[];
  data?: {orders?: {nodes: {id: string; cancelledAt: string | null; customer?: {id:string} | null}[]}};
  extensions?: {search?: {query: string; parsed?: Record<string,unknown>; warnings?: unknown[]}[]};
};

// Check each order's relationship, even if Shopify returns extra search results.
export function verifiedOrderIds(customer: string, response: OrderSearch) {
  const nodes = response.data?.orders?.nodes;
  if (!/^[1-9]\d{0,19}$/.test(customer) || response.errors?.length || !Array.isArray(nodes)) {
    throw new Error("Missing Shopify order owner");
  }
  const ids = new Set<string>();
  for (const order of nodes) {
    if (order?.customer?.id !== "gid://shopify/Customer/" + customer || order.cancelledAt !== null) continue;
    const id = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/.exec(order.id)?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

// The Admin API can ignore an unsupported filter. Require confirmation it was parsed
// as one exact customer filter, not a general text search, before using any results.
export function ownedOrders(customer: string, response: OrderSearch) {
  const search = response.extensions?.search;
  const filter = search?.[0];
  const parsed = filter?.parsed;
  const ids = response.data?.orders?.nodes;
  if (!/^[1-9]\d{0,19}$/.test(customer) || response.errors?.length || !Array.isArray(ids) ||
      search?.length !== 1 || filter?.query !== "customer_id:" + customer ||
      filter.warnings?.length || parsed?.field !== "customer_id" || !matchesExact(parsed,customer)) {
    throw new Error("Missing verified Shopify customer filter");
  }
  const owned = new Set<string>();
  for (const node of ids) {
    const id = /^gid:\/\/shopify\/Order\/([1-9]\d*)$/.exec(node.id)?.[1];
    if (id && node.cancelledAt === null) owned.add(id);
  }
  return owned;
}

function matchesExact(parsed: Record<string,unknown>, customer: string) {
  const isId = (v: unknown) => (typeof v === "string" || Number.isSafeInteger(v)) && String(v) === customer;
  if (Object.keys(parsed).length === 3) return isId(parsed.gte) && isId(parsed.lte);
  if (Object.keys(parsed).length !== 2) return false;
  const range = parsed.range;
  if (range && typeof range === "object" && Object.keys(range).length === 2) {
    return "gte" in range && "lte" in range && isId(range.gte) && isId(range.lte);
  }
  return ["match_all","match_phrase","match_exact","eq","match","term"].some(key => isId(parsed[key]));
}

export function shipmentStatuses(owned: Set<string>, scans: Scan[], links: ExportLink[],
  carrier: Map<string, {expected: number; cancelled: number}>) {
  const results: {order: string; status: string; at: string}[] = [];
  const counts = new Map<string, number>();
  for (const link of links) {
    if (link.shopify_id) counts.set(link.shopify_id, (counts.get(link.shopify_id) || 0) + 1);
  }
  // Evaluate collisions across all parcels, not just those owned by this account.
  for (const item of shipmentsFor(scans, links)) {
    const id = item.link?.shopify_id;
    if (!id || !owned.has(id) || counts.get(id) !== 1 || item.conflict || item.link?.ambiguous ||
        !/^G[A-F0-9]{18}$/.test(item.ref) || item.stage === "review") continue;
    const record = carrier.get(item.id);
    const stage = record?.cancelled ? "cancelled" :
      record && record.expected !== item.parcels.length ? "partial" : item.stage;
    results.push({order: id, status: deliveryLabels[stage], at: item.last});
  }
  return results;
}
