import { codesForDeliveryPlace, isDirectoryZip, normalizeBosnianText as norm, preferredDeliveryZip } from "./bih-postal.ts";
import routing from "./bih-settlement-routing.json" with { type: "json" };

const settlements: Record<string,string[][]> = routing;
// Verified against the printed name in the BH Post handbook, p. 214: the PDF text layer reads VIKIDI.
const printedPlaceKeys: Record<string, string> = { vikici: "vikidi" };

// The historical handbook has a broken capital Ć glyph. Use it only with corroborating
// municipality and a ZIP that still exists in the current directory, never for a street name.
export function settlementZip(address: string, municipality: string) {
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

export function defaultDeliveryZip(city: string) {
  const codes = codesForDeliveryPlace(city);
  return codes.length === 1 ? codes[0] : preferredDeliveryZip(city);
}
