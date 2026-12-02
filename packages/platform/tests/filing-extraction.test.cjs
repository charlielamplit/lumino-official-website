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
  assert.deepEqual(late.flags, ["FACILITY_UNRESOLVED", "PERIOD_OUTSIDE_YEAR"]);
  const [none] = validateFilingItems({ uses: [use({})] }, { segments, facilities: [facilities[0]], year: "2026" });
  assert.deepEqual([none.proposal.facilityRecordId, none.flags], ["f1", ["FACILITY_ONLY_ONE", "PERIOD_UNCLEAR"]]);
  // Supplier declarations of last year may be filed; annual items need no quarter.
  const [declaration] = validateFilingItems({ uses: [{ ...use({ periodRef: "L3", periodQuote: "2025-12-31" }), dataItem: "PRECURSOR_SEE", documentType: "VERIFICATION_REPORT" }] }, { segments, facilities, year: "2026" });
  assert.deepEqual([declaration.proposal.quarter, declaration.flags], [1, ["FACILITY_UNRESOLVED"]]);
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
