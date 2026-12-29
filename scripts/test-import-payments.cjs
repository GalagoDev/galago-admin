/* eslint-disable @typescript-eslint/no-require-imports -- Isolated SQLite and server-action tests. */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), Module = require("node:module"), ts = require("typescript");
const { randomUUID } = require("node:crypto");
const Database = require("better-sqlite3");
const database = new Database(":memory:");
const os = require("node:os");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "galago-import-invoice-test-"));
process.env.STORAGE_DIR = temp;
database.pragma("foreign_keys=ON");
// An existing installation must keep its container metadata when the ETA column is added.
database.exec("CREATE TABLE import_container_info (id TEXT PRIMARY KEY REFERENCES import_containers(id) ON DELETE CASCADE, production INTEGER NOT NULL, supplier TEXT)");
const root = path.resolve(__dirname, ".."), resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function(request, parent, ...rest) { return resolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, parent, ...rest); };
Module._extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, file);
let authenticated = true;
Module._load = function(request, parent, isMain) {
  if (request === "server-only") return {};
  if (request === "@/lib/db") return { getDb: () => database };
  if (request === "@/lib/auth") return { isAuthenticated: async () => authenticated };
  if (request === "next/cache") return { revalidatePath: () => {} };
  if (request === "node:child_process") {
    const native=load.call(this,request,parent,isMain);
    return {...native,execFile:(...args)=>native.execFile(...args)};
  }
  return load.call(this, request, parent, isMain);
};
const lib = require("../src/lib/import-payments.ts");
const { parseImportMoney, importInvoiceProgress } = require("../src/lib/import-payments-types.ts");
const { parseImportInvoiceLines } = require("../src/lib/import-invoice-parser.ts");
const { updateImportsAction } = require("../src/app/actions/imports.ts");
const payment = (id, extra = {}) => ({ id, date: "2026-11-03", partner: "", reference: "Bank reference", amountMinor: 600000, currency: "USD", kind: "payment", supplier: null, statement: "2026/19", account: "USD account", fileId: null, ...extra });
const input = { companyId: "company-a", companyName: "Synthetic company", sourceFrom: "2026-06-01", sourceThrough: "2026-11-14", payments: [payment("one"), payment("two", { supplier: "TADEX" }), payment("fee", { amountMinor: 2626, currency: "BAM", kind: "fee", supplier: "SHENGFENG" })] };
async function main() {
  const parsed = parseImportInvoiceLines(["SHENGFENG E-TEN INTERNATIONAL TRADE CO.,LTD", "INVOICE NO: 20261014", "Unit Price USD", "Goods Total $14,530.99", "COMMISSION 5% $726.55", "This price is an estimate", "TOTAL $20,793.53"]);
  assert.equal(parsed.totalMinor, 2079353); assert.equal(parsed.currency, "USD"); assert.equal(parsed.supplier, "SHENGFENG"); assert.equal(parsed.number, "20261014"); assert.match(parsed.warning, /procijenjeni/);
  assert.equal(parseImportInvoiceLines(["GRAND TOTAL EUR 20.793,53"]).totalMinor, 2079353);
  assert.equal(parseImportInvoiceLines(["TOTAL $123.45"]).currency, null, "dollar without USD cannot guess currency");
  assert.equal(parseImportInvoiceLines(["TOTAL USD 100.00", "TOTAL USD 200.00"]).totalMinor, null, "conflicting final totals require manual review");
  assert.equal(parseImportInvoiceLines(["Goods Total USD 999.00", "SUBTOTAL USD 999.00"]).totalMinor, null);
  assert.equal(parseImportInvoiceLines(["TOTAL USD 100.00", "TOTAL USD 100.00"]).totalMinor,10000);
  for (const [text, expected] of [["1.250,50",125050],["1250.50",125050],["0,01",1],["6.000",600000],["6000",600000]]) assert.equal(parseImportMoney(text), expected);
  for (const bad of ["0","-2","1.2345","1e5","abc","12,3,4"]) assert.throws(() => parseImportMoney(bad));
  assert.throws(() => lib.applyImportSnapshot(input, "other"), /firma/);
  lib.applyImportSnapshot(input, "company-a");
  lib.applyImportSnapshot(input, "company-a");
  assert.equal(lib.getImportsOverview().payments.length, 3, "repeat sync is idempotent");
  lib.saveImportContainer({ name: "MSMU4017564", notes: "Test", status: "planned" });
  lib.saveImportContainer({ name: "SECOND", notes: "", status: "in_transit" });
  assert.throws(() => lib.saveImportContainer({ name: "msmu4017564", notes: "", status: "planned" }), /već postoji/);
  const containers = lib.getImportsOverview().containers;
  const { PDFDocument, StandardFonts } = require("pdf-lib");
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica); const page = pdf.addPage();
  ["SHENGFENG E-TEN", "INVOICE NO: TEST-06", "Goods Total USD 5000.00", "TOTAL USD 6000.00"].forEach((text,index)=>page.drawText(text,{x:40,y:700-index*30,font,size:12}));
  const { uploadImportInvoice, importInvoicePath } = require("../src/lib/import-invoice-upload.ts");
  const draft = await uploadImportInvoice(containers[0].id, new File([await pdf.save()], "test-invoice.pdf", { type: "application/pdf" }));
  assert.equal(draft.totalMinor, 600000); assert.equal(draft.currency, "USD");
  const bankLines=["Konto 53201300","Valuta 840 USD Broj izvoda: 19",
    "03.11.2026 03.11.2026 INVOICE NO.: 202603-GLG 263791625 6,000.00 0.00 10,462.72 0.00",
    "Partial payment-HK TADEX TRADE CO., LIMITED",
    "03.11.2026 03.11.2026 INVOICE NO:20261030 263791801 6,000.00 0.00 10,462.72 0.00",
    "Partial payment-SHENGFENG E-TEN INTERNATIONAL TRADE CO.,LTD",
    "PROMET NA DAN: 03.11.2026 12,000.00 0.00 20,925.43 0.00",
    "Konto 53201200","Valuta 978 EUR Broj izvoda: 9",
    "03.11.2026 03.11.2026 Payment GARMA d. o. o. 263870869 393.00 0.00 768.64 0.00"];
  const {parseImportBankLines}=require("../src/lib/import-bank-parser.ts");
  assert.deepEqual(parseImportBankLines(bankLines).map(row=>row.supplier),["TADEX","SHENGFENG","GARMA"]);
  assert.equal(parseImportBankLines(bankLines.slice(-3).map(line=>line.replace("GARMA d. o. o.","PETRA DIZAJN DOOEL")))[0].supplier,"OTHER");
  const bankPdf=await PDFDocument.create();const bankFont=await bankPdf.embedFont(StandardFonts.Helvetica);const bankPage=bankPdf.addPage();
  bankLines.forEach((text,index)=>bankPage.drawText(text,{x:10,y:780-index*30,font:bankFont,size:7}));
  const bankBytes=Buffer.from(await bankPdf.save()),bankHash=require("node:crypto").createHash("sha256").update(bankBytes).digest("hex");
  const source={...input,payments:[payment("tadex",{reference:"263791625",fileId:"bank-test",account:"Intesa 53201300"}),payment("shengfeng",{reference:"263791801",fileId:"bank-test",account:"Intesa 53201300"}),payment("garma",{reference:"263870869",fileId:"bank-test",account:"Intesa 53201200",currency:"EUR",amountMinor:39300})],documents:[{id:"bank-test",sha256:bankHash,content:bankBytes.toString("base64")}]};
  const {enrichImportBankPayments}=require("../src/lib/import-bank-statements.ts");
  const enriched=await enrichImportBankPayments(source);
  assert.deepEqual(enriched.payments.map(p=>[p.supplier,!!p.excluded]),[["TADEX",false],["SHENGFENG",false],[null,true]]);
  assert.match(enriched.payments[0].reference,/202603-GLG/);
  const cached=await enrichImportBankPayments({...source,documents:[{...source.documents[0],content:null}]});
  assert.deepEqual(cached,enriched,"cached PDF rows preserve exact-reference mappings without re-reading PDF");
  const mismatch=await enrichImportBankPayments({...source,payments:[{...source.payments[0],amountMinor:1}]});
  assert.equal(mismatch.payments[0].supplier,null,"amount mismatch is never auto-assigned");
  lib.applyImportSnapshot({...input,payments:[...input.payments,{...enriched.payments[2]}]},"company-a");
  assert.equal(lib.getImportsOverview().payments.some(p=>p.id==="garma"),false,"Garma is not tracked or displayed");
  database.prepare("DELETE FROM import_payments WHERE id='garma'").run();
  assert.equal(fs.statSync(importInvoicePath(draft.fileId)).mode & 0o777, 0o600);
  assert.equal(lib.getImportsOverview().invoices.length,0,"upload alone never changes target");
  const invoiceCommand = { containerId: containers[0].id, fileId: draft.fileId, number: draft.number, amount: "6000", currency: "USD", supplier: "SHENGFENG" };
  assert.throws(()=>lib.saveImportInvoice({...invoiceCommand,containerId:containers[1].id}),/pripada/);
  lib.saveImportInvoice(invoiceCommand); lib.saveImportInvoice(invoiceCommand);
  assert.equal(lib.getImportsOverview().invoices.length,1);
  const invoice = lib.getImportsOverview().invoices[0];
  const command = { paymentId: "one", containerId: containers[0].id, amount: "2500", requestId: randomUUID() };
  assert.throws(() => lib.allocateImportPayment(command), /dobavljača/);
  lib.classifyImportPayment("one", "SHENGFENG");
  lib.allocateImportPayment(command); lib.allocateImportPayment(command);
  assert.equal(lib.getImportsOverview().allocations.length, 1, "retry does not duplicate payment allocation");
  assert.equal(importInvoiceProgress(invoice,lib.getImportsOverview()).paidMinor,250000);
  const overview=lib.getImportsOverview();
  for(const change of [{currency:"EUR"},{supplier:"TADEX"},{kind:"fee"},{available:false},{ignored:true}]) {
    const mismatched={...overview,payments:overview.payments.map(p=>p.id==="one"?{...p,...change}:p)};
    assert.equal(importInvoiceProgress(invoice,mismatched).paidMinor,0,"wrong supplier/currency/fees/unavailable excluded");
  }
  assert.equal(importInvoiceProgress({...invoice,totalMinor:100000},overview).overpaidMinor,150000);
  assert.throws(() => lib.allocateImportPayment({ ...command, amount: "2600" }), /iskorišten/);
  lib.allocateImportPayment({ ...command, containerId: containers[1].id, amount: "3500", requestId: randomUUID() });
  assert.equal(lib.getImportsOverview().payments.find(p => p.id === "one").allocatedMinor, 600000);
  assert.throws(() => lib.allocateImportPayment({ ...command, amount: "0,01", requestId: randomUUID() }), /veći/);
  assert.throws(() => lib.classifyImportPayment("one", "OTHER"), /raspored/);
  assert.throws(() => lib.removeImportContainer(containers[0].id), /raspored/);
  assert.throws(() => lib.classifyImportPayment("two", "SHENGFENG"), /izvornom/);
  lib.applyImportSnapshot(input, "company-a");
  assert.equal(lib.getImportsOverview().allocations.length, 2, "sync preserves allocations");
  const changed = { ...input, payments: input.payments.map(p => p.id === "one" ? { ...p, currency: "EUR" } : p) };
  lib.applyImportSnapshot(changed, "company-a");
  assert.equal(lib.getImportsOverview().payments.find(p => p.id === "one").available, false, "changed allocated currency cannot silently affect totals");
  assert.equal(importInvoiceProgress(invoice,lib.getImportsOverview()).paidMinor,0);
  for (const a of lib.getImportsOverview().allocations) lib.removeImportAllocation(a.id);
  lib.applyImportSnapshot(changed, "company-a");
  assert.equal(lib.getImportsOverview().payments.find(p => p.id === "one").currency, "EUR");
  lib.classifyImportPayment("one", "OTHER");
  assert.equal(lib.getImportsOverview().payments.find(p => p.id === "one").ignored, true);
  lib.applyImportSnapshot({ ...input, payments: input.payments.slice(1) }, "company-a");
  assert.equal(lib.getImportsOverview().payments.find(p => p.id === "one").available, false, "missing source records remain in the audit");
  assert.throws(() => lib.applyImportSnapshot({ ...input, payments: [input.payments[0],input.payments[0]] }, "company-a"), /ponovljene/);
  assert.equal(lib.getImportsOverview().payments.length, 3);
  lib.removeImportInvoice(containers[0].id);
  assert.equal(lib.getImportsOverview().invoices.length,0);
  assert.ok(lib.getImportInvoiceFile(draft.fileId),"original document retained for audit");
  lib.saveImportInvoice(invoiceCommand);
  lib.removeImportContainer(containers[0].id);
  assert.equal(lib.getImportsOverview().invoices.length,0);
  assert.equal(lib.claimImportSync(), true); assert.equal(lib.claimImportSync(true), false);
  lib.failImportSync();
  assert.ok(lib.getImportsOverview().error);
  database.prepare("UPDATE import_sync SET last_attempt_at=?").run(Date.now()-16*60_000);
  assert.equal(lib.claimImportSync(),true,"failed source gets a bounded retry instead of waiting six hours");
  authenticated = false;
  const result = await updateImportsAction({ action: "saveContainer", name: "Unauthorized", notes: "", status: "planned" });
  assert.equal(result.ok, false);
  assert.equal(lib.getImportsOverview().containers.length, 1);
  authenticated = true;
  assert.equal((await updateImportsAction({ action: "classify", id: "two", supplier: "BAD" })).ok, false);
  assert.ok(database.prepare("SELECT COUNT(*) AS n FROM import_audit").get().n > 0);
  const route = require("../src/app/api/imports/invoice/route.ts");
  authenticated=false;
  assert.equal((await route.POST(new Request("https://test.local/api/imports/invoice",{method:"POST"}))).status,401);
  const download = require("../src/app/api/imports/invoice/[id]/route.ts");
  assert.equal((await download.GET(new Request("https://test.local"),{params:Promise.resolve({id:draft.fileId})})).status,401);
  authenticated=true;
  assert.equal((await route.POST(new Request("https://test.local/api/imports/invoice",{method:"POST",headers:{origin:"https://other.local"}}))).status,403);
  assert.equal((await download.GET(new Request("https://test.local"),{params:Promise.resolve({id:"../../etc/passwd"})})).status,404);
  const original=await download.GET(new Request("https://test.local"),{params:Promise.resolve({id:draft.fileId})});
  assert.equal(original.status,200); assert.equal(original.headers.get("cache-control"),"private, no-store");
  await assert.rejects(()=>uploadImportInvoice(containers[1].id,new File(["not a PDF"],"bad.pdf")),/ispravan PDF/);
  const {bankInvoiceNumber,supplierLedger,landedCosts,automaticLinks,pendingImports,byArrival}=require("../src/lib/import-ledger.ts");
  const {invoiceAdjustment}=require("../src/lib/import-payments-types.ts");
  const confirmed={supplier:"HUIDA",currency:"EUR",number:"NEW-1234",containerId:"shipment",totalMinor:105000,printedTotal:100000,
    settlement:{references:["OLD-1234"],adjustmentMinor:5000,credit:{paymentId:"advance",sentMinor:40000,receivedMinor:39500}}};
  const confirmedTransfer=payment("advance",{supplier:"HUIDA",currency:"EUR",amountMinor:40000,reference:"P/I No. OLD-1234",available:true,allocatedMinor:40000});
  const proof={invoices:[confirmed],payments:[confirmedTransfer],allocations:[{containerId:"shipment",amountMinor:40000,paymentId:"advance"}]};
  assert.equal(invoiceAdjustment(confirmed),5000);
  assert.equal(invoiceAdjustment({...confirmed,totalMinor:90000}),0);
  assert.equal(importInvoiceProgress(confirmed,proof).creditedMinor,39500);
  assert.deepEqual(supplierLedger(proof,"HUIDA","EUR"),{invoiced:105000,paid:40000,remaining:65500,advances:0,overpaid:0});
  const nextPart={...confirmedTransfer,id:"balance",allocatedMinor:0,amountMinor:65500,reference:"P/I No. NEW-1234"};
  const unlinked={invoices:[confirmed],payments:[{...confirmedTransfer,allocatedMinor:0},nextPart],allocations:[]};
  const links=automaticLinks(unlinked);
  assert.equal(links.length,2);
  assert.equal(importInvoiceProgress(confirmed,{...unlinked,allocations:links}).remainingMinor,0);
  assert.equal(automaticLinks({...unlinked,payments:[...unlinked.payments,{...nextPart,id:"over",amountMinor:1}]}).length,0);
  assert.deepEqual(automaticLinks({...unlinked,invoices:[confirmed,{...confirmed,containerId:"ambiguous"}]}),[]);
  assert.equal(importInvoiceProgress(confirmed,{...proof,allocations:[]}).remainingMinor,105000);
  const huida="Proforma Invoice P/I No.: IN-HL2611338 Partial payment-HUIDA IMPORT AND EXPORT CO. LIMITED";
  const bolen="Order No: KJ20261125 Partial payment-Langfang Bolen Furniture Co.,Ltd.";
  assert.equal(bankInvoiceNumber(huida),"IN-HL2611338");
  assert.equal(bankInvoiceNumber(bolen),"KJ20261125");
  assert.equal(parseImportInvoiceLines(["HUIDA IMPORT AND EXPORT CO. LIMITED","P/I NO: IN-HL2611338"]).supplier,"HUIDA");
  assert.equal(parseImportInvoiceLines(["Langfang Bolen Furniture","Order No: KJ20261125"]).number,"KJ20261125");
  const bankRows=parseImportBankLines(["Konto 53201300","Valuta 840 USD Broj izvoda: 1",
    "15.12.2026 15.12.2026 "+bolen+" 111222333 3,000.00 0.00 5,500.00 0.00",
    "Konto 53201200","Valuta 978 EUR Broj izvoda: 2",
    "01.12.2026 01.12.2026 "+huida+" 111333222 4,000.00 0.00 7,800.00 0.00"]);
  assert.deepEqual(bankRows.map(r=>r.supplier),["BOLEN","HUIDA"]);
  const incoming={...lib.getImportsOverview(),invoices:[],payments:bankRows.map((r,i)=>payment("row"+i,{reference:r.description,supplier:r.supplier,
    currency:r.currency,amountMinor:r.debitMinor,available:true,allocatedMinor:0,date:r.date}))};
  incoming.payments.push({...incoming.payments[0],id:"part2",amountMinor:50000},{...incoming.payments[0],id:"fee",kind:"fee"},
    {...incoming.payments[1],id:"reversed",ignored:true},{...incoming.payments[0],id:"booked",allocatedMinor:300000});
  assert.deepEqual(pendingImports(incoming).map(g=>[g.reference,g.count,g.amount,g.currency]),[["KJ20261125",2,350000,"USD"],["IN-HL2611338",1,400000,"EUR"]]);
  incoming.invoices.push({supplier:"BOLEN",number:"KJ20261125",currency:"USD"});
  incoming.stockReferences.push({supplier:"HUIDA",invoice:"IN-HL2611338-01",date:"2026-12-20",confirmed:false});
  assert.deepEqual(pendingImports(incoming).map(g=>[g.reference,g.stock.length]),[["IN-HL2611338",1]]);
  const splitTransfer="INVOICE NO:20261212 Partial payment of invoices-SHENGFENG E-TEN";
  assert.equal(bankInvoiceNumber(splitTransfer),"20261212");
  assert.deepEqual(automaticLinks({allocations:[],payments:[payment("multi",{reference:splitTransfer,available:true,supplier:"SHENGFENG"})],
    invoices:[{number:"20261212",supplier:"SHENGFENG",currency:"USD",totalMinor:600000}]}),[]);
  assert.equal(bankInvoiceNumber("123456789 · PART OF INVOICE NO:20260901-SHENGFENG E-TEN"),"20260901");
  assert.equal(bankInvoiceNumber("INVOICE NO.: 202602-GLG -HK TADEX"),"202602-GLG");
  assert.equal(bankInvoiceNumber("INVOICE NO.202602-GLG Partial payment-HK TADEX"),"202602-GLG");
  for(const ref of ["12345678","INVOICE NO:20260901 AND 20260101","INVOICE NO:20260901, INVOICE NO:20261231"]) assert.equal(bankInvoiceNumber(ref),"");
  const items=parseImportInvoiceLines(["INVOICE NO.: 202602-GLG","1 60 x 150 x 30 - white 80 ¥71.00 $10.84 $867.18","2 Table 2 $16.00 $32.00","Goods Total $899.18","TOTAL USD 1000.00"]);
  assert.equal(items.items[0].quantity,80);assert.equal(items.items[0].valueMinor,86718);assert.equal(items.goodsMinor,89918);
  const cancelPdf=await PDFDocument.create(),cancelPage=cancelPdf.addPage();
  ["Konto 53201300","Valuta 840 USD Broj izvoda: 28",
    "25.12.2026 25.12.2026 INVOICE NO.202602-GLG 123456789 6,076.68 0.00 11,112.63 0.00",
    "Partial payment-HK TADEX TRADE CO., LIMITED",
    "25.12.2026 25.12.2026 STORNO NALOGA:1946985 123456789 -6,076.68 0.00 -11,112.63 0.00"].forEach((text,index)=>cancelPage.drawText(text,{x:5,y:700-index*25,size:8}));
  const cancelled = await enrichImportBankPayments({...source,payments:[payment("reversal",{date:"2026-12-25",reference:"123456789",account:"devizni 53201300",amountMinor:607668,fileId:"cancel"})],
    documents:[{id:"cancel",sha256:"f".repeat(64),content:Buffer.from(await cancelPdf.save()).toString("base64")}]});
  assert.equal(cancelled.payments[0].reversed,true);assert.equal(cancelled.payments[0].bamMinor,1111263);
  const transfer=(id,n,bam)=>payment(id,{supplier:"TADEX",amountMinor:n,bamMinor:bam,reference:"INVOICE NO:202602-GLG Partial payment-HK TADEX"});
  const beforeInvoice={...input,payments:[transfer("first",40000,70000),...cancelled.payments,transfer("diff",40000,70000)]};
  beforeInvoice.payments[2].reference="INVOICE NO.202603-GLG";
  lib.applyImportSnapshot(beforeInvoice,"company-a");
  const fileId=randomUUID();
  lib.addImportInvoiceFile({containerId:"new",fileId,filename:"later.pdf",...items,supplier:"TADEX"});
  const newInvoice={containerId:"new",fileId,name:"Test auto",supplier:"TADEX",currency:"USD",number:"202602-GLG",amount:"1000",costs:{freight:5000,customs:0,forwarding:0,other:0,rate:0}};
  lib.saveImportInvoice(newInvoice);
  const posted=lib.getImportsOverview();
  assert.equal(posted.allocations.length,1);
  assert.equal(posted.allocations[0].paymentId,"first");
  const newContainer=posted.containers.find(c=>c.name==="Test auto");
  lib.saveImportContainer({...newContainer,status:"production"});
  assert.equal(lib.getImportsOverview().containers.find(c=>c.id===newContainer.id).status,"production");
  const afterInvoice={...beforeInvoice,payments:[...beforeInvoice.payments,transfer("last",60000,105000)]};
  for(let n=0;n<2;n++)lib.applyImportSnapshot(afterInvoice,"company-a");
  const fresh=lib.getImportsOverview();
  assert.equal(fresh.allocations.length,2);
  assert.deepEqual(supplierLedger(fresh,"TADEX","USD"),{invoiced:100000,paid:140000,advances:40000,remaining:0,overpaid:0});
  const landed=landedCosts(fresh.invoices[0],fresh);
  assert.equal(landed.total,180000);assert.equal(landed.shares.reduce((a,b)=>a+b,0),180000);
  lib.removeImportAllocation(posted.allocations[0].id);
  lib.applyImportSnapshot(afterInvoice,"company-a");assert.equal(lib.getImportsOverview().allocations.length,1);
  assert.throws(()=>lib.allocateImportPayment({containerId:newContainer.id,paymentId:"reversal",requestId:randomUUID(),amount:"1"}));
  const extraId=randomUUID();
  lib.addImportInvoiceFile({containerId:"new",fileId:extraId,filename:"second.pdf",supplier:"TADEX",number:"202603-GLG",totalMinor:40000,currency:"USD",warning:""});
  const extra={containerId:newContainer.id,fileId:extraId,supplier:"TADEX",number:"202603-GLG",amount:"400",currency:"USD"};
  assert.throws(()=>lib.saveImportInvoice(extra),/već ima/);
  const existing=lib.getImportsOverview().containers.find(c=>c.id!==newContainer.id);
  lib.saveImportInvoice({...extra,containerId:existing.id});
  assert.equal(lib.getImportsOverview().containers.length,2);
  assert.equal(lib.getImportInvoiceFile(extraId).containerId,existing.id);
  assert.equal(importInvoiceProgress(lib.getImportsOverview().invoices.find(i=>i.containerId===existing.id),lib.getImportsOverview()).paidMinor,40000);
  const baseline=lib.getImportsOverview();
  const receipt={id:"posted-1",number:"Kalkulacija 2026-000005",date:"2026-12-15",invoice:"202602 - glg",supplier:"TADEX",currency:"USD"};
  const apply=(...receipts)=>lib.applyImportReceipts({companyId:"company-a",receipts},"company-a");
  assert.throws(()=>lib.applyImportReceipts({companyId:"other",receipts:[receipt]},"company-a"),/firma/);
  assert.throws(()=>lib.applyImportReceipts({companyId:"other",receipts:[receipt]},"other"),/firma/);
  for (const bad of [{supplier:"SHENGFENG"},{currency:"EUR"},{invoice:"202602"},{invoice:"202602-GLG-01"}])
    assert.equal(apply({...receipt,...bad}),0);
  assert.equal(apply(receipt,{...receipt,id:"split"}),0,"ambiguous deliveries not closed");
  lib.saveImportContainer({...newContainer,status:"production",nextArrival:true});
  assert.equal(lib.getImportsOverview().containers[0].nextArrival,true);
  assert.equal(lib.applyImportReceipts({companyId:"company-a",receipts:[receipt],stockReferences:incoming.stockReferences},"company-a"),1);
  assert.deepEqual(lib.getImportsOverview().stockReferences,incoming.stockReferences);
  assert.equal(apply(receipt),0,"idempotent receipt sync");
  assert.equal(apply(),0);
  const closed=lib.getImportsOverview();
  assert.deepEqual(closed.allocations,baseline.allocations);
  assert.deepEqual(closed.invoices,baseline.invoices);
  assert.deepEqual(supplierLedger(closed,"TADEX","USD"),supplierLedger(baseline,"TADEX","USD"));
  const arrived=closed.containers.find(c=>c.id===newContainer.id);
  assert.equal(arrived.status,"received","production flag cleared");
  assert.equal(arrived.receiptNumber,receipt.number);
  assert.equal(arrived.receiptDate,receipt.date);
  assert.notEqual(closed.containers.find(c=>c.id===existing.id).status,"received");
  lib.saveImportContainer({...arrived,status:"in_transit"});
  assert.equal(apply(receipt),0,"manual reopening respected");
  assert.equal(lib.getImportsOverview().containers.some(c=>c.nextArrival),false,"receipt releases priority");
  assert.equal(lib.getImportsOverview().containers.find(c=>c.id===newContainer.id).status,"in_transit");
  const box=(id,status,expectedArrival=null,createdAt="2026-12-29")=>({id,name:id,status,expectedArrival,createdAt});
  const boxes=[box("archive","received","2025-01-01"),box("B","planned"),box("A","planned"),
    box("08","in_transit",null,"2026-11-16 09:35:09"),box("07","in_transit",null,"2026-11-16 09:34:56"),
    box("later","in_transit","2027-02-04"),box("factory","production"),box("first","planned","2027-01-12")];
  const payments=[{date:"2026-12-15"},{date:"2026-12-01"},{date:"2026-10-01",ignored:true},
    {date:"2026-10-02",available:false},{date:"2026-10-03",kind:"fee"}].map((p,id)=>({id,available:true,kind:"payment",...p}));
  const advances=payments.map(p=>({paymentId:p.id,containerId:p.id===1?"B":"A"}));
  assert.deepEqual(byArrival(boxes,payments,advances).map(c=>c.id),["first","later","07","08","factory","B","A","archive"]);
  assert.equal(boxes[0].id,"archive");
  const edit={id:newContainer.id,name:newContainer.name,notes:newContainer.notes,status:"planned",supplier:newContainer.supplier};
  lib.saveImportContainer({...edit,expectedArrival:"2027-01-12"});
  assert.equal(lib.getImportsOverview().containers[0].id,edit.id);
  assert.throws(()=>lib.saveImportContainer({...edit,expectedArrival:"2027-02-30"}));
  lib.saveImportContainer(edit);
  assert.equal(lib.getImportsOverview().containers[0].expectedArrival,"2027-01-12");
  lib.saveImportContainer({...existing,nextArrival:true});
  assert.equal(lib.getImportsOverview().containers[0].id,existing.id,"known sequence overrides ETA");
  lib.saveImportContainer({...edit,nextArrival:true});
  assert.deepEqual(lib.getImportsOverview().containers.filter(c=>c.nextArrival).map(c=>c.id),[edit.id]);
  lib.saveImportContainer({...edit,status:"received"});
  lib.saveImportContainer(edit);
  assert.equal(lib.getImportsOverview().containers.some(c=>c.nextArrival),false,"manual receipt releases priority");
  lib.saveImportContainer({...edit,expectedArrival:null});
  assert.equal(lib.getImportsOverview().containers.find(c=>c.id===edit.id).expectedArrival,null);
  assert.deepEqual(lib.getImportsOverview().allocations,baseline.allocations);
  console.log("Imports passed: permissions, snapshots, PDF parsing, storno, references, advances, automatic installments, cost basis, manual undo, Nalto receipts and arrival dates.");
  database.close();
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(()=>fs.rmSync(temp,{recursive:true,force:true}));
