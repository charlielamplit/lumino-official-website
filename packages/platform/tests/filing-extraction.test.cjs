const test = require("node:test");
const assert = require("node:assert/strict");
const { buildFilingPrompt, validateFilingItems } = require("../filing-extraction.js");

const segments = [
  { ref: "L1", locator: { line: 1 }, text: "领料单 物料 钢坯 车间 二厂 苏州" },
  { ref: "L2", locator: { line: 2 }, text: "日期 2026-03-20 至 2026-04-05" },
  { ref: "L3", locator: { line: 3 }, text: "日期 2025-12-31" },
];
const facilities = [{ id: "f1", name: "一厂", location: "上海" }, { id: "f2", name: "二厂", location: "苏州" }];
const use = (extra) => ({ dataItem: "PRECURSOR_T", documentType: "MATERIAL_ISSUE", subjectRef: "L1", subjectQuote: "领料单 物料 钢坯", ...extra });

test("facility and quarter are read from quotes, and doubts are flagged", () => {
  const [item] = validateFilingItems({ uses: [use({ facilityRef: "L1", facilityQuote: "车间 二厂", periodRef: "L2", periodQuote: "2026-03-20 至 2026-04-05" })] }, { segments, facilities, year: "2026" });
  assert.deepEqual([item.proposal.facilityRecordId, item.proposal.quarter, item.flags], ["f2", 1, ["PERIOD_SPANS_QUARTERS"]]);
  const [late] = validateFilingItems({ uses: [use({ periodRef: "L3", periodQuote: "2025-12-31" })] }, { segments, facilities, year: "2026" });
  // The document itself has dates in Q1 and Q2: it is proposed for the year.
  assert.deepEqual([late.flags, late.proposal.span], [["FACILITY_UNRESOLVED", "PERIOD_OUTSIDE_YEAR", "PERIOD_SPANS_QUARTERS"], "YEAR"]);
  const [none] = validateFilingItems({ uses: [use({})] }, { segments, facilities: [facilities[0]], year: "2026" });
  assert.deepEqual([none.proposal.facilityRecordId, none.flags], ["f1", ["FACILITY_ONLY_ONE", "PERIOD_SPANS_QUARTERS"]]);
  const single = [{ ref: "L1", locator: { line: 1 }, text: "领料单 二厂" }, { ref: "L2", locator: { line: 2 }, text: "日期 2026-02-10" }];
  const [quarter] = validateFilingItems({ uses: [use({ subjectQuote: "领料单", facilityRef: "L1", facilityQuote: "二厂", periodRef: "L2", periodQuote: "2026-02-10" })] }, { segments: single, facilities, year: "2026" });
  assert.deepEqual([quarter.proposal.span, quarter.proposal.quarter, quarter.flags], ["QUARTER", 1, []]);
  // A historical supplier report stays visible as a period mismatch, not a current-year declaration.
  const [declaration] = validateFilingItems({ uses: [{ ...use({ periodRef: "L3", periodQuote: "2025-12-31" }), dataItem: "PRECURSOR_SEE", documentType: "VERIFICATION_REPORT" }] }, { segments, facilities, year: "2026" });
  assert.deepEqual([declaration.proposal.quarter, declaration.flags], [1, ["FACILITY_UNRESOLVED", "PERIOD_OUTSIDE_YEAR"]]);
});

test("only known plans, matching document types and real quotes are accepted", () => {
  const check = (uses, code) => assert.throws(() => validateFilingItems({ uses }, { segments, facilities, year: "2026" }), { code });
  check([use({ dataItem: "ELECTRICITY_MWH" })], "MODEL_OUTPUT_INVALID");
  check([use({ documentType: "ENERGY_INVOICE" })], "MODEL_OUTPUT_INVALID");
  check([use({ dataItem: "UNFILED_DOCUMENTS" })], "MODEL_OUTPUT_INVALID");
  check([use({ subjectQuote: "采购发票" })], "SOURCE_MISMATCH");
  check([], "NO_FILING_FOUND");
  check([use({}), use({}), use({}), use({})], "MODEL_OUTPUT_INVALID");
  assert.equal(validateFilingItems({ uses: [use({}), use({})] }, { segments, facilities, year: "2026" }).length, 1);
});

test("the prompt lists the allowed plans and the facilities, and treats the file as data", () => {
  const prompt = buildFilingPrompt(segments, { facilities });
  assert.match(prompt, /不可信数据/);
  assert.match(prompt, /NATURAL_GAS_NM3（天然气用量；资料类型：ENERGY_INVOICE=能源账单/);
  assert.match(prompt, /一厂（上海）、二厂（苏州）/);
  assert.doesNotMatch(prompt, /UNFILED_DOCUMENTS/);
});

test("a ledger with a sheet per facility and twelve months is proposed for the year and several facilities", () => {
  const ledger = [
    { ref: "S1R1", scope: 1, locator: { sheet: "一厂", line: 1 }, text: "2026 年度产量台账 一厂" }, { ref: "S1R4", scope: 1, locator: { sheet: "一厂", line: 4 }, text: "2026-01 | 330" },
    { ref: "S1R15", scope: 1, locator: { sheet: "一厂", line: 15 }, text: "2026-12 | 410" }, { ref: "S2R1", scope: 2, locator: { sheet: "二厂", line: 1 }, text: "2026 年度产量台账 二厂" },
  ];
  const [item] = validateFilingItems({ uses: [{ dataItem: "PRODUCTION_T", documentType: "PRODUCTION_RECORD", subjectRef: "S1R1", subjectQuote: "年度产量台账", facilityRef: "S1R1", facilityQuote: "一厂", periodRef: "S1R4", periodQuote: "2026-01" }] },
    { segments: ledger, facilities, year: "2026" });
  assert.deepEqual([item.proposal.span, item.proposal.facilityRecordId, item.flags], ["YEAR", "ALL", ["MULTI_FACILITY", "PERIOD_SPANS_QUARTERS"]]);
  // Annual items keep their own plan.
  const [see] = validateFilingItems({ uses: [{ dataItem: "PRECURSOR_SEE", documentType: "SUPPLIER_DECLARATION", subjectRef: "S1R1", subjectQuote: "年度产量台账" }] }, { segments: ledger, facilities, year: "2026" });
  assert.equal(see.proposal.span, "QUARTER");
});
