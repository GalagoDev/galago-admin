import { codesForDeliveryPlace, isDirectoryZip, normalizeBosnianText } from "./bih-postal.ts";
import { citySettlementZip, defaultDeliveryZip, pairedSettlement, singleSettlementZip } from "./postal-routing.ts";

export type PostalSource = { city: string; zip: string; uncertain?: boolean; conflict?: boolean; inline?: boolean };
export type SavedPostalSource = PostalSource & { owner: string };
export const postalOwner = (name: string, phone: string, address: string, sourceId: string) =>
  JSON.stringify([normalizeBosnianText(name), phone.replace(/\D/g, ""), normalizeBosnianText(address), sourceId]);

export function readPostalSource(value: string, name: string, phone: string, sourceId: string): PostalSource | null {
  try {
    const src: SavedPostalSource = JSON.parse(value);
    if (typeof src?.city !== "string" || typeof src?.zip !== "string") return null;
    const owner = JSON.parse(src.owner);
    // Existing Sheets store [name, phone, street, sourceId]. An edit to
    // the street does not change the city supplied by this same buyer.
    if (!Array.isArray(owner) || owner[0] !== normalizeBosnianText(name) ||
        owner[1] !== phone.replace(/\D/g, "") || owner[3] !== sourceId) return null;
    return resolvePair(src);
  } catch { return null; }
}

function resolvePair(source: PostalSource): PostalSource {
  const village = pairedSettlement(source.city, source.zip);
  if (!village || !codesForDeliveryPlace(village).includes(source.zip)) return source;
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

// A labelled city wins over place names elsewhere in a Telegram message.
export function textPostalSource(text: string, transcribedCity: string, transcribedZip: string): PostalSource {
  const cities = new Map<string, string>();
  const zips = new Set<string>();
  const parts: string[] = [];
  const segments = text.split(/[\n,;]/u).map(s=>s.trim());
  const label = /^(?:grad(?: i po[šs]tanski broj)?|mjesto)\s*:\s*/iu;
  const labelled = segments.filter(s=>label.test(s));
  for (const segment of labelled.length ? labelled : segments) {
    const part = segment.replace(label, "");
    if (!part || /^(?:adresa(?: dostave)?|ulica)\s*:/iu.test(part) ||
      /^(?:sds|tel(?:efon)?|artikal|paketa|cijena)\b/iu.test(part)) continue;
    parts.push(part);
    const codes = part.match(/\b\d{5}\b/g) || [];
    const numbered = transcribedCity && numberedLocality(part,transcribedCity);
    const place = numbered ? transcribedCity : part.replace(/\b\d{5}\b/g, "").replace(/[()]/g, " ").trim();
    const key = normalizeBosnianText(place);
    if (key && (labelled.length || codesForDeliveryPlace(place).length || key === normalizeBosnianText(transcribedCity))) {
      cities.set(key, place);
      for (const zip of codes) zips.add(zip);
    } else if (/^(?:(?:ZIP|po[šs]tanski broj)\s*:?\s*)?\d{5}$/iu.test(part)) {
      zips.add(part.slice(-5));
    }
  }
  // In free-form prose a locality may be part of a street name. Surface it for review only.
  const modelCity = normalizeBosnianText(transcribedCity);
  const inline = !labelled.length && modelCity && parts.find(s => (" " + normalizeBosnianText(s) + " ").includes(" " + modelCity + " "));
  const needsContext = Boolean(inline && !cities.has(modelCity));
  if (needsContext) cities.set(modelCity, transcribedCity);
  if (inline && /^\d{5}$/.test(transcribedZip) && inline.match(/\b\d{5}\b/g)?.includes(transcribedZip)) zips.add(transcribedZip);
  const conflict = cities.size > 1;
  return { city: [...cities.values()].join(" / "), zip: zips.size === 1 ? [...zips][0] : "", uncertain: needsContext || conflict || zips.size > 1,
    inline: needsContext, conflict: conflict || !!(needsContext && /\b(?:ulica|ul|put|trg|avenija)\.?\s*$/i.test(
      normalizeBosnianText(inline || "").split(modelCity)[0])) };
}

// City labels in Sheets/Shopify sometimes already include the office ZIP.
export function citySource(city: string, zip = ""): PostalSource {
  const embedded = city.match(/\b\d{5}\b/)?.[0];
  if (!embedded) return {city:city.trim(), zip};
  const name = city.replace(embedded, " ").replace(/[()]/g," ").trim();
  const plain = name.replace(/\s+\d{1,2}$/, "");
  return {city:codesForDeliveryPlace(plain).length ? plain : name, zip:embedded};
}

function cityRoute(raw: PostalSource) {
  const source = resolvePair(raw);
  const {city, zip} = citySource(source.city, source.zip);
  const candidates = codesForDeliveryPlace(city);
  if (source.conflict || city.includes("/")) return {candidates, routed:""};
  const local = candidates.length ? "" : citySettlementZip(city,zip);
  if (local) candidates.push(local);
  // A supplied code may disambiguate two offices, but cannot override
  // the directory with a code for a different city.
  const routed = candidates.includes(zip) ? zip : local || defaultDeliveryZip(city);
  return { candidates, routed };
}

export function intakeZip(source: PostalSource) {
  const { routed, candidates } = cityRoute(source);
  if (routed) return routed;
  if (source.conflict || source.city.trim() || candidates.length) return "";
  return isDirectoryZip(source.zip) ? source.zip : "";
}

export function inspectPostal(zip: string, source: PostalSource | null) {
  const { candidates, routed } = source ? cityRoute(source) : {candidates:[],routed:""};
  let reason = "";
  if (source?.conflict) reason = "Izvorno mjesto nije jednoznačno.";
  else if (!isDirectoryZip(zip)) reason = "ZIP nedostaje ili nije u imeniku.";
  else if (!source?.city) reason = "Nema izvornog mjesta za poređenje.";
  else if (!candidates.length) reason = "Izvorno mjesto nije prepoznato u imeniku.";
  else if (!candidates.includes(zip)) reason = "Upisani ZIP ne pripada izvornom mjestu.";
  else if (routed && zip !== routed) reason = "ZIP se razlikuje od dostavnog broja za grad.";
  return { reason, candidates, suggested: routed, routed };
}
