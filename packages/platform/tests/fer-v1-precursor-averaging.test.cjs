const test = require("node:test");
const assert = require("node:assert/strict");
const { assessFerPrecursorAveraging: assess } = require("../fer-v1-precursor-averaging.js");

const sha256 = "a".repeat(64);
const actual = (id, consumedT, seeDir, extra = {}) => ({
  id, reportingYear: 2027, sourcing: "PURCHASED", cnCode: "72111900",
  facilityRecordId: "plant", originFacilityId: `supplier-${id}`, countryCode: "CN",
  verifiedReport: { year: 2027, evidenceId: `report-${id}`, sha256, verifier: "Verifier",
    originFacilityId: `supplier-${id}`, coveredCnCodes: ["72111900"] },
  values: { unit: "tCO2e/t", seeDir, seeIndir: String(Number(seeDir) + 1),
    sefa: String(Number(seeDir) + 2), reportEvidenceId: `report-${id}` },
  availableT: consumedT, transferredOutT: "0", consumedT, closingStockT: "0", ...extra,
});
const process = (processId, quantityT, extra = {}) => ({ cnCode: "72111900", processId, quantityT, ...extra });
const allocationProof = (lotId) => ({ lotId, evidenceId: `issue-${lotId}`, sha256,
  sourceLocator: "row 4", confirmedBy: "operator" });

test("default K uses consumed tonnes to weight each component and repeats the same value for every process", () => {
  const result = assess({ lots: [actual("a", "10", "1"), actual("b", "30", "3")],
    processConsumptions: [process("wire", "15"), process("sheet", "25")] });
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.deepEqual(result.byCn[0].values, { seeDir: "2.5", seeIndir: "3.5", sefa: "4.5" });
  assert.deepEqual(result.byCn[0].processes.map((row) => row.values.seeDir), ["2.5", "2.5"]);
});

test("process-specific K only uses traced lot amounts in each process", () => {
  const result = assess({ lots: [actual("a", "10", "1"), actual("b", "30", "3")],
    strategyByCn: { "72111900": "PROCESS_SPECIFIC" },
    processConsumptions: [
      process("wire", "10", allocationProof("a")), process("wire", "10", allocationProof("b")),
      process("sheet", "20", allocationProof("b")),
    ] });
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.deepEqual(result.byCn[0].processes.map((row) => [row.processId, row.values.seeDir]),
    [["wire", "2"], ["sheet", "3"]]);
  assert.equal(assess({ lots: [actual("a", "10", "1"), actual("b", "30", "3")],
    strategyByCn: { "72111900": "PROCESS_SPECIFIC" },
    processConsumptions: [process("wire", "10", { lotId: "a" }),
      process("wire", "10", allocationProof("b")), process("sheet", "20", allocationProof("b"))] }).reason,
  "PROCESS_SPECIFIC_EVIDENCE_MISSING");
});

test("source totals and process totals must both reconcile, including transfers and closing inventory", () => {
  const lots = [actual("a", "0.1", "1", { availableT: "0.3", transferredOutT: "0.1", closingStockT: "0.1" }),
    actual("b", "0.2", "3")];
  assert.equal(assess({ lots, processConsumptions: [process("wire", "0.3")] }).byCn[0].values.seeDir,
    "2.333333333333");
  assert.equal(assess({ lots, processConsumptions: [process("wire", "0.2")] }).reason,
    "PROCESS_CONSUMPTION_MISMATCH");
  assert.equal(assess({ lots: [{ ...lots[0], closingStockT: "0.2" }, lots[1]],
    processConsumptions: [process("wire", "0.3")] }).reason, "PRECURSOR_MASS_BALANCE_FAILED");
});

test("2026 purchased opening stock uses the official lookup, never a caller-supplied rate or SEFA", () => {
  const lot = actual("opening", "8", "1", { reportingYear: 2026, openingStock: true });
  const input = { lots: [lot], processConsumptions: [process("wire", "8")] };
  const result = assess(input);
  assert.equal(result.reason, "INDIRECT_APPLICABILITY_REVIEW_REQUIRED");
  assert.equal(result.defaultValue.base.seeDir, "3.187");
  assert.equal(result.defaultValue.seeDir, "3.5057");
  assert.equal(result.defaultValue.sefa, "1.33575");
  assert.equal(assess({ ...input, lots: [{ ...lot, defaultValues: { seeDir: "99", seeIndir: "99", sefa: "99" } }] }).reason,
    "INDIRECT_APPLICABILITY_REVIEW_REQUIRED");
  const cement = { ...lot, cnCode: "25232900" };
  const cementResult = assess({ lots: [cement], processConsumptions: [process("wire", "8", { cnCode: "25232900" })] });
  assert.equal(cementResult.status, "REVIEW_REQUIRED");
  assert.deepEqual(cementResult.byCn[0].values, { seeDir: "1.485", seeIndir: "0.077", sefa: "0.64935" });
});

test("unknown-country Annex IV stays out of K until the template's blank indirect treatment is reviewed", () => {
  const lot = actual("unknown", "8", "1", { reportingYear: 2026, originKind: "UNKNOWN_COUNTRY",
    countryCode: null, countryEvidence: { evidenceId: "origin-proof", sha256, year: 2026,
      cnCode: "72111900", classification: "UNKNOWN_COUNTRY", ruleVersion: "EU-2026-1740", confirmedBy: "operator" } });
  const result = assess({ lots: [lot], processConsumptions: [process("wire", "8")] });
  assert.equal(result.reason, "INDIRECT_APPLICABILITY_REVIEW_REQUIRED");
  assert.deepEqual([result.defaultValue.seeDir, result.defaultValue.seeIndir, result.defaultValue.sefa],
    ["9.053", null, "1.33575"]);
});

test("invalid path, duplicate allocations and source-specific overuse cannot yield an average", () => {
  const a = actual("a", "10", "1");
  const b = actual("b", "30", "3");
  assert.equal(assess({ lots: [{ ...a, values: { ...a.values, seeIndir: null } }],
    processConsumptions: [process("wire", "10")] }).reason, "PRECURSOR_PATH_BLOCKED");
  assert.equal(assess({ lots: [a, b], processConsumptions: [process("wire", "20"), process("wire", "20")] }).reason,
    "PROCESS_CONSUMPTION_DUPLICATE");
  assert.equal(assess({ lots: [a, b], strategyByCn: { "72111900": "PROCESS_SPECIFIC" },
    processConsumptions: [process("wire", "15", allocationProof("a")),
      process("wire", "25", allocationProof("b"))] }).reason, "SOURCE_PROCESS_CONSUMPTION_MISMATCH");
});

test("different CN codes remain separate even in the same production process", () => {
  const a = actual("a", "10", "1");
  const b = actual("b", "30", "3", { cnCode: "72085120",
    verifiedReport: { ...actual("b", "30", "3").verifiedReport, coveredCnCodes: ["72085120"] } });
  const result = assess({ lots: [a, b], processConsumptions: [
    process("rolling", "10"), process("rolling", "30", { cnCode: "72085120" }),
  ] });
  assert.deepEqual(result.byCn.map((row) => [row.cnCode, row.values.seeDir]),
    [["72111900", "1"], ["72085120", "3"]]);
});
