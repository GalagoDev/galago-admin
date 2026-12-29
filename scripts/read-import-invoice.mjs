import fs from "node:fs/promises";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

async function readLines(file, tables = null) {
  const task = getDocument({ data: new Uint8Array(await fs.readFile(file)), useSystemFonts: true, isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  if (doc.numPages > 20) throw new Error("Too many pages");
  const lines = [];
  let inGoods = false;
  let size = 0;
  for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();
    const rows = [];
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      size += item.str.length;
      if (size > 200_000) throw new Error("Too much text");
      const y = item.transform[5];
      let row = rows.find(r => Math.abs(r.y - y) < 2.5);
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x: item.transform[4], text: item.str });
    }
    const pageLines = rows.sort((a,b)=>b.y-a.y).map(row=>row.items.sort((a,b)=>a.x-b.x).map(i=>i.text).join(" "));
    lines.push(...pageLines);
    // Only render the product table for identification, never the invoice header or bank details.
    if (tables && tables.length < 3 && page.rotate === 0) {
      const start = pageLines.findIndex(l=>/\b(?:PCS|QTY|QUANTITY)\b/i.test(l) && /Picture|Photo|Description|Product|Item/i.test(l));
      const stop = pageLines.findIndex((l,k)=>k>start && /^(?:Goods\s+Total|Sub\s*total|Grand\s+Total|Total\b|Commission\b|Payment\b|Bank\b)/i.test(l.trim()));
      const end = stop < 0 ? rows.length : stop;
      const band = pageLines.slice(start+1,end);
      const goodsPage = inGoods || start>=0;
      inGoods = goodsPage && stop < 0;
      if (goodsPage && band.some(l=>/^\s*\d+[.)]?\s+.*(?:USD|EUR|\$|€)/i.test(l)) &&
        !band.some(l=>/bank|swift|account|iban|@|telephone|address|beneficiary|\d{10}/i.test(l))) {
        try {
          const {createCanvas} = await import("@napi-rs/canvas");
          const scale = Math.min(3,1350/page.getViewport({scale:1}).width);
          const viewport = page.getViewport({scale});
          const top = start<0 ? 0 : viewport.convertToViewportPoint(0,rows[start].y)[1]+2;
          const bottom = end===rows.length ? viewport.height : viewport.convertToViewportPoint(0,rows[end].y)[1]-12*scale;
          if (bottom > top && bottom-top < 2800) {
            const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(bottom-top));
            await page.render({canvas,canvasContext:canvas.getContext("2d"),viewport,transform:[1,0,0,1,0,-top]}).promise;
            const jpeg = canvas.toBuffer("image/jpeg",80);
            if(jpeg.length<950000) tables.push(jpeg.toString("base64"));
          }
        } catch { /* Text extraction remains available when a photo cannot be rendered. */ }
      }
    }
    page.cleanup();
  }
  await doc.destroy();
  return lines;
}
try {
  if (process.argv[2] === "--batch") {
    const files = process.argv.slice(3);
    if (files.length > 40) throw new Error("Too many files");
    const result = [];
    for (const file of files) result.push(await readLines(file));
    process.stdout.write(JSON.stringify(result));
  } else if (process.argv[2] === "--goods") {
    const tables = [];
    const lines = await readLines(process.argv[3], tables);
    process.stdout.write(JSON.stringify({lines,tables}));
  } else process.stdout.write(JSON.stringify(await readLines(process.argv[2])));
} catch {
  process.stderr.write("PDF text could not be read.");
  process.exitCode = 1;
}
