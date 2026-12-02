import { createHash } from "node:crypto";
import { isDirectoryZip } from "./bih-postal.ts";
import { createOrderFingerprint } from "./order-fingerprint.ts";
import { inspectPostal, readPostalSource } from "./order-postal.ts";
import type { SheetOrderRow } from "./google-sheets.ts";

export function postalStamp(row: SheetOrderRow, zip = row.grad) {
  return createHash("sha256").update(JSON.stringify([createOrderFingerprint({ ...row, grad: zip }), row.sourceId, row.dateLabel,
    row.receivedAt, row.postalEvidence || ""])).digest("hex");
}

export function sheetPostalReview(row: SheetOrderRow) {
  const source = readPostalSource(row.postalEvidence || "", row.primalac, row.brojTelefona, row.adresa, row.sourceId);
  const result = inspectPostal(row.grad, source, row.adresa);
  const stamp = postalStamp(row);
  const [tag, status, signature] = (row.postalReview || "").split(":");
  const automated = (tag === "zip2" || tag === "zip3") && signature === stamp ? status : "";
  if ((row.postalReview === stamp || ["matched", "fixed", "kept"].includes(automated))
      && canConfirmPostal(row.grad, source, result.candidates)
      && (!result.routed || result.routed === row.grad)) result.reason = "";
  return { ...result, source, stamp, automated, assessedVersion: signature === stamp ? tag : "" };
}

export function canConfirmPostal(zip: string, source: ReturnType<typeof readPostalSource>, candidates: string[]) {
  return isDirectoryZip(zip) && (!source || source.uncertain || !candidates.length || candidates.includes(zip));
}
