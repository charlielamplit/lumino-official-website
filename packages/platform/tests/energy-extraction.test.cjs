const test = require("node:test");
const assert = require("node:assert/strict");
const { toSegments, resolvePeriod, validateItems, modelConfig, createModelExtractor, buildPrompt } = require("../energy-extraction.js");

const csv = (rows) => toSegments({ format: "CSV", rows: rows.map((cells, index) => ({ line: index + 1, cells })) });
const MONTHLY = [["一厂 天然气用量"], ["月份", "用量(Nm3)", "金额"], ["2026-01", "1,234.50", "4000"], ["2026-02", "900", "3000"]];
const cite = (quantity, row, quote = quantity) => ({ quantity, quantityRef: row, quantityQuote: quote, unitRef: "L2", unitQuote: "用量(Nm3)",
  periodRef: row, periodQuote: row === "L3" ? "2026-01" : "2026-02", metricRef: "L1", metricQuote: "天然气用量" });
const context = (rows = MONTHLY, extra = {}) => ({ segments: csv(rows), requestedPeriod: "2026-Q1", facilityName: "一厂", otherFacilityNames: ["二厂"], ...extra });
const run = (items, rows, extra) => validateItems({ items }, context(rows, extra));
const code = (expected, items, rows, extra) => assert.throws(() => run(items, rows, extra), (error) => error.code === expected && error.manualReview === true);
const good = () => [cite("1,234.50", "L3"), cite("900", "L4")];

test("values, units and periods come from the quoted source", () => {
  const [january, february] = run(good());
  assert.deepEqual([january.value, january.rawValue, january.unit, january.periodStart, january.periodEnd], ["1234.50", "1,234.50", "Nm3", "2026-01-01", "2026-01-31"]);
  assert.equal(february.periodEnd, "2026-02-28");
  assert.deepEqual(january.sourceLocators.quantity, { ref: "L3", line: 3, quote: "1,234.50" });
  assert.deepEqual(january.flags, []);
});

test("a volume not plainly stated as standard is kept for the confirmer to set the unit", () => {
  // As printed (m³, 立方米) or as a scan reads a superscript (Nm?, Nm’): the value stays, flagged.
  for (const unit of ["用量(m³)", "用量(立方米)", "Nm?", "Nm’", "Nm;", "Nm}"]) {
    const rows = [["一厂 天然气用量"], ["月份", unit, "金额"], ["2026-01", "1,234.50", "4000"]];
    const [kept] = run([{ ...cite("1,234.50", "L3"), unitQuote: unit }], rows);
    assert.deepEqual([kept.value, kept.flags.includes("UNIT_UNCONFIRMED")], ["1234.50", true], unit);
  }
});

test("anything the source does not prove is refused", () => {
  code("SOURCE_MISMATCH", [cite("5000", "L3")]);
  code("SOURCE_MISMATCH", [cite("234.50", "L3")]);
  code("SOURCE_MISMATCH", [cite("234", "L3", "1,234.50")]);
  code("SOURCE_MISMATCH", [cite("900", "L99")]);
  code("SOURCE_MISMATCH", [{ ...cite("900", "L4"), metricQuote: "天然气 合计" }]);
  code("METRIC_NOT_PROVEN", [{ ...cite("900", "L4"), metricQuote: "一厂" }]);
  code("UNIT_UNSUPPORTED", [{ ...cite("900", "L4"), unitQuote: "用量" }]);
  code("UNIT_UNSUPPORTED", [{ ...cite("900", "L4"), unitQuote: "用量(kg)" }], [["一厂 天然气用量"], ["月份", "用量(kg)", "金额"], ["2026-01", "1,234.50", "4000"], ["2026-02", "900", "3000"]]);
  code("PERIOD_UNCLEAR", [{ ...cite("900", "L4"), periodQuote: "900" }]);
  code("PERIOD_ROW_MISMATCH", [{ ...cite("900", "L4"), periodRef: "L3", periodQuote: "2026-01" }]);
  code("NO_USAGE_FOUND", []);
  assert.throws(() => validateItems({}, context()), { code: "MODEL_OUTPUT_INVALID" });
  assert.throws(() => validateItems({ items: [null] }, context()), { code: "SOURCE_MISMATCH" });
});

test("scaled units, unsupported numbers and double counting are refused", () => {
  for (const unit of ["用量(万Nm3)", "用量(千标准立方米)", "用量(10³Nm³)", "用量(kNm3)"]) {
    const rows = MONTHLY.map((row, index) => (index === 1 ? ["月份", unit, "金额"] : row));
    code("UNIT_SCALED", [{ ...cite("900", "L4"), unitQuote: unit }], rows);
  }
  const european = [...MONTHLY.slice(0, 2), ["2026-01", "1.234,50", "1"], ["2026-02", "900", "1"]];
  code("NUMBER_FORMAT_UNSUPPORTED", [cite("1.234,50", "L3")], european);
  const negative = [...MONTHLY.slice(0, 3), ["2026-02", "-900", "1"]];
  code("SOURCE_MISMATCH", [cite("900", "L4")], negative);
  const total = [...MONTHLY, ["2026年第一季度", "2134.50", ""]];
  code("ITEMS_OVERLAP", [...good(), { ...cite("2134.50", "L5"), periodQuote: "2026年第一季度" }], total);
  code("PERIOD_OUTSIDE_REQUEST", [cite("900", "L4")], MONTHLY, { requestedPeriod: "2026-Q2" });
});

test("facility evidence is flagged when missing and refused when contradictory", () => {
  const noName = [["天然气用量"], ...MONTHLY.slice(1)];
  assert.deepEqual(run(good(), noName)[0].flags, ["FACILITY_NOT_STATED"]);
  code("FACILITY_CONFLICT", good(), [["二厂 天然气用量"], ...MONTHLY.slice(1)]);
  code("FACILITY_CONFLICT", good(), [["一厂二期 天然气用量"], ...MONTHLY.slice(1)], { otherFacilityNames: ["一厂二期"] });
});

test("periods resolve only when unambiguous", () => {
  const period = (text) => { const value = resolvePeriod(text); return value && `${value.start}/${value.end}`; };
  assert.equal(period("2026年1月1日至2026年3月31日"), "2026-01-01/2026-03-31");
  assert.equal(period("2024-02"), "2024-02-01/2024-02-29");
  assert.equal(period("2026年2月"), "2026-02-01/2026-02-28");
  assert.equal(period("2026年第二季度"), "2026-04-01/2026-06-30");
  assert.equal(period("2026-Q4"), "2026-10-01/2026-12-31");
  for (const text of ["2026", "2026-13", "2026-01 2026-02", "2026-02-30 至 2026-03-31", "2026-03-31 至 2026-01-01", "2026-01-15"]) assert.equal(period(text), null, text);
});

test("the provider is limited to aiberm over https; enterprises are switched on per enterprise or listed", () => {
  const env = { PORTAL_EXTRACTION_ENABLED: "1", PORTAL_EXTRACTION_TENANTS: "a, b", ADVISOR_OPENAI_API_KEY: "k", ADVISOR_OPENAI_BASE_URL: "https://aiberm.com/v1", PORTAL_INTAKE_MODEL: "m" };
  assert.deepEqual(modelConfig(env).tenants, ["a", "b"]);
  // No server list: still configured; which enterprises use it is their own switch.
  assert.deepEqual(modelConfig({ ...env, PORTAL_EXTRACTION_TENANTS: "" }).tenants, []);
  for (const key of Object.keys(env).filter((name) => name !== "PORTAL_EXTRACTION_TENANTS")) assert.throws(() => modelConfig({ ...env, [key]: "" }), { code: "EXTRACTION_DISABLED" }, key);
  for (const base of ["https://api.openai.com/v1", "http://aiberm.com/v1", "https://aiberm.com.evil.test/v1", "https://notaiberm.com/v1"]) {
    assert.throws(() => modelConfig({ ...env, ADVISOR_OPENAI_BASE_URL: base }), { code: "PROVIDER_NOT_ALLOWED" }, base);
  }
});

test("provider failures are classified and the prompt treats the document as data", async () => {
  const config = { key: "k", base: "https://aiberm.com/v1", model: "m", provider: "aiberm.com", tenants: ["a"] };
  const reply = (value) => createModelExtractor(config, async () => value).locate(csv(MONTHLY));
  await assert.rejects(reply({ ok: false, status: 429 }), { code: "PROVIDER_UNAVAILABLE", retryable: true });
  await assert.rejects(reply({ ok: false, status: 401 }), { code: "PROVIDER_REJECTED", retryable: false });
  await assert.rejects(reply({ ok: false, status: 401, json: async () => ({ error: { message: "insufficient balance" } }) }),
    { code: "PROVIDER_BALANCE_EXHAUSTED", retryable: false });
  await assert.rejects(createModelExtractor(config, async () => { throw new Error("net"); }).locate(csv(MONTHLY)), { retryable: true });
  await assert.rejects(reply({ ok: true, json: async () => ({ choices: [{ message: { content: "好的" } }] }) }), { code: "MODEL_OUTPUT_INVALID", manualReview: true });
  const ok = await reply({ ok: true, json: async () => ({ choices: [{ message: { content: '```json\n{"items":[]}\n```' } }], usage: { prompt_tokens: 9, completion_tokens: 2 } }) });
  assert.deepEqual(ok, { payload: { items: [] }, usage: { inputTokens: 9, outputTokens: 2 } });
  assert.match(buildPrompt(csv(MONTHLY)), /不可信数据[\s\S]*\[L3\] 2026-01 \| 1,234\.50/);
});
