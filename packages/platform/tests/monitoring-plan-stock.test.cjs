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
  assert.match(first, /期初自产库存须另核实/);
  assert.match(later, /上年经核查报告和批次证据/);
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
