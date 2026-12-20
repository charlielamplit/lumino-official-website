const test = require("node:test");
const assert = require("node:assert/strict");
const { draftPlan } = require("../monitoring-plan.js");

const scope = {
  products: [{ id: "p", name: "钢板", cnCode: "72085120", precursors: [{ cnCode: "72071114", sourcing: "PURCHASED", supplier: "甲钢厂" }] }],
  facilities: [{ id: "f", name: "一厂", location: "上海" }],
  links: [{ facilityId: "f", productId: "p", outsourced: [] }],
};
const supplier = (plan) => plan.sections.find((section) => section.id === "data").items.find((item) => item.dataItemCode === "PRECURSOR_SEE");

test("new plans distinguish the 2026 opening-stock exception from later verified stocks", () => {
  const first = supplier(draftPlan(scope, { year: 2026 })).method;
  const later = supplier(draftPlan(scope, { year: 2027 })).method;
  assert.match(first, /期初外购库存按 2026 默认值/);
  assert.match(first, /期初自产库存可用 2026 年实际值作代理/);
  assert.match(later, /没有时须逐条录入，不能按 stocks 处理/);
  assert.match(later, /生产年份证据和该年份经核查排放报告/);
  assert.doesNotMatch(first + later, /上一年度的声明不能用于本年度/);
});

test("a new revision updates only the obsolete generated rule and preserves expert edits", () => {
  const previous = draftPlan(scope, { year: 2026 });
  const item = supplier(previous);
  item.method = "向供应商索取本年度经第三方核查的排放声明与核查报告；上一年度的声明不能用于本年度，没有时使用欧盟默认值。";
  item.owner = "采购部";
  const revised = supplier(draftPlan(scope, { year: 2026, previous }));
  assert.match(revised.method, /期初外购库存/);
  assert.equal(revised.owner, "采购部");
  item.method = "本企业按采购合同向供应商索取经核查报告。";
  assert.equal(supplier(draftPlan(scope, { year: 2026, previous })).method, item.method);
});

test("a new revision replaces the prior generated guidance without overriding an expert edit", () => {
  const previous = draftPlan(scope, { year: 2027 });
  const item = supplier(previous);
  item.method = "本年新购前体的实际值须有对应来源和生产年份的经核查报告；当前资料流程仅接收本年度声明。上年库存如有上年经核查报告和批次证据，可按库存规则另行核实。库存暂不作为本年新购声明直接计入；缺少合格实际值时使用欧盟默认值。";
  const revised = supplier(draftPlan(scope, { year: 2027, previous }));
  assert.match(revised.method, /按生产年份判断/);
  assert.match(revised.method, /没有时须逐条录入/);
});
