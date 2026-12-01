const test = require("node:test");
const assert = require("node:assert/strict");
const { toSegments } = require("../energy-extraction.js");
const { validatePrecursorItems, buildPrecursorPrompt, segmentsForBasis } = require("../precursor-extraction.js");
const { declaredPrecursors } = require("../product-variants.js");

const csv = (rows) => toSegments({ format: "CSV", rows: rows.map((cells, index) => ({ line: index + 1, cells })) });
const pre = (supplier, cnCode = "72071114") => ({ cnCode, sourcing: "PURCHASED", supplier, country: "中国", consumption: "1.05" });
const PRODUCTS = [{ id: "p1", name: "线材", variant: "甲坯", precursors: [pre("甲钢厂")] }, { id: "p2", name: "线材", variant: "乙坯", precursors: [pre("乙钢厂")] }];
const ROWS = [["一厂 入库台账"], ["单据号", "日期", "供应商", "物料", "数量(吨)"], ["RK-001", "2026-01-05", "甲钢厂", "方坯", "1,200.5"], ["RK-002", "2026-01-05", "乙钢厂", "方坯", "300"]];
const cite = (row, no, date, supplier, quantity, extra = {}) => ({ quantity, quantityRef: row, quantityQuote: quantity, unitRef: "L2", unitQuote: "数量(吨)", periodRef: row, periodQuote: date,
  materialRef: row, materialQuote: "方坯", documentNo: no, documentRef: row, documentQuote: no, supplierRef: row, supplierQuote: supplier, ...extra });
const first = (extra) => cite("L3", "RK-001", "2026-01-05", "甲钢厂", "1,200.5", extra);
const second = (extra) => cite("L4", "RK-002", "2026-01-05", "乙钢厂", "300", extra);
const run = (items, rows = ROWS, extra = {}) => validatePrecursorItems({ items }, { segments: csv(rows), requestedPeriod: "2026-Q1", facilityName: "一厂", otherFacilityNames: ["二厂"],
  basis: "RECEIVED_QUANTITY", products: PRODUCTS, declared: declaredPrecursors(PRODUCTS), ...extra });
const code = (expected, items, rows, extra) => assert.throws(() => run(items, rows, extra), (error) => error.code === expected && error.manualReview === true);
const swap = (index, cells) => ROWS.map((row, i) => (i === index ? cells : row));

test("document lines keep their own number, date and supplier", () => {
  const [a, b] = run([first(), second()]);
  assert.deepEqual([a.value, a.documentRef, a.periodStart, a.periodEnd, a.precursor.supplier, a.outputBasis], ["1200.5", "RK-001", "2026-01-05", "2026-01-05", "甲钢厂", "RECEIVED_QUANTITY"]);
  assert.equal(b.precursor.supplier, "乙钢厂");
  assert.deepEqual(a.flags, ["PRECURSOR_MATCHED"]);
  assert.equal(a.productRecordId, null);
  assert.equal(a.sourceLocators.supplier.line, 3);
  assert.ok(buildPrecursorPrompt(csv(ROWS)).includes("[L3]"));
});

test("units are read from the whole row and converted exactly", () => {
  const value = (header, quantity = "300", quote = header) => run([second({ quantity, quantityQuote: quantity, unitQuote: quote })], swap(1, [header]).map((row, i) => (i === 3 ? [...row.slice(0, 4), quantity] : row)))[0].value;
  assert.equal(value("数量(kg)", "1234.5"), "1.2345");
  assert.equal(value("数量(公斤)", "1000"), "1");
  assert.equal(value("重量 t"), "300");
  assert.equal(value("数量(万吨)", "0.03"), "300");
  assert.equal(value("数量(万吨)", "0.03", "吨"), "300", "a partial quote cannot change the scale");
  for (const header of ["数量(千吨)", "数量 吨×10³", "数量(10³t)"]) assert.throws(() => value(header, "300", header), { code: "UNIT_SCALED" });
  assert.throws(() => value("数量(吨) 重量(kg)", "300", "吨"), { code: "UNIT_UNSUPPORTED" });
  assert.throws(() => value("数量(件)"), { code: "UNIT_UNSUPPORTED" });
  code("UNIT_ROW_MISMATCH", [second()], swap(3, ["RK-002", "2026-01-05", "乙钢厂", "方坯", "300", "kg"]));
  assert.equal(run([second()], swap(3, ["RK-002", "2026-01-05", "乙钢厂", "方坯 150×100", "300"]))[0].value, "300", "dimensions are not units");
});

test("a quantity that looks like a year and month is still a quantity", () => {
  assert.equal(run([second({ quantity: "1850.5", quantityQuote: "1850.5", periodRef: "L1", periodQuote: "2026-01" })], [["一厂 2026-01"], ROWS[1], ROWS[2], ["RK-002", "乙钢厂", "方坯", "1850.5"]])[0].value, "1850.5");
  code("PERIOD_ROW_MISMATCH", [second({ periodRef: "L1", periodQuote: "2026-01" })], [["一厂 2026-01"], ROWS[1], ROWS[2], ["RK-002", "2026-02", "乙钢厂", "方坯", "300"]]);
});

test("anything the document does not prove is refused", () => {
  code("SOURCE_MISMATCH", [first({ quantity: "200.5" })]);
  code("SOURCE_MISMATCH", [first({ supplierQuote: "丙钢厂" })]);
  code("DOCUMENT_NO_UNPROVEN", [first({ documentNo: "RK-00" })]);
  code("DOCUMENT_NO_UNPROVEN", [first({ documentNo: "" })]);
  code("PERIOD_ROW_MISMATCH", [first({ periodRef: "L4" })]);
  code("PERIOD_OUTSIDE_REQUEST", [first()], undefined, { requestedPeriod: "2026-Q2" });
  code("PERIOD_UNCLEAR", [first({ periodQuote: "05" })]);
  code("DUPLICATE_DOCUMENT_LINE", [first(), first()]);
  code("TOTAL_ROW", [second()], swap(3, ["RK-002", "2026-01-05", "乙钢厂", "方坯", "300", "合计"]));
  code("RETURN_OR_VOID_DOCUMENT", [first()], [...ROWS, ["RK-003 退货"]]);
  code("FACILITY_CONFLICT", [first()], [...ROWS, ["二厂"]]);
  code("NO_USAGE_FOUND", []);
  code("MODEL_OUTPUT_INVALID", null);
  assert.ok(run([first()], swap(0, ["入库台账"]))[0].flags.includes("FACILITY_NOT_STATED"));
});

test("precursors are matched only when one declared supplier fits", () => {
  const unresolved = (items, rows, extra) => { const [item] = run(items, rows, extra); assert.equal(item.precursor, null); assert.ok(item.flags.includes("PRECURSOR_UNRESOLVED")); };
  unresolved([first({ supplierRef: "", supplierQuote: "" })]);
  unresolved([second({ supplierQuote: "丙钢厂" })], swap(3, ["RK-002", "2026-01-05", "丙钢厂", "方坯", "300"]));
  const twoMaterials = [{ id: "p1", name: "线材", precursors: [pre("甲钢厂"), pre("甲钢厂", "72071210")] }];
  unresolved([first()], undefined, { products: twoMaterials, declared: declaredPrecursors(twoMaterials) });
  const coded = run([first({ materialQuote: "方坯 72071210" })], swap(2, ["RK-001", "2026-01-05", "甲钢厂", "方坯 72071210", "1,200.5"]), { products: twoMaterials, declared: declaredPrecursors(twoMaterials) });
  assert.equal(coded[0].precursor.cnCode, "72071210");
  const contradicting = run([first({ supplierRef: "L3" }), ], swap(2, ["RK-001", "2026-01-05", "甲钢厂", "方坯", "1,200.5"]), { declared: [] });
  assert.equal(contradicting[0].precursor, null);
});

test("an issue belongs to the product the slip names", () => {
  const rows = swap(3, ["RK-002", "2026-01-05", "乙钢厂", "方坯", "300", "线材 乙坯"]);
  const issue = (quote, r = rows) => run([second({ productRef: "L4", productQuote: quote })], r, { basis: "ISSUED_QUANTITY" })[0];
  assert.deepEqual([issue("线材 乙坯").productRecordId, issue("线材 乙坯").precursor.supplier], ["p2", "乙钢厂"]);
  const vague = issue("线材");
  assert.equal(vague.productRecordId, null);
  assert.ok(vague.flags.includes("PRODUCT_UNRESOLVED"));
  const crossed = issue("线材 甲坯", swap(3, ["RK-002", "2026-01-05", "乙钢厂", "方坯", "300", "线材 甲坯"]));
  assert.deepEqual([crossed.productRecordId, crossed.precursor], ["p1", null], "a supplier of another product is not assumed");
});

const workbook = (sheets) => toSegments({ format: "XLSX", sheets: sheets.map(([name, ...rows], i) => ({ index: i + 1, name, rows: rows.map((cells, r) => ({ row: r + 1, cells: cells.map((text) => ({ text })) })) })) });
const LEDGER = [["说明", ["T1 原材料入库台账", "T2 领料台账"]],
  ["T1原材料入库", ["T1 原材料入库台账"], ["凭证：采购发票＋外部地磅称重单"], ["日期", "材料CN", "供应商", "数量(kg)", "入库单号"], ["2026-01-16", "72071114", "甲钢厂", "25,000", "RK-1"], ["2026-01-17", "72071114", "甲钢厂", "9,999", "RK-2", "示例行"]],
  ["T2领料下料", ["T2 领料/下料台账"], ["凭证：领料单"], ["日期", "领料单号", "材料CN", "领用量(kg)"], ["2026-01-18", "LL-1", "72071114", "1,250"]],
  ["T3成品出货", ["T3 成品入库/出货台账"], ["日期", "数量(kg)", "报关单号"], ["2026-01-20", "3,200", "BG-1"]],
  ["T5外发加工", ["T5 外发加工台账"], ["送货单号", "发出量(kg)"], ["WF-1", "800"]],
  ["T8贸易品采购", ["T8 贸易品采购台账（外购转售）"], ["发票号", "数量(kg)"], ["FP-9", "500"]]];

test("example rows never reach the model or a candidate", () => {
  assert.ok(!workbook(LEDGER).some((segment) => /示例|9,999/.test(segment.text)));
  assert.deepEqual(csv([["2026", "（示例行）"], ["示例；待补"], ["2026", "1", "Sample row"], ["按示例填写"]]).map((segment) => segment.text), ["按示例填写"]);
});

test("a ledger workbook gives only the sheet that records the declared basis", () => {
  const sheets = (basis) => [...new Set(segmentsForBasis(workbook(LEDGER), basis).map((segment) => segment.locator.sheet))];
  assert.deepEqual(sheets("RECEIVED_QUANTITY"), ["T1原材料入库"]);
  assert.deepEqual(sheets("PURCHASED_QUANTITY"), ["T1原材料入库"]);
  assert.deepEqual(sheets("ISSUED_QUANTITY"), ["T2领料下料"]);
  assert.throws(() => segmentsForBasis(workbook([LEDGER[3], LEDGER[4]]), "RECEIVED_QUANTITY"), { code: "BASIS_NOT_STATED" });
  assert.throws(() => segmentsForBasis(csv(ROWS), "ISSUED_QUANTITY"), { code: "BASIS_NOT_STATED" });
  assert.equal(segmentsForBasis(csv(ROWS), "RECEIVED_QUANTITY").length, 4);
});

test("an issue ledger without supplier is matched by the CN code of its row", () => {
  const item = { quantity: "1,250", quantityRef: "S3R4", quantityQuote: "1,250", unitRef: "S3R3", unitQuote: "领用量(kg)", periodRef: "S3R4", periodQuote: "2026-01-18", materialRef: "S3R4", materialQuote: "72071114", documentNo: "LL-1", documentRef: "S3R4", documentQuote: "LL-1" };
  const one = [PRODUCTS[0]];
  const [found] = run([item], undefined, { segments: segmentsForBasis(workbook(LEDGER), "ISSUED_QUANTITY"), basis: "ISSUED_QUANTITY", products: one, declared: declaredPrecursors(one) });
  assert.deepEqual([found.value, found.precursor.supplier, found.sourceLocators.quantity.sheet], ["1.25", "甲钢厂", "T2领料下料"]);
  const [two] = run([item], undefined, { segments: segmentsForBasis(workbook(LEDGER), "ISSUED_QUANTITY"), basis: "ISSUED_QUANTITY" });
  assert.equal(two.precursor, null, "two suppliers of one CN code stay undecided");
});
