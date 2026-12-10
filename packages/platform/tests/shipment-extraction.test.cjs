const test = require("node:test");
const assert = require("node:assert/strict");
const { buildShipmentPrompt, validateShipmentItems } = require("../shipment-extraction.js");

const segments = [
  { ref: "P1L1", locator: { page: 1, line: 1 }, text: "出口报关单号 EXP-001 最终目的国 德国" },
  { ref: "P1L2", locator: { page: 1, line: 2 }, text: "商品编码 7308909800 净重 12500 KG" },
];
const item = { reference: "EXP-001", referenceRef: "P1L1", referenceQuote: "报关单号 EXP-001",
  cnCode: "7308909800", cnCodeRef: "P1L2", cnCodeQuote: "商品编码 7308909800",
  quantity: "12500", quantityRef: "P1L2", quantityQuote: "净重 12500",
  unit: "KG", unitRef: "P1L2", unitQuote: "12500 KG",
  destinationRef: "P1L1", destinationQuote: "最终目的国 德国" };
const shipments = [{ id: "shipment-1", sourceRef: "报关单 EXP-001", cnCode: "73089098", quantityT: "12.500", voidedAt: null }];

test("locates quoted customs fields and matches exact tonnes to kilograms", () => {
  const [candidate] = validateShipmentItems({ items: [item] }, { segments, shipments });
  assert.equal(candidate.proposal.suggestedShipmentId, "shipment-1");
  assert.equal(candidate.proposal.sourceLocator, "第 1 页，第 2 行");
  assert.deepEqual(candidate.flags, []);
  assert.equal(candidate.sourceLocators.quantity.quote, "净重 12500");
  assert.match(buildShipmentPrompt(segments), /未经信任/);
});

test("accepts a model Ref containing the exact labelled source line", () => {
  const verbose = { ...item };
  for (const key of ["reference", "cnCode", "quantity", "unit", "destination"]) {
    const ref = item[`${key}Ref`];
    verbose[`${key}Ref`] = `[${ref}] ${segments.find((segment) => segment.ref === ref).text}`;
  }
  assert.equal(validateShipmentItems({ items: [verbose] }, { segments, shipments })[0].proposal.suggestedShipmentId, "shipment-1");
  assert.throws(() => validateShipmentItems({ items: [{ ...verbose, quantityRef: "[P1L2] invented text" }] },
    { segments, shipments }), { code: "SOURCE_MISMATCH" });
});

test("unquoted or unsupported values are not proposals", () => {
  for (const forged of [
    { quantity: "12501" }, { cnCode: "7308909900" }, { reference: "EXP-002" },
    { unit: "T" }, { quantityQuote: "净重 13000" },
  ]) assert.throws(() => validateShipmentItems({ items: [{ ...item, ...forged }] }, { segments, shipments }), { code: "SOURCE_MISMATCH" });
  assert.throws(() => validateShipmentItems({ items: [] }, { segments, shipments }), { code: "NO_SHIPMENT_FOUND" });
});

test("non-EU or unmatched records require human correction", () => {
  const changed = segments.map((line) => ({ ...line, text: line.text.replace("德国", "越南") }));
  const [candidate] = validateShipmentItems({ items: [{ ...item, destinationQuote: "最终目的国 越南" }] },
    { segments: changed, shipments: [] });
  assert.deepEqual(candidate.flags, ["NOT_EU_DESTINATION", "NO_LEDGER_MATCH"]);
  assert.equal(candidate.proposal.suggestedShipmentId, null);
});

test("a China customs code with different digits 7-8 still locates the shipment but asks for mapping confirmation", () => {
  const changedSegments = segments.map((line) => ({ ...line, text: line.text.replace("7308909800", "7308909000") }));
  const [candidate] = validateShipmentItems({ items: [{ ...item, cnCode: "7308909000", cnCodeQuote: "商品编码 7308909000" }] },
    { segments: changedSegments, shipments });
  assert.equal(candidate.proposal.suggestedShipmentId, "shipment-1");
  assert.deepEqual(candidate.flags, ["CN_MAPPING_CONFIRMATION_REQUIRED"]);
});
