const test = require("node:test");
const assert = require("node:assert/strict");
const { assessFerPrecursorPath: assess, assessFerPrecursorBalance: balance } = require("../fer-v1-precursor-path.js");
const { assessFerV1Readiness } = require("../fer-v1-readiness.js");

const evidence = (year, extra = {}) => ({ year, evidenceId: `source-${year}`, sha256: "a".repeat(64), ...extra });
const report = (year, extra = {}) => evidence(year, { verifier: "Example Verifier", originFacilityId: "supplier-A",
  coveredCnCodes: ["72111900"], ...extra });
const yearProof = (year, extra = {}) => evidence(year, { confirmedBy: "operator-1", cnCode: "72111900",
  originFacilityId: "supplier-A", ...extra });
const values = { unit: "tCO2e/t", seeDir: "1.2", seeIndir: "0.3", sefa: "0.4", reportEvidenceId: "source-2026" };
const bought = (extra = {}) => ({ reportingYear: 2027, sourcing: "PURCHASED", cnCode: "72111900",
  facilityRecordId: "f", originFacilityId: "supplier-A", countryCode: "CN", ...extra });

test("2027 purchased precursor may use a verified 2026 report when production year is evidenced", () => {
  const actual = assess(bought({ productionYear: 2026, productionYearEvidence: yearProof(2026),
    verifiedReport: report(2026), values }));
  assert.equal(actual.mode, "ACTUAL");
  assert.equal(actual.productionYear, 2026);
  assert.equal(actual.productionYearEvidence.evidenceId, "source-2026");
  assert.equal(actual.jTreatment, "INDIVIDUAL");
});

test("unsupported past year cannot be chosen from the supplier report alone", () => {
  const missing = assess(bought({ productionYear: 2026, verifiedReport: report(2026), values }));
  assert.deepEqual([missing.mode, missing.defaultYear, missing.reason], ["DEFAULT", 2027, "PRODUCTION_YEAR_UNPROVEN"]);
  const wrongYear = assess(bought({ productionYear: 2026, productionYearEvidence: yearProof(2025),
    verifiedReport: report(2026), values }));
  assert.equal(wrongYear.mode, "DEFAULT");
  assert.equal(assess(bought({ productionYear: 2025 })).defaultYear, 2027);
  assert.equal(assess(bought({ productionYear: 2025, productionYearEvidence: yearProof(2025) })).mode, "BLOCKED");
  assert.equal(assess(bought({ productionYear: 2026, productionYearEvidence: yearProof(2026, { cnCode: "72085120" }),
    verifiedReport: report(2026), values })).mode, "DEFAULT");
});

test("verified report year and per-tonne SEEdir, SEEindir and SEFA all have to match", () => {
  const base = bought({ productionYear: 2026, productionYearEvidence: yearProof(2026), values });
  assert.equal(assess({ ...base, verifiedReport: report(2027) }).mode, "DEFAULT");
  assert.deepEqual([assess({ ...base, verifiedReport: report(2026), values: { ...values, unit: "tCO2e/FU" } }).mode,
    assess({ ...base, verifiedReport: report(2026), values: { ...values, sefa: null } }).mode], ["BLOCKED", "BLOCKED"]);
  assert.equal(assess({ ...base, verifiedReport: report(2026, { originFacilityId: "other" }) }).reason, "VERIFIED_REPORT_SOURCE_MISMATCH");
  assert.equal(assess({ ...base, verifiedReport: report(2026, { coveredCnCodes: ["72085120"] }) }).mode, "BLOCKED");
});

test("2026 opening purchased stock uses 2026 defaults; own stock needs a current actual proxy", () => {
  assert.deepEqual([assess(bought({ reportingYear: 2026, openingStock: true, verifiedReport: report(2025) })).mode,
    assess({ reportingYear: 2026, sourcing: "OWN", cnCode: "72111900", facilityRecordId: "f", countryCode: "CN", openingStock: true }).reason],
  ["DEFAULT", "OWN_2026_ACTUAL_MISSING"]);
  const own = assess({ reportingYear: 2026, sourcing: "OWN", cnCode: "72111900", facilityRecordId: "f", countryCode: "CN", openingStock: true,
    own2026Actual: { ...evidence(2026, { confirmedBy: "operator-1" }), ...values, cnCode: "72111900", facilityRecordId: "f" } });
  assert.equal(own.mode, "OWN_2026_PROXY");
});

test("later opening stock uses the previous verified FER K values or stays individual", () => {
  const stock = assess(bought({ openingStock: true, previousFer: { ...report(2026), ...values,
    kValueRef: "K!AI24:AM24", confirmedBy: "operator-1", cnCode: "72111900", facilityRecordId: "f" } }));
  assert.equal(stock.mode, "STOCK_ACTUAL");
  assert.equal(stock.jProductionYear, null);
  const separate = assess(bought({ openingStock: true }));
  assert.deepEqual([separate.mode, separate.reason], ["BLOCKED", "OPENING_STOCK_SOURCE_YEAR_MISSING"]);
  const individual = assess(bought({ openingStock: true, productionYear: 2026,
    productionYearEvidence: yearProof(2026), verifiedReport: report(2026), values }));
  assert.deepEqual([individual.mode, individual.jTreatment], ["ACTUAL", "INDIVIDUAL"]);
  assert.equal(assess(bought({ openingStock: true, productionYear: 2027 })).reason,
    "OPENING_STOCK_SOURCE_YEAR_INVALID");
});

test("EU/exempt origin needs country classification evidence before zero SEE and SEFA", () => {
  const unproven = assess(bought({ originKind: "EU_EXEMPT", countryCode: "DE" }));
  assert.equal(unproven.mode, "BLOCKED");
  const zero = assess(bought({ originKind: "EU_EXEMPT", countryCode: "DE", countryEvidence: evidence(2027,
    { countryCode: "DE", classification: "EU_EXEMPT", ruleVersion: "2026-v1", confirmedBy: "operator-1" }) }));
  assert.deepEqual(zero.values, { seeDir: "0", seeIndir: "0", sefa: "0" });
});

test("unknown facility has to use the country default and cannot use a supplier actual", () => {
  const unknown = assess(bought({ originKind: "UNKNOWN_FACILITY", verifiedReport: report(2027), values }));
  assert.deepEqual([unknown.mode, unknown.defaultYear], ["DEFAULT", 2027]);
  assert.equal(assess(bought({ originKind: "UNKNOWN_FACILITY", countryCode: null })).mode, "BLOCKED");
});

test("unknown country needs CN-bound evidence and selects Annex IV, never an actual supplier value", () => {
  const origin = bought({ reportingYear: 2026, originKind: "UNKNOWN_COUNTRY", countryCode: null,
    countryEvidence: evidence(2026, { cnCode: "72111900", classification: "UNKNOWN_COUNTRY",
      ruleVersion: "EU-2026-1740", confirmedBy: "operator-1" }), verifiedReport: report(2026), values });
  assert.equal(assess({ ...origin, countryEvidence: null }).reason, "UNKNOWN_COUNTRY_EVIDENCE_MISSING");
  assert.equal(assess({ ...origin, countryEvidence: { ...origin.countryEvidence, year: 2025 } }).mode, "BLOCKED");
  assert.equal(assess({ ...origin, countryCode: "CN" }).mode, "BLOCKED");
  assert.equal(assess({ ...origin, countryEvidence: { ...origin.countryEvidence, cnCode: "72085120" } }).mode, "BLOCKED");
  const path = assess(origin);
  assert.deepEqual([path.mode, path.reason, path.originKind, path.countryCode],
    ["DEFAULT", "UNKNOWN_COUNTRY", "UNKNOWN_COUNTRY", null]);
  const snapshot = { sha256: "b".repeat(64), content: { serviceYear: 2026,
    scope: { facilities: [{ recordId: "f" }], products: [{ recordId: "p", precursors: [{ cnCode: "72111900" }] }] },
    precursorLots: [{ ...origin, id: "unknown-1", productRecordId: "p" }] } };
  const result = assessFerV1Readiness({ snapshot, facilityId: "f", productId: "p" });
  assert.equal(result.precursorDefaultDecisions[0].seeDir, "9.053");
  assert.equal(result.precursorDefaultDecisions[0].seeIndir, null);
  assert.equal(result.precursorDefaultDecisions[0].sefa, "1.33575");
  assert.equal(result.ready, false);
});

test("J available and transferred quantity reconciles exactly with K consumption and closing stock", () => {
  assert.equal(balance({ availableT: "0.3", transferredOutT: "0", consumedT: "0.1", closingStockT: "0.2" }).balanced, true);
  assert.equal(balance({ availableT: "100.000001", transferredOutT: "2", consumedT: "90", closingStockT: "8" }).reason, "SOURCE_MASS_MISMATCH");
  assert.equal(balance({ availableT: "100", transferredOutT: null, consumedT: "90", closingStockT: "10" }).reason, "QUANTITY_MISSING_OR_INVALID");
  assert.equal(balance({ availableT: "100", transferredOutT: "-1", consumedT: "90", closingStockT: "11" }).balanced, false);
});

test("FER readiness shows a checked path as review required, never as report ready", () => {
  const lot = bought({ id: "lot-1", facilityRecordId: "f", productRecordId: "p", cnCode: "72111900", productionYear: 2026,
    productionYearEvidence: yearProof(2026),
    verifiedReport: report(2026), values });
  const snapshot = { sha256: "b".repeat(64), content: { serviceYear: 2027,
    scope: { facilities: [{ recordId: "f" }], products: [{ recordId: "p", precursors: [{ cnCode: "72111900" }] }] }, inputs: [], precursorLots: [lot] } };
  const assessSnapshot = (value) => assessFerV1Readiness({ snapshot: value, facilityId: "f", productId: "p" });
  const result = assessSnapshot(snapshot);
  assert.equal(result.precursorPathDecisions[0].mode, "ACTUAL");
  assert.equal(result.bySheet.J_Precursors.fields.find((item) => item.key === "precursor_values").status, "REVIEW_REQUIRED");
  assert.equal(result.bySheet.J_Precursors.fields.find((item) => item.key === "precursor_inventory").status, "MISSING");
  assert.equal(result.ready, false);
  const bad = assessSnapshot({ ...snapshot, content: { ...snapshot.content, precursorLots: [{ ...lot, values: { ...values, unit: "tCO2e/FU" } }] } });
  assert.equal(bad.bySheet.J_Precursors.fields.find((item) => item.key === "precursor_values").status, "MISSING");
  const wrongYear = assessSnapshot({ ...snapshot, content: { ...snapshot.content, precursorLots: [{ ...lot, reportingYear: 2026 }] } });
  assert.equal(wrongYear.precursorPathDecisions[0].reason, "INVALID_PRECURSOR_SOURCE");
  assert.equal(assessFerV1Readiness({ snapshot, facilityId: "other", productId: "p" }).precursorPathDecisions.length, 0);
  const balanced = assessSnapshot({ ...snapshot, content: { ...snapshot.content, precursorLots: [{ ...lot,
    availableT: "100", transferredOutT: "10", consumedT: "70", closingStockT: "20" }] } });
  assert.equal(balanced.precursorBalanceDecisions[0].balanced, true);
  assert.equal(balanced.bySheet.J_Precursors.fields.find((item) => item.key === "precursor_inventory").status, "REVIEW_REQUIRED");
  assert.equal(balanced.bySheet.K_PrecursorAveraging.fields.find((item) => item.key === "precursor_averaging").status, "MISSING");
  const withProcess = assessSnapshot({ ...snapshot, content: { ...snapshot.content,
    precursorLots: [{ ...lot, availableT: "100", transferredOutT: "10", consumedT: "70", closingStockT: "20" }],
    precursorProcessConsumptions: [{ facilityRecordId: "f", productRecordId: "p", cnCode: "72111900",
      processId: "rolling", quantityT: "70" }] } });
  assert.equal(withProcess.precursorAveraging.byCn[0].values.seeDir, "1.2");
  assert.equal(withProcess.bySheet.K_PrecursorAveraging.fields.find((item) => item.key === "precursor_averaging").status, "REVIEW_REQUIRED");
  assert.equal(withProcess.ready, false);
  const otherFacilityProcess = assessSnapshot({ ...snapshot, content: { ...snapshot.content,
    precursorLots: [{ ...lot, availableT: "100", transferredOutT: "10", consumedT: "70", closingStockT: "20" }],
    precursorProcessConsumptions: [{ facilityRecordId: "other", productRecordId: "p", cnCode: "72111900",
      processId: "rolling", quantityT: "70" }] } });
  assert.equal(otherFacilityProcess.precursorAveraging.reason, "PROCESS_CONSUMPTION_MISSING");
  assert.equal(wrongYear.precursorAveraging.reason, "PRECURSOR_REPORTING_YEAR_MISMATCH");
});
