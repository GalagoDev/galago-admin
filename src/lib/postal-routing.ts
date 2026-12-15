import { codesForDeliveryPlace, isDirectoryZip, lookupPlaceByPostalCode, normalizeBosnianText as norm, preferredDeliveryZip } from "./bih-postal.ts";
import routing from "./bih-settlement-routing.json" with { type: "json" };

const settlements: Record<string,string[][]> = routing;

// A settlement can be the only locality the customer supplies. Never pick
// one of several offices, or treat a street fragment as the locality.
export function singleSettlementZip(city: string) {
  const key = norm(city);
  if (!key || /[\d/]/.test(city) || codesForDeliveryPlace(city).length || !Object.hasOwn(settlements, key)) return "";
  const offices = new Set(settlements[key].map(([zip]) => zip));
  const [zip] = offices;
  return offices.size === 1 && isDirectoryZip(zip) ? zip : "";
}

// Both a village and its municipality are often transcribed on separate
// lines. Only collapse that pair if the printed ZIP agrees independently.
export function pairedSettlement(city: string, zip: string) {
  const parts = city.split("/").map(norm);
  if (parts.length !== 2 || !/^\d{5}$/.test(zip) || !isDirectoryZip(zip)) return "";
  const matches = parts.filter((village, i) => village && village !== parts[1-i] &&
    Object.hasOwn(settlements, village) && settlements[village].some(([z, town]) => z === zip && town === parts[1-i]));
  return matches.length === 1 ? matches[0] : "";
}
// Verified against the printed name in the BH Post handbook, p. 214: the PDF text layer reads VIKIDI.
const printedPlaceKeys: Record<string, string> = { vikici: "vikidi", kosjerovo: "kosijerovo" };

// The historical handbook has a broken capital Ć glyph. Use it only with corroborating
// municipality and a ZIP that still exists in the current directory, never for a street name.
export function settlementZip(address: string, municipality: string, printed = "") {
  // Ilidža municipal street list and KS Official Gazette 9/2015. A street
  // alone is never enough to infer a suburb from a Sarajevo checkout.
  const street = norm(address).replace(/^(?:ul|ulica) /, "").replace(/ (?:br )?\d+[a-z]?$/, "");
  if (["sarajevo", "ilidza"].includes(norm(municipality))) {
    if (street === "mlinska" && printed === "71210") return printed;
    if (street === "stari kovaci" && printed === "71212") return printed;
  }
  const codes = new Set<string>();
  function addPlace(place: string, town: string) {
    const towns = [norm(town), norm(town.replace(/ć/ig,"d"))];
    const key = norm(place);
    if (key === "brezik laminci" && towns.includes("gradiska")) codes.add("78407");
    // HP Mostar's current express directory lists Kostrč separately from Tolisa.
    if (key === "kostrc" && towns.includes("orasje")) codes.add("76276");
    const keys = new Set([key,norm(place.replace(/ć/ig,"d"))]);
    // The settlement registry uses both "Bukovica Velika" and "Velika Bukovica".
    // Only the entries belonging to the supplied municipality count.
    const reversed = key.replace(/^(velika|mala|veliki|mali|gornja|donja|gornji|donji) (.+)$/, "$2 $1");
    if (reversed !== key && codesForDeliveryPlace(key).length) keys.add(reversed);
    if (Object.hasOwn(printedPlaceKeys,key)) keys.add(printedPlaceKeys[key]);
    for (const k of keys) {
      const options = Object.hasOwn(settlements,k) ? settlements[k] : [];
      for (const [code,townKey] of options) if (towns.includes(townKey) && isDirectoryZip(code)) codes.add(code);
    }
  }
  // Some order sources put both the municipality and settlement in the city field.
  if (!codesForDeliveryPlace(municipality).length && !/[\d/]/.test(municipality)) {
    const words = municipality.trim().split(/[\s,–-]+/);
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0,i).join(" "), b = words.slice(i).join(" ");
      if (codesForDeliveryPlace(a).length) addPlace(b,a);
      if (codesForDeliveryPlace(b).length) addPlace(a,b);
    }
  }
  for (const field of address.split(/[,;\n]/)) {
    const place = field.trim().replace(/^novo naselje\s+/iu, "").replace(/\s+naselje\s+.+$/iu,"").replace(/\s+b\.?\s*b\.?(?:\s+.*)?$/iu,"")
      .replace(/\s+(?:br\.?\s*)?\d+[a-z]?(?:\/\d+)?$/iu, "").trim();
    if (!place || /\d|\b(?:ulica|ul|put|trg|avenija)\b/iu.test(place)) continue;
    addPlace(place,municipality);
  }
  return codes.size === 1 ? [...codes][0] : "";
}

// A municipal ZIP can disambiguate same-named villages in different municipalities.
export function printedSettlement(city: string, printed: string) {
  const town = lookupPlaceByPostalCode(printed);
  if (!town || defaultDeliveryZip(town) !== printed || /[\/\d]/.test(city) || codesForDeliveryPlace(city).length) return "";
  const place = norm(city).replace(/^tomislavgad /, "tomislavgrad ");
  const reversed = place.replace(/^(donja|gornja|donji|gornji) (.+)$/, "$2 $1");
  const prefix = norm(town) + " ";
  const village = place.startsWith(prefix) ? place.slice(prefix.length) : place;
  return settlementZip(village,town) || (reversed !== place ? settlementZip(reversed,town) : "");
}

export function defaultDeliveryZip(city: string) {
  const codes = codesForDeliveryPlace(city);
  return codes.length === 1 ? codes[0] : preferredDeliveryZip(city);
}
