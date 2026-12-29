"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { draftPlan, editItem, editControl } = require("../monitoring-plan.js");
const { editAnnexItem, setAnnexParagraphCandidates } = require("../monitoring-plan-annex.js");
const { ledgerFormDrafts } = require("../monitoring-plan-ledger-forms.js");
const { expertReviewReadiness, confirmPlanUnit, editLedgerForm } = require("../monitoring-plan-review.js");

const scope = { products: [{ id: "product-1", name: "钢板", cnCode: "72085120" }],
  facilities: [{ id: "facility-1", name: "一厂", location: "上海" }],
  links: [{ productId: "product-1", facilityId: "facility-1" }] };

test("saving a chapter, data method, or control does not count as expert confirmation", () => {
  const content = draftPlan(scope, { year: 2026 });
  const data = content.sections.find((section) => section.id === "data").items[0];
  const control = content.sections.find((section) => section.id === "controls").items[0];
  assert.equal(expertReviewReadiness(content).done, 0);
  assert.equal(confirmPlanUnit(content, "data", data.key), null);
  editItem(content, data.key, { source: "生产系统逐批记录", check: "与成品入库单逐批核对", owner: "生产主管" });
  editControl(content, control.key, { applicability: "APPLICABLE", procedure: "逐月检查计量读数及异常", frequency: "每月", ownerRole: "计量主管", record: "计量记录" });
  editAnnexItem(content, 2, { applicability: "APPLICABLE", chineseText: "一厂按批次记录钢板产量，并将生产记录与成品入库单核对，异常由生产主管调查并在月度对账表中记录处理结论。",
    basis: "现场流程核对", evidence: "生产记录 E-01" });
  assert.equal(expertReviewReadiness(content).done, 0);
  assert.ok(confirmPlanUnit(content, "data", data.key));
  assert.ok(confirmPlanUnit(content, "control", control.key));
  assert.ok(confirmPlanUnit(content, "chapter", 2));
  assert.equal(expertReviewReadiness(content).done, 3);
  editItem(content, data.key, { check: "与成品入库单及库存变化逐批核对" });
  assert.equal(expertReviewReadiness(content).done, 2, "changing a data method reopens that method's confirmation");
});

test("ledger fields are editable, and confirmation requires confirmed related methods", () => {
  const content = draftPlan(scope, { year: 2026 });
  const form = ledgerFormDrafts(content).find((row) => row.code === "M4");
  assert.ok(form);
  assert.equal(confirmPlanUnit(content, "ledger", form.key), null);
  const fields = "设施\n生产批次\n合格产量\n复核人";
  assert.equal(editLedgerForm(content, form.key, fields)?.fields.length, 4);
  assert.equal(ledgerFormDrafts(content).find((row) => row.key === form.key).fields.length, 4);
  for (const item of content.sections.find((section) => section.id === "data").items.filter((row) => row.facilityId === form.facilityId && form.dataCodes.includes(row.dataItemCode))) {
    editItem(content, item.key, { source: "生产系统与仓库系统", check: "按批次与库存变化对账", owner: "生产主管" });
    assert.ok(confirmPlanUnit(content, "data", item.key));
  }
  assert.ok(confirmPlanUnit(content, "ledger", form.key));
  assert.equal(ledgerFormDrafts(content).find((row) => row.key === form.key).confirmed, true);
  assert.equal(editLedgerForm(content, form.key, "设施\n月份"), null, "too few fields are rejected");
  editLedgerForm(content, form.key, "设施\n生产批次\n合格产量");
  assert.equal(ledgerFormDrafts(content).find((row) => row.key === form.key).confirmed, false);
});

test("paragraph links are explicit and are cleared when the formal wording changes", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 2, { applicability: "APPLICABLE", chineseText: "第一段说明生产工艺。\n第二段说明计量方法。",
    basis: "现场流程核对", evidence: "E-01" });
  const chapter = content.sections.find((section) => section.id === "annex").items.find((row) => row.number === 2);
  assert.equal(setAnnexParagraphCandidates(content, 2, 2, ["candidate-1"]), null);
  assert.ok(setAnnexParagraphCandidates(content, 2, 1, ["candidate-1"]));
  assert.deepEqual(chapter.paragraphCandidateIds["1"], ["candidate-1"]);
  editAnnexItem(content, 2, { basis: "补充核对" });
  assert.deepEqual(chapter.paragraphCandidateIds["1"], ["candidate-1"], "basis edit does not erase a paragraph link");
  editAnnexItem(content, 2, { chineseText: "第一段说明生产工艺。\n第二段改为新的计量方法。" });
  assert.deepEqual(chapter.paragraphCandidateIds, {}, "changed wording invalidates every paragraph link");
});
