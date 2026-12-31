"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { itemLineage, businessBalances } = require("../monitoring-lineage.js");

const project = { id: "p", year: 2026 };
const plan = { id: "plan-1", revision: 2, contentSha256: "plan-sha", status: "SIGNED", current: true };
const item = { key: "f-1|PRECURSOR_T", dataItemCode: "PRECURSOR_T", facilityId: "f-1", request: true };
const request = (id, facilityId) => ({ id, projectId: "p", kind: "material_request", dataItemCode: "PRECURSOR_T", facilityId });
const file = (id, requestId) => ({ id, projectId: "p", materialRequestId: requestId, filename: `${id}.pdf`, version: 1, sha256: `${id}-sha` });
const fact = (id, evidenceId, facilityRecordId = "f-1") => ({ id, versionId: `${id}-v1`, evidenceId, facilityRecordId,
  dataItemCode: "PRECURSOR_T", outputBasis: "ISSUED_QUANTITY", rawValue: "10", rawUnit: "t", confirmedBy: "张数据员" });

test("raw and finished ledgers preserve separate event meanings and never treat missing as zero", () => {
  const value = (recordType, quantityT, extra = {}) => ({ id: recordType, projectId: "p", planId: "plan-1",
    facilityRecordId: "f-1", recordType, values: [{ id: `${recordType}-value`, subjectKey: "precursor-1",
      batchRef: "B-01", occurredOn: "2026-01-31", quantityT }], ...extra });
  const opening = value("OPENING_STOCK", "10.000000");
  const receipt = value("RECEIPT", "5.000000");
  const issue = value("ISSUE", "12.000000");
  const partial = businessBalances([opening, receipt, issue], { projectId: "p", planId: "plan-1" });
  assert.equal(partial[0].status, "INCOMPLETE");
  assert.equal(partial[0].differenceT, null);
  assert.deepEqual(partial[0].missing, ["RETURN", "SCRAP", "CLOSING_STOCK"]);
  const complete = [opening, receipt, issue, value("RETURN", "0"), value("SCRAP", "0"), value("CLOSING_STOCK", "3")];
  assert.equal(businessBalances(complete)[0].status, "READY_FOR_REVIEW");
  const splitReceipts = [opening, { ...receipt, id: "second-receipt", values: [{ ...receipt.values[0], id: "second-value", quantityT: "2" }] },
    { ...receipt, values: [{ ...receipt.values[0], quantityT: "3" }] }, issue,
    value("RETURN", "0"), value("SCRAP", "0"), value("CLOSING_STOCK", "3")];
  assert.equal(businessBalances(splitReceipts)[0].status, "READY_FOR_REVIEW", "several receipts in one batch are summed");
  assert.equal(businessBalances(splitReceipts)[0].events.RECEIPT.sources.length, 2);
  assert.equal(businessBalances([...complete.slice(0, -1), value("CLOSING_STOCK", "2.5")])[0].differenceT, "0.500000");
  assert.equal(businessBalances([...complete.slice(0, -1), value("CLOSING_STOCK", "3", { replaced: true })])[0].status, "INCOMPLETE");
  const finished = [value("FINISHED_OPENING_STOCK", "0"), value("FINISHED_RECEIPT", "10"),
    value("FINISHED_DISPATCH", "8"), value("FINISHED_CLOSING_STOCK", "2"), value("CUSTOMS_EXPORT", "6")];
  assert.equal(businessBalances(finished)[0].status, "READY_FOR_REVIEW");
  assert.equal(businessBalances([...finished.slice(0, -1), value("CUSTOMS_EXPORT", "9")])[0].exportOverDispatch, true);
});

test("lineage distinguishes original, candidate, confirmed fact, binding, pinned snapshot and reviewed estimate", () => {
  const row = fact("fact-1", "file-1");
  const data = { records: [request("r1", "f-1"), request("r2", "f-2")],
    evidence: [file("file-1", "r1"), file("file-2", "r2")],
    assets: [{ evidenceId: "file-1", versionId: "asset-v1", revision: 1 }],
    usage: { candidates: [], facts: [row, fact("fact-2", "file-2", "f-2")], voidedFacts: [] },
    cbam: [{ projectId: "p", bindings: [{ id: "binding-1", factVersionId: row.versionId, ...row }],
      snapshots: [{ id: "snapshot-1", revision: 3, current: true, monitoringPlan: { id: "plan-1", revision: 2, sha256: "plan-sha" },
        inputs: [{ factVersionId: row.versionId, facilityRecordId: "f-1", dataItemCode: "PRECURSOR_T", outputBasis: "ISSUED_QUANTITY" }] }],
      estimate: { id: "estimate-1", sha256: "estimate-sha" }, review: { current: true } }] };
  const result = itemLineage(data, project, plan, item);
  assert.equal(result.status, "REVIEWED_RESULT");
  assert.deepEqual(result.counts, { requests: 1, files: 1, supportingFiles: 0, candidates: 0, facts: 1, bound: 1, frozen: 1, voided: 0, previousVersions: 0, historicalFiles: 0 });
  assert.equal(result.files[0].assetVersionId, "asset-v1");
  assert.equal(result.files[0].facts[0].inSnapshot, true);
  assert.equal(result.snapshot.matchesPlan, true);
  assert.deepEqual(result.requests.map(({ id, status, factCount }) => [id, status, factCount]), [["r1", "IN_SNAPSHOT", 1]]);

  const pending = { ...data, usage: { ...data.usage, candidates: [{ id: "candidate-1", evidenceId: "file-1", facilityRecordId: "f-1",
    dataItemCode: "PRECURSOR_T", outputBasis: "ISSUED_QUANTITY" }] } };
  assert.equal(itemLineage(pending, project, plan, item).status, "NEEDS_REVIEW");
  const old = { ...data, cbam: [{ ...data.cbam[0], snapshots: [{ ...data.cbam[0].snapshots[0], current: false }] }] };
  assert.equal(itemLineage(old, project, plan, item).status, "SNAPSHOT_STALE");
  const unpinned = { ...data, cbam: [{ ...data.cbam[0], snapshots: [{ ...data.cbam[0].snapshots[0], monitoringPlan: null }] }] };
  assert.equal(itemLineage(unpinned, project, plan, item).status, "PLAN_UNPINNED");
});

test("plan-only business flows do not borrow a nearby emissions fact or claim completion", () => {
  const data = { records: [request("r1", "f-1")], evidence: [file("file-1", "r1")],
    usage: { facts: [fact("fact-1", "file-1")], candidates: [] }, cbam: [] };
  for (const code of ["RAW_BALANCE", "OUTSOURCED_MOVEMENT", "ELECTRICITY_FLOW"]) {
    const result = itemLineage(data, project, plan, { ...item, key: `f-1|${code}`, dataItemCode: code, request: false });
    assert.equal(result.status, "PLAN_ONLY");
    assert.equal(result.counts.facts, 0);
  }
  const receipt = itemLineage(data, project, plan, { ...item, key: "f-1|RAW_RECEIPT", dataItemCode: "RAW_RECEIPT", request: false });
  assert.equal(receipt.status, "PLAN_ONLY");
  assert.equal(receipt.counts.facts, 0, "an issue quantity is not a receipt quantity");
});

test("support collection shows missing and uploaded originals without confirming quantities", () => {
  const supportItem = { ...item, key: "f-1|RAW_RECEIPT", dataItemCode: "RAW_RECEIPT", request: true };
  const supportRequest = { ...request("support-r1", "f-1"), dataItemCode: "RAW_RECEIPT", period: "2026" };
  const before = itemLineage({ records: [supportRequest], evidence: [], usage: { facts: [], candidates: [] } }, project, plan, supportItem);
  assert.equal(before.status, "NOT_COLLECTED");
  const uploaded = itemLineage({ records: [supportRequest], evidence: [file("receipt-file", "support-r1")],
    usage: { facts: [], candidates: [] } }, project, plan, supportItem);
  assert.equal(uploaded.status, "UPLOADED");
  assert.equal(uploaded.counts.facts, 0);
  assert.equal(uploaded.requests[0].status, "UPLOADED");
});

test("one facility outsourcing pack cannot prove every outsourced route", () => {
  const outsourcing = { ...item, key: "f-1|OUTSOURCED_MOVEMENT|product-1|GALVANIZING|丁镀锌厂",
    dataItemCode: "OUTSOURCED_MOVEMENT", request: true };
  const movementRequest = { ...request("movement-r1", "f-1"), dataItemCode: "OUTSOURCED_MOVEMENT", period: "2026" };
  const data = { records: [movementRequest], evidence: [file("movement-file", "movement-r1")],
    usage: { facts: [], candidates: [] } };
  assert.equal(itemLineage(data, project, plan, outsourcing).status, "NEEDS_LINK");
  const linked = { ...data, monitoringDataEvidence: [{ id: "link-1", projectId: "p", planId: plan.id,
    itemKey: outsourcing.key, evidenceId: "movement-file", recordType: "OUTSOURCE_SEND" }] };
  assert.equal(itemLineage(linked, project, plan, outsourcing).status, "SUPPORTING_FILES");
  const stale = itemLineage(linked, project, { ...plan, current: false }, outsourcing);
  assert.equal(stale.counts.supportingFiles, 0, "a stale plan keeps original history but cannot call it current support");
});

test("an unrelated snapshot cannot make a missing supplier declaration look stale", () => {
  const declaration = { ...item, key: "f-1|PRECURSOR_SEE", dataItemCode: "PRECURSOR_SEE" };
  const data = { records: [], evidence: [], usage: { candidates: [], facts: [] },
    cbam: [{ projectId: "p", snapshots: [{ id: "old", current: false, inputs: [], monitoringPlan: null }] }] };
  assert.equal(itemLineage(data, project, plan, declaration).status, "NOT_COLLECTED");
});

test("request periods stay separate when one quarter has no evidence", () => {
  const data = { records: [{ ...request("r2", "f-1"), period: "2026-Q2" }, { ...request("r1", "f-1"), period: "2026-Q1" }],
    evidence: [file("file-1", "r1")], usage: { candidates: [], facts: [fact("fact-1", "file-1")] }, cbam: [] };
  const result = itemLineage(data, project, plan, item);
  assert.deepEqual(result.requests.map(({ period, status }) => [period, status]),
    [["2026-Q1", "CONFIRMED"], ["2026-Q2", "NOT_COLLECTED"]]);
  assert.deepEqual(result.periodGaps.map(({ period }) => period), ["2026-Q2"]);
});

test("existing fuel facts remain visible without claiming a complete plan collection rule", () => {
  const fuelItem = { ...item, key: "f-1|FUEL", dataItemCode: null, request: false };
  const fuelFact = { ...fact("fuel-1", "fuel-file"), dataItemCode: "NATURAL_GAS_NM3", outputBasis: null };
  const data = { records: [{ ...request("fuel-request", "f-1"), dataItemCode: "NATURAL_GAS_NM3" }],
    evidence: [file("fuel-file", "fuel-request")], usage: { candidates: [], facts: [fuelFact] }, cbam: [] };
  const result = itemLineage(data, project, plan, fuelItem);
  assert.equal(result.status, "SUPPORTING_FACTS");
  assert.equal(result.counts.facts, 1);
});

test("voided and superseded evidence stays visible without counting as current", () => {
  const old = { ...file("file-old", "r1") };
  const current = { ...file("file-new", "r1"), supersedesEvidenceId: "file-old" };
  const data = { records: [request("r1", "f-1")], evidence: [old, current],
    usage: { candidates: [], facts: [fact("fact-old", "file-old")], voidedFacts: [
      { projectId: "p", facilityRecordId: "f-1", dataItemCode: "PRECURSOR_T", outputBasis: "ISSUED_QUANTITY", factId: "fact-void" }],
    factVersions: [{ factId: "fact-void", versionId: "void-v1", evidenceId: "file-old", revision: 1,
      rawValue: "8", rawUnit: "t", note: "原件作废" }] }, cbam: [] };
  const result = itemLineage(data, project, plan, item);
  assert.equal(result.counts.files, 1);
  assert.equal(result.counts.facts, 0);
  assert.equal(result.counts.voided, 1);
  assert.equal(result.counts.previousVersions, 1);
  assert.equal(result.files[0].previousVersions[0].note, "原件作废");
  assert.equal(result.files[0].replaced, true);
  assert.equal(result.status, "UPLOADED");
});

test("pending candidates on replaced originals remain history and cannot block the current chain", () => {
  const old = file("file-old", "r1");
  const current = { ...file("file-new", "r1"), supersedesEvidenceId: old.id };
  const data = { records: [request("r1", "f-1")], evidence: [old, current],
    usage: { candidates: [{ id: "candidate-old", evidenceId: old.id, facilityRecordId: "f-1",
      dataItemCode: "PRECURSOR_T", outputBasis: "ISSUED_QUANTITY" }], facts: [fact("fact-new", current.id)] }, cbam: [] };
  const result = itemLineage(data, project, plan, item);
  assert.equal(result.status, "CONFIRMED");
  assert.equal(result.counts.candidates, 0);
  assert.equal(result.files[0].candidates.length, 1);
  assert.deepEqual(result.periodGaps, []);
});

test("supplemental original stays separate from a confirmed quantity and loses current status after withdrawal", () => {
  const receipt = { ...item, key: "f-1|RAW_RECEIPT", dataItemCode: "RAW_RECEIPT", request: false };
  const link = { id: "link-1", projectId: "p", planId: plan.id, itemKey: receipt.key,
    evidenceId: "file-1", evidenceSha256: "a".repeat(64), recordType: "RECEIPT" };
  const data = { monitoringDataEvidence: [link], records: [], evidence: [], usage: { candidates: [], facts: [] }, cbam: [] };
  const result = itemLineage(data, project, plan, receipt);
  assert.equal(result.status, "SUPPORTING_FILES");
  assert.equal(result.counts.supportingFiles, 1);
  assert.equal(result.counts.facts, 0);
  const withdrawn = itemLineage({ ...data, monitoringDataEvidence: [{ ...link, voidedAt: "2026-12-25" }] }, project, plan, receipt);
  assert.equal(withdrawn.status, "PLAN_ONLY");
  assert.equal(withdrawn.supportingLinks.length, 1);
  const reclassified = itemLineage({ ...data, monitoringDataEvidence: [{ ...link, versionChanged: true }] }, project, plan, receipt);
  assert.equal(reclassified.counts.supportingFiles, 0);
});
