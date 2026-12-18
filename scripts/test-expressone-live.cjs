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
    assert.equal(body.NumberOfCollies,2);
    assert.equal(body.CODValue,1149.99);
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
    return ok({labelsbase64:Buffer.from("%PDF-1.4\n%%EOF").toString("base64"),numberOfLabels:fail==="labels"?1:body.length*2});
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
  for(const blocked of [{zamjena:"1"},{brojPaketa:"0"},{otkupnina:"nepoznato"},{brojTelefona:"061"},{adresa:""},{appStatus:"duplicate:test"}]){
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
  console.log("Live dispatch passed with synthetic data only: account, mappings, concurrent submission, Excel exclusion, ambiguity, validation and labels.");
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{getDb().close();fs.rmSync(temp,{recursive:true,force:true});});
