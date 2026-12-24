/* eslint-disable @typescript-eslint/no-require-imports -- This test isolates server dependencies with the CommonJS loader. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");


// Use isolated storage and mock every request to the carrier.
const root = path.resolve(__dirname, "..");
const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "galago-dispatch-"));
process.env.STORAGE_DIR = temp;
process.env.DATABASE_PATH = path.join(temp, "orders.db");
process.chdir(temp); // The carrier inbox resolves relative to the runtime base, not STORAGE_DIR.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  return originalResolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, parent, ...rest);
};
for (const extension of [".ts", ".tsx"]) {
  Module._extensions[extension] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
}


const original=Module._load;
Module._load=function(request,...rest){
  return request==="server-only"?{}:original.call(this,request,...rest);
};
process.env.EXPRESSONE_TEST_API_KEY="test".repeat(8);
const {connectExpress}=require("../src/lib/expressone-live.ts");
const {getDb}=require("../src/lib/db.ts");
const {createDispatch,dispatchPreview,dispatchHistory,commitDispatch,reconcileDispatch,confirmation}=require("../src/lib/expressone-dispatch.ts");
const {getOperationalExportWindow}=require("../src/lib/order-workday.ts");
const {exportPlan,finishExport}=require("../src/lib/order-exports.ts");
const period=getOperationalExportWindow(new Date("2026-12-18T06:00:00Z"));
const cycle=period.marker;
const order=i=>({sheetRowNumber:i,rowNumber:i,primalac:"Test "+i,brojTelefona:"061000000",artikal:"Test",receivedAt:"2026-12-17T11:50:00Z",
  sourceId:"test:"+i,dateLabel:period.endLabel,brojPaketa:"2.00",otkupnina:"1,149.99",vrijednostPosiljke:"1099,99",
  dop:"1",zamjena:"0",grad:"71000",adresa:"Test bb",riskReview:"",appStatus:"",deliveredChecked:false});
const preview=(rows,risks={})=>dispatchPreview(rows,[{name:"Sarajevo",zip:"71000"}],risks);
const exchangesSent=[];
const packageCounts=new Map();
let labelResponse,shipmentDetails;
let sends=0,commits=0,reprints=0,fail="",hit=[],sender="Galago d.o.o.",id=100;
const mock=async(url,init)=>{
  assert.equal(url.origin,"https://api.expressone.ba");
  const route=url.pathname;
  const body=init.body?JSON.parse(init.body):undefined;
  const ok=data=>Response.json({status:0,...data});
  if(route==="/apiuserinfo")return ok({overseasclientid:id});
  if(route==="/senders")return ok({data:[{senderID:43,Name:sender,Zipcode:"75000",City:"Tuzla",CountryCode:"BA",StreetAndNumber:"Test bb"}]});
  if(route==="/shipmentsbyanyref")return ok({data:hit});
  if(route==="/createshipment"){
    sends++;
    assert.equal(body.SenderID,43);
    assert.equal(body.Cosignee.Telephone,"38761000000");
    assert.equal(body.Cosignee.Zipcode,"71000");
    assert.equal(body.NumberOfCollies,packageCounts.get(body.Ref2)??2);
    assert.equal(body.ReturnDocument,false);
    assert.equal(body.DeliveryRemark,undefined);
    assert.equal(body.Remark,"Test");
    if(body.ReturnDelivered){
      assert.equal(body.CODValue,0);
      exchangesSent.push(body.Ref2);
    }else{
      assert.equal(body.ReturnDelivered,false);
      assert.equal(body.CODValue,1149.99);
    }
    assert.equal(body.InsuranceValue,1099.99);
    assert.equal(body.DopService,true);
    assert.match(body.Ref2,/^G[A-F0-9]{18}$/);
    if(fail==="timeout")throw Error("Timeout");
    if(fail==="validation")return Response.json({status:2,validations:[{code:57}]});
    return ok({shipmentid:500+sends});
  }
  if(route==="/commitshipments"||route==="/reprintlabels"){
    if(route==="/commitshipments")commits++;else reprints++;
    assert.equal(url.searchParams.get("layoutid"),"14");
    if(labelResponse)return ok(labelResponse);
    return ok({labelsbase64:Buffer.from("%PDF-1.4\n%%EOF").toString("base64"),numberOfLabels:fail==="labels"?1:body.length*2});
  }
  if(route==="/shipmentsbyid"){
    assert.deepEqual(body,shipmentDetails.map(r=>r.ShipmentID));
    return ok({data:shipmentDetails});
  }
  throw Error("Unexpected carrier call");
};

(async()=>{
  const key="fake".repeat(8);
  await assert.rejects(connectExpress(process.env.EXPRESSONE_TEST_API_KEY,mock));
  sender="Unrelated";
  await assert.rejects(connectExpress(key,mock));
  sender="Galago";id=3101;
  await assert.rejects(connectExpress(key,mock));
  id=100;
  const client=await connectExpress(key,mock);
  const db=getDb();
  const rows=[order(1),order(2),order(3),order(4)];
  const [one,two,three,four]=preview(rows);
  assert.ok(!one.problems);
  assert.notEqual(confirmation(cycle,client,[one]),confirmation(cycle,client,[two]));
  for(const blocked of [{zamjena:"2"},{zamjena:"nepoznato"},{brojPaketa:"0"},{otkupnina:"nepoznato"},{brojTelefona:"061"},{adresa:""},{appStatus:"duplicate:test"}]){
    await assert.rejects(createDispatch(preview([{...rows[0],...blocked}])[0],client,cycle));
  }
  assert.ok(preview([order(1)],{1:{unresolved:true}})[0].problems);
  assert.ok(preview([order(1),order(1)]).every(r=>r.problems));
  assert.equal(sends,0);
  const results=await Promise.allSettled([createDispatch(one,client,cycle),createDispatch(one,client,cycle)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(sends,1);
  assert.throws(()=>finishExport([rows[0]],period));
  finishExport([rows[1]],period);
  assert.ok(preview([rows[1]])[0].problems);
  await assert.rejects(createDispatch(two,client,cycle));
  assert.equal(sends,1);
  fail="validation";
  await assert.rejects(createDispatch(three,client,cycle));
  assert.ok(!preview([rows[2]])[0].problems);
  fail="timeout";
  await assert.rejects(createDispatch(four,client,cycle));
  await assert.rejects(createDispatch(four,client,cycle));
  assert.equal(sends,3);
  assert.deepEqual(exportPlan(rows,period).cycle.map(r=>r.sheetRowNumber),[2,3]);
  await assert.rejects(reconcileDispatch(four.ref,client));
  hit=[{Ref2:four.ref,IsCanceled:false,IsPrinted:false,Count:2,ShipmentID:503}];
  await reconcileDispatch(four.ref,client);
  assert.equal(sends,3);
  assert.equal(dispatchHistory(cycle).filter(r=>r.phase==="created").length,2);
  const refs=[one.ref,four.ref];
  fail="labels";
  await assert.rejects(commitDispatch(refs,client,false));
  await assert.rejects(commitDispatch(refs,client,false));
  fail="";
  const label=await commitDispatch(refs,client,true);
  assert.ok(db.prepare("SELECT length(pdf) n FROM express_labels WHERE id=?").get(label).n>5);
  await assert.rejects(commitDispatch(refs,client,false));
  assert.deepEqual([commits,reprints],[1,1]);
  // Exercise the same server action and successive confirmation tokens as the UI.
  hit=[];
  const batch=Array.from({length:18},(_,i)=>({...order(101+i),brojPaketa:i<5?"2":"1"}));
  const swaps=[batch[1],batch[9],batch[17]];
  swaps.forEach((r,i)=>Object.assign(r,{zamjena:["1","1,00","1.00"][i],otkupnina:"0.00"}));
  assert.equal(preview(batch).filter(r=>!r.problems).length,18);
  for(const row of preview(batch))packageCounts.set(row.ref,Number(row.order.brojPaketa));
  const expectedSwaps=preview(swaps).map(r=>r.ref);
  const {createCourierWorkbook}=require("../src/lib/courier-workbook.ts");
  const xlsx=require("xlsx");
  const workbook=xlsx.read(createCourierWorkbook(batch,preview(batch).map(r=>r.ref)),{type:"buffer"});
  const cells=xlsx.utils.sheet_to_json(workbook.Sheets.Sheet1,{header:1}).slice(1);
  assert.deepEqual(cells.filter(row=>row[9]===1).map(row=>row[10]),expectedSwaps);
  assert.equal(cells.length,18);
  const totalSent=sends;
  const loadServer=Module._load;
  Module._load=function(request,...rest){
    if(request==="@/lib/auth")return {requireAuth:async()=>true};
    if(request==="@/lib/expressone-live")return {...original.call(this,request,...rest),liveClient:async()=>client};
    if(request==="@/lib/expressone-preparation")return {prepareExpressCycle:async()=>({
      period,ready:preview(batch).filter(r=>!r.problems),
    })};
    return original.call(this,request,...rest);
  };
  const {submitOrders}=require("../src/app/orders/express-one/actions.ts");
  Module._load=loadServer;
  const initial=confirmation(cycle,client,preview(batch));
  let token=initial;
  const sizes=[];
  while(token){
    const result=await submitOrders(token);
    assert.ok(!result.error && result.sent);
    sizes.push(result.sent);
    token=result.next;
    assert.ok(sizes.length<=3);
  }
  assert.deepEqual(sizes,[6,6,6]);
  assert.deepEqual(exchangesSent,expectedSwaps);
  assert.equal((await submitOrders(initial)).error,"changed");
  assert.equal(sends-totalSent,18);
  assert.equal(commits,1);
  // Live layout 14: 18 IDs, 23 parcels, 6 pages, no numberOfLabels field.
  const submitted=dispatchHistory(cycle).filter(r=>r.phase==="created");
  const labelRefs=submitted.map(r=>r.ref);
  const {PDFDocument}=require("pdf-lib");
  const doc=await PDFDocument.create();
  for(let i=0;i<6;i++)doc.addPage();
  const labelData=submitted.map(r=>({ShipmentID:r.shipment}));
  labelResponse={data:labelData,labelsbase64:Buffer.from(await doc.save()).toString("base64")};
  const parcel=i=>({FullCargoID:"070005"+String(i).padStart(10,"0"),Events:[]});
  shipmentDetails=submitted.map((r,i)=>({
    ShipmentID:r.shipment,Ref2:r.ref,Client:{ClientID:100},Sender:{Name:"Galago"},IsPrinted:true,
    IsCanceled:false,IsPickup:false,IsReturnDocument:false,IsMaster:r.expected===2,Events:[],
    ...(r.expected===2?{Collies:[parcel(i*2),parcel(i*2+1)]}:parcel(i*2)),
  }));
  assert.equal(submitted.reduce((n,r)=>n+r.expected,0),23);
  labelResponse.data=[labelData[1],...labelData.slice(1)];
  await assert.rejects(commitDispatch(labelRefs,client,false),/Unexpected label IDs/);
  labelResponse.data=labelData;
  shipmentDetails[0].IsPrinted=false;
  await assert.rejects(commitDispatch(labelRefs,client,true),/Unconfirmed shipment labels/);
  shipmentDetails[0].IsPrinted=true;
  const firstMaster=shipmentDetails.find(r=>r.IsMaster);
  const secondParcel=firstMaster.Collies.pop();
  await assert.rejects(commitDispatch(labelRefs,client,true),/Unconfirmed shipment labels/);
  firstMaster.Collies.push(secondParcel);
  doc.removePage(5);
  const completePDF=labelResponse.labelsbase64;
  labelResponse.labelsbase64=Buffer.from(await doc.save()).toString("base64");
  await assert.rejects(commitDispatch(labelRefs,client,true),/Incomplete label PDF/);
  labelResponse.labelsbase64=completePDF;
  await commitDispatch(labelRefs,client,true);
  assert.equal(dispatchHistory(cycle).filter(r=>r.phase==="ready").length,20);
  assert.equal(commits,2);
  assert.equal(sends-totalSent,18);
  // Poll a private, empty inbox. A webhook can arrive between polls.
  const Database=require("better-sqlite3");
  const {saveScans,shipmentsFor}=require("../src/lib/delivery-events.ts");
  const {carrierRecords,syncCarrier,syncCarrierHistory,inboxPath,shipmentInfo}=require("../src/lib/expressone-tracking.ts");
  const fsDir=path.dirname(inboxPath);
  fs.mkdirSync(fsDir,{recursive:true});
  const inbox=new Database(inboxPath);
  const scan=(StatusID,hh)=>({StatusID,TimeOfScan:"2026-12-23T"+hh+":30:00"});
  const carrier={ShipmentID:12345678912345,Client:{ClientID:100},Sender:{Name:"GALAGO D.O.O."},
    IsPickup:false,IsReturnDocument:false,IsMaster:true,IsCanceled:false,COD:460.82,CODDetails:{Currency:"BAM"},
    Cosignee:{Name:"Test recipient"},Ref1:"Test product",Events:[scan(30,"09")],
    Collies:["0700011234567801","0700011234567902"].map(FullCargoID=>({FullCargoID,Events:[scan(8,"07"),scan(30,"09")]}))};
  const single={...carrier,ShipmentID:12345678912346,IsMaster:false,Count:1.01,FullCargoID:"0700011234567703"};
  const records=carrierRecords([carrier,single,{...single,IsPickup:true},{...single,IsReturnDocument:true}],100);
  assert.equal(records.scans.length,5);
  assert.equal(records.summaries.size,2);
  const otherSeries = {...carrier,Collies:carrier.Collies.map(p=>({...p,FullCargoID:p.FullCargoID.replace("070001","070005")}))};
  assert.equal(carrierRecords([otherSeries],100).scans.length,4);
  assert.equal(carrierRecords([{...otherSeries,IsPickup:true},{...otherSeries,Sender:{Name:"Other"}}],100).scans.length,0);
  assert.equal(records.summaries.get(String(carrier.ShipmentID)).cents,46082);
  assert.throws(()=>carrierRecords([carrier],999));
  let fetches=0,unavailable=false,failAt=0;
  const carrierClient={...client,call:async(endpoint,body)=>{
    assert.match(endpoint,/^recentshipments\?/);assert.equal(body,undefined);
    fetches++;
    if(unavailable || fetches===failAt)throw Error("network");
    return {status:0,data:[carrier]};
  }};
  const originalFetch=global.fetch;
  process.env.EXPRESSONE_LIVE_API_KEY=key;
  global.fetch=async(url,init)=>{
    if(url.pathname==="/recentshipments"){
      assert.equal(init.method,"GET");
      return Response.json(await carrierClient.call(url.pathname.slice(1)+url.search));
    }
    return mock(url,init);
  };
  await Promise.all([syncCarrier(),syncCarrier()]);
  await syncCarrier();
  assert.equal(fetches,1);
  const info=shipmentInfo(inbox);
  assert.equal(info.stale,false);
  assert.equal(info.meta.get(String(carrier.ShipmentID)).cents,46082);
  assert.equal(info.names.get(String(carrier.ShipmentID)).name,"Test recipient");
  const status=()=>shipmentsFor(inbox.prepare("SELECT * FROM delivery_scans").all(),[])[0].stage;
  assert.equal(status(),"out");
  const until=Date.parse("2026-09-28T00:00:00+02:00");
  inbox.prepare("INSERT INTO carrier_history VALUES(1,?,0)").run(until);
  await Promise.all([syncCarrierHistory(),syncCarrierHistory()]);
  assert.equal(fetches,3,"two older windows under one lease");
  assert.equal(inbox.prepare("SELECT until_ms FROM carrier_history").get().until_ms,0);
  await syncCarrierHistory();
  assert.equal(fetches,3,"no second sweep");
  assert.equal(shipmentInfo(inbox).historyPending,false);
  inbox.prepare("UPDATE carrier_history SET until_ms=?,next=0").run(until);
  failAt=fetches+2;
  await syncCarrierHistory();
  assert.equal(shipmentInfo(inbox).historyPending,true);
  assert.equal(inbox.prepare("SELECT until_ms FROM carrier_history").get().until_ms,until-14*86400000);
  inbox.exec("UPDATE carrier_history SET next=0");
  await syncCarrierHistory();
  assert.equal(fetches,failAt+1,"only the interrupted window is retried");
  assert.equal(shipmentInfo(inbox).historyPending,false);
  assert.equal(inbox.prepare("SELECT COUNT(*) n FROM delivery_scans").get().n,4,"replayed scans are idempotent");
  assert.equal(carrierRecords([{...carrier,CreateDate:"2026-09-06T23:59:59"}],100).scans.length,0);
  saveScans(inbox,[{...records.scans[0],code:40,at:scan(40,"10").TimeOfScan}]);
  inbox.exec("UPDATE carrier_sync SET next=0");
  await syncCarrier();
  assert.equal(status(),"partial");
  saveScans(inbox,[{...records.scans[2],code:40,at:scan(40,"11").TimeOfScan}]);
  unavailable=true;
  inbox.exec("UPDATE carrier_sync SET next=0");
  await syncCarrier();
  assert.equal(shipmentInfo(inbox).stale,true);
  assert.equal(status(),"delivered");
  inbox.close();
  global.fetch=originalFetch;
  console.log("Live dispatch passed with synthetic data only: account, mappings, concurrent submission, Excel exclusion, ambiguity, validation and labels.");
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{getDb().close();process.chdir(root);fs.rmSync(temp,{recursive:true,force:true});});
