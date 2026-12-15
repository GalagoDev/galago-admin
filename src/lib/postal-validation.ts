import { lookupPlaceByPostalCode, normalizeBosnianText as norm } from "./bih-postal.ts";
import type { Place } from "./expressone-pilot.ts";
import type { SheetOrderRow } from "./google-sheets.ts";
import { sheetPostalReview } from "./sheet-postal-review.ts";
import { singleSettlementZip } from "./postal-routing.ts";
import { intakeZip } from "./order-postal.ts";

// Formatting a workbook must never remove a buyer. Prefer a corroborated
// route, then preserve the supplied digits. Never invent a missing ZIP.
export function courierZip(row: SheetOrderRow) {
  const check = sheetPostalReview(row);
  const source = check.source;
  if (!check.reason) return row.grad;
  const zip = source && intakeZip(source);
  if (zip) return zip;
  const fromCity = intakeZip({city:row.grad,zip:""});
  if (fromCity) return fromCity;
  const explicit = row.grad.match(/\b\d{5}\b/)?.[0];
  if (explicit) return explicit;
  if (source && /^\d{5}$/.test(source.zip)) return source.zip;
  return "";
}

function canonical(value: string) {
  return norm(value).replace(/^i sarajevo$/, "istocno sarajevo")
    .replace(/^v bukovica$/, "velika bukovica").replace(/^g lamovita$/, "gornja lamovita")
    .replace(/dj/g,"d").replace(/ (?:kod )?(?:doboja|tuzle|tuzla|banja luka|doboj|kod prozora)$/, "");
}

// A valid five-digit number by itself is not a match. The office or the
// specific routed locality must correspond to this code at the carrier.
export function confirmedOffice(places: Place[], zip: string, city = "") {
  const names = [lookupPlaceByPostalCode(zip), city].filter(Boolean).map(v => canonical(v!));
  return places.find(p => p.zip === zip && names.includes(canonical(p.name)));
}

export function deliveryProblem(row: SheetOrderRow, places: Place[]) {
  const check = sheetPostalReview(row);
  if (!row.adresa.trim() || check.missingStreet) return "Nedostaje adresa dostave.";
  if (check.reason) return check.reason;
  if (!confirmedOffice(places, row.grad, check.source?.city)) return "ZIP i mjesto se ne slažu s imenikom Express One.";
  return "";
}

export function courierStreet(row: SheetOrderRow) {
  const city = sheetPostalReview(row).source?.city;
  if (city && singleSettlementZip(city) === row.grad && !(" " + norm(row.adresa) + " ").includes(" " + norm(city) + " ")) {
    return city + " " + row.adresa;
  }
  return row.adresa;
}
