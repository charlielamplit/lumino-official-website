const test = require("node:test");
const assert = require("node:assert/strict");
const { toSegments } = require("../energy-extraction.js");
const { validateProductionItems, buildProductionPrompt } = require("../production-extraction.js");

const text = (lines) => toSegments({ format: "CSV", rows: lines.map((line, index) => ({ line: index + 1, cells: [line] })) });
const PRODUCTS = [{ id: "p1", name: "热镀锌钢板" }, { id: "p2", name: "线材", variant: "甲坯" }, { id: "p3", name: "线材", variant: "乙坯" }];
const RECORD = ["生产记录 一厂", "期间 2026-01-01 至 2026-03-31", "热镀锌钢板 合格品产量 300 吨", "线材 甲坯 总产量 1,200.5 吨"];
const item = (row, quantity, product, basis, extra = {}) => ({ quantity, quantityRef: row, quantityQuote: `${quantity} 吨`, unitRef: row, unitQuote: "吨",
  periodRef: "L2", periodQuote: "期间 2026-01-01 至 2026-03-31", productRef: row, productQuote: product, basisRef: row, basisQuote: basis, ...extra });
const run = (items, lines = RECORD, extra = {}) => validateProductionItems({ items }, { segments: text(lines), requestedPeriod: "2026-Q1", facilityName: "一厂",
  otherFacilityNames: ["二厂"], documentType: "PRODUCTION_RECORD", products: PRODUCTS, ...extra });
const code = (expected, items, lines, extra) => assert.throws(() => run(items, lines, extra), (error) => error.code === expected && error.manualReview === true);

test("a production record gives product, basis and period from quotes", () => {
  const [plate, wire] = run([item("L3", "300", "热镀锌钢板", "合格品产量"), item("L4", "1,200.5", "线材 甲坯", "总产量")]);
  assert.deepEqual([plate.productRecordId, plate.outputBasis, plate.value, plate.periodStart, plate.periodEnd, plate.documentRef], ["p1", "QUALIFIED_OUTPUT", "300", "2026-01-01", "2026-03-31", null]);
  assert.deepEqual([wire.productRecordId, wire.outputBasis, wire.value], ["p2", "TOTAL_OUTPUT", "1200.5"]);
  assert.deepEqual(plate.flags, []);
  assert.equal(plate.sourceLocators.metric.quote, "合格品产量");
  assert.ok(buildProductionPrompt(text(RECORD)).includes("[L3]"));
});

test("an export declaration counts exports, not production", () => {
  const lines = ["出口报关单 一厂", "出口日期 2026-02-10", "热镀锌钢板 出口数量 120 吨"];
  const [row] = run([item("L3", "120", "热镀锌钢板", "出口数量", { periodRef: "L2", periodQuote: "2026-02-10" })], lines, { documentType: "CUSTOMS_EXPORT" });
  assert.deepEqual([row.outputBasis, row.periodStart, row.periodEnd], ["EXPORTED_QUANTITY", "2026-02-10", "2026-02-10"]);
});

test("anything not proven goes to a person", () => {
  // No stated basis, an ambiguous or unknown product, a total row, a period outside the request.
  code("BASIS_NOT_STATED", [item("L3", "300", "热镀锌钢板", "热镀锌钢板")]);
  // An ambiguous or unknown product keeps the read value, flagged, for the confirmer to choose (2026-12-15).
  for (const [row, quantity, name, basis] of [["L4", "1,200.5", "线材", "总产量"], ["L3", "300", "合格品", "合格品产量"]]) {
    const [kept] = run([item(row, quantity, name, basis)]);
    assert.deepEqual([kept.productRecordId, kept.flags.includes("PRODUCT_UNRESOLVED"), kept.sourceLocators.product.quote], [null, true, name]);
  }
  // A total row is never taken (the segmenter may already leave it out).
  assert.throws(() => run([item("L3", "300", "热镀锌钢板", "合格品产量")], ["生产记录 一厂", "期间 2026-01-01 至 2026-03-31", "合计 热镀锌钢板 合格品产量 300 吨"]), (error) => error.manualReview === true);
  code("PERIOD_OUTSIDE_REQUEST", [item("L3", "300", "热镀锌钢板", "合格品产量", { periodQuote: "期间 2026-01-01 至 2026-06-30" })],["生产记录 一厂", "期间 2026-01-01 至 2026-06-30", RECORD[2]]);
  code("SOURCE_MISMATCH", [item("L3", "310", "热镀锌钢板", "合格品产量")]);
  code("FACILITY_CONFLICT", [item("L3", "300", "热镀锌钢板", "合格品产量")], ["生产记录 二厂", ...RECORD.slice(1)]);
  code("DUPLICATE_DOCUMENT_LINE", [item("L3", "300", "热镀锌钢板", "合格品产量"), item("L3", "300", "热镀锌钢板", "合格品产量")]);
  code("NO_USAGE_FOUND", []);
});
