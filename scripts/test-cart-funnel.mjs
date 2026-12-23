import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import vm from "node:vm";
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
const item=(title,quantity,cents)=>({title,quantity,cents});
const purchase=(ago,cents,items,v)=>({...e("purchase",ago,cents,v),items});
const chair=item("Stolica smeđa",4,30020);
const shelf=item("Polica",1,4900);
const other="b".repeat(64);
const bundle=purchase(0,34920,[chair,shelf]);
assert.ok(validCartEvent(bundle,now));
for (const items of [[], Array(41).fill(shelf), [null], [{...chair,email:"x"}],
  [item(" ",1,0)], [item("A",0,100)], [item("A",1.5,100)], [item("A",1,-1)]]) {
  assert.equal(validCartEvent({...bundle,items},now),false);
}
for(const kind of ["visit","add","remove","cart","start"]) {
  assert.equal(validCartEvent({...bundle,kind},now),kind==="cart"||kind==="start");
}
const basket=(ago,items,v,kind="cart")=>({...e(kind,ago,items.reduce((s,i)=>s+i.cents,0),v),items});
const left=report(basket(5,[chair,shelf]),basket(4,[shelf]),basket(3,[shelf],visitor,"start"),
  basket(2,[shelf,chair],other),basket(1.5,[shelf,chair],other)).abandonedProducts;
assert.deepEqual(left,{quantity:6,missingOrders:0,rows:[
  {title:"Polica",buyers:2,orders:2,quantity:2,cents:9800},
  {title:"Stolica smeđa",buyers:1,orders:1,quantity:4,cents:30020},
]});
assert.equal(report(basket(2,[chair,chair])).abandonedProducts.rows[0].orders,1);
assert.equal(report(basket(2,[chair]),e("remove",1)).abandonedProducts.missingOrders,1);
assert.equal(report(basket(2,[chair]),e("cart",1,0)).abandonedProducts.rows.length,0);
assert.equal(report(basket(2,[chair]),bundle).abandonedProducts.rows.length,0);
assert.equal(report(basket(.9,[chair])).abandonedProducts.rows.length,0);
assert.equal(report(basket(28,[chair])).abandonedProducts.rows.length,0);
const result=report(e("cart",9),e("cart",8,null,other),purchase(7,4900,[shelf],other),
  purchase(6,9800,[shelf,item(" POLICA ",1,null)]),e("add",3),bundle,
  purchase(0,30020,[chair],other));
assert.deepEqual([result.recovered,result.returnedOrders,result.revenue],[2,3,49620]);
assert.deepEqual(result.products,{quantity:8,missingOrders:0,rows:[
  {title:"Polica",quantity:4,buyers:2,orders:3,cents:19600},
  {title:"Stolica smeđa",quantity:4,buyers:1,orders:1,cents:30020}
]});
assert.equal(report(e("cart",2),purchase(0,30000,[chair,shelf])).products.rows[0].cents,null);
assert.equal(report(e("cart",2),purchase(0,4000,[shelf])).products.rows[0].cents,4000);
assert.equal(report(e("add",2),e("purchase",0,500)).products.missingOrders,1);
assert.equal(report(e("cart",26),purchase(25,4900,[shelf])).products.rows.length,0);
assert.equal(report(e("add",.9),bundle).products.rows.length,0);

const callbacks={}, sent=[];
vm.runInNewContext(readFileSync(new URL("./galago-cart-pixel.js", import.meta.url),"utf8"), {
  TextEncoder,crypto:globalThis.crypto,analytics:{subscribe:(name,fn)=>callbacks[name]=fn},
  fetch:(_,options)=>sent.push(JSON.parse(options.body))
});
const bam=amount=>({amount,currencyCode:"BAM"});
const emit=lines=>callbacks.checkout_completed({clientId:"guest",id:"event",timestamp:new Date(now).toISOString(),
  data:{checkout:{order:{id:"123"},subtotalPrice:bam(300.20),lineItems:lines}}});
const line={quantity:4,variant:{product:{title:"Stolica smeđa"},title:"Default Title"},finalLinePrice:bam(300.20),properties:["private"]};
await emit([line]);
assert.ok(validCartEvent(sent[0],now));
assert.deepEqual(sent[0].items,[chair]);
await emit(Array(41).fill(line));
assert.ok(validCartEvent(sent[1],now));
assert.equal(sent[1].items,undefined);
assert.equal(sent[0].id,sent[1].id);
const base={clientId:"guest",id:"cart",timestamp:new Date(now).toISOString()};
await callbacks["galago:cart_total"]({...base,customData:{...bam(300.2),lines:[["Stolica smeđa","Default Title",4,30020]]}});
await callbacks.cart_viewed({...base,data:{cart:{cost:{totalAmount:bam(300.2)},lines:[
  {merchandise:line.variant,quantity:4,cost:{totalAmount:bam(300.2)}}
]}}});
await callbacks.checkout_started({...base,data:{checkout:{subtotalPrice:bam(300.2),lineItems:[line]}}});
for(const event of sent.slice(2)){
  assert.ok(validCartEvent(event,now));
  assert.deepEqual(event.items,[chair]);
}
await callbacks["galago:cart_total"]({...base,customData:bam(42)});
assert.equal(sent.at(-1).items,undefined);
const dir=mkdtempSync(join(tmpdir(),"galago-metrics-"));
try {
  process.env.STORAGE_DIR = dir;
  mkdirSync(join(dir,"data"));
  const old=new Database(join(dir,"data","cart-metrics.sqlite"));
  old.exec("CREATE TABLE events (id BLOB PRIMARY KEY,visitor BLOB NOT NULL,at INTEGER NOT NULL,kind TEXT NOT NULL,cents INTEGER) WITHOUT ROWID");
  old.prepare("INSERT INTO events VALUES(?,?,?,?,?)").run(Buffer.alloc(32,255),Buffer.from(visitor,"hex"),now-2*hour,"cart",19900);
  old.close();
  const {writeCartEvent,readCartMetrics}=await import("../src/lib/cart-metrics.ts");
  const order=e("purchase",0,19900);
  writeCartEvent(order,now);
  writeCartEvent({...order,visitor:other,items:[shelf]},now);
  assert.equal(readCartMetrics(1,now).products.missingOrders,1);
  writeCartEvent({...order,items:[item("Škaf",2,19900)]},now);
  writeCartEvent({...order,items:[shelf]},now);
  assert.equal(readCartMetrics(1,now).orders,1);
  assert.deepEqual(readCartMetrics(1,now).products.rows,[{title:"Škaf",buyers:1,orders:1,quantity:2,cents:19900}]);
} finally {rmSync(dir,{recursive:true,force:true})}
console.log("Cart funnel and deduplication: OK");
