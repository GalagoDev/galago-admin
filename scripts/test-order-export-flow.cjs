/* eslint-disable @typescript-eslint/no-require-imports -- This test isolates server dependencies with the CommonJS loader. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const XLSX = require("xlsx");

// Load the real page, action and route with in-memory Sheets and Next adapters.
const root = path.resolve(__dirname, "..");
const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "galago-export-"));
process.env.STORAGE_DIR = temp;
process.env.DATABASE_PATH = path.join(temp, "orders.db");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  return originalResolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, parent, ...rest);
};
for (const extension of [".ts", ".tsx"]) {
  Module._extensions[extension] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
}

const workday = require("../src/lib/order-workday.ts");
const session = require("../src/lib/session.ts");
const originalAppPassword = process.env.APP_PASSWORD;
process.env.APP_PASSWORD = "local-export-flow-test-password";
const { createOrderFingerprint } = require("../src/lib/order-fingerprint.ts");
const { postalOwner } = require("../src/lib/order-postal.ts");
const { postalStamp, sheetPostalReview } = require("../src/lib/sheet-postal-review.ts");
const { planOrderRiskDecisions } = require("../src/lib/order-risk-decisions.ts");
const window = workday.getOperationalExportWindow(new Date("2026-10-16T05:08:00Z"));
let authenticated = true;
let readError = false;
let markerError = false;
let carrierReturns = [];
const exportMarkers = [];

function order(row, name, phone, dateLabel, receivedAt) {
  const value = {
    rowNumber: row, sheetRowNumber: row, primalac: name, brojTelefona: phone,
    grad: "71000", adresa: "Test bb", artikal: "Test item", brojPaketa: "1",
    otkupnina: "95", vrijednostPosiljke: "95", dop: "1", zamjena: "0",
    sourceId: `test:${row}`, appStatus: "", riskReview: "", deliveredChecked: false,
    dateLabel, receivedAt,
  };
  return { ...value, fingerprint: createOrderFingerprint(value), postalEvidence: JSON.stringify({city:"Sarajevo", zip:"71000",
    owner:postalOwner(name, phone, value.adresa, value.sourceId)}) };
}
const rows = [
  order(3, "Future Buyer", "061999999", "19/10/2026", "2026-10-16T08:00:00Z"),
  order(6, "Safe Buyer", "061333333", "16/10/2026", "2026-10-15T06:30:00Z"),
  order(7, "Repeated Buyer", "061111111", "16/10/2026", "2026-10-15T07:00:00Z"),
  order(8, "Excluded Buyer", "061444444", "16/10/2026", "2026-10-15T08:00:00Z"),
  order(11, "Older Block Buyer", "062222222", "15/10/2026", "2026-10-15T07:30:00Z"),
  order(20, "Previous Buyer", "061111111", "13/10/2026", "2026-10-12T07:00:00Z"),
  order(21, "Another Previous Buyer", "062222222", "13/10/2026", "2026-10-12T07:30:00Z"),
];
rows[3].appStatus = `duplicate:${rows[3].fingerprint}`;

function redirect(location) { throw Object.assign(new Error("Redirect"), { location }); }
async function persist(references, decision) {
  const updates = planOrderRiskDecisions(rows, references, decision);
  for (const update of updates) Object.assign(rows.find((row) => row.sheetRowNumber === update.sheetRowNumber), {
    appStatus: update.appStatus, riskReview: update.riskReview,
  });
  return { count: updates.length, decision };
}
const originalLoad = Module._load;
let aiCalls = 0;
let aiOffline = false;
let directoryOffline = false;
const places = [
  ["Donji Vakuf","70220"],["Doboj","74000"],["Gradiška","78400"],["Sarajevo","71000"],["Livno","80101"],["Doborovci","75328"],["Orahova","78406"],
  ["Oborci","70225"],["V. Bukovica","74213"],["Bratunac","75420"],["Laminci","78407"],["Sapna","75411"],["Hrasnica","71212"],["Ilidža","71210"],
].map(([name,zip])=>({name,zip}));
Module._load = function (request, parent, isMain) {
  if (request === "@/lib/postal-directory") return { deliveryDirectory: async () => { if(directoryOffline) throw Error("Offline"); return places; } };
  if (request === "openai") return class { chat = {completions:{create:async input=>{
    aiCalls++;
    if (aiOffline) throw new Error("Test service unavailable");
    const entries = JSON.parse(input.messages[1].content);
    for (const item of entries) assert.deepEqual(Object.keys(item).sort(),["i","place"],"ZIP spelling review receives no address");
    return {choices:[{message:{content:JSON.stringify({rows:entries.map(({i})=>({i,city:"",quote:""}))})}}]};
  }}}; };
  if (request === "next/navigation") return { redirect };
  if (request === "@/lib/expressone-returns") return { getExpressOneReturnRiskContacts: () => carrierReturns };
  if (request === "next/cache") return { revalidatePath: () => {} };
  if (request === "next/headers") return { cookies: async () => ({ get: () => authenticated ? { value: session.createSession() } : undefined }) };
  if (request === "@/components/order-list-page") return { OrderListPage: () => null };
  if (request === "@/components/order-list-client") return { RiskDetails: () => null, RiskDecisionButton: () => null };
  if (request === "@/lib/order-workday") return { ...workday, getOperationalExportWindow: () => window };
  if (request === "@/lib/google-sheets") return {
    getOrdersSheetRows: async () => { if (readError) throw new Error("private upstream failure"); return rows; },
    getReturnedSheetRows: async () => [],
    isActiveOrderRow: (row) => !row.deliveredChecked && !/^(delivered|returned|duplicate|cancelled):/.test(row.appStatus),
  };
  if (request === "@/lib/google-orders") return {
    persistPostalBatch: async updates => {
      for (const u of updates) {
        const r = rows.find(r=>r.sheetRowNumber === u.number);
        assert.equal(postalStamp(r),u.before);
        Object.assign(r,{grad:u.zip,postalEvidence:u.evidence,postalReview:u.review});
        r.fingerprint = createOrderFingerprint(r);
      }
      return updates.length;
    },
    setOrderRiskDecision: (reference, decision) => persist([reference], decision),
    setOrderRiskDecisions: persist,
    markLastExportedOrder: async (...args) => { if (markerError) throw new Error("private marker failure"); exportMarkers.push(args); },
  };
  if (request === "@/lib/telegram-orders") return { normalizeTelegramPostalCode: (value) => /^\d{5}$/.test(value) ? value : "" };
  return originalLoad.call(this, request, parent, isMain);
};

function form(orders, decision) {
  const data = new FormData();
  data.set("view", "export");
  if (decision) data.set("decision", decision);
  for (const { sheetRowNumber, fingerprint, dateLabel, sourceId } of orders) {
    data.append("order", JSON.stringify({ sheetRowNumber, fingerprint, dateLabel, sourceId }));
  }
  return data;
}
async function expectRedirect(run, location) {
  await assert.rejects(run, (error) => error.location === location);
}

(async () => {
  const { GET } = require("../src/app/orders/export/route.ts");
  const { getDb } = require("../src/lib/db.ts");
  const { exportPlan } = require("../src/lib/order-exports.ts");
  const resetLedger = () => getDb().exec("DELETE FROM order_exports");
  const recipients = bytes => {
    const book = XLSX.read(bytes,{type:"buffer"});
    assert.deepEqual(book.SheetNames,["Sheet1"]);
    const lines = XLSX.utils.sheet_to_json(book.Sheets.Sheet1,{header:1});
    assert.equal(lines[0].length,11);
    return lines.slice(1).map(r=>r[0]);
  };
  const get = (json = false) => GET(new Request("http://localhost/orders/export", { headers: json ? { Accept: "application/json" } : {} }));
  const Page = require("../src/app/orders/page.tsx").default;
  const actions = require("../src/app/actions/order-risk.ts");
  const blocked = await get();
  assert.equal(blocked.status, 303);
  assert.equal(blocked.headers.get("Location"), "/orders?view=export&exportError=review&refresh=1#risk-alerts");
  const blockedJson = await get(true);
  assert.equal(blockedJson.status, 409);
  assert.deepEqual(await blockedJson.json(), { redirect: blocked.headers.get("Location") });
  assert.equal(exportMarkers.length, 0, "blocked export must not mark any order as exported");

  const normal = await Page({ searchParams: Promise.resolve({}) });
  assert.deepEqual(normal.props.orders.map((row) => row.sheetRowNumber), [3]);
  const review = await Page({ searchParams: Promise.resolve({ view: "export", exportError: "review" }) });
  assert.deepEqual(review.props.orders.map((row) => row.sheetRowNumber), [6, 7, 11]);
  assert.equal(review.props.riskView, "export");
  assert.equal(review.props.refreshPath, "/orders?view=export");
  const [expressButton, excelButton] = review.props.headerAction.props.children;
  assert.equal(expressButton.props.href, "/orders/express-one");
  assert.equal(excelButton.type.name, "OrderExportButton", "use the guarded client download control, never a prefetched Next Link");
  assert.match(excelButton.props.label, /15\/10\/2026 08:00 - 16\/10\/2026 08:00/);
  assert.equal(Object.values(review.props.riskAssessments).filter((risk) => risk.unresolved).length, 2);

  const selected = [rows[2], rows[4]];
  await expectRedirect(() => actions.approveAllOrderRisksAction(form(selected)), "/orders?view=export&risk=approve-all&count=2");
  assert.ok(selected.every((row) => row.riskReview === `approved:${row.fingerprint}`));
  const response = await get(true);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Disposition"), /IMPORT-ELKO-2026-10-16.xlsx/);
  const workbook = XLSX.read(Buffer.from(await response.arrayBuffer()), { type: "buffer", cellNF: true });
  const cells = XLSX.utils.sheet_to_json(workbook.Sheets.Sheet1, { header: 1 });
  assert.deepEqual(cells.slice(1).map((row) => row[0]), ["Safe Buyer", "Repeated Buyer", "Older Block Buyer"]);
  assert.deepEqual(cells[0].slice(7),["Ref br. 1","Dozvoljeno otvaranje","zamjenaska posiljka","Ref br. 2"]);
  assert.equal(cells[1][7],rows[1].artikal);
  assert.equal(workbook.Sheets.Sheet1.K2.z,"@");
  const refs = cells.slice(1).map(row=>row[10]);
  assert.ok(refs.every(ref=>/^G[A-F0-9]{18}$/.test(ref)));
  assert.equal(new Set(refs).size,3);
  assert.equal(require("../src/lib/db.ts").getDb().prepare("SELECT count(*) AS n FROM delivery_exports WHERE ref=?").get(refs[0]).n,1);
  assert.deepEqual([workbook.Sheets.Sheet1.D2.t, workbook.Sheets.Sheet1.D2.z, cells[1][3]], ["s", "@", "38761333333"]);
  assert.equal(exportMarkers.length, 1);
  assert.equal(exportMarkers[0][0], 11, "preserve sheet order and mark the last selected row");

  for (const bad of ["Sarajevo", "99999", "75000"]) {
    rows[1].grad = bad;
    const invalidZip = await get(true);
    assert.equal(invalidZip.status, 200);
    assert.equal(rows[1].grad,"71000", "recover source before writing the actual export");
    exportMarkers.pop();
  }
  rows[1].grad = "75000";
  rows[1].postalReview = postalStamp(rows[1]);
  assert.ok(sheetPostalReview(rows[1]).reason, "a signed ZIP must still match the original municipality");
  const legacy = { ...rows[1], postalEvidence: "", postalReview: "" };
  assert.ok(sheetPostalReview(legacy).reason);
  legacy.postalReview = postalStamp(legacy);
  assert.equal(sheetPostalReview(legacy).reason, "");
  assert.ok(sheetPostalReview({ ...legacy, adresa: "Other street" }).reason, "editing the address invalidates confirmation");
  assert.ok(sheetPostalReview({ ...rows[1], grad:"71000", primalac:"Another recipient" }).reason);
  rows[1].grad = "99999";
  resetLedger();
  const evidence = rows[1].postalEvidence;
  rows[1].postalEvidence = "";
  aiOffline = true;
  const fullNames = ["Safe Buyer","Repeated Buyer","Older Block Buyer"];
  for (directoryOffline of [true,false]) {
    const file = await get(true);
    assert.equal(file.status,200);
    assert.equal(file.headers.get("X-Order-Count"),"3");
    assert.match(file.headers.get("Content-Disposition"),/2026-10-16.xlsx/);
    assert.deepEqual(recipients(Buffer.from(await file.arrayBuffer())),fullNames);
    assert.equal(exportMarkers.pop()[0],11);
  }
  aiOffline=false;
  rows[1].postalEvidence=evidence;
  rows[1].grad="71000";
  const last = rows[4];
  const savedLast = {...last};
  Object.assign(last,{grad:"",postalEvidence:"",postalReview:""});
  const tail = await get(true);
  assert.deepEqual(recipients(Buffer.from(await tail.arrayBuffer())),fullNames);
  assert.match(tail.headers.get("X-Check-Rows"), /11/);
  assert.equal(exportMarkers.pop()[0],11,"last row included even with unknown ZIP");
  Object.assign(last,savedLast);
  rows[1].primalac = "x";
  const placeholder = await get(true);
  assert.match(placeholder.headers.get("X-Check-Rows"), /6 \(ime\b/);
  assert.equal(recipients(Buffer.from(await placeholder.arrayBuffer())).length,fullNames.length);
  exportMarkers.pop();
  rows[1].primalac = fullNames[0];
  for (const invalid of ["", "+387 62 123 45", "067 123 456"]) {
    rows[1].brojTelefona = invalid;
    const badPhone = await get(true);
    assert.equal(badPhone.status,200);
    assert.match(badPhone.headers.get("X-Check-Rows"), /6/);
    assert.deepEqual(recipients(Buffer.from(await badPhone.arrayBuffer())),fullNames);
    exportMarkers.pop();
  }
  rows[1].brojTelefona = "067 123 4560";
  rows[1].postalReview = postalStamp(rows[1]);
  const longPhoneFile = await get(true);
  assert.equal(longPhoneFile.status, 200);
  const phoneCell = XLSX.read(Buffer.from(await longPhoneFile.arrayBuffer())).Sheets.Sheet1.D2;
  assert.deepEqual([phoneCell.t, phoneCell.v], ["s", "387671234560"], "trailing zero survives a real XLSX round-trip");
  exportMarkers.pop();
  rows[1].brojTelefona = "061333333";
  readError = true;
  const failedRead = await get(true);
  assert.equal(failedRead.status, 503);
  assert.match(failedRead.headers.get("Cache-Control"), /no-store/);
  assert.doesNotMatch(await failedRead.text(), /private upstream/);
  readError = false;
  markerError = true;
  const failedMarker = await get(true);
  assert.equal(failedMarker.status, 503);
  assert.match((await failedMarker.json()).error, /upis oznake/);
  assert.equal(exportMarkers.length, 1);
  markerError = false;

  carrierReturns = [{ tracking: "001-87654321", primalac: "Different Name", brojTelefona: "00387 61 333333" }];
  const carrierReview = await Page({ searchParams: Promise.resolve({ view: "export" }) });
  assert.equal(carrierReview.props.riskAssessments[6].carrierReturnCount, 1);
  assert.equal(carrierReview.props.riskAssessments[6].unresolved, true);
  assert.equal((await get(true)).status, 409, "unmatched carrier returns require review before export too");
  assert.equal(exportMarkers.length, 1);
  await expectRedirect(() => actions.setOrderRiskDecisionAction(form([rows[1]], "approve")), "/orders?view=export&risk=approve");
  assert.equal((await get(true)).status, 200, "manual approval keeps the Excel download available");
  assert.equal(rows[1].appStatus, "", "the warning does not change delivery status");
  carrierReturns = [];

  await expectRedirect(() => actions.setOrderRiskDecisionAction(form([rows[2]], "duplicate")), "/orders?view=export&risk=duplicate");
  const afterExclusion = await Page({ searchParams: Promise.resolve({ view: "export" }) });
  assert.deepEqual(afterExclusion.props.orders.map((row) => row.sheetRowNumber), [6, 11]);
  await expectRedirect(() => actions.setOrderRiskDecisionAction(form([], "approve")), "/orders?view=export&error=invalid-risk-decision");
  authenticated = false;
  await expectRedirect(() => actions.approveAllOrderRisksAction(form(selected)), "/login");
  const saved = rows.splice(0);
  assert.equal((await get(true)).status, 404);
  resetLedger();
  const oldWindow = {...window};
  Object.assign(window,workday.getOperationalExportWindow(new Date("2026-12-12T09:00:00Z")));
  const old = order(42,"Held Customer","061789012","08/12/2026","2026-12-07T21:03:47Z");
  const alreadySent = order(43,"Other Customer","061789123","08/12/2026","2026-12-07T21:02:47Z");
  rows.push(old,alreadySent);
  old.postalReview = "zip3:check:" + postalStamp(old) + ":review4";
  assert.deepEqual(exportPlan(rows,window).carried,[],"no unrelated legacy packages");
  const missed = order(45,"Missed Monday","061896543","14/12/2026","2026-12-13T12:00:00Z");
  rows.push(missed);
  assert.deepEqual(exportPlan(rows,window).pending,[]);
  Object.assign(window,workday.getOperationalExportWindow(new Date("2026-12-15T08:30:00Z")));
  assert.deepEqual(exportPlan(rows,window).pending,[missed],"no download attempt in an entire workday");
  const {linkCourierOrder} = require("../src/lib/courier-tracking-store.ts");
  linkCourierOrder(missed,["12345678"],"manual");
  assert.deepEqual(exportPlan(rows,window).pending,[],"a linked parcel cannot be sent again");
  // Replay a seven-row block: old return, moved already-exported order,
  // a misspelled routing hub and a manual copy of a held order.
  const { finishExport } = require("../src/lib/order-exports.ts");
  const { numberedLocality, intakeZip, textPostalSource } = require("../src/lib/order-postal.ts");
  const sample = "Test Customer\nBratunac 131\n062 000 123\nTest 6x\nSDS 451\npaketa 2";
  assert.equal(numberedLocality(sample,"Bratunac"),"Bratunac 131");
  assert.equal(intakeZip(textPostalSource(sample,"Bratunac",""),"Bratunac 131"),"75420");
  const today = Array.from({length:7},(_,i)=>order(50+i,"Current Buyer "+i,"06178933"+i,"15/12/2026","2026-12-14T16:00:00Z"));
  const delivered = today[2], moved = today[4];
  Object.assign(delivered,{appStatus:"returned:example",deliveredChecked:true,receivedAt:"2026-12-07T12:00:00Z"});
  moved.receivedAt="2026-12-07T12:00:00Z";
  finishExport([moved],workday.getOperationalExportWindow(new Date("2026-12-14T07:00:00Z")));
  for(const [t,city,zip,adresa] of [[today[5],"Donji Vakuf","72270","Komar bb"],[today[6],"Doboj","74213","Velika Bukovica naselje Aerodrom"]]){
    Object.assign(t,{grad:zip,adresa,postalEvidence:JSON.stringify({city,zip,owner:postalOwner(t.primalac,t.brojTelefona,adresa,t.sourceId)})});
    t.fingerprint=createOrderFingerprint(t);
  }
  const original = {...today[6],sheetRowNumber:79,dateLabel:"14/12/2026",sourceId:"earlier",receivedAt:"2026-12-13T12:00:00Z",brojPaketa:"1.00"};
  original.fingerprint = createOrderFingerprint(original);
  rows.push(...today,original);
  assert.equal((await get(true)).status,409,"surface previous shipments, never a partial file");
  const plan = exportPlan(rows,window);
  assert.deepEqual(plan.carried,[],"suppress older equivalent only");
  assert.equal(plan.cycle.length,7);
  const repeats = plan.cycle.filter(r=>r.repeatReason);
  assert.equal(repeats.length,2);
  assert.throws(()=>planOrderRiskDecisions(plan.cycle,[{...repeats[0],repeatReason:undefined}],"approve"));
  const decisions = planOrderRiskDecisions(plan.cycle,repeats,"approve");
  for(const u of decisions) Object.assign(today.find(r=>r.sheetRowNumber===u.sheetRowNumber),{appStatus:u.appStatus,riskReview:u.riskReview,deliveredChecked:false,receivedAt:"2026-12-15T06:50:00Z"});
  today[6].riskReview="approved:"+today[6].fingerprint;
  const beforeMarkers = exportMarkers.length;
  const beforeLedger = getDb().prepare("SELECT * FROM order_exports").all();
  const write = XLSX.write;
  try {
    XLSX.write = (book, options) => {
      delete book.Sheets.Sheet1.A5;
      delete book.Sheets.Sheet1.K5;
      return write(book, options);
    };
    assert.equal((await get(true)).status,503,"never release a file missing a customer");
    assert.equal(exportMarkers.length,beforeMarkers);
    assert.deepEqual(getDb().prepare("SELECT * FROM order_exports").all(),beforeLedger);
  } finally {
    XLSX.write = write;
  }
  for(let i=0;i<2;i++){
    const daily = await get(true);
    assert.equal(daily.status,200);
    const bytes=Buffer.from(await daily.arrayBuffer());
    assert.deepEqual(recipients(bytes),today.map(r=>r.primalac));
    const ws=XLSX.read(bytes).Sheets.Sheet1;
    assert.equal(ws.C7.v,70220);
    assert.equal(ws.C8.v,74000);
  }
  const late = order(81,"Late Buyer","061890123","14/12/2026","2026-12-13T12:00:00Z");
  rows.push(late);
  for(let i=0;i<2;i++){
    const again = await get(true);
    assert.equal(again.status,200);
    assert.deepEqual(recipients(Buffer.from(await again.arrayBuffer())),[...today,late].map(r=>r.primalac));
  }
  Object.assign(window,workday.getOperationalExportWindow(new Date("2026-12-16T08:30:00Z")));
  assert.deepEqual(exportPlan(rows,window).carried,[],"do not re-send recovered orders tomorrow");
  const { runPostalSweep } = require("../src/lib/postal-worker.ts");
  const { deliveryProblem,courierStreet } = require("../src/lib/postal-validation.ts");
  const sweep = Array.from({length:52},(_,i)=>{
    const t = order(200+i,"Test Location "+i,"061789333","16/12/2026","2026-12-15T12:00:00Z");
    const [city,zip,adresa,conflict] = [
      ["Doborovci / Gracanica","75328","Doborovci Test bb",true],
      ["Gašnica","","25",false],
      ["Gradiška","78411","Brezik Laminci 3",false],
      ["Sapna","99999","Primjer 10",false],
    ][i%4];
    const target = {...t,adresa,grad:i%4===2?"78411":""};
    target.postalEvidence=JSON.stringify({city,zip,conflict,uncertain:conflict,
      owner:postalOwner(target.primalac,target.brojTelefona,adresa,target.sourceId)});
    target.postalReview="zip3:check:"+postalStamp(target)+":review4";
    return target;
  });
  rows.push(...sweep);
  const clock = new Date("2026-12-16T06:00:00Z");
  const aiBefore = aiCalls;
  await Promise.all([runPostalSweep(clock),runPostalSweep(clock)]);
  assert.equal(aiCalls,aiBefore,"clear cases do not need AI");
  for (const [i,r] of sweep.entries()) {
    assert.equal(r.grad,["75328","78406","78400","75411"][i%4],i.toString());
    assert.equal(deliveryProblem(r,places),"");
    assert.ok(deliveryProblem(r,[{name:"Unrelated",zip:r.grad}]));
  }
  assert.equal(courierStreet(sweep[1]),"Gašnica 25");
  assert.ok(deliveryProblem({...sweep[1],adresa:""},places));
  assert.ok(getDb().prepare("SELECT last_ok FROM postal_sync").get().last_ok);
  resetLedger();
  rows.splice(0,rows.length,...saved);
  Object.assign(window,oldWindow);
  const {runPostalBatch} = require("../src/lib/auto-postal-batch.ts");
  const {pendingPostal,planPostal} = require("../src/lib/postal-automation.ts");
  const bulk = Array.from({length:200},(_,i)=>({...legacy,sheetRowNumber:100+i, postalReview:"", sourceId:"old:"+i, grad:"80101"}));
  rows.push(...bulk);
  const calls = aiCalls;
  while (bulk.some(pendingPostal)) await runPostalBatch(bulk);
  assert.equal(aiCalls-calls,0,"no AI or street lookup for 200 legacy rows with valid ZIPs");
  assert.ok(bulk.every(r=>sheetPostalReview(r).automated==="kept" && !sheetPostalReview(r).reason));
  assert.equal(await runPostalBatch(bulk),0,"no repeated calls for unchanged rows");
  const base = {...bulk[0],postalReview:""};
  for (const [city, adresa, printed, expected] of [
    ["Sarajevo","Mlinska 1","71210","71000"],
    ["Sarajevo","Stari Kovači 2","71212","71000"],
    ["Gradiska","Brezik Laminci 3","78411","78400"],
    ["Gradiška","Brezik Laminci 4","78407","78400"],
  ]) {
    const target = {...base,adresa,grad:printed};
    target.postalEvidence=JSON.stringify({city,zip:printed,owner:postalOwner(target.primalac,target.brojTelefona,adresa,target.sourceId)});
    const update=planPostal(target,undefined);
    assert.equal(update.zip,expected);
    assert.equal(sheetPostalReview({...target,grad:update.zip,postalReview:update.review}).reason,"",city);
  }
  const missingStreet = {...base,adresa:"sapna",grad:"75411",sourceId:"telegram:test"};
  missingStreet.postalEvidence=JSON.stringify({city:"Sapna",zip:"75411",
    owner:postalOwner(missingStreet.primalac,missingStreet.brojTelefona,"",missingStreet.sourceId)});
  assert.ok(sheetPostalReview(missingStreet).missingStreet);
  assert.equal(sheetPostalReview({...missingStreet,adresa:"Primjer 3"}).reason,"");
  assert.ok(sheetPostalReview({...missingStreet,adresa:"Primjer 3",brojTelefona:"061999333"}).reason);
  for (const [city,adresa,grad,printed,expected] of [
    ["Laktasi Kosjerovo","Lijevcanski put 1","","","78255"],
    ["Gračanica","Lukavica BB Ograđenica","75327","75327","75320"],
    ["Doboj","Miljkovac, 10","","","74000"],
    ["zivinice","novo naselje djurdjevik","","","75270"],
    ["Kostrc-Orasje","Ulica 1","76276","","76276"],
    ["Banja Luka","Čokori bb","78000","78000","78000"],
  ]) {
    const held = {...base,grad,adresa};
    held.postalEvidence = JSON.stringify({city,zip:printed,uncertain:!printed,owner:postalOwner(held.primalac,held.brojTelefona,adresa,held.sourceId)});
    held.postalReview = "zip3:check:" + postalStamp(held);
    if (pendingPostal(held)) {
      const update = planPostal(held,undefined);
      Object.assign(held,{grad:update.zip,postalReview:update.review});
    }
    assert.equal(held.grad,expected,city);
    assert.equal(sheetPostalReview(held).reason,"",city);
    assert.equal(pendingPostal(held),false,city);
  }
  const { courierZip } = require("../src/lib/postal-validation.ts");
  const cityOnly = {...base,grad:"",adresa:"Miljkovac, 10"};
  cityOnly.postalEvidence = JSON.stringify({city:"Doboj",zip:"",owner:postalOwner(cityOnly.primalac,cityOnly.brojTelefona,cityOnly.adresa,cityOnly.sourceId)});
  for(const adresa of ["","Tuzla","Grad: Sarajevo","71000 Sarajevo","Miljkovac 2","Velika Bukovica naselje Aerodrom"]) {
    const changed = {...cityOnly,adresa};
    assert.equal(planPostal(changed).zip,"74000",adresa);
    assert.equal(courierZip(changed),"74000",adresa);
  }
  const legacyCity = {...base,grad:"77000",adresa:"Vikici bb"};
  legacyCity.postalReview = "zip2:kept:" + postalStamp(legacyCity);
  assert.equal(pendingPostal(legacyCity),false);
  assert.equal(planPostal(legacyCity).zip,"77000");
  assert.equal(planPostal({...base,grad:"",adresa:"Grad: Tuzla"}).zip,"","never guess a missing city from the delivery street");
  assert.equal(planPostal({...base,grad:"Tuzla",adresa:"Miljkovac"}).zip,"75000");
  const typo = {...cityOnly,sheetRowNumber:510,grad:"Kozarska Dubca",postalEvidence:"",adresa:"Privatna 123"};
  rows.push(typo);
  await runPostalBatch([typo]);
  assert.equal(aiCalls-calls,1);
  assert.equal(pendingPostal(typo),false);
  assert.equal(planPostal({...base,grad:"99999"},undefined,{city:"Sarajevo",quote:"Invented"}).review.split(":")[1],"check");
  assert.equal(planPostal(base,{city:"Kozarska Dubca",zip:""},{city:"Kozarska Dubica",quote:"Kozarska Dubca"}).zip,"79240");
  assert.equal(planPostal(base,{city:"Gorazdee",zip:""},{city:"Goražde",quote:"Gorazdee"}).zip,"73000");
  assert.equal(planPostal(base,{city:"Gorazdee",zip:""},{city:"Tuzla",quote:"Gorazdee"}).review.split(":")[1],"check");
  assert.equal(planPostal(base,{city:"Tuzla",zip:"71000"}).zip,"75000");
  assert.equal(planPostal(base,{city:"Sarajevo",zip:"99999"},undefined,places).zip,"71000");
  assert.equal(planPostal({...base,receivedAt:"2026-12-03T12:00:00Z"},undefined,{city:"",quote:""}).review.split(":")[1],"kept");
  const oldCheck = {...base, grad:"", adresa:"Tomasica bb"};
  oldCheck.postalEvidence = JSON.stringify({city:"Prijedor",zip:"",owner:postalOwner(oldCheck.primalac,oldCheck.brojTelefona,oldCheck.adresa,oldCheck.sourceId)});
  oldCheck.postalReview = "zip2:check:" + postalStamp(oldCheck);
  assert.ok(pendingPostal(oldCheck), "reprocess rows held by the old rule");
  const corrected = planPostal(oldCheck,undefined);
  assert.equal(corrected.zip, "79102");
  assert.equal(sheetPostalReview({...oldCheck,grad:corrected.zip,postalReview:corrected.review}).reason,"");
  assert.equal(planPostal({...base,grad:"71000",adresa:"Ulica Primjer 45"},undefined,{city:"",quote:""}).zip,"71000");
  assert.equal(planPostal({...base,grad:"79101",adresa:"Tomasica bb"},{city:"Prijedor",zip:"79101"}).zip, "79102");
  for (const [city,adresa,grad,zip,expected] of [
    ["Sarajevo","Primjer 12","","","71000"],
    ["Zenica","Primjer 3","72000","","72000"],
    ["Prozor Rama","Ometala 1","","88440","88440"],
    ["Trebinje","Primjer 1","","89101","89101"],
    ["Obudovac","bb","","","76235"],
    ["Kalesija","Raskrsce","","","75260"],
    ["Tomislavgad Mokronoge","br 1","","80240","80249"],
    ["Donja Čadjavica","","","76300","76323"],
    ["Begov Han","Rijeka bb","","","72233"],
    ["Zvornik","Trnovica 87","75413","75413","75400"],
    ["Ilijaš","Ljubina br. 15","71385","71385","71380"],
  ]) {
    const r = {...base,sourceId:"telegram:test",grad,adresa};
    r.postalEvidence = JSON.stringify({city,zip,uncertain:true,owner:postalOwner(r.primalac,r.brojTelefona,adresa,r.sourceId)});
    r.postalReview = "zip3:check:" + postalStamp(r);
    assert.equal(pendingPostal(r),grad!==expected,city);
    const p = planPostal(r,undefined);
    assert.equal(p.zip,expected,city);
    const checked = {...r,grad:p.zip,postalReview:p.review};
    assert.equal(sheetPostalReview(checked).reason,"",city);
    assert.equal(pendingPostal(checked),false,city);
    r.postalEvidence = JSON.stringify({...JSON.parse(r.postalEvidence),conflict:true});
    assert.match(planPostal(r,undefined).review,/^zip3:check:/,city);
  }
  console.log("Export flow passed: structured errors, review redirect, exact cycle, multi-date approval, exclusion, download control and XLSX output. No live data accessed.");
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  fs.rmSync(temp, {recursive:true,force:true});
  if (originalAppPassword === undefined) delete process.env.APP_PASSWORD;
  else process.env.APP_PASSWORD = originalAppPassword;
});
