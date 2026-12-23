/* eslint-disable @typescript-eslint/no-require-imports -- Isolated server-page tests with synthetic orders. */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), Module = require("node:module"), ts = require("typescript");
const root = path.resolve(__dirname, ".."), resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function(request, parent, ...rest) { return resolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, parent, ...rest); };
const compile = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText, file);
Module._extensions[".ts"] = compile; Module._extensions[".tsx"] = compile;
const { isActiveOrderRow } = require("../src/lib/google-sheets.ts");
const today = new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Sarajevo",day:"2-digit",month:"2-digit",year:"numeric"}).format(new Date());
const order = (id, extra = {}) => ({ rowNumber: id, sheetRowNumber: id + 2, fingerprint: "test" + id, dateLabel: today, primalac: "Synthetic " + id,
  brojTelefona: "061111111", grad: "71000", adresa: "Test bb", artikal: "Test", brojPaketa: "1", otkupnina: "89.10", vrijednostPosiljke: "89.10",
  dop: "1", zamjena: "0", sourceId: "test:" + id, appStatus: "", receivedAt: "", riskReview: "", deliveredChecked: false, ...extra });
const rows = [order(1), order(2), order(3), order(4, { brojPaketa: "2" }), order(5, { appStatus: "delivered:old" }),
  order(6, { appStatus: "returned:old" }), order(7, { appStatus: "duplicate:old" }), order(8, { deliveredChecked: true }),
  order(9,{dateLabel:"01/01/2020"}),order(10,{dateLabel:"01/01/2020"}),order(11)];
const { courierOrderKey } = require("../src/lib/courier-status.ts");
const { shipmentsFor } = require("../src/lib/delivery-events.ts");
const { deliveryOverview } = require("../src/lib/delivery-overview.ts");
const day = today.split("/").reverse().join("-");
const states = { 12:{category:"active",parcels:[]}, 13:{category:"delivered",parcels:[]} };
const event = (id, code, parcel = id, at = day+"T07:00:00") => ({
  shipment:String(20000000+id), code, parcel:"070001"+(10000000+parcel)+"19", at, ref:"G"+String(id).padStart(18, "0")
});
const refs = rows.map((row,i)=>({ref:event(i+1,30).ref,order_key:courierOrderKey(row),expected:Number(row.brojPaketa),ambiguous:0}));
const history = [
  event(1,30),event(1,30),event(2,10),event(3,0),event(4,30),event(4,30,40),
  event(5,30),event(6,30),event(7,30),event(8,30),event(9,30,9,"2020-01-01T07:00:00"),
  event(10,30),event(11,30),
];
const feed = shipmentsFor(history,refs);
let fail = false, offline = false, reads = 0;
Module._load = function(request, parent, isMain) {
  if (request === "next/navigation") return { redirect: (location) => { throw new Error(`redirect:${location}`); } };
  if (request === "next/link") return { __esModule: true, default: "a" };
  if (request === "@/components/order-list-page") return { OrderListPage: "order-list-page" };
  if (request === "@/components/order-list-client") return { OrderListClient: "order-list-client" };
  if (request === "@/components/delivery-reconciliation") return { DeliveryReconciliation: "delivery-reconciliation" };
  if (request === "@/app/actions/courier") return { refreshCourierStatusesAction: async () => {} };
  if (request === "@/app/actions/auth") return { logoutAction: async () => {} };
  if (request === "@/lib/delivery-dashboard") return { deliveryDashboard: () => {
    if (offline) throw Error("inbox unavailable");
    return {shipments:feed,stale:false};
  }};
  if (request === "@/components/delivery-refresh") return { DeliveryRefresh: "delivery-refresh" };
  if (request === "@/lib/inventory") return { getInventoryOverview: () => ({ products: [] }) };
  if (request === "@/lib/courier-tracking-store") return { getCourierSyncStatus: () => ({ last_success_at: Date.now(), next_run_at: Date.now() + 86400000 }), courierTrackingSnapshot: () => ({states}) };
  if (request === "@/lib/expressone-settlements") return { getSettlementScanStatus: () => ({ scan: { last_success_at: Date.now(), lease_until: 0 }, latestReportAt: Date.now() }) };
  if (request === "@/lib/google-sheets") return { isActiveOrderRow, getReturnedSheetRows: async () => [], getOrdersSheetRows: async options => {
    assert.equal(options.fresh, true); reads++; if (fail) throw Error("synthetic failure"); return rows;
  } };
  return load.call(this, request, parent, isMain);
};
const page = require("../src/app/in-transit/page.tsx").default, home = require("../src/app/page.tsx").default;
(async () => {
  const render = () => page({ searchParams: Promise.resolve({}) });
  const result = await render();
  assert.equal(result.props.title, "Na dostavi");
  assert.deepEqual(result.props.orders.map(o => o.sourceId).sort(), ["test:1", "test:10", "test:2", "test:3", "test:4", "test:9"]);
  assert.equal(result.props.delivery.count, 6);
  assert.equal(result.props.summaryLabels.amount, "Otkupnina");
  assert.equal(result.props.allowReturns, true);
  assert.equal(deliveryOverview(rows, feed, states).packages, 7);
  const live=shipmentsFor([event(1,30),event(4,30),event(4,30,40)],refs);
  for(const s of live)s.carrier={cents:s.parcels.length===2?46082:4900};
  const fromCourier=deliveryOverview([rows[0]],live,{});
  assert.equal(fromCourier.count,2);
  assert.equal(fromCourier.packages,3);
  assert.equal(fromCourier.priced,2);
  assert.equal(fromCourier.cents,50982);
  assert.equal(fromCourier.included[0].otkupnina,"49.00");
  assert.equal(rows[0].otkupnina,"89.10");
  assert.equal(deliveryOverview([],live,{}).cents,50982);
  const beforeHome = reads;
  assert.throws(() => home(), /redirect:\/orders/);
  assert.equal(reads, beforeHome);

  const check = (events, extra = {}, links = {}) =>
    deliveryOverview(rows, shipmentsFor(events,refs),extra,links);
  for (const code of [40,70,73,100,134,260,299,300,441,443,995]) {
    const scans = [event(1,code,1,day+"T08:00:00"),event(1,30)];
    assert.equal(check(scans).count, 0, "later status "+code+" supersedes loading");
  }
  for (const code of [0,8,10,20,30,44,50,71,72,80,90,130,170,988]) {
    assert.equal(check([event(1,code)]).count, 1, "open status "+code);
  }
  assert.equal(check([event(1,30), event(1,10)]).count, 1, "same parcel only once");
  assert.equal(check([event(4,30)]).active[0].stage,"partial");
  const partial=check([event(4,30),event(4,40,40)]);
  assert.equal(partial.count,1);
  assert.equal(partial.packages,1);
  assert.equal(partial.priced,0,"do not infer COD for incomplete match");
  assert.equal(check([event(4,260),event(4,40,40)]).count,0,"all parcels closed");
  assert.equal(check([event(1,40),event(1,41,1,day+"T10:00:00")]).count,0,"cash after delivery");
  assert.equal(deliveryOverview([], [{...live[0],stage:"cancelled"}], {}).count,0);
  assert.equal(check([event(1,30),event(2,30,1)]).count, 0, "conflicting parcels");
  const unlinked = { ...event(1,30), ref:"" };
  assert.equal(check([{...unlinked,parcel:"0700051000000119"}]).count, 0, "inbound collection");
  const outbound005 = shipmentsFor([{...unlinked,parcel:"0700051000000119"}],refs)[0];
  outbound005.carrier = {cents:10800};
  assert.deepEqual(deliveryOverview([], [outbound005], {}).active[0].numbers,["005-10000001"]);
  const anonymous = check([unlinked]);
  assert.equal(anonymous.count, 1);
  assert.equal(anonymous.included.length, 0, "never estimate money from unrelated orders");
  assert.deepEqual(anonymous.active[0].numbers, ["001-10000001"]);
  const exact = {3:{category:"active",parcels:[{tracking:"10000001"}]}};
  assert.equal(check([unlinked],exact).included.length,1);
  assert.equal(check([unlinked],{}, {[unlinked.shipment]:refs[0].order_key}).included.length,1);
  assert.equal(check([unlinked],exact,{[unlinked.shipment]:refs[1].order_key}).included.length,0);
  const midnight = new Date("2026-12-15T23:10:00Z").valueOf();
  const local = shipmentsFor([event(1,30,1,"2026-12-16T00:01:00")],refs);
  assert.equal(deliveryOverview(rows,local,{}, {},midnight).count,1);
  assert.equal(deliveryOverview(rows,local,{}, {},midnight+86400000).count,1);
  const past = shipmentsFor([event(1,8,1,"2026-12-09T22:00:00"),event(2,8,2,"2026-12-10T07:10:00"),
    event(3,44,3,"2026-10-10T00:00:00")],refs);
  const snapshot=deliveryOverview(rows,past,{}, {},midnight);
  assert.equal(snapshot.older.length,1);
  assert.equal(snapshot.older[0].id,event(1,8).shipment);
  assert.equal(snapshot.count,2);
  assert.equal(snapshot.cents,17820);
  assert.equal(deliveryOverview(rows,past,{}, {},midnight+86400000).count,1,"actual pickup never expires");
  fail = true;
  const sheetError = await render();
  assert.equal(sheetError.props.orders.length, 0);
  assert.ok(sheetError.props.delivery.count > 0, "scans survive a failed Sheets read");
  fail = false;
  offline = true;
  const unavailable = await render();
  assert.equal(unavailable.props.summaryUnavailable, true, "no estimated totals when inbox unavailable");
  assert.equal(unavailable.props.orders.length,0);
  console.log("Delivery overview passed: open outbound stages, shipment totals, terminal scans, exact links, Sarajevo dates and source failures.");
})().catch(error => { console.error(error); process.exitCode = 1; });
