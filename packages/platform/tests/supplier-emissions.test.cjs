const test = require("node:test");
const assert = require("node:assert/strict");
const { toSegments } = require("../energy-extraction.js");
const { validateSupplierItems, buildSupplierPrompt } = require("../supplier-emissions.js");
const { declaredPrecursors } = require("../product-variants.js");

const csv = (rows) => toSegments({ format: "CSV", rows: rows.map((cells, index) => ({ line: index + 1, cells })) });
const DECLARED = declaredPrecursors([{ id: "p1", precursors: [{ cnCode: "72071114", sourcing: "PURCHASED", supplier: "甲钢厂", country: "中国" }, { cnCode: "72071114", sourcing: "OWN" }] }]);
const ROWS = [["供应商：甲钢厂", "声明编号 SD-01"], ["报告期 2026-01-01 至 2026-12-31"], ["产品", "直接排放 (tCO2e/t)", "间接排放 (tCO2e/t)"], ["方坯", "1.85", "0.12"]];
const item = (extra) => ({ quantity: "1.85", quantityRef: "L4", quantityQuote: "1.85", unitRef: "L3", unitQuote: "(tCO2e/t)", periodRef: "L2", periodQuote: "2026-01-01 至 2026-12-31", metricRef: "L3", metricQuote: "直接排放", materialRef: "L4", materialQuote: "方坯",
  documentNo: "SD-01", documentRef: "L1", documentQuote: "声明编号 SD-01", supplierRef: "L1", supplierQuote: "甲钢厂", ...extra });
const run = (items, rows = ROWS) => validateSupplierItems({ items }, { segments: csv(rows), requestedPeriod: "2026", basis: "DIRECT_SEE", declared: DECLARED });
const code = (expected, items, rows) => assert.throws(() => run(items, rows), (error) => error.code === expected && error.manualReview === true);
const swap = (index, cells) => ROWS.map((row, i) => (i === index ? cells : row));

test("a declared direct value keeps its document, period and supplier", () => {
  const [found] = run([item()]);
  assert.deepEqual([found.value, found.unit, found.periodStart, found.periodEnd, found.documentRef, found.precursor.supplier, found.outputBasis], ["1.85", "tCO2e/t", "2026-01-01", "2026-12-31", "SD-01", "甲钢厂", "DIRECT_SEE"]);
  assert.ok(buildSupplierPrompt(csv(ROWS)).includes("间接排放"));
});

test("units convert exactly and unlikely values are refused", () => {
  const value = (unit, quantity = "1.85") => run([item({ unitQuote: unit, quantity, quantityQuote: quantity })], swap(2, ["产品", `直接排放 ${unit}`]).map((row, i) => (i === 3 ? ["方坯", quantity] : row)))[0].value;
  assert.equal(value("kgCO2e/t", "1850"), "1.85");
  assert.equal(value("kg CO₂/t", "1850.5"), "1.8505");
  assert.equal(value("kgCO2eq/kg"), "1.85");
  assert.equal(value("吨CO2/吨"), "1.85");
  assert.throws(() => value("tCO2e/t", "1850"), { code: "QUANTITY_INVALID" });
  assert.throws(() => value("tCO2e"), { code: "UNIT_UNSUPPORTED" });
  assert.throws(() => value("tCO2e/MWh"), { code: "UNIT_UNSUPPORTED" });
  code("UNIT_UNSUPPORTED", [item()], swap(2, ["产品", "直接排放 (tCO2e/t)", "(kgCO2e/t)"]));
});

test("indirect, default, unproven or out-of-period values are refused", () => {
  code("METRIC_NOT_PROVEN", [item({ metricQuote: "间接排放" })]);
  code("METRIC_NOT_PROVEN", [item({ metricQuote: "产品" })]);
  code("METRIC_NOT_PROVEN", [item({ metricQuote: "直接排放默认值" })], swap(2, ["产品", "直接排放默认值 (tCO2e/t)"]));
  code("SOURCE_MISMATCH", [item({ quantity: "1.95" })]);
  code("SOURCE_MISMATCH", [item({ supplierQuote: "乙" })]);
  code("SOURCE_MISMATCH", [item({ supplierRef: "", supplierQuote: "" })]);
  code("DOCUMENT_NO_UNPROVEN", [item({ documentNo: "SD-0" })]);
  code("DUPLICATE_DOCUMENT_LINE", [item(), item()]);
  code("PERIOD_OUTSIDE_REQUEST", [item({ periodQuote: "2024年" })], swap(1, ["报告期 2024年"]));
  assert.deepEqual([run([item({ periodQuote: "2025年度" })], swap(1, ["报告期 2025年度"]))[0].periodStart], ["2025-01-01"]);
  code("PERIOD_UNCLEAR", [item({ periodQuote: "2025年 2026年" })], swap(1, ["2025年 2026年"]));
});

test("a value is never attributed to an own-made or unknown supplier", () => {
  const [found] = run([item({ supplierQuote: "丙" })], swap(0, ["供应商：丙", "声明编号 SD-01"]));
  assert.equal(found.precursor, null);
  assert.deepEqual(found.flags, ["PRECURSOR_UNRESOLVED"]);
});
