export const hour = 3600000;
export const day = 24 * hour;
const windowMs = 7 * day;
const kinds = ["visit", "add", "remove", "cart", "start", "purchase"] as const;
type Kind = typeof kinds[number];
type CartItem = { title: string; quantity: number; cents: number | null };
export type CartEvent = {
  id: string;
  visitor: string;
  at: number;
  kind: Kind;
  cents: number | null;
  items?: CartItem[];
};

function validAmount(cents: unknown) {
  return cents === null || (typeof cents === "number" && Number.isSafeInteger(cents) && cents >= 0 && cents < 100_000_000);
}

export function validCartEvent(value: unknown, now: number): value is CartEvent {
  if (!value || typeof value !== "object") return false;
  const e = value as CartEvent;
  const hash = (id: string) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
  const withItems = Object.hasOwn(e,"items");
  return Object.keys(e).length === (withItems ? 6 : 5) && hash(e.id) && hash(e.visitor) && kinds.includes(e.kind)
    && Number.isSafeInteger(e.at) && e.at >= now - hour && e.at <= now + 60_000
    && validAmount(e.cents)
    && (!withItems || (["cart","start","purchase"].includes(e.kind) && Array.isArray(e.items) && e.items.length > 0 && e.items.length <= 40
      && e.items.every(item => item && Object.keys(item).length === 3
        && typeof item.title === "string" && item.title.length <= 255 && item.title.trim().length > 0
        && Number.isSafeInteger(item.quantity) && item.quantity > 0 && item.quantity <= 10000
        && validAmount(item.cents))));
}

export function sarajevo(at: number) {
  return date.format(at);
}
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Sarajevo" });

type Basket = {
  visitor: string;
  items?: CartItem[];
  opened: number;
  last: number;
  started: boolean;
  cents: number | null;
  abandoned: boolean;
  paid: boolean;
  cleared: boolean;
};

type ReportEvent = Omit<CartEvent,"id">;

function productRanking(entries: Pick<ReportEvent,"items"|"visitor"|"cents">[], byBaskets = false) {
  const products = new Map<string, {
    title: string; buyers: Set<string>; orders: number; quantity: number; cents: number | null;
  }>();
  let missingOrders = 0;
  for (const { items, visitor, cents } of entries) {
    if (!items?.length) {
      missingOrders++;
      continue;
    }
    const lines = items.map(item => ({...item, title:item.title.normalize().trim().replace(/\s+/g," ")}));
    const singleProduct = lines.every(line => line.title.toLowerCase() === lines[0].title.toLowerCase());
    const seen = new Set<string>();
    // A checkout discount can make the sum of line prices differ from the subtotal.
    // Never assign the whole basket to each product or guess how to split a discount.
    const priced = cents !== null && items.every(item => item.cents !== null)
      && items.reduce((sum,item) => sum + (item.cents ?? 0),0) === cents;
    for (const item of lines) {
      const title = item.title;
      const key = title.toLowerCase();
      let row = products.get(key);
      if (!row) {
        row = {title, buyers:new Set(), orders:0, quantity:0, cents:0};
        products.set(key,row);
      }
      row.buyers.add(visitor);
      row.quantity += item.quantity;
      const firstLine = !seen.has(key);
      if (firstLine) row.orders++;
      seen.add(key);
      const value = singleProduct ? (firstLine ? cents : 0) : (priced ? item.cents : null);
      row.cents = value === null || row.cents === null ? null : row.cents + value;
    }
  }
  const rows = Array.from(products.values(), ({buyers,...row}) => ({...row, buyers:buyers.size}))
    .sort((a,b) => (byBaskets ? b.orders-a.orders : 0) || b.quantity-a.quantity || b.orders-a.orders ||
      (b.cents??0)-(a.cents??0) || a.title.localeCompare(b.title,"bs"));
  return {rows, missingOrders, quantity:rows.reduce((sum,r)=>sum+r.quantity,0)};
}

// Use a cohort of baskets opened in the period. Returns are matched within the same browser.
export function cartReport(events: Iterable<ReportEvent>, now: number, since: string) {
  const visitors = new Set<string>(), recovered = new Set<string>();
  const purchases: ReportEvent[] = [];
  const active = new Map<string, Basket>();
  const baskets: Basket[] = [];
  let orders = 0, revenue = 0, unpricedOrders = 0, added = 0, lastEvent = 0;
  const start = Date.parse(since + "T00:00:00Z");
  const inRange = (at: number) => at >= start || (at >= start - 2 * hour && sarajevo(at) >= since);
  for (const e of events) {
    lastEvent = e.at;
    const current = inRange(e.at);
    if (current) visitors.add(e.visitor);
    if (e.kind === "visit") continue;
    let b = active.get(e.visitor);
    if (b && e.at - b.last > windowMs) {
      active.delete(e.visitor);
      b = undefined;
    }
    if (e.kind === "purchase") {
      if (current) orders++;
      if (b) {
        b.paid = true;
        if (current && (b.abandoned || e.at - b.last >= hour)) {
          recovered.add(e.visitor);
          purchases.push(e);
          if (e.cents === null) unpricedOrders++;
          else revenue += e.cents;
        }
        active.delete(e.visitor);
      }
      continue;
    }
    if (e.kind === "cart" && e.cents === 0) {
      if (b) b.cleared = true;
      active.delete(e.visitor);
      continue;
    }
    if (current && e.kind === "add") added++;
    if (!b) {
      if (e.kind === "remove") continue;
      b = { visitor:e.visitor, opened: e.at, last: e.at, cents: null, started: false, paid: false, abandoned: false, cleared: false };
      active.set(e.visitor,b);
      if (current) baskets.push(b);
    }
    if (e.at - b.last >= hour) b.abandoned = true;
    b.last = e.at;
    if (e.kind === "start") b.started = true;
    // Only a complete snapshot represents the basket. A later edit invalidates it.
    b.items = e.items;
    // A line delta isn't necessarily the total after quantity discounts.
    if (e.kind === "add" || e.kind === "remove") b.cents = null;
    else if (e.cents !== null) b.cents = e.cents;
  }
  const open = baskets.filter(b => !b.cleared && !b.paid && now - b.last >= hour);
  const converted = baskets.filter(b => b.paid).length;
  const started = baskets.filter(b => b.started).length;
  const pending = baskets.filter(b => !b.cleared && !b.paid && now - b.last < hour).length;
  const decided = open.length + converted;
  return {
    visitors: visitors.size, added, baskets: baskets.length, started, converted, pending, orders,
    abandoned: open.length, checkoutAbandoned: open.filter(b => b.started).length,
    missing: open.filter(b => b.cents === null).length,
    abandonedCents: open.reduce((s,b) => s + (b.cents ?? 0), 0),
    rate: decided ? 100 * open.length / decided : null,
    recovered: recovered.size, returnedOrders:purchases.length, revenue, unpricedOrders, lastEvent,
    products: productRanking(purchases),
    abandonedProducts: productRanking(open,true)
  };
}
