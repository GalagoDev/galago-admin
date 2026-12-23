const endpoint = "https://magenta-tarsier-949777.hostingersite.com/api/korpe";
async function digest(value) {
  const bytes = new TextEncoder().encode("galago-korpe-v1:" + value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,"0")).join("");
}
function price(value) {
  if (value?.currencyCode !== "BAM" || value.amount == null) return null;
  const cents = Math.round(Number(value.amount) * 100);
  return Number.isSafeInteger(cents) && cents >= 0 && cents < 100000000 ? cents : null;
}
function products(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 40) return;
  const items = [];
  for (const line of lines) {
    const sku = line?.variant || line?.merchandise;
    const product = (sku?.product?.title || line?.title || "").trim();
    const variant = (sku?.title || "").trim();
    const quantity = line?.quantity;
    if (!product || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return;
    const title = variant && variant !== "Default Title" && variant !== product ? product + " - " + variant : product;
    if (title.length > 255) return;
    items.push({title, quantity, cents:price(line.finalLinePrice || line.cost?.totalAmount)});
  }
  return items;
}
async function record(e, kind, value, key, items) {
  if (!e.clientId || !e.id) return;
  const [visitor,id] = await Promise.all([digest(e.clientId), digest(kind + ":" + (key || e.id))]);
  const data = {visitor,id,at:Date.parse(e.timestamp),kind,cents:price(value)};
  let body = JSON.stringify({...data,items});
  if (items && new TextEncoder().encode(body).length > 16384) body = JSON.stringify(data);
  await fetch(endpoint, {
    method:"POST", mode:"cors", credentials:"omit", referrerPolicy:"no-referrer", keepalive:true,
    headers:{"Content-Type":"text/plain"}, body
  });
}
analytics.subscribe("page_viewed", e => record(e,"visit"));
analytics.subscribe("product_added_to_cart", e => record(e,"add"));
analytics.subscribe("product_removed_from_cart", e => record(e,"remove"));
analytics.subscribe("cart_viewed", e => record(e,"cart",e.data.cart?.cost?.totalAmount,null,products(e.data.cart?.lines)));
analytics.subscribe("galago:cart_total", e => {
  const lines = Array.isArray(e.customData?.lines) ? e.customData.lines.map(row => ({
    title:row?.[0], variant:{title:row?.[1]}, quantity:row?.[2],
    finalLinePrice:{currencyCode:"BAM",amount:row?.[3] / 100}
  })) : null;
  return record(e,"cart",e.customData,null,products(lines));
});
analytics.subscribe("checkout_started", e => record(e,"start",e.data.checkout?.subtotalPrice,null,products(e.data.checkout?.lineItems)));
analytics.subscribe("checkout_completed", e => {
  const c = e.data.checkout;
  return record(e,"purchase",c?.subtotalPrice,c?.order?.id || c?.token,products(c?.lineItems));
});
