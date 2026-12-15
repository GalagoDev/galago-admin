import * as XLSX from "xlsx";
import type { SheetOrderRow } from "./google-sheets.ts";
import { normalizeOrderPhone, isUsableOrderPhone } from "./order-phone.ts";
import { courierStreet, courierZip } from "./postal-validation.ts";

const EXPORT_HEADERS = [
  "Naziv primaoca",
  "Adresa",
  "Postanski broj",
  "Broj telefona",
  "Otkupnina",
  "Broj paketa",
  "Vrijednost posiljke",
  "Ref br. 1",
  "Dozvoljeno otvaranje",
  "zamjenaska posiljka",
  "Ref br. 2",
];

function toNumberOrOriginal(value: string) {
  const normalized = value.trim().replace(/,(?=\d{3}(?:,|\.|$))/g,"").replace(",", ".");
  if (!/^-?\d+(?:\.\d+)?$/.test(normalized)) return value;

  const number = Number(normalized);
  return Number.isFinite(number) ? number : value;
}

function toExportRow(order: SheetOrderRow, ref: string) {
  return [
    order.primalac,
    courierStreet(order),
    toNumberOrOriginal(courierZip(order)),
    isUsableOrderPhone(order.brojTelefona) ? normalizeOrderPhone(order.brojTelefona) : order.brojTelefona,
    toNumberOrOriginal(order.otkupnina),
    toNumberOrOriginal(order.brojPaketa),
    toNumberOrOriginal(order.vrijednostPosiljke),
    order.artikal,
    toNumberOrOriginal(order.dop),
    Number(order.zamjena.trim().replace(",", ".")) === 0 ? "" : toNumberOrOriginal(order.zamjena),
    ref,
  ];
}

export function createCourierWorkbook(orders: SheetOrderRow[], refs: string[]) {
  if (orders.length !== refs.length) throw new Error("Missing delivery reference");
  const worksheet = XLSX.utils.aoa_to_sheet([EXPORT_HEADERS, ...orders.map((row,i) => toExportRow(row, refs[i]))]);
  // Phone identifiers must survive Excel display, resaving and courier import as literal digits.
  for (let i = 0; i < orders.length; i++) {
    worksheet[`D${i + 2}`].z = "@";
    worksheet[`K${i + 2}`].z = "@";
  }
  worksheet["!cols"] = [
    { width: 21.85546875 },
    { width: 27.7109375 },
    { width: 17.85546875 },
    { width: 33.28515625 },
    { width: 12 },
    { width: 10.7109375 },
    { width: 17.42578125 },
    { width: 46.28515625 },
    { width: 22.140625 },
    { width: 27 },
    { width: 25 },
  ];
  worksheet["!rows"] = [{ hpt: 21 }, ...orders.map(() => ({ hpt: 15.75 }))];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Sheet1");

  const output = XLSX.write(workbook, {
    bookType: "xlsx",
    type: "buffer",
    compression: true,
  });
  // Check the actual file before the route records any orders as exported.
  const saved = XLSX.read(output, { type: "buffer" }).Sheets.Sheet1;
  const range = XLSX.utils.decode_range(saved?.["!ref"] || "A1");
  if (range.e.r !== orders.length || range.e.c !== EXPORT_HEADERS.length - 1 ||
      orders.some((order, i) => saved["A"+(i+2)]?.v !== order.primalac ||
        saved["K"+(i+2)]?.v !== refs[i] || saved["C"+(i+2)]?.v !== worksheet["C"+(i+2)]?.v)) {
    throw new Error("Workbook row mismatch");
  }
  return output;
}
