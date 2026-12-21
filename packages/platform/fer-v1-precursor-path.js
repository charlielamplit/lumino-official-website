"use strict";

const SHA = /^[0-9a-f]{64}$/i;
const validEvidence = (item) => Boolean(item?.evidenceId && SHA.test(item.sha256 || ""));
const validReport = (item, year) => Number(item?.year) === year && validEvidence(item) && Boolean(item.verifier);
const validValues = (item) => item?.unit === "tCO2e/t" && ["seeDir", "seeIndir", "sefa"].every((key) =>
  item[key] !== null && item[key] !== undefined && /^\d+(?:\.\d+)?$/.test(String(item[key])) && Number.isFinite(Number(item[key])));
const result = (mode, reason, extra = {}) => ({ mode, reason, ...extra });
const tonnes = (value) => {
  const match = /^(\d{1,15})(?:\.(\d{1,12}))?$/.exec(String(value ?? ""));
  return match ? { n: BigInt(match[1] + (match[2] || "")), scale: (match[2] || "").length } : null;
};

// J available/transfer quantities and K consumption must reconcile before averaging.
function assessFerPrecursorBalance({ availableT, transferredOutT, consumedT, closingStockT } = {}) {
  const rows = [availableT, transferredOutT, consumedT, closingStockT].map(tonnes);
  if (rows.some((row) => !row)) return { balanced: false, reason: "QUANTITY_MISSING_OR_INVALID" };
  const scale = Math.max(...rows.map((row) => row.scale));
  const [available, transferred, consumed, closing] = rows.map((row) => row.n * (10n ** BigInt(scale - row.scale)));
  return available === transferred + consumed + closing
    ? { balanced: true, reason: "SOURCE_MASS_BALANCED" }
    : { balanced: false, reason: "SOURCE_MASS_MISMATCH" };
}

// J selects a source/year/value path. K consumption and averaging are separate;
// this never turns a declaration into a product-level emission by itself.
// shortcut: source eligibility only; stock mass balance and K weighting must be checked before any FER export.
function assessFerPrecursorPath({ reportingYear, sourcing, cnCode, facilityRecordId = null, originFacilityId = null,
  originKind = "KNOWN", countryCode, countryEvidence = null,
  openingStock = false, productionYear = null, productionYearEvidence = null, verifiedReport = null,
  previousFer = null, own2026Actual = null, values = null } = {}) {
  const year = Number(reportingYear);
  if (!Number.isInteger(year) || year < 2026 || !["PURCHASED", "OWN"].includes(sourcing)
    || !["KNOWN", "UNKNOWN_FACILITY", "UNKNOWN_COUNTRY", "EU_EXEMPT"].includes(originKind)) {
    throw new TypeError("Invalid FER precursor source or reporting year");
  }
  if (!/^\d{8}$/.test(String(cnCode || ""))) return result("BLOCKED", "PRECURSOR_CN_MISSING");
  if (originKind === "UNKNOWN_COUNTRY") {
    if (sourcing !== "PURCHASED" || countryCode || !validEvidence(countryEvidence)
      || Number(countryEvidence.year) !== year
      || countryEvidence.classification !== "UNKNOWN_COUNTRY" || countryEvidence.cnCode !== cnCode
      || !countryEvidence.ruleVersion || !countryEvidence.confirmedBy)
      return result("BLOCKED", "UNKNOWN_COUNTRY_EVIDENCE_MISSING");
  } else if (!/^[A-Z]{2}$/.test(String(countryCode || ""))) return result("BLOCKED", "ORIGIN_COUNTRY_MISSING");
  const defaultOrigin = originKind === "UNKNOWN_COUNTRY"
    ? { originKind, countryCode: null, sourceEvidence: countryEvidence } : { countryCode };
  if (originKind === "EU_EXEMPT") {
    return validEvidence(countryEvidence) && countryEvidence.countryCode === countryCode
      && countryEvidence.classification === "EU_EXEMPT" && countryEvidence.ruleVersion && countryEvidence.confirmedBy
      ? result("ZERO", "EU_OR_EXEMPT_ORIGIN", { values: { seeDir: "0", seeIndir: "0", sefa: "0" }, sourceEvidence: countryEvidence })
      : result("BLOCKED", "ORIGIN_CLASSIFICATION_EVIDENCE_MISSING");
  }
  if (openingStock && year === 2026) {
    if (sourcing === "PURCHASED") return result("DEFAULT", "OPENING_PURCHASED_2026", { defaultYear: 2026, ...defaultOrigin });
    return validEvidence(own2026Actual) && Number(own2026Actual.year) === 2026 && own2026Actual.confirmedBy
      && own2026Actual.facilityRecordId === facilityRecordId && own2026Actual.cnCode === cnCode && validValues(own2026Actual)
      ? result("OWN_2026_PROXY", "OPENING_OWN_2026", { values: own2026Actual, sourceEvidence: own2026Actual })
      : result("BLOCKED", "OWN_2026_ACTUAL_MISSING");
  }
  if (openingStock && year > 2026 && originKind !== "UNKNOWN_COUNTRY" && validReport(previousFer, year - 1) && validValues(previousFer)
    && previousFer.kValueRef && previousFer.confirmedBy && previousFer.facilityRecordId === facilityRecordId
    && previousFer.cnCode === cnCode) {
    return result("STOCK_ACTUAL", "PREVIOUS_VERIFIED_FER_K", { values: previousFer, sourceEvidence: previousFer, jProductionYear: null });
  }
  // Without a verified previous FER, old stock is entered as individual
  // original sources. Its production year cannot be silently set to this year.
  if (openingStock && year > 2026 && productionYear === null)
    return result("BLOCKED", "OPENING_STOCK_SOURCE_YEAR_MISSING");
  const chosenYear = productionYear === null ? year : Number(productionYear);
  if (openingStock && year > 2026 && chosenYear >= year)
    return result("BLOCKED", "OPENING_STOCK_SOURCE_YEAR_INVALID");
  if (!Number.isInteger(chosenYear) || chosenYear < 1900 || chosenYear > year) return result("BLOCKED", "PRODUCTION_YEAR_INVALID");
  if (chosenYear !== year && (!validEvidence(productionYearEvidence) || Number(productionYearEvidence.year) !== chosenYear
    || !productionYearEvidence.confirmedBy || productionYearEvidence.cnCode !== cnCode
    || productionYearEvidence.originFacilityId !== originFacilityId))
    return result("DEFAULT", "PRODUCTION_YEAR_UNPROVEN", { defaultYear: year, ...defaultOrigin, jTreatment: "INDIVIDUAL" });
  if (chosenYear < 2026) return result("BLOCKED", "PRE_2026_PRODUCTION_YEAR_REQUIRES_SPECIAL_TREATMENT");
  if (originKind === "UNKNOWN_COUNTRY") return result("DEFAULT", "UNKNOWN_COUNTRY", { defaultYear: chosenYear, ...defaultOrigin, jTreatment: "INDIVIDUAL" });
  if (originKind === "UNKNOWN_FACILITY") return result("DEFAULT", "UNKNOWN_FACILITY", { defaultYear: chosenYear, ...defaultOrigin, jTreatment: "INDIVIDUAL" });
  if (!validReport(verifiedReport, chosenYear)) return result("DEFAULT", "VERIFIED_REPORT_MISSING", { defaultYear: chosenYear, ...defaultOrigin, jTreatment: "INDIVIDUAL" });
  if (!originFacilityId || verifiedReport.originFacilityId !== originFacilityId || !verifiedReport.coveredCnCodes?.includes(cnCode))
    return result("BLOCKED", "VERIFIED_REPORT_SOURCE_MISMATCH", { productionYear: chosenYear });
  if (!validValues(values) || values.reportEvidenceId !== verifiedReport.evidenceId)
    return result("BLOCKED", "ACTUAL_PER_TONNE_VALUES_MISSING", { productionYear: chosenYear });
  return result("ACTUAL", "PRODUCTION_YEAR_VERIFIED", { productionYear: chosenYear, values,
    sourceEvidence: verifiedReport, productionYearEvidence: chosenYear === year ? null : productionYearEvidence,
    jTreatment: "INDIVIDUAL" });
}

module.exports = { assessFerPrecursorPath, assessFerPrecursorBalance };
