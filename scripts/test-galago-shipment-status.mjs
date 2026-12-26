import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { deliveryShop, ownedOrders, signedProxyId as proxyCustomer, shipmentStatuses, verifiedOrderIds } from "../src/lib/galago-shipment-status.ts";
const secret = "TEST_ONLY";
const stamp = Math.floor(Date.now()/1000);
const proxy = (customer, time = stamp, shop = deliveryShop) => {
  const query = new URLSearchParams({shop, timestamp: String(time), path_prefix: "/apps/galago-dostava", logged_in_customer_id: customer});
  const fields = [...query.entries()].map(([k,v]) => k+"="+v).sort().join("");
  query.set("signature", createHmac("sha256", secret).update(fields).digest("hex"));
  return query;
};
assert.equal(proxyCustomer(proxy("555"), secret), "555");
assert.equal(proxyCustomer(proxy(""),secret),"");
for (const query of [proxy(""),proxy("ABC"),proxy("555",stamp-100),proxy("555",stamp,"another.myshopify.com")]) {
  if (!query.get("logged_in_customer_id")) query.delete("logged_in_customer_id");
  assert.equal(proxyCustomer(query, secret), null);
}
const duplicate = proxy("555");
duplicate.append("logged_in_customer_id","666");
assert.equal(proxyCustomer(duplicate, secret), null);
const changed = proxy("555");
changed.set("logged_in_customer_id","666");
assert.equal(proxyCustomer(changed, secret), null);
const search = {query:"customer_id:555",parsed:{field:"customer_id", match_all:"555"}};
const payload = {data:{orders:{nodes:[
  {id:"gid://shopify/Order/77",cancelledAt:null},
  {id:"gid://shopify/Order/78",cancelledAt:"2026-10-01"},
]}}, extensions:{search:[search]}};
const owned = ownedOrders("555",payload);
assert.deepEqual([...owned], ["77"]);
const mixed = {data:{orders:{nodes:[
  {id:"gid://shopify/Order/77",customer:{id:"gid://shopify/Customer/555"},cancelledAt:null},
  {id:"gid://shopify/Order/78",customer:{id:"gid://shopify/Customer/555"},cancelledAt:"2026-10-01"},
  {id:"gid://shopify/Order/79",customer:{id:"gid://shopify/Customer/666"},cancelledAt:null},
  {id:"gid://shopify/Order/80",customer:null,cancelledAt:null},
]}}};
assert.deepEqual([...verifiedOrderIds("555",mixed)],["77"]);
assert.deepEqual([...verifiedOrderIds("666",mixed)],["79"]);
assert.deepEqual([...verifiedOrderIds("777",mixed)],[]);
assert.throws(()=>verifiedOrderIds("555",{...mixed,errors:[{}]}));
assert.throws(()=>ownedOrders("666", payload));
assert.throws(()=>ownedOrders("555", {data:payload.data}));
const withRange = (a,b) => ({...payload,extensions:{search:[{...search,parsed:{field:"customer_id",range:{gte:a,lte:b}}}]}});
assert.deepEqual([...ownedOrders("555",withRange(555,555))],["77"]);
assert.throws(()=>ownedOrders("555",withRange(555,556)));
for (const extra of [{warnings:[{message:"test"}]}, {parsed:{field:"default",match_all:"555"}}, {parsed:{field:"customer_id",match_all:"666"}}]) {
  assert.throws(()=>ownedOrders("555", {...payload, extensions:{search:[{...search,...extra}]}}));
}

const ref = "G" + "A".repeat(18);
const exportLink = {ref,shopify_id:"77",expected:1,ambiguous:0,order_key:"NOT PUBLIC"};
const scan = {ref,shipment:"1234567800",parcel:"1234567801",at:"2026-10-22T12:13:14",code:30};
const view = (events, links = [exportLink], meta = new Map()) => shipmentStatuses(owned, events, links, meta);
assert.deepEqual(view([scan]),[{order:"77",status:"Na dostavi",at:scan.at}]);
assert.equal(view([{...scan,code:40}])[0].status,"Isporučeno");
assert.equal(view([{...scan,code:40}],[{...exportLink,expected:2}])[0].status,"Djelimično");
assert.equal(view([scan],[exportLink],new Map([[scan.shipment,{cancelled:1, expected:1}]]))[0].status,"Otkazano");
assert.deepEqual(view([scan],[{...exportLink,shopify_id:"99"}]),[]);
assert.deepEqual(view([scan],[{...exportLink,ambiguous:1}]),[]);
assert.deepEqual(view([scan],[exportLink,{...exportLink,ref:"G"+"B".repeat(18)}]),[]);
assert.deepEqual(view([scan,{...scan,shipment:"1234567802",parcel:"1234567803"}]),[]);
assert.deepEqual(view([scan,{...scan,shipment:"1234567802",ref:""}]),[]);
assert.deepEqual(view([{...scan,ref:""}]),[]);
assert.deepEqual(view([{...scan,code:275}]),[]);
console.log("OK: signed account, isolation, wrong or missing owner, cancellation, collisions and multiple parcels");
