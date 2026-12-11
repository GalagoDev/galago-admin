import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deliveryPlace, pilotOrders, pilotRecord, pilotLabel, runExpressPilot } from "../src/lib/expressone-pilot.ts";

const dir=fs.mkdtempSync(path.join(os.tmpdir(),"galago-eo-"));
const directory=[{Name:"SARAJEVO",ZipCode:"71000",StandardAvailable:true},{Name:"TUZLA",ZipCode:"75000",StandardAvailable:true}];
const calls=[];
const fake=async (url,init)=>{
  const op=url.pathname.slice(1), body=init.body && JSON.parse(init.body);
  calls.push([op,body]);
  assert.equal(url.origin,"https://api.expressone.ba");
  if(op==="places")return Response.json({status:0,data:directory});
  if(op==="createshipment"){
    assert.equal(body.CosigneeNotifyType,0);
    assert.match(body.Cosignee.Name,/^TEST GALAGO/);
    return Response.json({status:0,shipmentid:100+body.NumberOfCollies});
  }
  if(op==="commitshipments")return Response.json({status:0,labelsbase64:Buffer.from("%PDF-test\n%%EOF").toString("base64")});
  throw Error("Unexpected endpoint: "+op);
};
try {
  await runExpressPilot(dir,"test",fake);
  assert.deepEqual(calls.filter(([k])=>k==="createshipment").map(([,b])=>[b.NumberOfCollies,b.CODValue]),[[1,10],[2,25]]);
  assert.deepEqual(pilotOrders.map(o=>pilotRecord(dir,o).phase),["label","label","held"]);
  assert.ok(pilotLabel(dir,"double")); assert.equal(pilotLabel(dir,"../test.key"),null);
  const before=calls.length;
  await runExpressPilot(dir,"test",fake);
  assert.equal(calls.length,before);
  assert.equal(deliveryPlace([{name:"A",zip:"71000"},{name:"A",zip:"71100"}],"A",""),undefined);
  const broken=path.join(dir,"failure");
  await assert.rejects(runExpressPilot(broken,"test",async (u,i)=>{
    if(u.pathname==="/createshipment")throw Error("Timeout after request");
    return fake(u,i);
  }));
  assert.equal(pilotRecord(broken,pilotOrders[0]).phase,"creating");
  const after=calls.length; await runExpressPilot(broken,"test",fake);
  assert.deepEqual(calls.slice(after).filter(([k])=>k==="createshipment").map(([,b])=>b.NumberOfCollies),[2]);
  console.log("Passed: fixtures, package counts, COD, PDFs, holds and duplicate protection after timeout.");
} finally { fs.rmSync(dir,{recursive:true,force:true}); }
