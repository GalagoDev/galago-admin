import assert from "node:assert/strict";

import { findCopiedOrderRows } from "../src/lib/copied-orders.ts";
import { orderInsertionPoint, parseSheetOrderRows } from "../src/lib/sheet-order-parser.ts";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const apps = vm.createContext({});
vm.runInContext(readFileSync(new URL("../shopify-webhook.gs", import.meta.url), "utf8"), apps);
const gap = [];
gap[9] = 1;
gap[17] = "zip3:check:stale";
const ledger = [["Primalac"], [], ["11/12/2026"], ["A"], ["B"], [], [], gap, ["C"], ["10/12/2026"]];
const sheet = {
  getLastRow: () => ledger.length,
  getRange: (r, c, n, w) => ({
    getDisplayValue: () => ledger[r-1][c-1] ?? "",
    getDisplayValues: () => ledger.slice(r-1,r-1+n).map(v=>v.slice(c-1,c-1+w)),
  }),
};
assert.deepEqual(parseSheetOrderRows("Orders", ledger).map(r=>r.sheetRowNumber), [4,5,9]);
for (const [index, partial] of [[5,["", "061"]],[6,["","","","Address"]],[7,["","","","","Item"]]]) {
  assert.deepEqual(orderInsertionPoint(ledger,2), {targetRowIndex:index, blockEnd:9, lastOrder:8});
  assert.equal(apps.findAppendRowInBlock_(sheet,3),index+1);
  ledger[index] = partial;
}
assert.equal(orderInsertionPoint(ledger,2).targetRowIndex,9);
assert.equal(orderInsertionPoint(ledger,9).targetRowIndex,10);

function row(sheetRowNumber, dateLabel, overrides = {}) {
  return {
    sheetRowNumber,
    dateLabel,
    sourceId: "shopify:123",
    appStatus: "delivered:original",
    receivedAt: "2026-10-03T19:49:52.316Z",
    deliveredChecked: true,
    ...overrides,
  };
}

const original = row(290, "05/10/2026");
const copied = row(88, "09/10/2026", { deliveredChecked: false });
const sameDayCopy = row(291, "05/10/2026", { deliveredChecked: false });
const fullRowSameDayCopy = row(292, "05/10/2026");
const independentlyDelivered = row(18, "12/10/2026", { appStatus: "delivered:new-delivery" });
const newIntake = row(19, "12/10/2026", {
  appStatus: "",
  receivedAt: "2026-10-11T09:19:09.455Z",
  deliveredChecked: false,
});

assert.deepEqual(findCopiedOrderRows([copied, original], new Set(["09/10/2026"])), [copied]);
assert.deepEqual(findCopiedOrderRows([sameDayCopy, original], new Set(["05/10/2026"])), [sameDayCopy]);
assert.deepEqual(findCopiedOrderRows([fullRowSameDayCopy, original], new Set(["05/10/2026"])), [fullRowSameDayCopy]);
assert.deepEqual(findCopiedOrderRows([sameDayCopy, original], new Set(["05/10/2026"])).includes(original), false);
assert.deepEqual(findCopiedOrderRows([original, independentlyDelivered, newIntake], new Set(["12/10/2026"])), []);
assert.deepEqual(findCopiedOrderRows([copied, original], new Set(["12/10/2026"])), []);

const copiedCheckbox = row(20, "12/10/2026");
assert.deepEqual(findCopiedOrderRows([copiedCheckbox, original], new Set(["12/10/2026"])), [copiedCheckbox]);

const returnedOriginal = row(320, "05/10/2026", { appStatus: "returned:return-a" });
const deliveredAgain = row(100, "09/10/2026", { appStatus: "delivered:delivery-b" });
assert.deepEqual(findCopiedOrderRows([deliveredAgain, returnedOriginal], new Set(["09/10/2026"])), []);

console.log("Copied order tests passed.");
