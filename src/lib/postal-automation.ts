import { BIH_POSTAL_CODES, codesForDeliveryPlace, isDirectoryZip, normalizeBosnianText as norm } from "./bih-postal.ts";
import { citySource, intakeZip, postalOwner, type PostalSource } from "./order-postal.ts";
import { postalStamp, sheetPostalReview } from "./sheet-postal-review.ts";
import type { SheetOrderRow } from "./google-sheets.ts";
import type { Place } from "./expressone-pilot.ts";

export type PostalHint = { city: string; quote: string };
export type PostalUpdate = { before: string; previousReview: string; number: number; zip: string; evidence: string; review: string };
export const POSTAL_BATCH_SIZE = 24;

export function pendingPostal(row: SheetOrderRow) {
  const c = sheetPostalReview(row);
  if (!c.reason) return false;
  if (c.automated !== "check" || c.assessedVersion !== "zip3") return true;
  // Revisit old holds once, including rows with no routing match under the previous rules.
  return !row.postalReview?.endsWith(":city1");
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

// Only the city and any explicitly supplied postal code participate in routing.
// The address remains part of the sheet write guard, not the delivery decision.
export function planPostal(row: SheetOrderRow, recovered?: PostalSource, hint?: PostalHint, places?: Place[]): PostalUpdate {
  const previous = sheetPostalReview(row);
  const typed = /\p{L}/u.test(row.grad) ? citySource(row.grad) : undefined;
  const source = previous.source?.city ? previous.source : recovered?.city ? recovered : typed || previous.source || recovered;
  const written = source?.city.trim() || "";
  const city = namedPlace(written, hint) || written;
  const input = source && { ...source, city };
  let choice = input ? intakeZip(input) : "";
  // The courier may list an office missing from the local directory. Never
  // choose between multiple towns of the same name without a supplied ZIP.
  if (places && city && !source?.conflict && !choice && !codesForDeliveryPlace(city).length) {
    const matches = new Set(places.filter(p => norm(p.name) === norm(city) && isDirectoryZip(p.zip)).map(p => p.zip));
    if (matches.size === 1) choice = [...matches][0];
  }
  const zip = choice || row.grad;
  const status = choice ? (choice === row.grad ? "matched" : "fixed")
    : !written && !source?.conflict && !row.postalEvidence && isDirectoryZip(zip) ? "kept" : "check";
  const evidence = !previous.source && source && !row.postalEvidence
    ? JSON.stringify({ ...source, owner: postalOwner(row.primalac,row.brojTelefona,row.adresa,row.sourceId) })
    : row.postalEvidence || "";
  const after = { ...row, grad: zip, postalEvidence: evidence };
  return { before: previous.stamp, previousReview: row.postalReview || "", number: row.sheetRowNumber, zip, evidence,
    review: "zip3:" + status + ":" + postalStamp(after) + (status === "fixed" ? ":" + row.grad.replace(/:/g," ").slice(0,80) :
      status === "check" ? ":city1" : "") };
}
