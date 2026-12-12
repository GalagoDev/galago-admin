import { OFFICIAL_BIH_POSTAL_DIRECTORY } from "./bih-postal-directory.ts";

const PREFERRED_POSTAL_CODES: Record<string, string> = {
  sarajevo: "71000",
  "banja luka": "78000",
  tuzla: "75000",
  zenica: "72000",
  mostar: "88000",
  bijeljina: "76300",
  brcko: "76000",
  bihac: "77000",
  cazin: "77220",
  travnik: "72270",
  visoko: "71300",
  gradacac: "76250",
  gracanica: "75320",
  konjic: "88400",
  bugojno: "70230",
  trebinje: "89101",
  doboj: "74000",
  prijedor: "79102",
  zivinice: "75270",
  podgajevi: "75272",
  "Đurđevik": "75272",
  kalesija: "75260",
  lukavac: "75300",
  kakanj: "72240",
  maglaj: "74250",
  rogatica: "73220",
  grude: "88340",
  vitez: "72250",
  jablanica: "88420",
  banovici: "75290",
  kozarac: "79202",
  "han bila": "72245",
  cajnice: "73280",
  "han pijesak": "71360",
  "bosanska krupa": "77240",
  "donji vakuf": "70220",
  foca: "73300",
  gorazde: "73000",
  "sanski most": "79260",
  turbe: "72283",
  laktasi: "78250",
  kljuc: "79280",
  "kozarska dubica": "79240",
  "koprivna donja": "74489",
  koprivnadonja: "74489",
  "donja koprivna": "77222",
};

export function normalizeBosnianText(value: string) {
  return String(value || "")
    .toLocaleLowerCase("bs-BA")
    .replace(/đ/g, "dj")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const officialEntries: { place: string; normalized: string; postalCode: string }[] = OFFICIAL_BIH_POSTAL_DIRECTORY.map(([place, postalCode]) => ({
  place,
  normalized: normalizeBosnianText(place),
  postalCode,
}));
// HP Mostar lists this delivery office separately: https://www.post.ba/o-nama/popis-postanskih-ureda
officialEntries.push({ place: "Livno", normalized: "livno", postalCode: "80101" });
// BH Post lists this delivery office separately: https://www.posta.ba/postanska-mreza/
officialEntries.push({ place: "Sapna", normalized: "sapna", postalCode: "75411" });
officialEntries.push({ place: "Begov Han", normalized: "begov han", postalCode: "72233" });
officialEntries.push({ place: "Prozor-Rama", normalized: "prozor rama", postalCode: "88440" });
// Standard delivery offices in Express One BA's /places directory.
officialEntries.push({ place: "Hrasnica", normalized: "hrasnica", postalCode: "71212" });
officialEntries.push({ place: "Laminci", normalized: "laminci", postalCode: "78407" });
officialEntries.push({ place: "Orahova", normalized: "orahova", postalCode: "78406" });
// Express One BA standard offices (2026-12-12) also confirmed by all
// matching listings in the BH Post settlement routing table.
const confirmedOffices = [
  ["Donje Mostre", "71305"],
  ["Vareš Majdan", "71333"],
  ["Kaljina", "71355"],
  ["Zupča", "71373"],
  ["Mravinjac", "73206"],
  ["Stjenice", "73223"],
  ["Prelovo", "73245"],
  ["Ustikolina", "73250"],
  ["Zaborak", "73287"],
  ["Glavatičevo", "88406"],
  ["Brestovo", "74210"],
  ["Goleši", "78203"],
  ["Imljani", "78234"],
  ["Vrbaska", "78408"],
  ["Gornji Strpci", "78439"],
  ["Kulaši", "78443"],
  ["Kifino Selo", "88283"],
  ["Gabela", "88306"],
  ["Uzdol", "88444"],
  ["Divin", "89233"],
  ["Zeljezno Polje", "72236"],
  ["Prnjavor Mali", "74214"],
  ["Globarica", "74258"],
  ["Tešanjka", "74266"],
  ["Mala Sočanica", "74418"],
  ["Vinska", "74455"],
  ["Garevac", "74484"],
  ["Kornica", "76236"],
  ["Prud", "76292"],
  ["Puhovac", "72207"],
  ["Stranjani", "72209"],
  ["Nemila", "72212"],
  ["Brnjić", "72243"],
  ["Kraljeva Sutjeska", "72244"],
  ["Bilješevo", "72248"],
  ["Lopare", "75240"],
  ["Brka", "76206"],
  ["Vinac", "70202"],
  ["Torlakovac", "70224"],
  ["Oborci", "70225"],
  ["Vesela", "70234"],
  ["Drvetine", "70237"],
  ["Listani", "80204"],
  ["Kongora", "80244"],
];
for (const [place, postalCode] of confirmedOffices) {
  officialEntries.push({ place, normalized: normalizeBosnianText(place), postalCode });
}

const primaryPlaceLabels = new Map<string, string>();
const postalCodes: Record<string, string> = {};

for (const entry of officialEntries) {
  if (!entry.normalized || postalCodes[entry.normalized]) continue;
  postalCodes[entry.normalized] = entry.postalCode;
  primaryPlaceLabels.set(entry.normalized, entry.place);
}

for (const [place, postalCode] of Object.entries(PREFERRED_POSTAL_CODES)) {
  const normalized = normalizeBosnianText(place);
  postalCodes[normalized] = postalCode;
  if (!primaryPlaceLabels.has(normalized)) primaryPlaceLabels.set(normalized, place);
}

export const BIH_POSTAL_CODES: Record<string, string> = Object.freeze(postalCodes);

const placeByPostalCode = new Map<string, string>();
// BH Pošta, Lukavica (Gračanica). Do not map an unqualified Lukavica to this office.
placeByPostalCode.set("75327", "Lukavica");
for (const entry of officialEntries) {
  if (!placeByPostalCode.has(entry.postalCode)) placeByPostalCode.set(entry.postalCode, entry.place);
}
for (const [place, postalCode] of Object.entries(PREFERRED_POSTAL_CODES)) {
  const normalized = normalizeBosnianText(place);
  placeByPostalCode.set(postalCode, primaryPlaceLabels.get(normalized) || place);
}

const searchablePlaces = Object.keys(BIH_POSTAL_CODES).sort((left, right) => right.length - left.length);

const deliveryCodes = new Map<string, Set<string>>();
for (const { normalized, postalCode } of officialEntries) {
  if (!deliveryCodes.has(normalized)) deliveryCodes.set(normalized, new Set());
  deliveryCodes.get(normalized)!.add(postalCode);
}
for (const [place, code] of Object.entries(PREFERRED_POSTAL_CODES)) {
  const key = normalizeBosnianText(place);
  if (!deliveryCodes.has(key)) deliveryCodes.set(key, new Set());
  deliveryCodes.get(key)!.add(code);
}

export function codesForDeliveryPlace(place: string) {
  const key = normalizeBosnianText(place);
  const exact = deliveryCodes.get(key);
  if (exact) return [...exact];
  // Some checkout labels include the office number and ZIP, e.g. "Istočno Sarajevo 1 71123".
  // Only accept the embedded ZIP if the directory independently confirms it for this city.
  const label = /^(.+?) (\d{5})$/.exec(key);
  if (!label) return [];
  const town = label[1];
  const codes = deliveryCodes.get(town) ?? deliveryCodes.get(town.replace(/ \d{1,2}$/, ""));
  return codes?.has(label[2]) ? [label[2]] : [];
}

const preferredDeliveryCodes = new Map(Object.entries(PREFERRED_POSTAL_CODES).map(([name, zip]) => [normalizeBosnianText(name), zip]));
export function preferredDeliveryZip(city: string) {
  return preferredDeliveryCodes.get(normalizeBosnianText(city)) || "";
}

export function isDirectoryZip(zip: string) {
  return /^\d{5}$/.test(zip) && placeByPostalCode.has(zip);
}

export function lookupPostalCode(value: string) {
  return BIH_POSTAL_CODES[normalizeBosnianText(value)] || null;
}

export function lookupPlaceByPostalCode(value: string) {
  const postalCode = String(value || "").match(/\b\d{5}\b/)?.[0];
  return postalCode ? placeByPostalCode.get(postalCode) || null : null;
}

export function formatPostalLocation(value: string) {
  const raw = String(value || "").trim();
  if (!raw) return "-";
  const postalCode = raw.match(/\b\d{5}\b/)?.[0];
  if (!postalCode) return raw;
  const place = lookupPlaceByPostalCode(postalCode);
  return place ? `${postalCode} - ${place}` : postalCode;
}

export function detectPostalFromText(text: string) {
  const normalizedText = normalizeBosnianText(text);
  if (!normalizedText) return null;

  const exactPostalCode = BIH_POSTAL_CODES[normalizedText];
  if (exactPostalCode) {
    return {
      city: primaryPlaceLabels.get(normalizedText) || normalizedText,
      postalCode: exactPostalCode,
    };
  }

  const paddedText = ` ${normalizedText} `;
  for (const place of searchablePlaces) {
    if (paddedText.includes(` ${place} `)) {
      return {
        city: primaryPlaceLabels.get(place) || place,
        postalCode: BIH_POSTAL_CODES[place],
      };
    }
  }

  const textParts = normalizedText.split(" ");
  for (const place of searchablePlaces) {
    const compactPlace = place.replace(/ /g, "");
    if (compactPlace.length < 8) continue;
    if (textParts.some((part) => part.includes(compactPlace))) {
      return {
        city: primaryPlaceLabels.get(place) || place,
        postalCode: BIH_POSTAL_CODES[place],
      };
    }
  }

  return null;
}
