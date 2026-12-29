import { creditedAmount, importInvoiceProgress, type ImportContainer, type ImportInvoice, type ImportPayment, type ImportsOverview, type ImportSupplier, type ImportCurrency } from "./import-payments-types";

export function byArrival(containers: ImportContainer[], payments: ImportPayment[], allocations: ImportsOverview["allocations"]) {
  const dates = new Map(payments.filter(p=>p.available && !p.ignored && p.kind==="payment").map(p=>[p.id,p.date]));
  const firstPayment = new Map<string,string>();
  for (const a of allocations) {
    const date = dates.get(a.paymentId);
    if (date && date < (firstPayment.get(a.containerId) ?? "9999-12-31")) firstPayment.set(a.containerId,date);
  }
  const rank = { in_transit:0, production:1, planned:2, received:3 };
  // Unscheduled shipments precede production and orders. Deposits order the backlog, not the voyage.
  const fallback = (c:ImportContainer) => (c.status==="in_transit" ? c.createdAt : firstPayment.get(c.id) ?? c.createdAt) ?? "";
  return [...containers].sort((a,b)=>{
    if (a.status==="received" || b.status==="received") {
      if (a.status===b.status) return 0;
      return a.status==="received" ? 1 : -1;
    }
    return Number(!!b.nextArrival) - Number(!!a.nextArrival)
      || (a.expectedArrival || "9999-12-31").localeCompare(b.expectedArrival || "9999-12-31")
      || rank[a.status]-rank[b.status]
      || fallback(a).localeCompare(fallback(b))
      || a.name.localeCompare(b.name,"bs",{numeric:true});
  });
}

export const invoiceKey = (s: string) => s.trim().toUpperCase().replace(/\s*([/-])\s*/g, "$1");

export function bankInvoiceNumber(reference: string) {
  const text = reference.toUpperCase().replace(/-(?:SHENGFENG?|HK TADEX|TADEX|HUIDA IMPORT|LANGFANG BOLEN)\b.*$/, "")
    .replace(/\bINVOICE\s+P\/I\b/g, "P/I");
  const refs = [...text.matchAll(/\b(?:INVOICE|INV|P\/I|FAKTURA|ORDER)\b\.?\s*(?:(?:NO\.?|NUMBER|BR\.?|#)\s*)?[:：]?\s*([A-Z0-9]+(?:[-/][A-Z0-9]+)*)/g)];
  if (refs.length !== 1 || !/\d/.test(refs[0][1]) || refs[0][1].length < 4) return "";
  const trailing = text.slice((refs[0].index ?? 0) + refs[0][0].length);
  if (/^\s*(?:[-/,&+;]\s*|AND\s+|I\s+)?[A-Z]*\d|^\.\d/.test(trailing)) return "";
  return refs[0][1];
}

export function sameSupplier(p: ImportPayment, i: ImportInvoice) {
  return p.available && !p.ignored && p.kind === "payment" && p.supplier === i.supplier && p.currency === i.currency;
}

export function matchesInvoice(i: ImportInvoice, ref: string) {
  return !!ref && (invoiceKey(i.number) === ref || !!i.settlement?.references?.some(alias => invoiceKey(alias) === ref));
}

export type PendingImport = {
  key: string; supplier: ImportSupplier; currency: ImportCurrency; reference: string;
  amount: number; count: number; date: string; stock: ImportsOverview["stockReferences"];
};

// A bank reference may cover several containers. Never create a shipment or allocate money from this list.
export function pendingImports(data: ImportsOverview) {
  const groups = new Map<string, PendingImport>();
  for (const p of data.payments) {
    if (!p.available || p.ignored || !p.supplier || p.kind !== "payment" || p.amountMinor <= p.allocatedMinor) continue;
    const reference = bankInvoiceNumber(p.reference);
    if (reference && data.invoices.some(i => sameSupplier(p, i) && matchesInvoice(i,reference))) continue;
    const key = JSON.stringify([p.supplier, p.currency, reference || p.id]);
    let group = groups.get(key);
    if (!group) {
      const stock = data.stockReferences.filter(r => {
        if (r.supplier !== p.supplier || !reference) return false;
        const ref = invoiceKey(r.invoice);
        return ref === reference || (ref.startsWith(reference + "-") && /^\d{2}$/.test(ref.slice(reference.length+1)));
      });
      group = {key, supplier:p.supplier, currency:p.currency, reference, amount:0, count:0, date:p.date, stock};
      groups.set(key, group);
    }
    group.count++;
    group.amount += p.amountMinor - p.allocatedMinor;
    if (p.date > group.date) group.date = p.date;
  }
  return [...groups.values()].sort((a,b) => b.date.localeCompare(a.date));
}

export function allocationConflicts(i: ImportInvoice, data: ImportsOverview) {
  return data.allocations.filter(a=>a.containerId===i.containerId).flatMap(a=>{
    const p=data.payments.find(p=>p.id===a.paymentId);
    if(!p || !sameSupplier(p,i)) return [];
    const number=bankInvoiceNumber(p.reference);
    return number && !matchesInvoice(i,number) ? [{number,amount:a.amountMinor}] : [];
  });
}

// Only untouched transfers with a unique explicit invoice reference can be posted automatically.
export function automaticLinks(data: ImportsOverview) {
  const links: { paymentId: string; containerId: string; amountMinor: number }[] = [];
  const groups = new Map<string, ImportPayment[]>();
  for (const p of data.payments) {
    if (!p.available || p.ignored || p.kind !== "payment" || p.allocatedMinor || !p.supplier) continue;
    const ref = bankInvoiceNumber(p.reference);
    // A split transfer can cite just the first invoice in the description.
    if (!ref || /\b(?:INVOICES|FAKTURE|FAKTURA\s+I)\b/i.test(p.reference) || /\d{4,}\/\d{4,}/.test(ref)) continue;
    const matches = data.invoices.filter(i => sameSupplier(p,i) && matchesInvoice(i,ref));
    if (matches.length !== 1) continue;
    const key = matches[0].containerId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }
  for (const invoice of data.invoices) {
    const group = groups.get(invoice.containerId);
    if (!group) continue;
    const progress = importInvoiceProgress(invoice,data);
    if (progress.excluded || group.reduce((acc,p) => acc+creditedAmount(invoice,p.id,p.amountMinor),0) > progress.remainingMinor) continue;
    for (const p of group) links.push({ paymentId: p.id, containerId: invoice.containerId, amountMinor: p.amountMinor });
  }
  return links;
}

export function supplierLedger(data: ImportsOverview, supplier: ImportSupplier, currency: ImportCurrency) {
  const invoices = data.invoices.filter(i => i.supplier === supplier && i.currency === currency);
  const payments = data.payments.filter(p => p.available && !p.ignored && p.supplier === supplier && p.currency === currency && p.kind === "payment");
  const result = { invoiced: 0, paid: payments.reduce((a,p)=>a+p.amountMinor,0), remaining: 0, overpaid: 0, advances: 0 };
  let applied = 0;
  for (const i of invoices) {
    const part = importInvoiceProgress(i,data);
    result.invoiced += i.totalMinor;
    applied += part.paidMinor;
    result.remaining += part.remainingMinor;
    result.overpaid += part.overpaidMinor;
  }
  result.advances = result.paid - applied;
  return result;
}

export function landedCosts(i: ImportInvoice, data: ImportsOverview) {
  const costs = i.costs;
  const payments = new Map(data.payments.map(p=>[p.id,p]));
  let foreign = 0, km = 0;
  for (const a of data.allocations) {
    if (a.containerId !== i.containerId) continue;
    const p = payments.get(a.paymentId);
    if (!p || !sameSupplier(p,i) || !p.bamMinor) continue;
    foreign += creditedAmount(i,p.id,a.amountMinor);
    km += Math.round(p.bamMinor * (a.amountMinor/p.amountMinor));
  }
  const rate = i.currency === "BAM" ? 1 : costs?.rate || (foreign === i.totalMinor ? km / foreign : 0);
  const extra = costs ? costs.customs + costs.freight + costs.forwarding + costs.other : 0;
  const total = rate ? Math.round(i.totalMinor * rate) + extra : null;
  const goods = (i.items || []).reduce((s,l)=>s+l.valueMinor,0);
  // Allocate the full invoice (including embedded charges) plus additional local costs by goods value.
  let running = 0, used = 0;
  const shares = (i.items || []).map(line => {
    if (total === null || !goods || (i.goodsMinor && Math.abs(i.goodsMinor-goods) > (i.items?.length ?? 0))) return null;
    running += line.valueMinor;
    const next = Math.round(total*(running/goods));
    const share = next - used;
    used = next;
    return share;
  });
  return { total, rate, extra, shares, goods };
}
