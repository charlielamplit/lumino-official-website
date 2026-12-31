"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { draftPlan, editControl } = require("../monitoring-plan.js");
const { TOPICS, editAnnexItem, annexReadiness } = require("../monitoring-plan-annex.js");
const { planTemplateSuggestions } = require("../monitoring-plan-template.js");
const { ledgerFormDrafts } = require("../monitoring-plan-ledger-forms.js");
const { processFlowDraft, withFlowProposal } = require("../monitoring-plan-flow.js");
const { monitoringPlanDocument } = require("../monitoring-plan-document.js");

const diagramId = "12345678-1234-1234-1234-123456789abc";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==", "base64");
const base = () => draftPlan({
  products: [{ id: "p1", name: "Steel", cnCode: "72091690", cbamMethod: "ACTUAL", precursors: [] }],
  facilities: [{ id: "f1", name: "Plant 1", location: "Foshan" }],
  links: [{ facilityId: "f1", productId: "p1", outsourced: [] }],
}, { year: 2026 });

test("confirmed scope produces 21 reviewable chapter templates without completing a plan", () => {
  const scope = { products: [{ id: "p1", name: "Cold rolled steel", cnCode: "72091690", cbamMethod: "ACTUAL",
    precursors: [{ cnCode: "72083900", supplier: "Supplier A" }] }],
  facilities: [{ id: "f1", name: "Plant 1", location: "Foshan" }],
  links: [{ facilityId: "f1", productId: "p1", processSummary: "Cold rolling", outsourced: [] }] };
  const content = draftPlan(scope, { year: 2026 });
  const suggestions = planTemplateSuggestions(scope, content);
  assert.equal(suggestions.length, 21);
  assert.match(suggestions.find((item) => item.number === 3).chineseText, /72091690/);
  assert.match(suggestions.find((item) => item.number === 14).facts.join(" "), /Supplier A/);
  assert.match(suggestions.find((item) => item.number === 20).chineseText, /Plant 1.*Cold rolled steel/);
  const quality = suggestions.find((item) => item.number === 22).chineseText;
  assert.match(quality, /Plant 1/);
  assert.match(quality, /地磅编号|表计编号/);
  assert.match(quality, /采购、入库、领用、退料/);
  assert.doesNotMatch(quality, /建议/);
  assert.ok(suggestions.every((item) => item.chineseText.includes("[[")));
  assert.equal(annexReadiness(content).done, 1);
  editAnnexItem(content, 3, { applicability: "APPLICABLE", chineseText: suggestions.find((item) => item.number === 3).chineseText,
    basis: "Confirmed annual scope", evidence: "E-01" });
  assert.equal(annexReadiness(content).done, 1, "unresolved template markers cannot pass the review gate");
});

test("ledger forms follow actual data chains and leave unverified equipment unclaimed", () => {
  const content = draftPlan({ products: [{ id: "p1", name: "Steel", cnCode: "72091690", cbamMethod: "ACTUAL",
    precursors: [{ cnCode: "72083900", sourcing: "PURCHASED", supplier: "Supplier A" }] }],
  facilities: [{ id: "f1", name: "Plant 1", location: "Foshan" }],
  links: [{ facilityId: "f1", productId: "p1", outsourced: [] }] }, { year: 2026 });
  const forms = ledgerFormDrafts(content);
  assert.ok(forms.some((form) => form.code === "M1" && form.fields.includes("称重/验收凭证")));
  assert.ok(forms.some((form) => form.code === "M7" && form.fields.includes("仪表/地磅编号")));
  assert.ok(forms.some((form) => form.code === "M8" && form.fields.includes("差异及原因")));
  assert.ok(!forms.some((form) => form.code === "M5"), "no outsourced records without an outsourced route");
  assert.ok(!forms.some((form) => form.code === "M9"), "no traded goods form without a matching scope item");
  assert.equal(forms.find((form) => form.code === "M7").sources.length, 0);
});

test("process sketch follows the confirmed facility-product links without adding meter claims", () => {
  const routes = processFlowDraft({ products: [{ id: "p1", name: "冷轧钢板", cnCode: "72091690",
    precursors: [{ cnCode: "72083900", supplier: "甲钢厂" }] }],
  facilities: [{ id: "f1", name: "一厂", location: "佛山" }],
  links: [{ facilityId: "f1", productId: "p1", processSummary: "冷轧、检验", outsourced: [] }] });
  assert.equal(routes.length, 1);
  assert.equal(routes[0].process, "冷轧、检验");
  assert.equal(routes[0].precursors[0].cnCode, "72083900");
  assert.ok(!Object.hasOwn(routes[0], "meters"));
});

test("a cited Agent route becomes visible only for its matching scope link", () => {
  const routes = processFlowDraft({ products: [{ id: "p1", name: "镀锌板", precursors: [] }],
    facilities: [{ id: "f1", name: "一厂" }], links: [{ id: "l1", facilityId: "f1", productId: "p1", outsourced: [] }] });
  const candidates = [{ id: "c1", filename: "物料清单.xlsx", sourceRef: "S1R4" }];
  const proposal = [{ linkId: "l1", steps: [
    { label: "一厂冷轧", location: "INSIDE", candidateIds: ["c1"] },
    { label: "外发热镀锌", location: "OUTSIDE", candidateIds: ["c1"] }] }];
  const shown = withFlowProposal(routes, proposal, candidates);
  assert.deepEqual(shown[0].steps.map((step) => step.label), ["一厂冷轧", "外发热镀锌"]);
  assert.equal(shown[0].steps[1].sources[0], "物料清单.xlsx · S1R4");
  assert.equal(shown[0].proposal, true);
  assert.deepEqual(withFlowProposal(routes, [{ ...proposal[0], linkId: "another" }], candidates), routes);
  assert.deepEqual(withFlowProposal(routes, proposal, []), routes, "uncited steps cannot be displayed as sourced facts");
});

test("22 plan sections require a project decision and a controlled boundary diagram", () => {
  const content = base();
  assert.equal(content.version, 3);
  assert.equal(content.sections.find((section) => section.id === "annex").items.length, 22);
  assert.equal(annexReadiness(content).done, 1);
  assert.equal(editAnnexItem(content, 2, { applicability: "NOT_APPLICABLE" }), null);
  for (const control of content.sections.find((section) => section.id === "controls").items) {
    editControl(content, control.key, { applicability: "APPLICABLE", procedure: "Reviewed site procedure with records",
      frequency: "Monthly", ownerRole: "Plant operator", record: "Controlled log" });
  }
  for (const [number, , , , conditional] of TOPICS) {
    if (number === 1) continue;
    editAnnexItem(content, number, { applicability: conditional ? "NOT_APPLICABLE" : "APPLICABLE",
      chineseText: "企业与独立复核人员已核对本项目实际的监测方法、适用边界和原始记录，并确认其适用性。",
      basis: "Site-specific decision", evidence: "Document E-01",
      diagramEvidenceId: number === 13 ? diagramId : "" });
  }
  assert.equal(annexReadiness(content).done, 22);
  editAnnexItem(content, 13, { diagramEvidenceId: "" });
  assert.deepEqual(annexReadiness(content).missing.map((row) => row.number), [13]);
});

test("new scope revisions preserve text, reopen conditional applicability and control review", () => {
  const previous = base();
  editAnnexItem(previous, 2, { applicability: "APPLICABLE", chineseText: "已核对装置和工艺详情，范围变化后须重新判断适用性。" });
  const revised = draftPlan({ products: [{ id: "p1", name: "Steel", cnCode: "72091690", cbamMethod: "ACTUAL", precursors: [] }],
    facilities: [{ id: "f1", name: "Plant 1", location: "Foshan" }],
    links: [{ facilityId: "f1", productId: "p1", outsourced: [] }] }, { year: 2026, previous, scopeChanged: true });
  const item = revised.sections.find((section) => section.id === "annex").items[1];
  assert.equal(item.applicability, "APPLICABLE", "mandatory chapter remains applicable after a scope change");
  assert.equal(revised.sections.find((section) => section.id === "annex").items.find((row) => row.number === 5).applicability, "UNDECIDED");
  assert.match(item.chineseText, /已核对装置/);
  assert.ok(revised.sections.find((section) => section.id === "controls").items.every((control) => !control.reviewed));
});

test("legacy English plan exports only a complete signed revision and embeds the controlled diagram", async () => {
  const content = base();
  delete content.languageWorkflow;
  for (const control of content.sections.find((section) => section.id === "controls").items) {
    editControl(content, control.key, { applicability: "APPLICABLE", procedure: "Reviewed site procedure with records",
      frequency: "Monthly", ownerRole: "Plant operator", record: "Controlled log" });
  }
  for (const [number, , , , conditional] of TOPICS) {
    if (number === 1) continue;
    editAnnexItem(content, number, { applicability: conditional ? "NOT_APPLICABLE" : "APPLICABLE",
      englishText: "The operator and reviewer verified this project specific method, boundary and records.",
      basis: "Site-specific decision", evidence: "Document E-01", diagramEvidenceId: number === 13 ? diagramId : "" });
  }
  const plan = { status: "SIGNED", current: true, revision: 1, content, contentSha256: "a".repeat(64),
    preparedBy: "Expert", reviewedBy: "Reviewer", publishedBy: "Reviewer", decidedBy: "Operator" };
  await assert.rejects(monitoringPlanDocument({ ...plan, status: "DRAFT" }, 2026, "Operator", { bytes: png }), /已签收/);
  const file = await monitoringPlanDocument(plan, 2026, "Operator", { bytes: png, media_type: "image/png", filename: "boundary.png", sha256: "b".repeat(64) });
  assert.equal(file.contentType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(file.bytes.subarray(0, 4).toString("hex"), "504b0304");
  assert.ok(file.bytes.length > 10000);
});

test("Chinese first plan exports the signed Chinese confirmation copy", async () => {
  const content = base();
  assert.equal(content.languageWorkflow, "ZH_FIRST");
  assert.equal(editAnnexItem(content, 2, { applicability: "APPLICABLE", englishText: "English first" }), null);
  for (const control of content.sections.find((section) => section.id === "controls").items) {
    editControl(content, control.key, { applicability: "APPLICABLE", procedure: "核对过现场台账与责任岗位",
      frequency: "每月", ownerRole: "设施管理员", record: "受控台账" });
  }
  for (const [number, , , , conditional] of TOPICS) {
    if (number === 1) continue;
    editAnnexItem(content, number, { applicability: conditional ? "NOT_APPLICABLE" : "APPLICABLE",
      chineseText: "企业和复核人员已核对本项目实际监测方法、生产边界与对应原始记录。仍须按每项具体证据核对适用性和执行情况。",
      basis: "现场资料和法规依据", evidence: "原件 E-01", diagramEvidenceId: number === 13 ? diagramId : "" });
  }
  const file = await monitoringPlanDocument({ status: "SIGNED", current: true, revision: 2, content,
    contentSha256: "a".repeat(64) }, 2026, "企业", { bytes: png, media_type: "image/png", filename: "boundary.png", sha256: "b".repeat(64) });
  assert.match(file.filename, /zh-confirmed/);
  assert.equal(file.bytes.subarray(0, 4).toString("hex"), "504b0304");
  const { unzipSync } = require("fflate");
  const bilingual = { planId: "plan-2", status: "APPROVED", reviewedBy: "独立复核员", reviewedAt: "2026-12-27T00:00:00Z",
    translationSha256: "c".repeat(64), translations: Object.fromEntries(TOPICS.filter(([number]) => number !== 1).map(([number]) => [number, {
      englishText: `The operator verified the monitoring method and controlled evidence for chapter ${number}.`,
      englishBasis: "Site records and applicable rules were checked." }])) };
  const signed = { id: "plan-2", status: "SIGNED", current: true, revision: 2, content, contentSha256: "a".repeat(64) };
  const diagram = { bytes: png, media_type: "image/png", filename: "boundary.png", sha256: "b".repeat(64) };
  await assert.rejects(monitoringPlanDocument(signed, 2026, "企业", diagram, bilingual), /附表/,
    "reviewed chapters alone cannot produce a complete bilingual document");
  const { appendixDeliveryProgress } = require("../monitoring-plan-bilingual.js");
  bilingual.translations.appendices = Object.fromEntries(appendixDeliveryProgress({}, content).missing.map((key) => [key, {
    englishTitle: `Reviewed ${key} appendix`, englishText: "Reviewed English appendix text corresponding to the signed Chinese source and its records.",
  }]));
  const paired = await monitoringPlanDocument(signed, 2026, "企业", diagram, bilingual);
  assert.match(paired.filename, /zh-en-reviewed/);
  const xml = Buffer.from(unzipSync(paired.bytes)["word/document.xml"]).toString("utf8");
  assert.match(xml, /企业和复核人员已核对本项目/);
  assert.match(xml, /The operator verified the monitoring method/);
  assert.match(xml, /Reviewed English appendix text/);
  assert.match(xml, /适用性 \/ Applicability/);
  assert.match(xml, /Translation SHA-256/);
  const english = await monitoringPlanDocument(signed, 2026, "Operator", diagram, bilingual, true);
  assert.match(english.filename, /en-reviewed\.docx$/);
  const englishXml = Buffer.from(unzipSync(english.bytes)["word/document.xml"]).toString("utf8");
  assert.match(englishXml, /Appendix A · Data sources and methods/);
  assert.match(englishXml, /Reviewed English appendix text/);
  assert.doesNotMatch(englishXml, /企业和复核人员已核对本项目/);
  assert.doesNotMatch(englishXml, /译文复核/);
});
