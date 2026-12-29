/* eslint-disable @typescript-eslint/no-require-imports -- Local-only browser regression with isolated synthetic data. */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), os = require("node:os"), Module = require("node:module"), ts = require("typescript");
const { spawn } = require("node:child_process"), { once } = require("node:events"), net = require("node:net");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, ".."), temp = fs.mkdtempSync(path.join(os.tmpdir(), "galago-imports-test-"));
process.env.STORAGE_DIR = temp;
process.env.APP_PASSWORD = "synthetic-imports-browser-only";
const resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function(request, parent, ...rest) { return resolve.call(this, request.startsWith("@/") ? path.join(root, "src", request.slice(2)) : request, parent, ...rest); };
Module._extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
Module._load = function(request, parent, isMain) { if (request === "server-only") return {}; return load.call(this, request, parent, isMain); };
const lib = require("../src/lib/import-payments.ts");
lib.applyImportSnapshot({ companyId: "synthetic", companyName: "Test", sourceFrom: "2026-06-10", sourceThrough: "2026-11-14", payments: [
  { id: "unknown", date: "2026-11-03", partner: "", reference: "TEST-UNKNOWN-001", amountMinor: 600000, currency: "USD", kind: "payment", supplier: null, statement: "2026/19", account: "Test USD account", fileId: null },
  { id: "known", date: "2026-11-04", partner: "HK TADEX TRADE CO., LIMITED", reference: "TEST-KNOWN-002", amountMinor: 5000000, currency: "USD", kind: "payment", supplier: "TADEX", statement: "2026/20", account: "Test USD account", fileId: null },
  { id: "fee", date: "2026-11-02", partner: "", reference: "PROVIZIJA ZA INO DOZNAKU, SHENGFENG E-TEN INTERNATIONAL", amountMinor: 2626, currency: "BAM", kind: "fee", supplier: "SHENGFENG", statement: "2026/75", account: "Test BAM account", fileId: null },
  { id:"first",date:"2026-12-01",partner:"",reference:"Proforma Invoice P/I No.: IN-HL2611338 Partial payment-HUIDA IMPORT AND EXPORT",amountMinor:400000,currency:"EUR",kind:"payment",supplier:"HUIDA",statement:"2026/76",account:"Test EUR account",fileId:null },
  { id:"second",date:"2026-12-15",partner:"",reference:"Order No: KJ20261125 Partial payment-Langfang Bolen Furniture",amountMinor:300000,currency:"USD",kind:"payment",supplier:"BOLEN",statement:"2026/77",account:"Test USD account",fileId:null },
] }, "synthetic");
const {randomUUID}=require("node:crypto");
for (const scenario of [
  {name:"08 Namjestaj - placeno",status:"in_transit",total:"20793.53",paid:"20793.53"},
  {name:"07 Stolice - preplata",status:"in_transit",total:"20261",paid:"20561.15"},
  {name:"06 Kontejner bez fakture sa duzim nazivom za provjeru mobilnog prikaza",status:"received"},
  {name:"05 Zaprimljen preko Nalta",status:"in_transit",total:"650",paid:"125"},
]) {
  lib.saveImportContainer({name:scenario.name,notes:"Synthetic layout fixture",status:scenario.status});
  const container=lib.getImportsOverview().containers.find(c=>c.name===scenario.name);
  if(scenario.total){
    const fileId=randomUUID();lib.addImportInvoiceFile({containerId:container.id,fileId,filename:"synthetic.pdf",number:"TEST-"+scenario.name.slice(0,2),totalMinor:Number(scenario.total)*100,currency:"USD",supplier:"TADEX",warning:""});
    lib.saveImportInvoice({containerId:container.id,fileId,number:"TEST-"+scenario.name.slice(0,2),amount:scenario.total,currency:"USD",supplier:"TADEX"});
    lib.allocateImportPayment({containerId:container.id,paymentId:"known",amount:scenario.paid,requestId:randomUUID()});
  }
}
assert.equal(lib.applyImportReceipts({companyId:"synthetic",receipts:[{id:"receipt",number:"Kalkulacija 2026-000005",date:"2026-12-15",supplier:"TADEX",currency:"USD",invoice:"TEST-05"}]},"synthetic"),1);
let server, browser, page;
async function main() {
  const listener = net.createServer(); listener.listen(0,"127.0.0.1"); await once(listener,"listening"); const port=listener.address().port; await new Promise(r=>listener.close(r));
  const base=`http://127.0.0.1:${port}`;
  const env = { ...process.env, NALTO_APP_PATH: "", NALTO_COMPANY_ID: "", NEXT_TELEMETRY_DISABLED: "1" };
  for (const name of ["COURIER_TRACKING_SCHEDULER_ENABLED","EXPRESSONE_RETURNS_SCHEDULER_ENABLED","CLAIMS_MESSAGING_SCHEDULER_ENABLED","GOOGLE_ADS_SYNC_ENABLED","ANANAS_INTERNAL_SCHEDULER_ENABLED","META_ADS_SYNC_ENABLED","IMPORT_PAYMENTS_SYNC_ENABLED"]) env[name]="false";
  server=spawn(process.execPath,[path.join(root,"node_modules/next/dist/bin/next"),"dev","--webpack","--hostname","127.0.0.1","--port",String(port)],{cwd:root,env,stdio:["ignore","pipe","pipe"]});
  let logs="";server.stdout.on("data",b=>logs+=b);server.stderr.on("data",b=>logs+=b);
  for(let n=0;n<120;n++){try{if((await fetch(base+"/login")).ok)break;}catch{} await new Promise(r=>setTimeout(r,500));if(n===119)throw Error(logs);}
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",headless:true});
  const context=await browser.newContext();
  const { createSession }=require("../src/lib/session.ts");
  await context.addCookies([{name:"store-admin-session",value:createSession(),url:base}]);
  page=await context.newPage(); const errors=[]; page.on("pageerror",e=>errors.push(e.message));
  const invoiceLoads=[];
  page.on("console",msg=>{ if(/pdf|worker/i.test(msg.text())) console.log(msg.text().slice(0,350)); });
  page.on("request",r=>{if(r.method()==="GET"&&r.url().includes("/api/imports/invoice/"))invoiceLoads.push(r.url())});
  await page.setViewportSize({width:1440,height:1000}); await page.goto(base+"/imports");
  await page.getByRole("heading",{name:"Uvozi",exact:true}).waitFor();
  assert.equal(await page.getByText("05 Zaprimljen preko Nalta").count(),0);
  const nav=page.getByRole("navigation",{name:"Glavna navigacija"});
  assert.equal(await nav.getByRole("link").count(),7);
  const view=async name=>page.getByRole("navigation",{name:"Prikaz uvoza"}).getByRole("button",{name,exact:true}).click();
  for(const name of ["Pregled","Računi","Lager","Statistika","Reklame"])assert.equal(await nav.getByRole("link",{name,exact:true}).count(),0);
  await page.getByRole("button",{name:"Novi kontejner"}).click();
  await page.getByLabel("Kontejner / oznaka uvoza").fill("MSMU4017564");
  await page.getByLabel("Očekivani dolazak").fill("2027-02-04");
  await page.getByRole("checkbox",{name:"Stiže prvi"}).check();
  await page.getByLabel("Napomena / faktura").fill("Test container");
  await page.getByRole("button",{name:"Sačuvaj",exact:true}).click();
  await page.locator("summary").filter({hasText:"MSMU4017564"}).waitFor();
  await page.locator("summary").first().getByText("04.02.2027",{exact:true}).waitFor();
  await view("Uplate");
  let row=page.locator("article").filter({hasText:"TEST-UNKNOWN-001"});
  await row.getByLabel("Dobavljač uplate").selectOption("SHENGFENG");
  await row.getByRole("button",{name:"Potvrdi dobavljača"}).click();
  await row.getByRole("button",{name:"Rasporedi",exact:true}).waitFor();
  await row.getByRole("button",{name:"Rasporedi",exact:true}).click();
  await row.getByLabel("Kontejner",{exact:true}).selectOption({label:"MSMU4017564"});
  await row.getByLabel("Iznos (USD)").fill("2500,50");
  await row.getByRole("button",{name:"Sačuvaj raspored"}).click();
  await row.getByText("Preostalo 3.499,50 USD").waitFor();
  await page.reload({waitUntil:"networkidle"});
  await view('Uplate');
  row=page.locator("article").filter({hasText:"TEST-UNKNOWN-001"});
  await row.getByText("Preostalo 3.499,50 USD").waitFor();
  await row.getByRole("button",{name:"Rasporedi",exact:true}).click();
  await row.getByLabel("Kontejner",{exact:true}).selectOption({label:"MSMU4017564"});
  await row.getByLabel("Iznos (USD)").fill("5000");
  await row.getByRole("button",{name:"Sačuvaj raspored"}).click();
  await page.getByRole("alert").filter({hasText:"veći od"}).waitFor();
  await row.getByRole("button",{name:"Rasporedi",exact:true}).click();
  await page.getByRole("button",{name:"Zatvori obavijest"}).click();
  await view("Kontejneri");
  assert.equal(await page.locator("summary").first().locator("time").getAttribute("datetime"),"2027-02-04");
  assert.equal(await page.locator("summary").first().getByText("Stiže prvi",{exact:true}).count(),1);
  await page.locator("summary").filter({hasText:"MSMU4017564"}).click();
  assert.equal(invoiceLoads.length,0,"no invoice requests from collapsed containers");
  await page.getByRole("button",{name:"Dodaj PDF fakturu"}).click();
  const {PDFDocument,StandardFonts}=require("pdf-lib");const pdf=await PDFDocument.create();const font=await pdf.embedFont(StandardFonts.Helvetica);const pdfPage=pdf.addPage();
  ["SHENGFENG E-TEN","INVOICE NO: TEST-06","1 Test Chair 20 $250.00 $5,000.00","Goods Total USD 5000.00","TOTAL USD 6000.00"].forEach((text,index)=>pdfPage.drawText(text,{x:40,y:700-index*30,font,size:12}));
  pdf.addPage().drawText("PACKING LIST",{x:40,y:700,font,size:24});
  await page.getByLabel("PDF faktura",{exact:true}).setInputFiles({name:"test-invoice.pdf",mimeType:"application/pdf",buffer:Buffer.from(await pdf.save())});
  await page.getByRole("button",{name:"Potvrdi fakturu"}).waitFor();
  assert.equal(await page.getByLabel("Ukupan iznos fakture").inputValue(),"6000.00");
  assert.equal(await page.getByLabel("Valuta fakture").inputValue(),"USD");
  await page.getByRole("button",{name:"Potvrdi fakturu"}).click();
  const container=page.locator("details").filter({has:page.locator("summary").filter({hasText:"MSMU4017564"})});
  await container.getByRole("progressbar",{name:"Plaćenost fakture"}).waitFor();
  assert.equal(await container.getByRole("progressbar").getAttribute("aria-valuenow"),"41.7");
  const partial=container.locator("summary");
  for(const label of ["Iznos fakture","Uplaćeno","Preostalo za uplatu","Djelimično plaćeno"])assert.equal(await partial.getByText(label,{exact:true}).count(),1);
  const paid=page.locator("summary").filter({hasText:"08 Namjestaj - placeno"});
  await paid.getByText("Plaćeno u cijelosti",{exact:true}).waitFor();
  const overpaid=page.locator("summary").filter({hasText:"07 Stolice - preplata"});
  assert.equal(await overpaid.locator("dd").last().innerText(),"300,15 USD");
  assert.equal(await overpaid.getByRole("progressbar").getAttribute("aria-valuenow"),"100");
  assert.equal(await overpaid.getByRole("progressbar").getAttribute("aria-valuetext"),"101,5%");
  assert.equal(await overpaid.getByRole("progressbar").locator("div").evaluate(el=>el.classList.contains("bg-amber-400")),true);
  const missing=page.locator("summary").filter({hasText:"06 Kontejner bez fakture"});
  assert.equal(await missing.count(),0);
  const received=page.locator("summary").filter({hasText:"05 Zaprimljen preko Nalta"});
  assert.equal(await received.count(),0);
  const pdfLink=await page.getByRole("link",{name:"Otvori PDF",exact:true}).getAttribute("href");
  assert.equal((await context.request.get(base+pdfLink)).headers()["content-type"],"application/pdf");
  const preview=container.getByRole("region",{name:"Pregled fakture"});
  const viewPage=n=>preview.getByRole("img",{name:"Stranica fakture "+n});
  await viewPage(1).or(preview.getByRole("button",{name:"Pokušaj ponovo"})).waitFor();
  assert.ok(await viewPage(1).isVisible());
  assert.deepEqual([...new Set(invoiceLoads)],[base+pdfLink]);
  assert.ok(await viewPage(1).evaluate(el=>el.getContext("2d").getImageData(0,0,el.width,el.height).data.some(b=>b<120)));
  await preview.screenshot({path:path.join(root,"../outputs/imports-v2/preview-desktop.png")});
  await preview.getByRole("button",{name:"Sljedeća stranica"}).click();
  await viewPage(2).waitFor();
  assert.ok(await preview.getByRole("button",{name:"Sljedeća stranica"}).isDisabled());
  await preview.getByRole("button",{name:"Prethodna stranica"}).click();
  await viewPage(1).waitFor();
  await partial.click();
  await preview.waitFor({state:"detached"});
  await page.setViewportSize({width:320,height:750});
  await partial.click();
  await viewPage(1).waitFor();
  const originalWidth=await viewPage(1).evaluate(el=>el.clientWidth);
  await preview.getByRole("button",{name:"Povećaj"}).click();
  await page.waitForFunction(w=>document.querySelector("canvas[role=img]")?.clientWidth>w,originalWidth);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await preview.getByRole("button",{name:"Vrati veličinu"}).click();
  await page.waitForFunction(w=>document.querySelector("canvas[role=img]")?.clientWidth===w,originalWidth);
  await preview.screenshot({path:path.join(root,"../outputs/imports-v2/preview-mobile.png")});
  await partial.click();
  await page.setViewportSize({width:1440,height:1000});
  await page.getByRole("button",{name:/Arhiva 2/}).click();
  await missing.getByText("Faktura nije dodana",{exact:true}).waitFor();
  assert.equal(await missing.getByRole("progressbar").count(),0);
  await received.getByText(/Kalkulacija 2026-000005 · 15.12.2026/).waitFor();
  assert.equal(await received.locator("dd").last().innerText(),"525,00 USD");
  assert.equal(await paid.count(),0);
  await page.getByRole("button",{name:/Aktivni 3/}).click();
  fs.mkdirSync(path.join(root,"../outputs/imports-v2"),{recursive:true});
  for(const width of [1440,1024,768,390,320]){
    await page.setViewportSize({width,height:1000});
    for(const name of ["Dobavljači","Roba u dolasku","Uplate","Kontejneri"]){
      await view(name);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+" overflow at "+width);
      if(name==="Dobavljači"||name==="Roba u dolasku")await page.screenshot({path:path.join(root,"../outputs/imports-v2/"+name+"-"+width+".png")});
    }
    await page.screenshot({path:path.join(root,`../outputs/imports-v2/imports-${width}.png`),fullPage:true});
    await page.locator('section[aria-labelledby="container-heading"]').screenshot({path:path.join(root,`../outputs/imports-v2/import-containers-${width}.png`)});
    if(width<1024){await page.getByRole("button",{name:"Otvori meni"}).click();assert.equal(await page.getByRole("navigation",{name:"Glavna navigacija"}).getByRole("link",{name:"Uvozi",exact:true}).count(),1);await page.getByRole("button",{name:"Zatvori meni",exact:true}).last().click();}
  }
  await page.setViewportSize({width:1440,height:1000});
  await view("Roba u dolasku");
  await page.getByText("Test Chair").waitFor();
  await view("Uplate");
  await row.getByRole("button",{name:"Ukloni raspored"}).click();
  await row.getByText("Neraspoređeno",{exact:true}).waitFor();
  await view("Kontejneri");
  assert.equal(await container.getByRole("progressbar").getAttribute("aria-valuenow"),"0");
  await view("Uplate");
  await page.getByRole("tab",{name:/Provizije/}).click();
  await page.locator("article").getByText("26,26 KM",{exact:true}).waitFor();
  assert.equal(await page.locator("article").count(),1);
  await page.getByRole("button",{name:"Dodaj fakturu",exact:true}).click();
  const quick=await PDFDocument.create(),sheet=quick.addPage();
  ["HK TADEX TRADE CO.","INVOICE NO.: 202602-GLG","1 Test Cabinet 80 $12.50 $1,000.00","Goods Total $1,000.00","TOTAL USD 1,000.00"].forEach((s,i)=>sheet.drawText(s,{x:20,y:700-i*36,size:14}));
  await page.getByLabel("PDF faktura",{exact:true}).setInputFiles({name:"tadex-box.pdf",mimeType:"application/pdf",buffer:Buffer.from(await quick.save())});
  await page.getByLabel("Poveži s kontejnerom").selectOption({label:"06 Kontejner bez fakture sa duzim nazivom za provjeru mobilnog prikaza"});
  await page.getByText("Kurs i dodatni troškovi van fakture (KM)").click();
  await page.getByLabel("Kurs (KM)",{exact:true}).fill("1,8");
  await page.getByLabel("Prevoz",{exact:true}).fill("200");
  await page.getByRole("button",{name:"Potvrdi fakturu"}).click();
  await page.getByRole("cell",{name:"25,00 KM",exact:true}).waitFor();
  await view("Roba u dolasku");
  assert.equal(await page.getByText("Test Cabinet").count(),0,"received container excluded");
  const preparing=page.getByRole("region",{name:"U pripremi"});
  await preparing.getByText("IN-HL2611338",{exact:true}).waitFor();
  await view("Kontejneri");
  await page.getByRole("button",{name:/Aktivni/}).click();
  await preparing.getByText("KJ20261125",{exact:true}).locator("../..").getByRole("button",{name:"Dodaj fakturu"}).click();
  const incoming=await PDFDocument.create(),pi=incoming.addPage();
  ["Langfang Bolen Furniture","Order No: KJ20261125","TOTAL USD 5,000.00"].forEach((s,i)=>pi.drawText(s,{x:20,y:700-i*36,size:14}));
  await page.getByLabel("PDF faktura",{exact:true}).setInputFiles({name:"Bolen.pdf",mimeType:"application/pdf",buffer:Buffer.from(await incoming.save())});
  await page.getByRole("button",{name:"Potvrdi fakturu"}).click();
  await page.locator("summary").filter({hasText:"KJ20261125"}).getByText("3.000,00 USD",{exact:true}).waitFor();
  assert.equal(await preparing.getByText("KJ20261125").count(),0);
  for(const route of ["/","/stats","/stats/today","/inventory","/receipts","/reklame"]){const response=await context.request.get(base+route,{maxRedirects:0});assert.equal(response.status(),307,`${route} redirects`);assert.equal(response.headers().location,"/orders");}
  assert.deepEqual(errors,[]);
  console.log("Browser passed: navigation, supplier confirmation, container creation, allocation, persistence, over-allocation error, undo, fees, redirects and 1440/1024/768/390/320 layouts.");
}
main().catch(async e=>{console.error(e);if(page){await page.screenshot({path:path.join(root,"../outputs/imports-v2/imports-error.png"),fullPage:true});}process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();if(server){server.kill("SIGTERM");await once(server,"exit");}require("../src/lib/db.ts").getDb().close();fs.rmSync(temp,{recursive:true,force:true});});
