import { codesForDeliveryPlace, isDirectoryZip, normalizeBosnianText } from "./bih-postal.ts";
import { defaultDeliveryZip, pairedSettlement, printedSettlement, settlementZip, singleSettlementZip } from "./postal-routing.ts";

export type PostalSource = { city: string; zip: string; uncertain?: boolean; conflict?: boolean; inline?: boolean };
export type SavedPostalSource = PostalSource & { owner: string };
export const postalOwner = (name: string, phone: string, address: string, sourceId: string) =>
  JSON.stringify([normalizeBosnianText(name), phone.replace(/\D/g, ""), normalizeBosnianText(address), sourceId]);

export function readPostalSource(value: string, name: string, phone: string, address: string, sourceId: string): PostalSource | null {
  try {
    const src: SavedPostalSource = JSON.parse(value);
    if (typeof src?.city !== "string" || typeof src?.zip !== "string") return null;
    if (src.owner === postalOwner(name, phone, address, sourceId)) return resolvePair(src, address);
    // The only supported address edit without a new source is filling an
    // originally blank Telegram street for the exact same recipient and ID.
    if (sourceId.startsWith("telegram:") && src.owner === postalOwner(name, phone, "", sourceId)
        && normalizeBosnianText(address) && normalizeBosnianText(address) !== normalizeBosnianText(src.city)
        && codesForDeliveryPlace(src.city).includes(src.zip)) return src;
    return null;
  } catch { return null; }
}

function resolvePair(source: PostalSource, address: string): PostalSource {
  const village = pairedSettlement(source.city, source.zip);
  if (!village || !codesForDeliveryPlace(village).includes(source.zip) ||
      !(" " + normalizeBosnianText(address) + " ").includes(" " + village + " ")) return source;
  return { ...source, city: village, conflict: false, uncertain: false };
}

// Preserve a complete village + house-number line even if the model
// transcribed the place but discarded the only address.
export function numberedLocality(text: string, city: string) {
  const lines = text.split(/[\n,;]/u).map(s=>s.trim()).filter(line=>{
    const place = /^(.+?)\s+(?:(?:br\.?|broj)\s*)?(?:\d{1,4}[a-z]?(?:\/\d{1,3})?|b\.?\s*b\.?)$/iu.exec(line)?.[1];
    return place && (!city || normalizeBosnianText(city) === normalizeBosnianText(place)) &&
      (codesForDeliveryPlace(place).length || singleSettlementZip(place));
  });
  return lines.length === 1 ? lines[0] : "";
}

// Only accept a place written in an address field/segment, not a word inside a street or article.
export function textPostalSource(text: string, transcribedCity: string, transcribedZip: string): PostalSource {
  const cities = new Map<string, string>();
  const zips = new Set<string>();
  const addressParts: string[] = [];
  for (const segment of text.split(/[\n,;]/u)) {
    const part = segment.trim().replace(/^(?:grad(?: i po[šs]tanski broj)?|mjesto|adresa dostave)\s*:\s*/iu, "");
    if (!part || /^(?:sds|tel(?:efon)?|artikal|paketa|cijena)\b/iu.test(part)) continue;
    addressParts.push(part);
    const codes = part.match(/\b\d{5}\b/g) || [];
    const numbered = transcribedCity && numberedLocality(part,transcribedCity);
    const place = numbered ? transcribedCity : part.replace(/\b\d{5}\b/g, "").replace(/[()]/g, " ").trim();
    const key = normalizeBosnianText(place);
    if ((key && (codesForDeliveryPlace(place).length || key === normalizeBosnianText(transcribedCity)))) {
      cities.set(key, place);
      for (const zip of codes) zips.add(zip);
    } else if (/^(?:(?:ZIP|po[šs]tanski broj)\s*:?\s*)?\d{5}$/iu.test(part)) {
      zips.add(part.slice(-5));
    }
  }
  // In free-form prose a locality may be part of a street name. Surface it for review only.
  const modelCity = normalizeBosnianText(transcribedCity);
  const inline = modelCity && addressParts.find(s => (" " + normalizeBosnianText(s) + " ").includes(" " + modelCity + " "));
  const needsContext = Boolean(inline && !cities.has(modelCity));
  if (needsContext) cities.set(modelCity, transcribedCity);
  if (inline && /^\d{5}$/.test(transcribedZip) && inline.match(/\b\d{5}\b/g)?.includes(transcribedZip)) zips.add(transcribedZip);
  const conflict = cities.size > 1 || zips.size > 1;
  return { city: [...cities.values()].join(" / "), zip: [...zips].join(" / "), uncertain: needsContext || conflict,
    inline: needsContext, conflict: conflict || !!(needsContext && /\b(?:ulica|ul|put|trg|avenija)\.?\s*$/i.test(
      normalizeBosnianText(inline || "").split(modelCity)[0])) };
}

// 79101 is a counter office, not the delivery office (BH Post handbook, p. 27).
export function deliveryCode(city: string, zip: string, address = "") {
  // BiH registry of destination post offices, p. 67: Brezik Laminci is
  // served by Laminci, not the adjacent Dubrave office.
  if (zip === "78411" && normalizeBosnianText(city) === "gradiska"
    && /^brezik laminci (?:br )?\d+[a-z]?$/.test(normalizeBosnianText(address))) return "78407";
  return normalizeBosnianText(city) === "prijedor" && zip === "79101" ? "79102" : zip;
}

export function intakeZip(source: PostalSource, address = "") {
  source = resolvePair(source, address);
  if (source.conflict || source.city.includes("/") || source.zip.includes("/")) return "";
  const printed = deliveryCode(source.city, source.zip, address);
  const village = printedSettlement(source.city, printed);
  const routed = settlementZip(address, source.city, printed) || village || singleSettlementZip(source.city);
  const city = normalizeBosnianText(source.city);
  if (source.uncertain && !routed && (!source.inline || !address.trim() || !city ||
      (" " + normalizeBosnianText(address) + " ").includes(" " + city + " "))) return "";
  if (printed) {
    if (village && routed === village) return village;
    if (!isDirectoryZip(printed) || (routed && routed !== printed)) return "";
    const codes = codesForDeliveryPlace(source.city);
    return !codes.length || routed === printed || codes.includes(printed) ? printed : "";
  }
  return routed || defaultDeliveryZip(source.city);
}

export function inspectPostal(zip: string, source: PostalSource | null, address = "") {
  const candidates = source ? codesForDeliveryPlace(source.city) : [];
  const routed = source?.city ? settlementZip(address, source.city, source.zip) || printedSettlement(source.city,source.zip)
    || singleSettlementZip(source.city) : "";
  if (routed && !candidates.includes(routed)) candidates.push(routed);
  let reason = "";
  if (source?.uncertain || source?.conflict) reason = "Izvorni podaci o mjestu ili ZIP-u nisu jednoznačni.";
  else if (!isDirectoryZip(zip)) reason = "ZIP nedostaje ili nije u imeniku.";
  else if (!source?.city) reason = "Nema izvornog mjesta za poređenje.";
  else if (!candidates.length) reason = "Izvorno mjesto nije prepoznato u imeniku.";
  else if (!candidates.includes(zip)) reason = "Upisani ZIP ne pripada izvornom mjestu.";
  else if (routed && routed !== zip) reason = "ZIP se razlikuje od dostavnog broja za naselje.";
  else if (source.zip && source.zip !== zip) reason = "Upisani ZIP se razlikuje od izvornog.";
  else if (!source.zip && !routed && candidates.length > 1 && zip !== defaultDeliveryZip(source.city)) reason = "Mjesto ima više poštanskih brojeva.";
  const suggested = source?.uncertain ? "" : source?.zip && candidates.includes(source.zip) ? source.zip : candidates.length === 1 ? candidates[0] : "";
  return { reason, candidates, suggested, routed };
}
