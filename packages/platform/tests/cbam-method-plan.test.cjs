const test = require("node:test");
const assert = require("node:assert/strict");
const { draftPlan } = require("../monitoring-plan.js");

test("default-only plan records declarant sources without installation controls", () => {
  const plan = draftPlan({ products: [{ id: "p", name: "钢结构件", cnCode: "73089098", cbamMethod: "EU_DEFAULT", country: "China", quantityTonnes: 100, precursors: [] }],
    facilities: [], links: [] }, { year: 2026 });
  assert.deepEqual(plan.sections.find((section) => section.id === "controls").items, []);
  assert.match(plan.sections.find((section) => section.id === "routes").lines[0], /欧盟默认值/);
  const declaration = plan.sections.find((section) => section.id === "data").items[0];
  assert.deepEqual(declaration.documents, ["报关单", "发运台账或申报数量凭证", "系统留存的欧盟默认值表版本"]);
  assert.deepEqual([declaration.dataItemCode, declaration.request], ["SCOPE_DOCUMENTS", true]);
});

test("a mixed portfolio keeps actual installation controls only for measured products", () => {
  const plan = draftPlan({ products: [
    { id: "default", name: "默认产品", cnCode: "73089098", cbamMethod: "EU_DEFAULT", country: "China", quantityTonnes: 100, precursors: [] },
    { id: "mixed", name: "实测产品", cnCode: "73083000", cbamMethod: "MIXED", precursors: [] }],
  facilities: [{ id: "f", name: "一厂", location: "上海", noFuelYear: "2026" }],
  links: [{ id: "ld", productId: "default", facilityId: "f", outsourced: [] }, { id: "lm", productId: "mixed", facilityId: "f", outsourced: [] }] }, { year: 2026 });
  assert.equal(plan.sections.find((section) => section.id === "controls").items.length, 8);
  assert.ok(plan.sections.find((section) => section.id === "data").items.some((item) => item.key === "default|EU_DEFAULT"));
});

test("precursor guidance follows production-year evidence and upgrades an old plan copy", () => {
  const content = { products: [{ id: "p", name: "钢结构件", cnCode: "73089098", cbamMethod: "MIXED",
    precursors: [{ cnCode: "72104900", sourcing: "PURCHASED", supplier: "甲", country: "中国" }] }],
  facilities: [{ id: "f", name: "一厂", location: "上海" }], links: [{ id: "l", productId: "p", facilityId: "f", outsourced: [] }] };
  const first = draftPlan(content, { year: 2026 });
  const method = first.sections.find((section) => section.id === "data").items.find((item) => item.dataItemCode === "PRECURSOR_SEE");
  assert.match(method.method, /前体实际值按生产年份判断/);
  assert.match(method.method, /期初外购库存按 2026 默认值/);
  assert.doesNotMatch(method.method, /上一年度的声明不能用于本年度/);
  method.method = "向供应商索取本年度经第三方核查的排放声明与核查报告；上一年度的声明不能用于本年度，没有时使用欧盟默认值。";
  const revised = draftPlan(content, { year: 2026, previous: first });
  assert.match(revised.sections.find((section) => section.id === "data").items.find((item) => item.dataItemCode === "PRECURSOR_SEE").method, /前体实际值按生产年份判断/);
  assert.match(draftPlan(content, { year: 2027 }).sections.find((section) => section.id === "data").items.find((item) => item.dataItemCode === "PRECURSOR_SEE").method, /没有时须逐条录入/);
});
