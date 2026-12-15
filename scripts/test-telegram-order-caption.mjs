import assert from "node:assert/strict";

import {
  bosniaPostalCodes,
  getTelegramArticleOverrideText,
  normalizeTelegramPostalCode,
  parseTelegramArticleAndAmount,
  parseTelegramPackageCount,
} from "../src/lib/telegram-orders.ts";
import { inspectPostal, intakeZip, textPostalSource } from "../src/lib/order-postal.ts";
import { formatPostalLocation, lookupPlaceByPostalCode } from "../src/lib/bih-postal.ts";
import { parseOrderAmount } from "../src/lib/order-amount.ts";

const cases = [
  ["Komoda serena\nSds 139", { artikal: "Komoda serena", amount: "139" }],
  ["Komoda serena SDS: 139 KM", { artikal: "Komoda serena", amount: "139" }],
  ["Komoda Kibo 129 sds", { artikal: "Komoda Kibo", amount: "129" }],
  ["SDS 89", { artikal: "", amount: "89" }],
  ["Komoda serena - 139", { artikal: "Komoda serena", amount: "139" }],
  ["Komoda serena cijena: 89,90 KM", { artikal: "Komoda serena", amount: "89.9" }],
  ["Nexo sto 120x60", { artikal: "Nexo sto 120x60", amount: "" }],
];

for (const [input, expected] of cases) {
  assert.deepEqual(parseTelegramArticleAndAmount(input), expected, input);
}

assert.equal(
  getTelegramArticleOverrideText("ZINETA ZVIRAC\nSAFETA ZAJKE 226 71000 SARAJEVO\nBR.TFN. 062 541 141\nLewa gold\nSds 95"),
  "Lewa gold\nSds 95",
);
assert.deepEqual(
  parseTelegramArticleAndAmount(getTelegramArticleOverrideText("Kozarska Dubica, Studenička ulica 066 998 073\n\nMara white\nSds 119")),
  { artikal: "Mara white", amount: "119" },
);
assert.equal(
  getTelegramArticleOverrideText("Mihajlovic Sanja\n066-097-765\nUlice 7/12 Zvornik\nZola set\nSDS 209\nPaketa 2"),
  "Zola set\nSDS 209",
);
assert.deepEqual(
  parseTelegramArticleAndAmount(getTelegramArticleOverrideText("Zola set\nSDS 209\nPaketa 2")),
  { artikal: "Zola set", amount: "209" },
);

const packageCases = [
  ["Paketa 2", "2"],
  ["paket: 3", "3"],
  ["Broj paketa 4", "4"],
  ["2 paketa", "2"],
  ["Zola set SDS 209", ""],
];

for (const [input, expected] of packageCases) {
  assert.equal(parseTelegramPackageCount(input), expected, input);
}

const postalCases = [
  ["Foča", "73300"],
  ["Foca", "73300"],
  ["Goražde", "73000"],
  ["Gorazde", "73000"],
  ["Kadric Tarik Zaima Imamovica 27 Gorazde 067 129 6610", "73000"],
  ["Donji Vakuf", "70220"],
  ["Sanski Most", "79260"],
  ["79260 Sanski Most", "79260"],
  ["Jasmina Ikeljic Gornji Vojići bb Ključ (79280) broj 061-823-185", "79280"],
  ["Ključ", "79280"],
  ["Kozarska Dubica", "79240"],
  ["KoprivnaDonja Osoje", "74489"],
  ["Nikić Vida 066065991 KoprivnaDonja Osoje", "74489"],
  ["Gornji Podgradci", "78405"],
  ["Podgajevi Kršići", "75272"],
  ["Đurđevik", "75272"],
  ["Medjuvodje", "79247"],
  ["Nepoznato mjesto", ""],
];

for (const [input, expected] of postalCases) {
  assert.equal(normalizeTelegramPostalCode(input), expected, input);
}

const clear = textPostalSource("Tuzla 75000\nSDS 71000", "Sarajevo", "71000");
assert.equal(intakeZip(clear), "75000");
assert.equal(inspectPostal("75000", clear).reason, "");
assert.ok(inspectPostal("71000", clear).reason);
assert.equal(textPostalSource("Tuzla\nSDS 75000", "Tuzla", "75000").zip, "", "never extract a price as ZIP");
assert.equal(intakeZip(textPostalSource("Tuzla\nSDS 12345", "Tuzla", "")), "75000");
assert.equal(inspectPostal("75000", {city:"Tuzla",zip:""}).reason, "");
const prijedor = textPostalSource("Kupac\nTomasica bb\nPrijedor\nArtikal\nsds 89","Prijedor","");
assert.equal(intakeZip(prijedor,"Ulica 12"),"79102");
assert.equal(intakeZip(prijedor,"Tomasica bb"),"79102");
assert.equal(inspectPostal("79102",prijedor,"Tomašica bb").reason,"");
assert.ok(inspectPostal("79101",prijedor,"Tomašica bb").reason);
assert.equal(inspectPostal("75411",{city:"Sapna",zip:"75411"},"Dekići 8, Međeđa").reason,"");
assert.equal(inspectPostal("71123",{city:"Istočno Sarajevo 1 71123",zip:"71123"}).reason,"");
assert.ok(inspectPostal("71000",{city:"Istočno Sarajevo 1 71000",zip:"71000"}).reason);
assert.equal(inspectPostal("71123",{city:"Istočno Sarajevo 1 71123",zip:"71000"}).reason,"");
assert.ok(textPostalSource("Tuzla 75000\nZIP: 71000", "Tuzla", "71000").uncertain);
assert.ok(textPostalSource("Ulica Sarajevo bb", "Sarajevo", "").uncertain);
assert.equal(intakeZip(textPostalSource("Ulica Sarajevo bb", "Sarajevo", ""),"Ulica bb"),"");
assert.equal(intakeZip(textPostalSource("Kupac Primjer 22 Sarajevo 061123456", "Sarajevo", ""),"Primjer 22"),"71000");
assert.equal(intakeZip(textPostalSource("Tuzla 75000\nZIP: 71000","Tuzla","71000"),"Primjer 1"),"75000");
assert.equal(intakeZip({city:"Zvornik",zip:"75413"},"Trnovica 87"),"75400");
assert.equal(intakeZip({city:"Zvornik",zip:""},"Ulica Trnovica 87"),"75400");
assert.equal(intakeZip(textPostalSource("Grad: Kozarska Dubica", "", "")), "79240");

assert.equal(intakeZip(textPostalSource("Adresa: 71000 Sarajevo\nGrad: Tuzla", "Tuzla", "71000")), "75000");
assert.equal(intakeZip({city:"Doboj",zip:"74101"}), "74101");
assert.equal(intakeZip({city:"Doboj",zip:""}), "74000");
assert.equal(intakeZip({city:"Čelebići",zip:""}), "");
assert.equal(intakeZip({city:"Čelebići",zip:"88404"}), "88404");
assert.ok(Object.keys(bosniaPostalCodes).length >= 400);

assert.equal(lookupPlaceByPostalCode("71000"), "Sarajevo");
assert.equal(formatPostalLocation("75000"), "75000 - Tuzla");
assert.equal(formatPostalLocation("73000"), "73000 - Goražde");
assert.equal(formatPostalLocation("75272"), "75272 - Đurđevik");
assert.equal(formatPostalLocation("78430"), "78430 - Prnjavor");
assert.equal(formatPostalLocation("88000"), "88000 - Mostar");
assert.equal(formatPostalLocation("88363"), "88363 - Berkovići");
assert.equal(formatPostalLocation("99999"), "99999");

assert.equal(parseOrderAmount("129.00"), 129);
assert.equal(parseOrderAmount("129,50 KM"), 129.5);
assert.equal(parseOrderAmount("1.250,50 KM"), 1250.5);
assert.equal(parseOrderAmount("1,250.50 KM"), 1250.5);

console.log(`Telegram parsing passed (${cases.length} caption and ${postalCases.length} ZIP cases).`);
