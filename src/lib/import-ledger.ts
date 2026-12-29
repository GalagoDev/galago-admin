import { importInvoiceProgress, type ImportInvoice, type ImportPayment, type ImportsOverview, type ImportSupplier, type ImportCurrency } from "./import-payments-types";

export const invoiceKey = (s: string) => s.trim().toUpperCase().replace(/\s*([/-])\s*/g, "$1");

export function bankInvoiceNumber(reference: string) {
  const text = reference.toUpperCase().replace(/-(?:SHENGFENG?|HK TADEX|TADEX)\b.*$/, "");
  const refs = [...text.matchAll(/\b(?:INVOICE|INV|P\/I|FAKTURA)\b\.?\s*(?:(?:NO\.?|NUMBER|BR\.?|#)\s*)?[:：]?\s*([A-Z0-9]+(?:[-/][A-Z0-9]+)*)/g)];
  if (refs.length !== 1 || !/\d/.test(refs[0][1]) || refs[0][1].length < 4) return "";
  const trailing = text.slice((refs[0].index ?? 0) + refs[0][0].length);
  if (/^\s*(?:[-/,&+;]\s*|AND\s+|I\s+)?[A-Z]*\d|^\.\d/.test(trailing)) return "";
  return refs[0][1];
}

export function sameSupplier(p: ImportPayment, i: ImportInvoice) {
  return p.available && !p.ignored && p.kind === "payment" && p.supplier === i.supplier && p.currency === i.currency;
}

export function allocationConflicts(i: ImportInvoice, data: ImportsOverview) {
  return data.allocations.filter(a=>a.containerId===i.containerId).flatMap(a=>{
    const p=data.payments.find(p=>p.id===a.paymentId);
    if(!p || !sameSupplier(p,i)) return [];
    const number=bankInvoiceNumber(p.reference);
    return number && number!==invoiceKey(i.number) ? [{number,amount:a.amountMinor}] : [];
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
    const key = JSON.stringify([p.supplier,p.currency,ref]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }
  for (const invoice of data.invoices) {
    const number = invoiceKey(invoice.number);
    const group = groups.get(JSON.stringify([invoice.supplier,invoice.currency,number]));
    if (!group || data.invoices.filter(i => i.supplier === invoice.supplier && invoiceKey(i.number) === number).length !== 1) continue;
    const progress = importInvoiceProgress(invoice,data);
    if (progress.excluded || group.reduce((acc,p) => acc+p.amountMinor,0) > progress.remainingMinor) continue;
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
    foreign += a.amountMinor;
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
