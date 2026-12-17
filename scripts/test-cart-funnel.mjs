import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cartReport, day, hour, sarajevo, validCartEvent } from "../src/lib/cart-funnel.ts";

const now = Date.parse("2026-12-17T15:00:00Z");
const visitor = "a".repeat(64);
let seq=0;
const e=(kind, hoursAgo, cents=null, v=visitor)=>({
  id:(++seq).toString(16).padStart(64,"0"),visitor:v,kind,at:now-hoursAgo*hour,cents
});
const report=(...rows)=>cartReport(rows,now,"2026-12-17");
const first=e("visit", 0);
assert.ok(validCartEvent(first,now));
for(const extra of [{email:"test"},{id:"hello"},{kind:"fake"},{at:now-2*hour},{cents:-11}]) {
  assert.equal(validCartEvent({...first,...extra},now),false);
}
assert.equal(sarajevo(Date.parse("2026-12-16T23:20:00Z")),"2026-12-17");
assert.equal(report(e("cart",.99,7900)).rate,null);
assert.equal(report(e("cart",1,7900)).rate,100);
assert.equal(report(e("cart",3,9000),e("cart",2,0)).abandoned,0);
const r = report(e("visit",6), e("add",5), e("cart",5,9900), e("start",4,9900),e("purchase",3,9900),
  e("add",2),e("cart",2,15000),e("start",2,13700),e("visit",0), e("add",0,null,"b".repeat(64)));
assert.deepEqual([r.visitors,r.added,r.baskets,r.started,r.orders,r.recovered,r.revenue,r.pending,r.rate,r.abandonedCents,r.checkoutAbandoned],
  [2,3,3,2,1,1,9900,1,50,13700,1]);
assert.equal(report(e("cart",.5,3000),e("purchase",0,3000)).recovered,0);
assert.equal(report(e("cart",25,3000),e("purchase",0,3000)).recovered,1);
assert.equal(report(e("cart",8*day/hour,3000),e("purchase",0,3000)).recovered,0);
assert.equal(report(e("add",2)).missing,1);
assert.equal(report(e("purchase",0,3000)).baskets,0);
const dir=mkdtempSync(join(tmpdir(),"galago-metrics-"));
try {
  process.env.STORAGE_DIR = dir;
  const {writeCartEvent,readCartMetrics}=await import("../src/lib/cart-metrics.ts");
  const order=e("purchase",0,19900);
  writeCartEvent(order,now);
  writeCartEvent(order,now);
  assert.equal(readCartMetrics(1,now).orders,1);
} finally {rmSync(dir,{recursive:true,force:true})}
console.log("Cart funnel and deduplication: OK");
