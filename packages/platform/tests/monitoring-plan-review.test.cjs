"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { draftPlan, editItem, editControl } = require("../monitoring-plan.js");
const { editAnnexItem, setAnnexParagraphCandidates } = require("../monitoring-plan-annex.js");
const { ledgerFormDrafts } = require("../monitoring-plan-ledger-forms.js");
const { expertReviewReadiness, chapterReviewStatus, confirmPlanUnit, acceptCompletePlanOnSubmit, editLedgerForm } = require("../monitoring-plan-review.js");

const scope = { products: [{ id: "product-1", name: "钢板", cnCode: "72085120" }],
  facilities: [{ id: "facility-1", name: "一厂", location: "上海" }],
  links: [{ productId: "product-1", facilityId: "facility-1" }] };

test("chapter review explains the same blockers that prevent approval", () => {
  const content = draftPlan(scope, { year: 2026 });
  const initial = chapterReviewStatus(content, 2);
  assert.equal(initial.canAccept, false);
  assert.match(initial.blockers.join("；"), /保存中文正式正文/);
  assert.match(initial.blockers.join("；"), /判断依据/);
  assert.match(initial.blockers.join("；"), /证据编号/);
  assert.equal(confirmPlanUnit(content, "chapter", 2), null);
  editAnnexItem(content, 2, { chineseText: "一厂按批次记录钢板产量，并将生产记录与成品入库单核对，异常由生产主管调查并在月度对账表中记录处理结论。",
    basis: "现场流程核对", evidence: "生产记录 E-01" });
  assert.deepEqual(chapterReviewStatus(content, 2).blockers, []);
  assert.equal(chapterReviewStatus(content, 2).canAccept, true);
  assert.ok(confirmPlanUnit(content, "chapter", 2));
  assert.equal(chapterReviewStatus(content, 2).canAccept, false);
  assert.equal(chapterReviewStatus(content, 2).confirmed, true);
  assert.match(chapterReviewStatus(content, 7).blockers.join("；"), /数据方法|关联台账/);
  assert.match(chapterReviewStatus(content, 13).blockers.join("；"), /受控边界图/);
  assert.match(chapterReviewStatus(content, 22).blockers.join("；"), /逐设施质量控制/);
});

test("whole-plan submission accepts complete control proposals without per-control clicks", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 22, { chineseText: "逐设施执行计量、数据流、权限、职责、内部复核、纠正、外包和记录版本控制，并保存责任岗位、执行频次及原始留痕。",
    basis: "已核对设施控制程序", evidence: "受控记录 E-22" });
  const controls = content.sections.find((section) => section.id === "controls").items;
  controls.forEach((row) => Object.assign(row, { applicability: "APPLICABLE", procedure: "每月核对实际原始记录并登记差异", frequency: "每月",
    ownerRole: "计量主管", record: "受控台账", reviewed: false, confirmed: false }));
  const status = chapterReviewStatus(content, 22);
  assert.equal(status.canAccept, true);
  const accepted = acceptCompletePlanOnSubmit(content);
  assert.equal(accepted.acceptedControls.length, controls.length);
  assert.ok(accepted.acceptedChapters.includes(22));
  assert.ok(controls.every((row) => row.reviewed && row.confirmed));
});

test("chapter 22 preflight identifies the one incomplete control before submission", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 22, { chineseText: "逐设施执行计量、数据流、权限、职责、内部复核、纠正、外包和记录版本控制，并保存责任岗位、执行频次及原始留痕。",
    basis: "已核对设施控制程序", evidence: "受控记录 E-22" });
  const controls = content.sections.find((section) => section.id === "controls").items;
  controls.forEach((row) => Object.assign(row, { applicability: "APPLICABLE", procedure: "每月核对实际原始记录并登记差异", frequency: "每月",
    ownerRole: "计量主管", record: "受控台账", reviewed: false, confirmed: false }));
  controls[0].record = "";
  const status = chapterReviewStatus(content, 22);
  assert.equal(status.canAccept, false);
  assert.match(status.blockers.join("；"), new RegExp(`逐设施质量控制（1/${controls.length} 项待审核或补齐）`));
  assert.ok(acceptCompletePlanOnSubmit(content).blockedChapters.some((row) => row.number === 22));
});

test("whole-plan submission accepts complete chapters without individual approval clicks", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 2, { chineseText: "一厂按批次记录钢板产量，并将生产记录与成品入库单核对，异常由生产主管调查并在月度对账表中记录处理结论。",
    basis: "现场流程核对", evidence: "生产记录 E-01" });
  const result = acceptCompletePlanOnSubmit(content);
  assert.deepEqual(result.acceptedChapters, [2]);
  assert.equal(result.readiness.chapters.done, 1);
  assert.ok(result.blockedChapters.some((row) => row.number === 3 && row.blockers.length));
  assert.equal(content.sections.find((section) => section.id === "annex").items.find((row) => row.number === 2).confirmed, true);
});

test("whole-plan submission rejects stale approved content and refreshes complete related details", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 2, { chineseText: "一厂按批次记录钢板产量，并将生产记录与成品入库单核对，异常由生产主管调查并在月度对账表中记录处理结论。",
    basis: "现场流程核对", evidence: "生产记录 E-01" });
  confirmPlanUnit(content, "chapter", 2);
  const chapter = content.sections.find((section) => section.id === "annex").items.find((row) => row.number === 2);
  chapter.evidence = "";
  const result = acceptCompletePlanOnSubmit(content);
  assert.equal(result.blockedChapters.find((row) => row.number === 2).confirmed, true);
  assert.match(result.blockedChapters.find((row) => row.number === 2).blockers.join("；"), /证据编号/);
});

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

test("one explicit chapter approval confirms complete related methods, ledgers and controls atomically", () => {
  const content = draftPlan(scope, { year: 2026 });
  const chapters = content.sections.find((section) => section.id === "annex").items;
  const methods = content.sections.find((section) => section.id === "data").items;
  const controls = content.sections.find((section) => section.id === "controls").items;
  const body = "已核对本项目实际的数据流、计量系统、原始记录、交叉对账和责任岗位，并与设施监测边界及年度产品范围逐项对应。";
  for (const number of [7, 22]) editAnnexItem(content, number, { chineseText: body, basis: "已核对设施程序与原件", evidence: "受控记录 E-01" });
  assert.equal(confirmPlanUnit(content, "chapter", 7), null);
  assert.equal(methods.filter((row) => row.confirmed).length, 0, "failed chapter approval changes no related unit");
  for (const row of methods) editItem(content, row.key, { source: "企业生产系统和原始台账", check: "每月与独立原件交叉核对", owner: "生产主管" });
  assert.ok(confirmPlanUnit(content, "chapter", 7));
  assert.ok(methods.every((row) => row.confirmed));
  assert.ok(ledgerFormDrafts(content).every((row) => row.confirmed));
  assert.equal(confirmPlanUnit(content, "chapter", 22), null);
  assert.ok(controls.every((row) => !row.confirmed));
  for (const row of controls) editControl(content, row.key, { applicability: "APPLICABLE", procedure: "每月核对表计和原始记录", frequency: "每月", ownerRole: "计量主管", record: "受控台账" });
  assert.ok(confirmPlanUnit(content, "chapter", 22));
  assert.ok(controls.every((row) => row.confirmed));
  assert.equal(expertReviewReadiness(content).chapters.done, 2);
  editLedgerForm(content, ledgerFormDrafts(content)[0].key, "设施\n期间\n数量\n复核人");
  assert.equal(chapters.find((row) => row.number === 7).confirmed, false, "ledger edits reopen the chapter");
  assert.equal(chapters.find((row) => row.number === 22).confirmed, true);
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
