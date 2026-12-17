import Database from "better-sqlite3";
import path from "node:path";
import { ensureStorage } from "./storage.ts";
import { cartReport, day, sarajevo, type CartEvent } from "./cart-funnel.ts";

let connection: Database.Database | undefined;
function metricsDb() {
  if (connection) return connection;
  const db = new Database(path.join(ensureStorage().data,"cart-metrics.sqlite"), { timeout: 2000 });
  db.pragma("journal_mode = WAL");
  db.pragma("max_page_count = 65536");
  db.exec(`CREATE TABLE IF NOT EXISTS events(
    id BLOB PRIMARY KEY, visitor BLOB NOT NULL, at INTEGER NOT NULL,
    kind TEXT NOT NULL, cents INTEGER
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS events_at ON events(at);
  CREATE INDEX IF NOT EXISTS events_visitor ON events(visitor,at)`);
  connection = db;
  return db;
}

let nextCleanup = 0;
function clean(db: Database.Database, now: number) {
  if (now < nextCleanup) return;
  db.prepare("DELETE FROM events WHERE at < ?").run(now - 39 * day);
  nextCleanup = now + day;
}

export function writeCartEvent(e: CartEvent, now: number) {
  const db = metricsDb();
  clean(db,now);
  const visitor = Buffer.from(e.visitor,"hex");
  const count = db.prepare("SELECT count(*) AS n FROM events WHERE visitor=? AND at>=?").get(visitor,now - 60000) as {n:number};
  if (count.n >= 90) return false;
  db.prepare("INSERT OR IGNORE INTO events (id,visitor,at,kind,cents) VALUES (?,?,?,?,?)")
    .run(Buffer.from(e.id,"hex"),visitor,e.at,e.kind,e.cents);
  return true;
}

export function readCartMetrics(days: number, now = Date.now()) {
  const db = metricsDb();
  clean(db,now);
  const since = new Date(Date.parse(sarajevo(now)) - (days - 1) * day).toISOString().slice(0,10);
  const rows = db.prepare(`SELECT hex(visitor) AS visitor, at, kind, cents FROM events
    WHERE at >= ? AND at <= ? ORDER BY at,
    CASE kind WHEN 'add' THEN 1 WHEN 'remove' THEN 2 WHEN 'cart' THEN 3 WHEN 'start' THEN 4 ELSE 5 END`)
    .iterate(Date.parse(since) - 8 * day,now + 60000) as Iterable<CartEvent>;
  return cartReport(rows,now,since);
}
