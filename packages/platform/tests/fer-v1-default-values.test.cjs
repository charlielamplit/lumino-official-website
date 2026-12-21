const test = require("node:test");
const assert = require("node:assert/strict");
const { lookupFerDefaultValue: lookup } = require("../fer-v1-default-values.js");
const { assessFerV1Readiness } = require("../fer-v1-readiness.js");
const data = require("../data/fer-default-values-2026.json");
const benchmarks = require("../data/fer-benchmarks-2026.json");

test("the corrected Commission workbook is pinned and country, CN and cell provenance survive extraction", () => {
  assert.equal(data.sourceSha256, "900583811c7e1194799eb9bdbad2d6d7e1100f5a7d80a664c1584a8fce6f9f35");
  assert.equal(Object.keys(data.countries).length, 121);
  const steel = lookup({ countryCode: "CN", cnCode: "72111900", year: 2026 });
  assert.deepEqual([steel.status, steel.base.seeDir, steel.seeDir, steel.seeIndir, steel.total, steel.benchmarkRoute, steel.sefa],
    ["FOUND", "3.187", "3.5057", null, "3.5057", "(C)", "1.33575"]);
  assert.equal(steel.markUpPercent, 10);
  assert.deepEqual(steel.sourceCells.seeDir, { sheet: "China", row: 107, column: "C" });
  assert.equal(steel.indirectApplicability, "NOT_APPLICABLE");
});

test("a missing or dashed country value uses the Other countries row, preserving its source", () => {
  const missing = lookup({ countryCode: "AL", cnCode: "72111900", year: 2026 });
  assert.equal(missing.seeDir, "4.4539");
  assert.equal(missing.sourceCells.seeDir.sheet, "_Other Countries and Territorie");
  const dashed = lookup({ countryCode: "AL", cnCode: "2523100010", year: 2026 });
  assert.equal(dashed.seeDir, "1.452");
  assert.equal(dashed.sourceCells.seeDir.row, 5);
});

test("a CN with distinct TARIC children needs the detailed code", () => {
  assert.equal(lookup({ countryCode: "CN", cnCode: "25231000", year: 2026 }).reason, "TARIC_DETAIL_REQUIRED");
  const clinker = lookup({ countryCode: "CN", cnCode: "2523100010", year: 2026 });
  assert.deepEqual([clinker.seeDir, clinker.seeIndir, clinker.total, clinker.benchmarkRoute],
    ["1.364", "0.066", "1.43", "(B)"]);
});

test("an unknown precursor country uses corrected Annex IV, not Other countries", () => {
  assert.equal(data.annexIV.rows.length, 260);
  const steel = lookup({ originKind: "UNKNOWN_COUNTRY", cnCode: "72111900", year: 2026 });
  assert.deepEqual([steel.status, steel.base.seeDir, steel.seeDir, steel.seeIndir, steel.total,
    steel.sefa, steel.indirectApplicability],
  ["FOUND", "8.230", "9.053", null, "9.053", "1.33575", "UNKNOWN_ORIGIN_TEMPLATE_BLANK"]);
  assert.deepEqual(steel.sourceCells.seeDir, { sheet: "Annex IV", row: 107, column: "C" });
  assert.equal(lookup({ originKind: "UNKNOWN_COUNTRY", countryCode: "CN", cnCode: "72111900", year: 2026 }).reason,
    "UNKNOWN_COUNTRY_CONTRADICTS_COUNTRY_CODE");
  assert.equal(lookup({ originKind: "UNKNOWN_COUNTRY", cnCode: "25231000", year: 2026 }).reason,
    "TARIC_DETAIL_REQUIRED");
  for (const row of data.annexIV.rows.filter(([code]) => code.length >= 8)) {
    const found = lookup({ originKind: "UNKNOWN_COUNTRY", cnCode: row[0], year: 2026 });
    assert.equal(found.status, "FOUND", row[0]);
    assert.notEqual(found.sefa, null, row[0]);
  }
});

test("the workbook total is preserved and SEFA uses the separately pinned benchmark", () => {
  const sinter = lookup({ countryCode: "AQ", cnCode: "26011200", year: 2026 });
  assert.deepEqual([sinter.base.seeDir, sinter.base.seeIndir, sinter.base.total, sinter.seeDir, sinter.seeIndir, sinter.total, sinter.sefa],
    ["0.617", "0.070", "0.686", "0.6787", "0.077", "0.7546", "0.08385"]);
  assert.equal(lookup({ countryCode: "CN", cnCode: "72111900", year: 2027 }).reason, "DEFAULT_YEAR_NOT_REVIEWED");
  assert.equal(lookup({ countryCode: "CN", cnCode: "99999999", year: 2026 }).reason, "DEFAULT_CN_NOT_FOUND");
  const ammonia = lookup({ countryCode: "CN", cnCode: "28141000", year: 2026 });
  assert.deepEqual([ammonia.markUpPercent, ammonia.base.seeDir, ammonia.seeDir, ammonia.seeIndir, ammonia.total],
    [1, "4.170", "4.2117", "0.1919", "4.4036"]);
});

test("2026 default SEFA follows Column B, the origin route and period marker with cell provenance", () => {
  assert.equal(benchmarks.sourceSha256, "b79108b025e697822f0f59de477fa68066c1c05c228fae2270cd230af84e8a7b");
  const steel = lookup({ countryCode: "CN", cnCode: "72111900", year: 2026 });
  assert.deepEqual([steel.sefaBenchmark, steel.sefa, steel.sefaSource.row, steel.sefaSource.column],
    ["1.37", "1.33575", 308, "E"]);
  const white = lookup({ countryCode: "CN", cnCode: "2523100010", year: 2026 });
  assert.deepEqual([white.benchmarkRoute, white.sefaBenchmark, white.sefa, white.sefaSource.row],
    ["(B)", "0.859", "0.837525", 5]);
  const cement = lookup({ countryCode: "CN", cnCode: "25232900", year: 2026 });
  assert.deepEqual([cement.sefaBenchmark, cement.sefa], ["0.666", "0.64935"]);
  const ferro = lookup({ countryCode: "CN", cnCode: "72021120", year: 2026 });
  assert.equal(ferro.sefaSource.marker, "(1)");
});

test("FER readiness exposes sourced default SEFA but still blocks unresolved indirect applicability", () => {
  const lot = { id: "opening", facilityRecordId: "f", productRecordId: "p", reportingYear: 2026,
    sourcing: "PURCHASED", openingStock: true, originKind: "KNOWN", countryCode: "CN", cnCode: "72111900" };
  const snapshot = { sha256: "b".repeat(64), content: { serviceYear: 2026,
    scope: { facilities: [{ recordId: "f" }], products: [{ recordId: "p", precursors: [{ cnCode: "72111900" }] }] },
    precursorLots: [lot] } };
  const result = assessFerV1Readiness({ snapshot, facilityId: "f", productId: "p" });
  assert.equal(result.precursorDefaultDecisions[0].base.seeDir, "3.187");
  assert.equal(result.precursorDefaultDecisions[0].seeDir, "3.5057");
  assert.equal(result.precursorDefaultDecisions[0].sefa, "1.33575");
  assert.equal(result.bySheet.J_Precursors.fields.find((row) => row.key === "precursor_values").status, "MISSING");
  assert.equal(result.ready, false);
  const future = assessFerV1Readiness({ snapshot: { ...snapshot, content: { ...snapshot.content, serviceYear: 2027,
    precursorLots: [{ ...lot, reportingYear: 2027, openingStock: false, originKind: "UNKNOWN_FACILITY" }] } }, facilityId: "f", productId: "p" });
  assert.equal(future.precursorDefaultDecisions[0].reason, "DEFAULT_YEAR_NOT_REVIEWED");
});
