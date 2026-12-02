import { BIH_POSTAL_CODES, codesForDeliveryPlace, isDirectoryZip, lookupPlaceByPostalCode, normalizeBosnianText as norm } from "./bih-postal.ts";
import routing from "./bih-settlement-routing.json" with { type: "json" };
import { postalOwner, type PostalSource } from "./order-postal.ts";
import { postalStamp, sheetPostalReview } from "./sheet-postal-review.ts";
import type { SheetOrderRow } from "./google-sheets.ts";

export type PostalHint = { city: string; quote: string };
export type PostalUpdate = { before: string; previousReview: string; number: number; zip: string; evidence: string; review: string };
export const POSTAL_BATCH_SIZE = 24;
const settlements: Record<string,string[][]> = routing;
// Verified against the printed name in the BH Post handbook, p. 214: the PDF text layer reads VIKIDI.
const printedPlaceKeys: Record<string, string> = { vikici: "vikidi" };

// The historical handbook has a broken capital Ć glyph. Use it only with corroborating
// municipality and a ZIP that still exists in the current directory, never for a street name.
function settlementZip(address: string, municipality: string) {
  const codes = new Set<string>();
  const towns = [norm(municipality), norm(municipality.replace(/ć/ig,"d"))];
  for (const field of address.split(/[,;\n]/)) {
    const place = field.trim().replace(/\s+b\.?\s*b\.?$/iu,"").trim();
    if (!place || /\d|\b(?:ulica|ul|put|trg|avenija)\b/iu.test(place)) continue;
    const key = norm(place);
    const keys = new Set([key,norm(place.replace(/ć/ig,"d"))]);
    if (Object.hasOwn(printedPlaceKeys,key)) keys.add(printedPlaceKeys[key]);
    for (const k of keys) {
      const options = Object.hasOwn(settlements,k) ? settlements[k] : [];
      for (const [code,town] of options) if (towns.includes(town) && isDirectoryZip(code)) codes.add(code);
    }
  }
  return codes.size === 1 ? [...codes][0] : "";
}

export function pendingPostal(row: SheetOrderRow) {
  const c = sheetPostalReview(row);
  if (c.automated === "kept" && !row.postalEvidence) {
    const routed = settlementZip(row.adresa, lookupPlaceByPostalCode(row.grad) || "");
    if (routed && routed !== row.grad) return true;
  }
  return !!c.reason && c.automated !== "check";
}

// Accept a model's spelling repair only when one directory name is exactly one edit away.
function oneEdit(a: string, b: string) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) return oneEdit(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + Number(a.length === b.length)) === b.slice(i + 1);
}

function namedPlace(raw: string, hint?: PostalHint) {
  if (codesForDeliveryPlace(raw).length) return raw;
  const city = norm(raw);
  if (city.length < 5 || !hint || norm(hint.quote) !== city || !codesForDeliveryPlace(hint.city).length) return "";
  const matches = Object.keys(BIH_POSTAL_CODES).filter(k => oneEdit(k, city));
  return matches.length === 1 && matches[0] === norm(hint.city) ? hint.city : "";
}

function addressPlace(address: string, hint?: PostalHint) {
  const fields = address.split(/[,;\n]/).map(s => s.trim());
  const marked = fields.map(s => /^(?:grad|mjesto|op[cćš]t?ina)\s*:\s*(.+)$/iu.exec(s)?.[1] ||
    /^(?:\d{5}\s+)([^\d]+)$/u.exec(s)?.[1] || /^([^\d]+)\s+\d{5}$/u.exec(s)?.[1] || "").filter(Boolean);
  const places = new Set(marked.map(s => namedPlace(s, hint)));
  if (places.size || marked.length) return { city: places.size === 1 ? [...places][0] : "", conflict: places.size !== 1 || places.has("") };
  // In unlabelled free text a street may itself be named after a city. Do not rewrite its ZIP.
  const explicit = fields.filter(s => codesForDeliveryPlace(s).length || (hint?.quote && norm(s) === norm(hint.quote) && namedPlace(s, hint)));
  const cities = [...new Set(explicit.map(s => norm(namedPlace(s, hint))))];
  return { city: cities.length === 1 ? cities[0] : "", conflict: cities.length > 1 };
}

export function planPostal(row: SheetOrderRow, recovered: PostalSource | undefined, deliveredZips: Set<string>, hint?: PostalHint): PostalUpdate {
  const previous = sheetPostalReview(row);
  const source = previous.source || recovered;
  const evidence = !previous.source && recovered ? JSON.stringify({ ...recovered, owner: postalOwner(row.primalac,row.brojTelefona,row.adresa,row.sourceId) }) : row.postalEvidence || "";
  const street = addressPlace(row.adresa, hint);
  const written = source?.city || (!/^\d{5}$/.test(row.grad) ? row.grad : "");
  const city = written ? namedPlace(written, hint) : street.city;
  const candidates = codesForDeliveryPlace(city);
  const printed = source?.zip || "";
  const unique = candidates.length === 1 ? candidates[0] : "";
  const history = deliveredZips.size === 1 ? [...deliveredZips][0] : "";
  const legacy = !row.postalEvidence && !row.postalReview && !source &&
    (row.receivedAt ? Date.parse(row.receivedAt) < Date.UTC(2026,11,2,9,42) :
      /^(\d\d)\/(\d\d)\/(\d{4})$/.test(row.dateLabel) && row.dateLabel.split("/").reverse().join("-") <= "2026-12-02");
  let zip = row.grad;
  let status = "check";
  const finish = (choice: string) => { zip = choice; status = choice === row.grad ? "matched" : "fixed"; };
  const historyConflict = deliveredZips.size > 1 || (history && candidates.length && !candidates.includes(history));
  const addressConflict = written && street.city && candidates.length && !codesForDeliveryPlace(street.city).some(c => candidates.includes(c));
  const routed = !source && !written && !street.conflict && isDirectoryZip(row.grad) ? settlementZip(row.adresa,lookupPlaceByPostalCode(row.grad) || "") : "";
  if (!source?.uncertain && !street.conflict && !historyConflict && !addressConflict && (!row.postalEvidence || source)) {
    if (routed && (!history || history === routed) && (!candidates.length || candidates.includes(routed))) finish(routed);
    else if (candidates.length && !(printed && isDirectoryZip(printed) && !candidates.includes(printed))) {
      const choice = candidates.includes(printed) ? printed : history && candidates.includes(history) ? history :
        unique || (candidates.includes(row.grad) ? row.grad : "");
      if (choice && (!history || history === choice)) finish(choice);
    } else if (!written && !city && history && (!printed || printed === history)) finish(history);
    else if (!written && !city && printed && isDirectoryZip(printed) && printed === row.grad && !history) status = "kept";
    else if (!written && !city && !printed && !deliveredZips.size && legacy && isDirectoryZip(zip) && hint && !hint.city && !hint.quote) status = "kept";
  }
  const after = { ...row, grad: zip, postalEvidence: evidence };
  return { before: previous.stamp, previousReview: row.postalReview || "", number: row.sheetRowNumber, zip, evidence,
    review: "zip2:" + status + ":" + postalStamp(after) + (status === "fixed" ? ":" + row.grad.replace(/:/g," ").slice(0,80) : "") };
}

export function deliveredAddressIndex(rows: SheetOrderRow[]) {
  const index = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!(row.deliveredChecked || row.appStatus.startsWith("delivered:")) || !isDirectoryZip(row.grad)) continue;
    const key = addressKey(row);
    if (!key) continue;
    if (!index.has(key)) index.set(key, new Set());
    index.get(key)!.add(row.grad);
  }
  return index;
}
export function addressKey(row: SheetOrderRow) {
  const phone = row.brojTelefona.replace(/\D/g,"").replace(/^(?:00387|387|0)/,"");
  return /^\d{8,9}$/.test(phone) && norm(row.adresa).length >= 5 && norm(row.primalac) ?
    JSON.stringify([norm(row.primalac), phone, norm(row.adresa)]) : "";
}
