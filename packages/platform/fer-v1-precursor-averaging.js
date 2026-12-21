"use strict";

const { assessFerPrecursorPath, assessFerPrecursorBalance } = require("./fer-v1-precursor-path.js");
const { lookupFerDefaultValue } = require("./fer-v1-default-values.js");

const SCALE = 10n ** 12n;
const COMPONENTS = ["seeDir", "seeIndir", "sefa"];
const SHA = /^[0-9a-f]{64}$/i;
const decimal = (value) => {
  const match = /^(\d{1,15})(?:\.(\d{1,12}))?$/.exec(String(value ?? ""));
  return match ? BigInt(match[1]) * SCALE + BigInt((match[2] || "").padEnd(12, "0")) : null;
};
const format = (scaled) => {
  const whole = scaled / SCALE;
  const fraction = String(scaled % SCALE).padStart(12, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
};
const average = (rows) => {
  const total = rows.reduce((sum, row) => sum + row.quantity, 0n);
  if (total === 0n) return null;
  return Object.fromEntries(COMPONENTS.map((key) => {
    const weighted = rows.reduce((sum, row) => sum + row.quantity * row.values[key], 0n);
    return [key, format((weighted + total / 2n) / total)];
  }));
};
const failure = (reason, details = {}) => ({ status: "MISSING", reason, ...details });

// Numeric preview for J/K. The official workbook and current source documents
// still have to be reconciled before any formal report or downstream costing.
function assessFerPrecursorAveraging({ reportingYear = null, lots = [], processConsumptions = [], strategyByCn = {} } = {}) {
  if (!Array.isArray(lots) || !Array.isArray(processConsumptions) || !lots.length)
    return failure("PRECURSOR_LOTS_MISSING");
  const byId = new Map();
  const byCn = new Map();
  for (const lot of lots) {
    if (reportingYear !== null && Number(lot?.reportingYear) !== Number(reportingYear))
      return failure("PRECURSOR_REPORTING_YEAR_MISMATCH", { lotId: lot?.id || null });
    if (!lot?.id || byId.has(lot.id) || !/^\d{8}$/.test(String(lot.cnCode || "")))
      return failure("PRECURSOR_LOT_ID_OR_CN_INVALID");
    let path;
    try { path = assessFerPrecursorPath(lot); }
    catch { return failure("PRECURSOR_PATH_INVALID", { lotId: lot.id }); }
    if (path.mode === "BLOCKED") return failure("PRECURSOR_PATH_BLOCKED", { lotId: lot.id, pathReason: path.reason });
    const balance = assessFerPrecursorBalance(lot);
    if (!balance.balanced) return failure("PRECURSOR_MASS_BALANCE_FAILED", { lotId: lot.id, balanceReason: balance.reason });
    const quantity = decimal(lot.consumedT);
    if (quantity === null) return failure("PRECURSOR_CONSUMPTION_INVALID", { lotId: lot.id });
    let source = path.values;
    if (path.mode === "DEFAULT") {
      const chosen = lookupFerDefaultValue({ countryCode: path.countryCode, cnCode: lot.cnCode, year: path.defaultYear, originKind: path.originKind });
      if (chosen.status !== "FOUND") return failure(chosen.reason, { lotId: lot.id, defaultYear: path.defaultYear });
      if (chosen.seeIndir === null) return failure("INDIRECT_APPLICABILITY_REVIEW_REQUIRED", { lotId: lot.id, defaultValue: chosen });
      if (chosen.sefa === null) return failure("SEFA_BENCHMARK_MISSING", { lotId: lot.id, defaultValue: chosen });
      source = chosen;
    }
    if (source?.unit !== "tCO2e/t" && path.mode !== "ZERO")
      return failure("PRECURSOR_VALUE_UNIT_INVALID", { lotId: lot.id });
    const values = Object.fromEntries(COMPONENTS.map((key) => [key, decimal(source?.[key])]));
    if (COMPONENTS.some((key) => values[key] === null))
      return failure("PRECURSOR_VALUE_INVALID", { lotId: lot.id });
    const row = { lotId: lot.id, cnCode: lot.cnCode, quantity, values, mode: path.mode };
    byId.set(lot.id, row);
    if (!byCn.has(lot.cnCode)) byCn.set(lot.cnCode, []);
    byCn.get(lot.cnCode).push(row);
  }
  const entries = new Map();
  for (const entry of processConsumptions) {
    const quantity = decimal(entry?.quantityT);
    if (!entry?.processId || !byCn.has(entry.cnCode) || quantity === null || quantity === 0n)
      return failure("PROCESS_CONSUMPTION_INVALID");
    const key = `${entry.cnCode}\u0000${entry.processId}\u0000${entry.lotId || ""}`;
    if (entries.has(key)) return failure("PROCESS_CONSUMPTION_DUPLICATE");
    entries.set(key, { ...entry, quantity });
  }
  const result = [];
  for (const [cnCode, sources] of byCn) {
    const contributing = sources.filter((row) => row.quantity > 0n);
    const strategy = contributing.length <= 1 ? "DEFAULT" : (strategyByCn[cnCode] || "DEFAULT");
    if (!["DEFAULT", "PROCESS_SPECIFIC"].includes(strategy)) return failure("AVERAGING_STRATEGY_INVALID", { cnCode });
    const allocations = [...entries.values()].filter((entry) => entry.cnCode === cnCode);
    if (!allocations.length) return failure("PROCESS_CONSUMPTION_MISSING", { cnCode });
    const totalConsumed = sources.reduce((sum, row) => sum + row.quantity, 0n);
    const totalAllocated = allocations.reduce((sum, row) => sum + row.quantity, 0n);
    if (totalConsumed !== totalAllocated) return failure("PROCESS_CONSUMPTION_MISMATCH", { cnCode });
    if (strategy === "DEFAULT") {
      if (allocations.some((entry) => entry.lotId)) return failure("DEFAULT_ALLOCATION_MUST_BE_AGGREGATED", { cnCode });
      const values = average(contributing);
      if (!values) return failure("PRECURSOR_NOT_CONSUMED", { cnCode });
      result.push({ cnCode, strategy, values,
        processes: allocations.map((entry) => ({ processId: entry.processId, quantityT: format(entry.quantity), values })) });
      continue;
    }
    if (allocations.some((entry) => !entry.lotId || !byId.has(entry.lotId)
      || byId.get(entry.lotId).cnCode !== cnCode || !entry.evidenceId || !SHA.test(entry.sha256 || "")
      || !entry.sourceLocator || !entry.confirmedBy))
      return failure("PROCESS_SPECIFIC_EVIDENCE_MISSING", { cnCode });
    for (const source of sources) {
      const allocated = allocations.filter((entry) => entry.lotId === source.lotId)
        .reduce((sum, entry) => sum + entry.quantity, 0n);
      if (allocated !== source.quantity) return failure("SOURCE_PROCESS_CONSUMPTION_MISMATCH", { cnCode, lotId: source.lotId });
    }
    const processIds = [...new Set(allocations.map((entry) => entry.processId))];
    result.push({ cnCode, strategy, values: null, processes: processIds.map((processId) => {
      const uses = allocations.filter((entry) => entry.processId === processId);
      return { processId, quantityT: format(uses.reduce((sum, row) => sum + row.quantity, 0n)),
        values: average(uses.map((row) => ({ quantity: row.quantity, values: byId.get(row.lotId).values }))) };
    }) });
  }
  return { status: "REVIEW_REQUIRED", reason: "J_K_NUMERIC_PREVIEW_NEEDS_SOURCE_AND_WORKBOOK_REVIEW", byCn: result };
}

module.exports = { assessFerPrecursorAveraging };
