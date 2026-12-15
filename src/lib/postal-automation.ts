import { BIH_POSTAL_CODES, codesForDeliveryPlace, isDirectoryZip, lookupPlaceByPostalCode, normalizeBosnianText as norm } from "./bih-postal.ts";
import { defaultDeliveryZip, printedSettlement, settlementZip, singleSettlementZip } from "./postal-routing.ts";
import { deliveryCode, intakeZip, postalOwner, type PostalSource } from "./order-postal.ts";
import { postalStamp, sheetPostalReview } from "./sheet-postal-review.ts";
import type { SheetOrderRow } from "./google-sheets.ts";
import type { Place } from "./expressone-pilot.ts";
import { confirmedOffice } from "./postal-validation.ts";

export type PostalHint = { city: string; quote: string };
export type PostalUpdate = { before: string; previousReview: string; number: number; zip: string; evidence: string; review: string };
export const POSTAL_BATCH_SIZE = 24;

export function pendingPostal(row: SheetOrderRow) {
  const c = sheetPostalReview(row);
  if (c.missingStreet) return false;
  if (c.automated === "kept" && !row.postalEvidence) {
    const routed = settlementZip(row.adresa, lookupPlaceByPostalCode(row.grad) || "");
    if (routed && routed !== row.grad) return true;
  }
  if (!c.reason) return false;
  if (c.automated !== "check" || c.assessedVersion !== "zip3") return true;
  // Revisit old holds once, including rows with no routing match under the previous rules.
  return !row.postalReview?.endsWith(":review6");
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

export function planPostal(row: SheetOrderRow, recovered: PostalSource | undefined, deliveredZips: Set<string>, hint?: PostalHint, places?: Place[]): PostalUpdate {
  const previous = sheetPostalReview(row);
  const source = previous.source || recovered;
  const evidence = !previous.source && recovered ? JSON.stringify({ ...recovered, owner: postalOwner(row.primalac,row.brojTelefona,row.adresa,row.sourceId) }) : row.postalEvidence || "";
  const street = addressPlace(row.adresa, hint);
  const written = source?.city || (!/^\d{5}$/.test(row.grad) ? row.grad : "");
  // Verified street/locality pair; don't guess a town from an arbitrary street suffix.
  const city = written ? namedPlace(written, hint) : street.city ||
    (!row.grad && /^brace zaimovic (?:\d+[a-z]? )?puracic$/.test(norm(row.adresa)) ? "Puračić" : "");
  const candidates = codesForDeliveryPlace(city);
  let printed = deliveryCode(city, source?.zip || "", row.adresa);
  const history = deliveredZips.size === 1 ? [...deliveredZips][0] : "";
  let zip = row.grad;
  let status = "check";
  const finish = (choice: string) => { zip = choice; status = choice === row.grad ? "matched" : "fixed"; };
  const municipality = city || written || (!source && isDirectoryZip(row.grad) ? lookupPlaceByPostalCode(row.grad) || "" : "");
  const village = printedSettlement(written,printed);
  const streetRoute = municipality ? settlementZip(row.adresa,municipality,printed) : "";
  const routed = streetRoute || village || singleSettlementZip(written);
  if (routed && !candidates.includes(routed)) candidates.push(routed);
  // Discard a mistyped source ZIP only if it isn't a competing office
  // and the named locality has one corroborated destination.
  if (places && printed && /^\d{4,6}$/.test(printed) && !candidates.includes(printed)
      && !isDirectoryZip(printed) && !places.some(p => p.zip === printed)
      && candidates.length === 1 && confirmedOffice(places, candidates[0], city)) printed = "";
  const historyConflict = deliveredZips.size > 1 || (history && candidates.length && !candidates.includes(history));
  const addressConflict = written && street.city && candidates.length && !codesForDeliveryPlace(street.city).some(c => candidates.includes(c));
  const confirmedPair = routed && !printed && !written.includes("/") && (!row.grad || row.grad === routed);
  const inlineZip = source?.uncertain && previous.source && row.sourceId.startsWith("telegram:") &&
    (city || village) && intakeZip({...source,inline:true},row.adresa);
  const inline = inlineZip && (!row.grad || row.grad === inlineZip);
  if (!source?.conflict && (!source?.uncertain || confirmedPair || inline) && !street.conflict && !historyConflict && !addressConflict && (!row.postalEvidence || source)) {
    if (routed) {
      const municipalDefault = village === routed || (printed === defaultDeliveryZip(city) && !codesForDeliveryPlace(city).includes(routed));
      // A precise locality + municipality can point to a different delivery
      // office from the sorting hub used at checkout (e.g. Komar, Donji Vakuf).
      const verifiedRoute = streetRoute && source?.city && !source.uncertain && places &&
        confirmedOffice(places, streetRoute) && !codesForDeliveryPlace(city).includes(printed);
      if ((!printed || printed === routed || municipalDefault || verifiedRoute) && (!history || history === routed)) finish(routed);
    }
    else if (candidates.length && (!printed || candidates.includes(printed))) {
      const fallback = candidates.length === 1 ? candidates[0] :
        (!written || norm(city) === norm(written)) ? defaultDeliveryZip(city) : "";
      const choice = candidates.includes(printed) ? printed : history && candidates.includes(history) ? history :
        (candidates.includes(row.grad) ? row.grad : "") || fallback;
      if (choice && (!history || history === choice)) finish(choice);
    } else if (!written && !city && history && (!printed || printed === history)) finish(history);
    else if (!written && !city && printed && isDirectoryZip(printed) && printed === row.grad && !history) status = "kept";
    else if (!written && !city && !printed && !deliveredZips.size && !row.postalEvidence && isDirectoryZip(zip) && hint &&
        !(hint.quote && hint.city && codesForDeliveryPlace(hint.city).length && !codesForDeliveryPlace(hint.city).includes(zip) &&
          (" " + norm(row.adresa) + " ").includes(" " + norm(hint.quote) + " "))) status = "kept";
  }
  if (places && !confirmedOffice(places, zip, city)) {
    status = "check";
    zip = row.grad;
  }
  const after = { ...row, grad: zip, postalEvidence: evidence };
  return { before: previous.stamp, previousReview: row.postalReview || "", number: row.sheetRowNumber, zip, evidence,
    review: "zip3:" + status + ":" + postalStamp(after) + (status === "fixed" ? ":" + row.grad.replace(/:/g," ").slice(0,80) :
      status === "check" ? ":review6" : "") };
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
