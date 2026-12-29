import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getImportPaymentsConfig } from "@/lib/import-payments-config";
import type { ImportAllocation, ImportContainer, ImportInvoice, ImportInvoiceDraft, ImportPayment, ImportsOverview, SourcePayment } from "@/lib/import-payments-types";
import { importSupplierIds, isImportSupplier, parseImportMoney } from "@/lib/import-payments-types";
import { importBankParserVersion, type ImportBankRow } from "@/lib/import-bank-parser";
import { automaticLinks, byArrival, invoiceKey } from "@/lib/import-ledger";

export const sourceSnapshotSchema = z.object({
  companyId: z.string().min(1).max(64),
  companyName: z.string().min(1).max(191),
  sourceFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  sourceThrough: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  payments: z.array(z.object({
    id: z.string().min(1).max(64), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    partner: z.string().max(191), reference: z.string().max(1000),
    amountMinor: z.number().int().positive().max(1_000_000_000_000), currency: z.enum(["BAM", "EUR", "USD"]),
    kind: z.enum(["payment", "fee"]), supplier: z.enum(importSupplierIds).nullable(),
    statement: z.string().max(100), account: z.string().max(191), fileId: z.string().max(64).nullable(),
    excluded: z.boolean().optional(), reversed: z.boolean().optional(), bamMinor: z.number().int().positive().optional(),
  })).max(20_000),
});

let initialized = false;
function db() {
  const database = getDb();
  if (!initialized) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS import_containers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, notes TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('planned','in_transit','received')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS import_payments (
        id TEXT PRIMARY KEY, data_json TEXT NOT NULL, supplier_override TEXT,
        available INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS import_allocations (
        id TEXT PRIMARY KEY, payment_id TEXT NOT NULL REFERENCES import_payments(id),
        container_id TEXT NOT NULL REFERENCES import_containers(id),
        amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
        request_id TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS import_allocation_payment ON import_allocations(payment_id);
      CREATE INDEX IF NOT EXISTS import_allocation_container ON import_allocations(container_id);
      CREATE TABLE IF NOT EXISTS import_sync (
        id INTEGER PRIMARY KEY CHECK(id=1), company_id TEXT, last_success_at TEXT,
        source_from TEXT, source_through TEXT, last_error TEXT,
        last_attempt_at INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO import_sync(id) VALUES(1);
      CREATE TABLE IF NOT EXISTS import_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, detail_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS import_invoice_files (
        id TEXT PRIMARY KEY, container_id TEXT NOT NULL, data_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS import_container_invoices (
        container_id TEXT PRIMARY KEY REFERENCES import_containers(id),
        file_id TEXT NOT NULL REFERENCES import_invoice_files(id), data_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS import_bank_documents (
        id TEXT PRIMARY KEY, hash TEXT NOT NULL, rows_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS import_container_info (
        id TEXT PRIMARY KEY REFERENCES import_containers(id) ON DELETE CASCADE, production INTEGER NOT NULL, supplier TEXT,
        expected_arrival TEXT
      );
      CREATE TABLE IF NOT EXISTS import_manual_payments (payment_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS import_next_arrival (
        id INTEGER PRIMARY KEY CHECK(id=1), container_id TEXT NOT NULL REFERENCES import_containers(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS import_source_info (
        id INTEGER PRIMARY KEY CHECK(id=1), parser TEXT NOT NULL DEFAULT '', stock_refs TEXT NOT NULL DEFAULT '[]'
      );
      INSERT OR IGNORE INTO import_source_info(id) VALUES(1);
      CREATE TABLE IF NOT EXISTS import_container_receipts (
        container_id TEXT PRIMARY KEY REFERENCES import_containers(id) ON DELETE CASCADE,
        purchase_id TEXT NOT NULL UNIQUE, number TEXT NOT NULL, delivery_date TEXT NOT NULL
      );
    `);
    if (!database.prepare("SELECT 1 FROM pragma_table_info('import_container_info') WHERE name='expected_arrival'").get()) {
      database.exec("ALTER TABLE import_container_info ADD COLUMN expected_arrival TEXT");
    }
    initialized = true;
  }
  return database;
}

function autoAllocate() {
  const data = getImportsOverview();
  const manual = new Set((db().prepare("SELECT payment_id FROM import_manual_payments").all() as { payment_id:string }[]).map(p=>p.payment_id));
  const post = db().prepare("INSERT INTO import_allocations(id,payment_id,container_id,amount_minor,request_id) VALUES(?,?,?,?,?)");
  for (const link of automaticLinks(data)) {
    if (manual.has(link.paymentId)) continue;
    const id = randomUUID();
    post.run(id, link.paymentId, link.containerId, link.amountMinor, "auto:"+id);
    audit("auto_allocated", { ...link, id });
  }
}

function audit(action: string, detail: unknown) {
  db().prepare("INSERT INTO import_audit(action,detail_json) VALUES(?,?)").run(action, JSON.stringify(detail));
}

const receiptSource = z.object({
  companyId: z.string().min(1).max(64),
  stockReferences: z.array(z.object({
    supplier: z.enum(importSupplierIds), invoice:z.string().trim().min(1).max(191), date:z.iso.date(), confirmed:z.boolean(),
  })).max(20_000).optional(),
  receipts: z.array(z.object({
    id: z.string().min(1).max(191), number: z.string().trim().min(1).max(191), date: z.iso.date(),
    supplier: z.enum(importSupplierIds), invoice: z.string().trim().min(1).max(191),
    currency: z.enum(["USD", "EUR", "BAM"]),
  })).max(20_000),
});

export function applyImportReceipts(input: unknown, expectedCompanyId: string) {
  const source = receiptSource.parse(input);
  const database = db();
  return database.transaction(() => {
    const data = getImportsOverview();
    if (source.companyId !== expectedCompanyId || (data.companyId && source.companyId !== data.companyId)) {
      throw new Error("Nalto firma ne odgovara konfiguraciji.");
    }
    if (source.stockReferences) {
      database.prepare("UPDATE import_source_info SET stock_refs=? WHERE id=1").run(JSON.stringify(source.stockReferences));
    }
    const key = (supplier: string, currency: string, ref: string) =>
      JSON.stringify([supplier, currency, invoiceKey(ref)]);
    const counts = new Map<string, number>();
    for (const r of source.receipts) {
      const k = key(r.supplier, r.currency, r.invoice);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    let received = 0;
    for (const r of source.receipts) {
      const k = key(r.supplier, r.currency, r.invoice);
      if (counts.get(k) !== 1) continue;
      const invoices = data.invoices.filter(i => key(i.supplier, i.currency, i.number) === k);
      if (invoices.length !== 1) continue;
      const id = invoices[0].containerId;
      // A recorded receipt is not reapplied if staff subsequently reopen this container.
      const inserted = database.prepare(`INSERT INTO import_container_receipts(container_id,purchase_id,number,delivery_date)
        VALUES(?,?,?,?) ON CONFLICT DO NOTHING`).run(id, r.id, r.number, r.date);
      if (!inserted.changes) continue;
      database.prepare("UPDATE import_containers SET status='received' WHERE id=?").run(id);
      database.prepare("UPDATE import_container_info SET production=0 WHERE id=?").run(id);
      database.prepare("DELETE FROM import_next_arrival WHERE container_id=?").run(id);
      audit("nalto_received", {containerId:id, ...r});
      received++;
    }
    return received;
  }).immediate();
}

export function applyImportSnapshot(input: unknown, expectedCompanyId: string) {
  const snapshot = sourceSnapshotSchema.parse(input);
  if (snapshot.companyId !== expectedCompanyId) throw new Error("Nalto firma ne odgovara konfiguraciji.");
  if (new Set(snapshot.payments.map(p => p.id)).size !== snapshot.payments.length) throw new Error("Nalto je vratio ponovljene transakcije.");
  const database = db();
  database.transaction(() => {
    const state = database.prepare("SELECT company_id FROM import_sync WHERE id=1").get() as { company_id: string | null };
    if (state.company_id && state.company_id !== snapshot.companyId) throw new Error("Nije dozvoljeno miješanje uplata različitih firmi.");
    const seen = new Set<string>();
    for (const p of snapshot.payments) {
      const order = p.reference.split(" · ")[0].trim();
      if (p.kind !== "payment" || !/^\d{6,20}$/.test(order)) continue;
      const key = JSON.stringify([p.account,p.currency,p.date,order]);
      if (seen.has(key)) throw new Error("Ponovljeni nalog u izvodima.");
      seen.add(key);
    }
    database.prepare("UPDATE import_payments SET available=0").run();
    for (const payment of snapshot.payments) {
      const previous = database.prepare("SELECT data_json,supplier_override FROM import_payments WHERE id=?").get(payment.id) as { data_json: string; supplier_override: string | null } | undefined;
      const allocated = database.prepare("SELECT COUNT(*) AS n FROM import_allocations WHERE payment_id=?").get(payment.id) as { n: number };
      const before = previous ? JSON.parse(previous.data_json) as SourcePayment : null;
      // Never silently change the money/currency/supplier underneath saved allocations.
      const supplierChanged = (before?.supplier || previous?.supplier_override) !== (payment.supplier || previous?.supplier_override);
      if (allocated.n && before && (supplierChanged || Boolean(before.excluded) !== Boolean(payment.excluded) || ["amountMinor", "currency", "kind"].some(key => before[key as keyof SourcePayment] !== payment[key as keyof SourcePayment]))) continue;
      database.prepare(`INSERT INTO import_payments(id,data_json,available) VALUES(?,?,1)
        ON CONFLICT(id) DO UPDATE SET data_json=excluded.data_json,available=1`).run(payment.id, JSON.stringify(payment));
      if (payment.supplier) database.prepare("UPDATE import_payments SET supplier_override=NULL WHERE id=?").run(payment.id);
    }
    database.prepare(`UPDATE import_sync SET company_id=?,last_success_at=?,source_from=?,source_through=?,last_error=NULL,lease_until=0 WHERE id=1`)
      .run(snapshot.companyId, new Date().toISOString(), snapshot.sourceFrom, snapshot.sourceThrough);
    database.prepare("UPDATE import_source_info SET parser=? WHERE id=1").run(importBankParserVersion);
    autoAllocate();
    audit("sync", { payments: snapshot.payments.length });
  }).immediate();
  return snapshot.payments.length;
}

export function getImportsOverview(): ImportsOverview {
  const database = db();
  const containers = database.prepare(`SELECT c.id,c.name,c.notes,CASE WHEN d.production=1 THEN 'production' ELSE c.status END AS status,
    d.supplier, c.created_at AS createdAt, d.expected_arrival AS expectedArrival, r.number AS receiptNumber, r.delivery_date AS receiptDate
    FROM import_containers c LEFT JOIN import_container_info d ON c.id=d.id
    LEFT JOIN import_container_receipts r ON r.container_id=c.id AND c.status='received'
    ORDER BY c.created_at DESC,c.id`).all() as ImportContainer[];
  const next = database.prepare("SELECT container_id FROM import_next_arrival WHERE id=1").get() as {container_id:string}|undefined;
  const first = next && containers.find(c=>c.id===next.container_id && c.status!=="received");
  if (first) first.nextArrival = true;
  const allocations = (database.prepare("SELECT id,payment_id AS paymentId,container_id AS containerId,amount_minor AS amountMinor,request_id LIKE 'auto:%' AS automatic FROM import_allocations ORDER BY created_at,id").all() as Array<Omit<ImportAllocation,"automatic">&{automatic:number}>).map(a=>({...a,automatic:!!a.automatic}));
  const amounts = new Map<string, number>();
  for (const a of allocations) amounts.set(a.paymentId, (amounts.get(a.paymentId) || 0) + a.amountMinor);
  const payments = (database.prepare("SELECT * FROM import_payments").all() as Array<{ id: string; data_json: string; supplier_override: string | null; available: number }>).map((row): ImportPayment => {
    const source = JSON.parse(row.data_json) as SourcePayment;
    const override = row.supplier_override;
    return { ...source, sourceSupplier: source.supplier,
      supplier: isImportSupplier(override) ? override : source.supplier,
      ignored: override === "OTHER" || !!source.reversed, available: Boolean(row.available), allocatedMinor: amounts.get(row.id) || 0 };
  }).filter(p => !p.excluded).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  const state = database.prepare("SELECT * FROM import_sync WHERE id=1").get() as {
    company_id: string | null; last_success_at: string | null; source_from: string | null; source_through: string | null; last_error: string | null;
  };
  const invoices = (database.prepare("SELECT data_json FROM import_container_invoices").all() as Array<{ data_json: string }>).map(row => JSON.parse(row.data_json) as ImportInvoice);
  const refs = database.prepare("SELECT stock_refs FROM import_source_info WHERE id=1").get() as {stock_refs:string};
  return { containers:byArrival(containers,payments,allocations), payments, allocations, invoices, stockReferences:JSON.parse(refs.stock_refs), lastSyncAt: state.last_success_at, sourceFrom: state.source_from,
    sourceThrough: state.source_through, error: state.last_error, companyId: state.company_id,
    configured: Boolean(getImportPaymentsConfig()) };
}

export function getImportBankDocument(id: string, hash: string): ImportBankRow[] | null {
  const row = db().prepare("SELECT rows_json FROM import_bank_documents WHERE id=? AND hash=?").get(id, `${hash}:${importBankParserVersion}`) as { rows_json: string } | undefined;
  return row ? JSON.parse(row.rows_json) as ImportBankRow[] : null;
}

export function getImportBankDocumentHashes() {
  const rows = db().prepare("SELECT id,hash FROM import_bank_documents ORDER BY rowid DESC LIMIT 500").all() as Array<{ id: string; hash: string }>;
  return Object.fromEntries(rows.filter(row => row.hash.endsWith(`:${importBankParserVersion}`)).map(row => [row.id, row.hash.split(":")[0]]));
}

export function saveImportBankDocument(id: string, hash: string, rows: ImportBankRow[]) {
  db().prepare("INSERT INTO import_bank_documents(id,hash,rows_json) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,rows_json=excluded.rows_json")
    .run(id, `${hash}:${importBankParserVersion}`, JSON.stringify(rows));
}

export function saveImportContainer(input: unknown) {
  const value = z.object({ id: z.string().uuid().optional(), name: z.string().trim().min(1).max(80),
    expectedArrival: z.iso.date().nullish(), nextArrival: z.boolean().optional(),
    notes: z.string().trim().max(1000), supplier: z.enum(importSupplierIds).nullish(), status: z.enum(["planned", "production", "in_transit", "received"]) }).parse(input);
  const status = value.status === "production" ? "planned" : value.status;
  const id = value.id || randomUUID();
  const database = db();
  database.transaction(() => {
    if (database.prepare("SELECT id FROM import_containers WHERE name=? COLLATE NOCASE AND id<>?").get(value.name, id)) throw new Error("Kontejner s tom oznakom već postoji.");
    if (value.id) {
      if (!database.prepare("UPDATE import_containers SET name=?,notes=?,status=? WHERE id=?").run(value.name, value.notes, status, id).changes) throw new Error("Kontejner nije pronađen.");
      const data = getImportsOverview();
      if (value.supplier && (data.invoices.some(i=>i.containerId===id && i.supplier!==value.supplier) || data.allocations.some(a=>a.containerId===id && data.payments.find(p=>p.id===a.paymentId)?.supplier!==value.supplier))) throw new Error("Dobavljač se razlikuje od fakture ili uplata.");
    } else database.prepare("INSERT INTO import_containers(id,name,notes,status) VALUES(?,?,?,?)").run(id, value.name, value.notes, status);
    database.prepare(`INSERT INTO import_container_info(id,production,supplier,expected_arrival) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET production=excluded.production, supplier=excluded.supplier,
      expected_arrival=CASE WHEN ? THEN excluded.expected_arrival ELSE import_container_info.expected_arrival END`)
      .run(id, Number(value.status === "production"), value.supplier || null, value.expectedArrival ?? null, Number(value.expectedArrival !== undefined));
    if (status==="received" || value.nextArrival===false) {
      database.prepare("DELETE FROM import_next_arrival WHERE container_id=?").run(id);
    } else if (value.nextArrival) {
      database.prepare("INSERT OR REPLACE INTO import_next_arrival(id,container_id) VALUES(1,?)").run(id);
    }
    audit("container_saved", { ...value, id });
  }).immediate();
}

export function removeImportContainer(id: string) {
  z.string().uuid().parse(id);
  db().transaction(() => {
    if (db().prepare("SELECT 1 FROM import_allocations WHERE container_id=? LIMIT 1").get(id)) throw new Error("Prvo uklonite raspored uplata iz ovog kontejnera.");
    db().prepare("DELETE FROM import_container_invoices WHERE container_id=?").run(id);
    db().prepare("DELETE FROM import_containers WHERE id=?").run(id);
    audit("container_removed", { id });
  }).immediate();
}

export function addImportInvoiceFile(draft: ImportInvoiceDraft) {
  db().transaction(() => {
    if (draft.containerId !== "new" && !db().prepare("SELECT id FROM import_containers WHERE id=?").get(draft.containerId)) throw new Error("Kontejner nije pronađen.");
    db().prepare("INSERT INTO import_invoice_files(id,container_id,data_json) VALUES(?,?,?)").run(draft.fileId, draft.containerId, JSON.stringify(draft));
    audit("invoice_uploaded", { fileId: draft.fileId, containerId: draft.containerId });
  }).immediate();
}

export function getImportInvoiceFile(id: string): ImportInvoiceDraft | null {
  if (!z.string().uuid().safeParse(id).success) return null;
  const row = db().prepare("SELECT data_json FROM import_invoice_files WHERE id=?").get(id) as { data_json: string } | undefined;
  return row ? JSON.parse(row.data_json) as ImportInvoiceDraft : null;
}

const cost = z.number().int().min(0).max(1_000_000_000);
export const importInvoiceInput = z.object({
  containerId: z.union([z.string().uuid(),z.literal("new")]), name: z.string().trim().max(80).optional(), fileId: z.string().uuid(),
  number: z.string().trim().max(100), amount: z.string().max(30), currency: z.enum(["USD", "EUR", "BAM"]), supplier: z.enum(importSupplierIds),
  costs: z.object({freight:cost, customs:cost, forwarding:cost, other:cost, rate:z.number().min(0).max(100)}).optional(),
  items: z.array(z.object({name:z.string().trim().min(1).max(140),quantity:z.number().int().positive().max(1000000),
    unitMinor:cost.positive(),valueMinor:cost.positive()})).max(250).optional()
});

export function saveImportInvoice(input: unknown) {
  const value = importInvoiceInput.parse(input);
  const totalMinor = parseImportMoney(value.amount);
  db().transaction(() => {
    const file = getImportInvoiceFile(value.fileId);
    if (!file || (file.containerId !== "new" && file.containerId !== value.containerId)) throw new Error("Faktura ne pripada ovom kontejneru.");
    const data = getImportsOverview();
    if (file.containerId === "new" && data.invoices.some(i=>i.containerId===value.containerId)) throw new Error("Kontejner već ima fakturu. Otvorite kontejner za izmjenu.");
    if (value.containerId === "new") {
      const name = value.name || file.containerNumber || value.supplier+" "+value.number;
      if (!name.trim() || data.containers.some(c=>c.name.toLowerCase()===name.trim().toLowerCase())) throw new Error("Oznaka kontejnera već postoji.");
      value.containerId = randomUUID();
      db().prepare("INSERT INTO import_containers(id,name,notes,status) VALUES(?,?,?,?)").run(value.containerId,name.trim(),"","planned");
    }
    if(file.containerId==="new"){
      file.containerId = value.containerId;
      db().prepare("UPDATE import_invoice_files SET container_id=?,data_json=? WHERE id=?").run(value.containerId,JSON.stringify(file),file.fileId);
    }
    const previous = data.invoices.find(i=>i.containerId===value.containerId);
    if (previous && (previous.supplier !== value.supplier || previous.currency !== value.currency ||
      invoiceKey(previous.number) !== invoiceKey(value.number))) {
      db().prepare("DELETE FROM import_container_receipts WHERE container_id=?").run(value.containerId);
    }
    if (value.items?.some(r=>Math.abs(r.quantity*r.unitMinor-r.valueMinor)>r.quantity*.51+1)) throw new Error("Provjerite količinu, cijenu i iznos stavke.");
    if (value.number && data.invoices.some(i=>i.containerId!==value.containerId && i.supplier===value.supplier && invoiceKey(i.number)===invoiceKey(value.number))) throw new Error("Faktura ovog dobavljača je već povezana.");
    const assigned = data.allocations.filter(a=>a.containerId===value.containerId);
    if (previous && assigned.length && invoiceKey(previous.number)!==invoiceKey(value.number)) throw new Error("Prvo uklonite raspored uplata za prethodnu fakturu.");
    if (assigned.some(a=>{const p=data.payments.find(p=>p.id===a.paymentId);return !p || p.supplier!==value.supplier || (p.kind==="payment" && p.currency!==value.currency);})) throw new Error("Valuta ili dobavljač ne odgovara postojećim uplatama.");
    if (data.containers.some(c=>c.id===value.containerId && c.supplier && c.supplier!==value.supplier)) throw new Error("Dobavljač ne odgovara kontejneru.");
    if (!db().prepare("SELECT id FROM import_containers WHERE id=?").get(value.containerId)) throw new Error("Kontejner nije pronađen.");
    const invoice: ImportInvoice = { containerId: value.containerId, fileId: file.fileId, filename: file.filename, number: value.number,
      totalMinor, currency: value.currency, supplier: value.supplier, warning: file.warning,
      items: value.items ?? file.items, goodsMinor:file.goodsMinor ?? previous?.goodsMinor, costs:value.costs ?? previous?.costs, printedTotal:file.totalMinor, containerNumber:file.containerNumber,
      settlement: file.supplier===value.supplier && file.currency===value.currency && invoiceKey(file.number)===invoiceKey(value.number) ? file.settlement : undefined };
    db().prepare(`INSERT INTO import_container_invoices(container_id,file_id,data_json) VALUES(?,?,?)
      ON CONFLICT(container_id) DO UPDATE SET file_id=excluded.file_id,data_json=excluded.data_json`).run(value.containerId, value.fileId, JSON.stringify(invoice));
    audit("invoice_confirmed", invoice);
    autoAllocate();
  }).immediate();
}

export function removeImportInvoice(containerId: string) {
  z.string().uuid().parse(containerId);
  db().transaction(() => {
    db().prepare("DELETE FROM import_container_receipts WHERE container_id=?").run(containerId);
    db().prepare("DELETE FROM import_container_invoices WHERE container_id=?").run(containerId);
    audit("invoice_unlinked", { containerId });
  }).immediate();
}

// Backfill existing PDF lines without changing the accepted amount or allocating money.
export function addMissingGoods(fileId: string, read: Pick<ImportInvoiceDraft,"items"|"goodsMinor"|"totalMinor"|"currency"|"supplier"|"number">) {
  db().transaction(()=>{
    const row = db().prepare("SELECT data_json FROM import_container_invoices WHERE file_id=?").get(fileId) as {data_json:string}|undefined;
    if(!row) return;
    const current = JSON.parse(row.data_json) as ImportInvoice;
    if (current.items || !read.items?.length || current.currency!==read.currency || current.supplier!==read.supplier || invoiceKey(current.number)!==invoiceKey(read.number)) return;
    const next = {...current, items:read.items,goodsMinor:read.goodsMinor,printedTotal:read.totalMinor};
    db().prepare("UPDATE import_container_invoices SET data_json=? WHERE file_id=?").run(JSON.stringify(next),fileId);
    audit("goods_read",{fileId,rows:read.items.length});
  }).immediate();
}

export function classifyImportPayment(id: string, supplier: string) {
  z.enum([...importSupplierIds, "OTHER", ""]).parse(supplier);
  db().transaction(() => {
    const row = db().prepare("SELECT data_json FROM import_payments WHERE id=? AND available=1").get(id) as { data_json: string } | undefined;
    if (!row) throw new Error("Uplata nije dostupna. Osvježite podatke.");
    if ((JSON.parse(row.data_json) as SourcePayment).supplier) throw new Error("Dobavljač je naveden u izvornom izvodu.");
    if (db().prepare("SELECT 1 FROM import_allocations WHERE payment_id=? LIMIT 1").get(id)) throw new Error("Prvo uklonite raspored ove uplate.");
    db().prepare("UPDATE import_payments SET supplier_override=? WHERE id=?").run(supplier || null, id);
    audit("supplier_confirmed", { id, supplier });
    autoAllocate();
  }).immediate();
}

export function allocateImportPayment(input: unknown) {
  const value = z.object({ paymentId: z.string().min(1).max(64), containerId: z.string().uuid(),
    amount: z.string().max(30), requestId: z.string().uuid() }).parse(input);
  const amount = parseImportMoney(value.amount);
  db().transaction(() => {
    const previous = db().prepare("SELECT payment_id,container_id,amount_minor FROM import_allocations WHERE request_id=?").get(value.requestId) as { payment_id: string; container_id: string; amount_minor: number } | undefined;
    if (previous) {
      if (previous.payment_id !== value.paymentId || previous.container_id !== value.containerId || previous.amount_minor !== amount) throw new Error("Zahtjev je već iskorišten.");
      return;
    }
    const data = getImportsOverview();
    const payment = data.payments.find(p => p.id === value.paymentId);
    if (!payment?.available || payment.ignored || !payment.supplier) throw new Error("Prvo potvrdite dobavljača dostupne uplate.");
    const invoice = data.invoices.find(i=>i.containerId===value.containerId);
    const owner = invoice?.supplier || data.containers.find(c=>c.id===value.containerId)?.supplier;
    if ((owner && owner!==payment.supplier) || (invoice && payment.kind==="payment" && invoice.currency!==payment.currency)) throw new Error("Dobavljač ili valuta ne odgovara kontejneru.");
    if (amount > payment.amountMinor - payment.allocatedMinor) throw new Error("Iznos je veći od neraspoređenog dijela uplate.");
    if (!db().prepare("SELECT id FROM import_containers WHERE id=?").get(value.containerId)) throw new Error("Kontejner nije pronađen.");
    db().prepare("INSERT INTO import_allocations(id,payment_id,container_id,amount_minor,request_id) VALUES(?,?,?,?,?)")
      .run(randomUUID(), value.paymentId, value.containerId, amount, value.requestId);
    audit("allocated", { ...value, amountMinor: amount });
  }).immediate();
}

export function removeImportAllocation(id: string) {
  z.string().uuid().parse(id);
  db().transaction(() => {
    const previous = db().prepare("SELECT * FROM import_allocations WHERE id=?").get(id);
    if (!previous) return;
    db().prepare("INSERT OR IGNORE INTO import_manual_payments(payment_id) SELECT payment_id FROM import_allocations WHERE id=?").run(id);
    db().prepare("DELETE FROM import_allocations WHERE id=?").run(id);
    audit("allocation_removed", previous);
  }).immediate();
}

export function claimImportSync(manual = false) {
  const now = Date.now();
  return db().prepare(`UPDATE import_sync SET last_attempt_at=?,lease_until=? WHERE id=1 AND lease_until<=?
    AND last_attempt_at <= ? - CASE WHEN ?=1 THEN 60000 WHEN last_error IS NOT NULL THEN 900000
      WHEN (SELECT parser FROM import_source_info WHERE id=1)<>? THEN 60000 ELSE 21600000 END`)
    .run(now, now + 90_000, now, now, manual ? 1 : 0, importBankParserVersion).changes > 0;
}

export function failImportSync(reason?: { phase: string; code: string; name: string }) {
  db().prepare("UPDATE import_sync SET lease_until=0,last_error=? WHERE id=1")
    .run((reason?.phase === "statements" ? "Obrada bankovnih izvoda nije uspjela." : reason?.phase === "store" ? "Podaci s izvoda nisu usklađeni." : "Nalto trenutno nije dostupan.")+" Prikazani su posljednji uspješno preuzeti podaci.");
  if (reason) audit("sync_failed", reason);
}
