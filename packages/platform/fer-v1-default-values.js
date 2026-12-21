"use strict";

const data = require("./data/fer-default-values-2026.json");
const benchmarks = require("./data/fer-benchmarks-2026.json");

const COLUMNS = { seeDir: "C", seeIndir: "D", total: "E", benchmarkRoute: "F" };
const fail = (reason, extra = {}) => ({ status: "MISSING", reason, ...extra });
const candidates = (table, cnCode) => table.rows.filter((row) => cnCode.startsWith(row[0]));
const markedUp = (value, percent) => {
  if (value === null) return null;
  const [whole, fraction = ""] = value.split(".");
  const scaled = String(BigInt(whole + fraction) * BigInt(100 + percent)).padStart(fraction.length + 3, "0");
  const position = scaled.length - fraction.length - 2;
  return `${scaled.slice(0, position)}.${scaled.slice(position)}`.replace(/\.?0+$/, "");
};
const sefaFor2026 = (benchmark) => {
  const [whole, fraction = ""] = benchmark.split(".");
  const scaled = String(BigInt(whole + fraction) * 975n).padStart(fraction.length + 4, "0");
  const position = scaled.length - fraction.length - 3;
  return `${scaled.slice(0, position)}.${scaled.slice(position)}`.replace(/\.?0+$/, "");
};

function defaultSefa(cnCode, route, sector) {
  const entry = benchmarks.benchmarks[cnCode.slice(0, 8)];
  if (!entry) return { sefa: null, sefaReason: "BENCHMARK_CN_NOT_FOUND" };
  const routes = [...String(route || "").matchAll(/\(([A-L])\)/g)].map((match) => match[1]);
  const candidates = entry.b.filter(([, marker]) => !marker.includes("(2)")
    && (!routes.length || !/[A-L]/.test(marker) || routes.some((part) => marker.includes(`(${part})`))));
  if (!candidates.length) return { sefa: null, sefaReason: "BENCHMARK_ROUTE_NOT_FOUND" };
  const values = [...new Set(candidates.map(([value]) => value))];
  // Annex point 5.1 prescribes the highest benchmark for multiple steel alloy grades.
  if (values.length > 1 && !(sector === "Iron and steel" && routes.length > 1))
    return { sefa: null, sefaReason: "BENCHMARK_ROUTE_AMBIGUOUS" };
  const value = values.length === 1 ? values[0] : values.reduce((a, b) => Number(a) > Number(b) ? a : b);
  const selected = candidates.find((row) => row[0] === value);
  return { sefa: sefaFor2026(value), sefaBenchmark: value, sefaFactor: "0.975", sefaCscf: "1",
    sefaSource: { sheet: benchmarks.sheet, row: selected[2], column: "E", marker: selected[1],
      sourceSha256: benchmarks.sourceSha256, legalBasis: benchmarks.legalBasis,
      factorBasis: "Directive 2003/87/EC Article 10a(1a); Commission Implementing Decision (EU) 2026/1862 Article 1" } };
}

function selectedRow(table, cnCode) {
  if (!table) return null;
  // An eight-digit CN cannot choose among more specific ten-digit TARIC rows.
  if (table.rows.some((row) => row[0].startsWith(cnCode) && row[0].length > cnCode.length))
    return { ambiguous: true };
  return candidates(table, cnCode).sort((a, b) => b[0].length - a[0].length)[0] || null;
}

// Annex I is informational in XLSX form; the legal source is the corrected act.
// Only the reviewed 2026 version is enabled until a later version is pinned.
function lookupFerDefaultValue({ countryCode, cnCode, year, originKind = "KNOWN" } = {}) {
  if (!["KNOWN", "UNKNOWN_COUNTRY"].includes(originKind) || !/^\d{8}(?:\d{2})?$/.test(String(cnCode || ""))
    || (originKind !== "UNKNOWN_COUNTRY" && !/^[A-Z]{2}$/.test(String(countryCode || ""))))
    return fail("COUNTRY_OR_CN_INVALID");
  if (Number(year) !== data.reviewedForYear) return fail("DEFAULT_YEAR_NOT_REVIEWED", { year });
  if (originKind === "UNKNOWN_COUNTRY") {
    if (countryCode) return fail("UNKNOWN_COUNTRY_CONTRADICTS_COUNTRY_CODE");
    const row = selectedRow(data.annexIV, cnCode);
    if (row?.ambiguous) return fail("TARIC_DETAIL_REQUIRED", { cnCode });
    if (!row) return fail("ANNEX_IV_CN_NOT_FOUND", { cnCode });
    const markUpPercent = row[4] === "Fertilisers" ? 1 : 10;
    const allocation = defaultSefa(cnCode, row[2], row[4]);
    const cell = (column) => ({ sheet: data.annexIV.sheet, row: row[3], column });
    return { status: "FOUND", unit: "tCO2e/t", originKind, cnCode, countryCode: null, year: Number(year),
      matchedCode: row[0], sector: row[4], markUpPercent, highestDefault: true,
      base: { seeDir: row[1], seeIndir: null, total: row[1] },
      seeDir: markedUp(row[1], markUpPercent), seeIndir: null, total: markedUp(row[1], markUpPercent),
      indirectApplicability: "UNKNOWN_ORIGIN_TEMPLATE_BLANK", benchmarkRoute: row[2] || null,
      ...allocation, sourceSha256: data.sourceSha256,
      legalBasis: "Commission Implementing Regulation (EU) 2025/2621 Annex IV as corrected by (EU) 2026/1740",
      sourceCells: { seeDir: cell("C"), seeIndir: null, total: cell("C"), benchmarkRoute: row[2] ? cell("D") : null } };
  }
  const country = data.countries[countryCode] || null;
  const primary = selectedRow(country, cnCode);
  const other = selectedRow(data.other, cnCode);
  if (primary?.ambiguous || other?.ambiguous) return fail("TARIC_DETAIL_REQUIRED", { cnCode });
  if (!primary && !other) return fail("DEFAULT_CN_NOT_FOUND", { cnCode });
  const value = (index, key) => {
    const use = primary && !["-", "see below"].includes(primary[index]) ? { row: primary, table: country } : { row: other, table: data.other };
    if (!use.row || ["-", "see below"].includes(use.row[index])) return null;
    return { value: use.row[index] === "N/A" ? null : use.row[index], sector: use.row[6],
      applicability: use.row[index] === "N/A" ? "NOT_APPLICABLE" : "VALUE",
      source: { sheet: use.table.sheet, row: use.row[5], column: COLUMNS[key] } };
  };
  const direct = value(1, "seeDir");
  const indirect = value(2, "seeIndir");
  const total = value(3, "total");
  if (!direct || !indirect || !total) return fail("DEFAULT_VALUE_UNAVAILABLE", { cnCode, countryCode });
  const markUpPercent = direct.sector === "Fertilisers" ? 1 : 10;
  const routeRow = primary && direct.source.row === primary[5] && direct.source.sheet === country.sheet
    ? { row: primary, table: country } : { row: other, table: data.other };
  const route = routeRow.row?.[4] || "";
  const allocation = defaultSefa(cnCode, route, direct.sector);
  return { status: "FOUND", unit: "tCO2e/t", cnCode, countryCode, year: Number(year),
    matchedCode: primary?.[0] || other?.[0], sector: direct.sector, markUpPercent,
    base: { seeDir: direct.value, seeIndir: indirect.value, total: total.value },
    seeDir: markedUp(direct.value, markUpPercent), seeIndir: markedUp(indirect.value, markUpPercent),
    indirectApplicability: indirect.applicability, total: markedUp(total.value, markUpPercent), benchmarkRoute: route || null,
    ...allocation,
    sourceSha256: data.sourceSha256, legalBasis: data.legalBasis,
    sourceCells: { seeDir: direct.source, seeIndir: indirect.source, total: total.source,
      benchmarkRoute: route ? { sheet: routeRow.table.sheet, row: routeRow.row[5], column: "F" } : null } };
}

module.exports = { lookupFerDefaultValue };
