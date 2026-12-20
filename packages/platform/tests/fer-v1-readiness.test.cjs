const test = require("node:test");
const assert = require("node:assert/strict");
const { FIELDS, TEXT_INPUTS, inventory, assessFerV1Readiness } = require("../fer-v1-readiness.js");

const facility = { recordId: "f", masterVersionId: "facility-v2", name: "常州工厂" };
const product = { recordId: "p", masterVersionId: "product-v3", name: "钢结构件", cnCode: "73089098", precursors: [] };
const fact = { dataItemCode: "PRODUCTION_T", facilityRecordId: "f", productRecordId: "p", outputBasis: "QUALIFIED_OUTPUT",
  value: "100", unit: "t", factVersionId: "fact-v4", evidenceSha256: "a".repeat(64), periodStart: "2026-01-01", periodEnd: "2026-12-31" };
const snapshot = (p = product, rows = [fact]) => ({ sha256: "c".repeat(64), content: { schemaVersion: 10, projectId: "project", serviceYear: 2026,
  scope: { facilities: [facility], products: [p], productionLinks: [{ productId: "p", facilityId: "f" }] }, inputs: rows } });
const report = (s) => assessFerV1Readiness({ tenantName: "测试钢厂", snapshot: s, facilityId: "f", productId: "p" });
const field = (result, key) => Object.values(result.bySheet).flatMap((sheet) => sheet.fields).find((item) => item.key === key);

test("the pinned V1.0 inventory covers every input and formula-output sheet", () => {
  assert.equal(inventory.templateSha256, "744194f601befd2cb0f5c086e7301e0d3713d9e315808854bf828a228772fc44");
  assert.equal(Object.keys(inventory.inputs).length, 11);
  assert.equal(Object.keys(inventory.outputs).length, 7);
  assert.equal(Object.values(inventory.inputs).reduce((sum, item) => sum + item.editableCellCount, 0), 82212);
  assert.ok(inventory.inputs.K_PrecursorAveraging.ranges.some((range) => range[3] === "other-editable"), "K inputs are not statically yellow");
  assert.deepEqual(new Set(FIELDS.map((item) => item.sheet)), new Set(Object.keys(inventory.inputs)));
  assert.equal(FIELDS.length, 37);
});

test("operator-entered English names and narrative fields have owners and version rules", () => {
  const keys = new Set(FIELDS.map((item) => item.key));
  assert.ok(TEXT_INPUTS.every((item) => keys.has(item.fieldKey) && item.language === "en"
    && item.characterSet === "A-Z a-z 0-9 . \\ - ' \" &" && item.responsibility.includes("具名确认") && item.versioned));
  for (const key of ["operator_identity", "installation_identity", "process_groups", "production_routes",
    "product_identity", "connected_installations", "unknown_origin_placeholders", "precursor_identity"]) {
    assert.ok(TEXT_INPUTS.some((item) => item.fieldKey === key), `${key} needs an English text-input contract`);
  }
});

test("simple steel sample shows evidence-backed fields and does not infer no precursors from an empty list", () => {
  const result = report(snapshot());
  assert.equal(result.reportKind, "OPERATOR_FER_DRAFT_READINESS");
  assert.equal(result.ready, false);
  assert.equal(result.mappingComplete, false);
  assert.equal(result.unreviewedEditableRanges, 1524);
  assert.ok(Object.values(result.bySheet).every((sheet) => sheet.rangeMappingReview === "PENDING"));
  assert.deepEqual([field(result, "report_year").status, field(result, "product_quantity").status], ["SOURCE_PRESENT", "REVIEW_REQUIRED"]);
  assert.equal(field(result, "product_quantity").refs[0].version, "fact-v4");
  assert.match(field(result, "precursor_identity").reason, /不能据空数组推定不适用/);
  assert.equal(result.outputs.Summary_4_goods, "WAITING_FOR_VERIFIED_INPUTS");
});

test("complex steel sample keeps supplier and year gaps visible, and unsupported raw quantities never pass", () => {
  const complex = { ...product, precursors: [{ cnCode: "72111900", sourcing: "PURCHASED", supplier: "上游钢厂", country: "China" }] };
  const result = report(snapshot(complex, [{ ...fact, factVersionId: null, evidenceSha256: null }]));
  assert.equal(result.ready, false);
  assert.equal(field(result, "product_quantity").status, "MISSING");
  assert.match(field(result, "precursor_identity").reason, /生产年份和库存批次仍待确认/);
  assert.equal(field(result, "precursor_values").status, "MISSING");
  assert.equal(field(result, "precursor_inventory").status, "MISSING");
});

test("a report without a selected facility and product cannot claim an unrelated production fact", () => {
  const result = assessFerV1Readiness({ snapshot: snapshot(), tenantName: "测试钢厂" });
  assert.equal(field(result, "product_quantity").status, "MISSING");
  assert.equal(result.ready, false);
});

test("an invalid snapshot or evidence digest cannot count as a traceable source", () => {
  const result = report({ ...snapshot(product, [{ ...fact, evidenceSha256: "not-a-digest" }]), sha256: "not-a-digest" });
  assert.equal(field(result, "report_year").status, "MISSING");
  assert.equal(field(result, "product_quantity").status, "MISSING");
});

test("not-applicable requires a year-matched, reviewed, evidenced decision and only applies to conditional fields", () => {
  const decision = { serviceYear: 2026, reviewerId: "reviewer-1", decisionVersion: "decision-v1",
    evidenceSha256: "b".repeat(64), reason: "设施无 PFC 排放源" };
  const result = assessFerV1Readiness({ snapshot: snapshot(), facilityId: "f", productId: "p",
    applicabilityDecisions: { pfc_emissions: decision, source_streams: decision,
      co2_transfer: { ...decision, serviceYear: 2025 } } });
  assert.equal(field(result, "pfc_emissions").status, "NOT_APPLICABLE");
  assert.equal(field(result, "pfc_emissions").refs[0].reviewerId, "reviewer-1");
  assert.equal(field(result, "source_streams").status, "MISSING");
  assert.equal(field(result, "co2_transfer").status, "MISSING");
  assert.equal(result.notApplicable, 1);
  assert.equal(result.ready, false);
});
