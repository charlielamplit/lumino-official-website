const test = require("node:test");
const assert = require("node:assert/strict");
const { assessFacilityBalance } = require("../fer-facility-balance.js");

const digest = "a".repeat(64);
const fact = (emissionsTco2e, extra = {}) => ({ facilityRecordId: "facility-1", periodStart: "2026-01-01", periodEnd: "2026-12-31",
  factVersionId: "fact-v1", evidenceSha256: digest, confirmedBy: "operator-1", unit: "tCO2e", emissionsTco2e, ...extra });
const decision = { serviceYear: 2026, facilityRecordId: "facility-1", reviewerId: "reviewer-1", decisionVersion: "decision-v1", evidenceSha256: digest, reason: "计量及工艺范围已核对" };
const base = () => ({ serviceYear: 2026, facilityRecordId: "facility-1", processIds: ["process-1"],
  facts: { sourceStreams: [fact("10.000001")], processes: [fact("9.5", { processId: "process-1" })] },
  applicability: { nonCbam: decision } });

test("reconciles evidenced annual facility and process facts without floating point loss", () => {
  const input = base();
  input.facts.nonCbam = [fact("0.500001")];
  const result = assessFacilityBalance(input);
  assert.equal(result.emissionsReconciled, true);
  assert.equal(result.differenceTco2e, "0");
  assert.deepEqual(result.blockers, []);
});

test("an explained difference stays outside formal actual results", () => {
  const input = base();
  input.differenceDecision = decision;
  const result = assessFacilityBalance(input);
  assert.equal(result.readyForReview, true);
  assert.equal(result.emissionsReconciled, false);
  assert.equal(result.differenceTco2e, "0.500001");
});

test("stale evidence, foreign facility and process are blocked", () => {
  const input = base();
  input.facts.sourceStreams = [fact("10", { evidenceSha256: "bad" })];
  input.facts.processes = [fact("9", { facilityRecordId: "facility-2", processId: "process-2" })];
  const result = assessFacilityBalance(input);
  assert.equal(result.emissionsReconciled, false);
  assert.ok(result.blockers.includes("sourceStreams:0:INVALID_FACT"));
  assert.ok(result.blockers.includes("processes:0:INVALID_FACT"));
});

test("partial periods and unreviewed exclusions cannot pass", () => {
  const input = base();
  input.facts.sourceStreams = [fact("10", { periodEnd: "2026-09-30" })];
  input.applicability.nonCbam = { ...decision, reviewerId: null };
  const result = assessFacilityBalance(input);
  assert.ok(result.blockers.includes("sourceStreams:0:INVALID_FACT"));
  assert.ok(result.blockers.includes("nonCbam:MISSING"));
});

test("another facility's non-applicability and duplicate fact versions cannot pass", () => {
  const input = base();
  input.applicability.nonCbam = { ...decision, facilityRecordId: "facility-2" };
  input.facts.processes = [fact("4", { processId: "process-1" }), fact("5.5", { processId: "process-1" })];
  const result = assessFacilityBalance(input);
  assert.ok(result.blockers.includes("nonCbam:MISSING"));
  assert.ok(result.blockers.includes("processes:1:INVALID_FACT"));
});
