"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { draftPlan, editControl } = require("../monitoring-plan.js");
const { TOPICS, editAnnexItem, annexReadiness } = require("../monitoring-plan-annex.js");
const { planTemplateSuggestions } = require("../monitoring-plan-template.js");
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
  assert.match(suggestions.find((item) => item.number === 3).englishText, /72091690/);
  assert.match(suggestions.find((item) => item.number === 14).facts.join(" "), /Supplier A/);
  assert.ok(suggestions.every((item) => item.englishText.includes("[[")));
  assert.equal(annexReadiness(content).done, 1);
  editAnnexItem(content, 3, { applicability: "APPLICABLE", englishText: suggestions.find((item) => item.number === 3).englishText,
    basis: "Confirmed annual scope", evidence: "E-01" });
  assert.equal(annexReadiness(content).done, 1, "unresolved template markers cannot pass the review gate");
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
      englishText: "The operator and independent reviewer verified this project-specific monitoring method and boundary.",
      basis: "Site-specific decision", evidence: "Document E-01",
      diagramEvidenceId: number === 13 ? diagramId : "" });
  }
  assert.equal(annexReadiness(content).done, 22);
  editAnnexItem(content, 13, { diagramEvidenceId: "" });
  assert.deepEqual(annexReadiness(content).missing.map((row) => row.number), [13]);
});

test("new scope revisions preserve text but require renewed applicability and control review", () => {
  const previous = base();
  editAnnexItem(previous, 2, { applicability: "APPLICABLE", englishText: "Reviewed installation and process details." });
  const revised = draftPlan({ products: [{ id: "p1", name: "Steel", cnCode: "72091690", cbamMethod: "ACTUAL", precursors: [] }],
    facilities: [{ id: "f1", name: "Plant 1", location: "Foshan" }],
    links: [{ facilityId: "f1", productId: "p1", outsourced: [] }] }, { year: 2026, previous, scopeChanged: true });
  const item = revised.sections.find((section) => section.id === "annex").items[1];
  assert.equal(item.applicability, "UNDECIDED");
  assert.match(item.englishText, /Reviewed installation/);
  assert.ok(revised.sections.find((section) => section.id === "controls").items.every((control) => !control.reviewed));
});

test("formal English plan exports only a complete signed revision and embeds the controlled diagram", async () => {
  const content = base();
  for (const control of content.sections.find((section) => section.id === "controls").items) {
    editControl(content, control.key, { applicability: "APPLICABLE", procedure: "Reviewed site procedure with records",
      frequency: "Monthly", ownerRole: "Plant operator", record: "Controlled log" });
  }
  for (const [number, , , , conditional] of TOPICS) {
    if (number === 1) continue;
    editAnnexItem(content, number, { applicability: conditional ? "NOT_APPLICABLE" : "APPLICABLE",
      englishText: "The operator and independent reviewer verified this project-specific monitoring method and boundary.",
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
