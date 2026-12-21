"use strict";

const data = require("./data/fer-default-values-2026.json");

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

function selectedRow(table, cnCode) {
  if (!table) return null;
  // An eight-digit CN cannot choose among more specific ten-digit TARIC rows.
  if (table.rows.some((row) => row[0].startsWith(cnCode) && row[0].length > cnCode.length))
    return { ambiguous: true };
  return candidates(table, cnCode).sort((a, b) => b[0].length - a[0].length)[0] || null;
}

// Annex I is informational in XLSX form; the legal source is the corrected act.
// Only the reviewed 2026 version is enabled until a later version is pinned.
function lookupFerDefaultValue({ countryCode, cnCode, year } = {}) {
  if (!/^[A-Z]{2}$/.test(String(countryCode || "")) || !/^\d{8}(?:\d{2})?$/.test(String(cnCode || "")))
    return fail("COUNTRY_OR_CN_INVALID");
  if (Number(year) !== data.reviewedForYear) return fail("DEFAULT_YEAR_NOT_REVIEWED", { year });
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
  const route = primary?.[4] || other?.[4] || "";
  const routeRow = primary?.[4] ? { row: primary, table: country } : { row: other, table: data.other };
  return { status: "FOUND", unit: "tCO2e/t", cnCode, countryCode, year: Number(year),
    matchedCode: primary?.[0] || other?.[0], sector: direct.sector, markUpPercent,
    base: { seeDir: direct.value, seeIndir: indirect.value, total: total.value },
    seeDir: markedUp(direct.value, markUpPercent), seeIndir: markedUp(indirect.value, markUpPercent),
    indirectApplicability: indirect.applicability, total: markedUp(total.value, markUpPercent), benchmarkRoute: route || null,
    sefa: null, // Annex I contains no SEFA; derive it from the separate benchmark rules.
    sourceSha256: data.sourceSha256, legalBasis: data.legalBasis,
    sourceCells: { seeDir: direct.source, seeIndir: indirect.source, total: total.source,
      benchmarkRoute: route ? { sheet: routeRow.table.sheet, row: routeRow.row[5], column: "F" } : null } };
}

module.exports = { lookupFerDefaultValue };
