export const hour = 3600000;
export const day = 24 * hour;
const windowMs = 7 * day;
const kinds = ["visit", "add", "remove", "cart", "start", "purchase"] as const;
type Kind = typeof kinds[number];
export type CartEvent = {
  id: string;
  visitor: string;
  at: number;
  kind: Kind;
  cents: number | null;
};

export function validCartEvent(value: unknown, now: number): value is CartEvent {
  if (!value || typeof value !== "object") return false;
  const e = value as CartEvent;
  const hash = (id: string) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
  return Object.keys(e).length === 5 && hash(e.id) && hash(e.visitor) && kinds.includes(e.kind)
    && Number.isSafeInteger(e.at) && e.at >= now - hour && e.at <= now + 60_000
    && (e.cents === null || (Number.isSafeInteger(e.cents) && e.cents >= 0 && e.cents < 100_000_000));
}

export function sarajevo(at: number) {
  return date.format(at);
}
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Sarajevo" });

type Basket = {
  opened: number;
  last: number;
  started: boolean;
  cents: number | null;
  abandoned: boolean;
  paid: boolean;
  cleared: boolean;
};

// Use a cohort of baskets opened in the period. Returns are matched within the same browser.
export function cartReport(events: Iterable<CartEvent>, now: number, since: string) {
  const visitors = new Set<string>(), recovered = new Set<string>();
  const active = new Map<string, Basket>();
  const baskets: Basket[] = [];
  let orders = 0, returnedOrders = 0, revenue = 0, unpricedOrders = 0, added = 0, lastEvent = 0;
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
          returnedOrders++;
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
      b = { opened: e.at, last: e.at, cents: null, started: false, paid: false, abandoned: false, cleared: false };
      active.set(e.visitor,b);
      if (current) baskets.push(b);
    }
    if (e.at - b.last >= hour) b.abandoned = true;
    b.last = e.at;
    if (e.kind === "start") b.started = true;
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
    recovered: recovered.size, returnedOrders, revenue, unpricedOrders, lastEvent
  };
}
