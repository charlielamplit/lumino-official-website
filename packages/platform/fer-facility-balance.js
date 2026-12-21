"use strict";

const SHA256 = /^[a-f0-9]{64}$/i;
const DECIMAL = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,6})?$/;
const SCALE = 1000000n;
const CATEGORIES = ["sourceStreams", "nonCbam", "processes"];

function decimal(value) {
  const text = String(value ?? "");
  if (!DECIMAL.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, "0") || "0");
}

function formatted(value) {
  const whole = value / SCALE;
  const fraction = String(value % SCALE).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function evidenced(row, year) {
  return row && row.periodStart === `${year}-01-01` && row.periodEnd === `${year}-12-31`
    && row.factVersionId && SHA256.test(row.evidenceSha256 || "") && row.confirmedBy;
}

function reviewedDecision(row, year, facilityRecordId) {
  return row && String(row.serviceYear) === String(year) && row.facilityRecordId === facilityRecordId && row.reviewerId && row.decisionVersion
    && SHA256.test(row.evidenceSha256 || "") && String(row.reason || "").trim();
}

// Reconciles annual emissions rollups for one facility. The caller must first
// resolve each rollup from the tenant's asset pool; heat, power and waste-gas
// flows have separate balances and cannot be inferred from these emissions.
function assessFacilityBalance({ serviceYear, facilityRecordId, processIds = [], facts = {}, applicability = {}, differenceDecision = null } = {}) {
  const year = String(serviceYear || "");
  const blockers = [];
  if (!/^20\d{2}$/.test(year) || !facilityRecordId) blockers.push("INVALID_SCOPE");
  const processes = new Set(processIds);
  const totals = {};
  const refs = {};

  for (const category of CATEGORIES) {
    const rows = facts[category] || [];
    if (!Array.isArray(rows)) { blockers.push(`${category}:INVALID_ROWS`); continue; }
    const decision = applicability[category];
    if (!rows.length) {
      if (category === "sourceStreams" || category === "processes" || !reviewedDecision(decision, year, facilityRecordId)) blockers.push(`${category}:MISSING`);
      else refs[category] = [{ decisionVersion: decision.decisionVersion, reviewerId: decision.reviewerId, evidenceSha256: decision.evidenceSha256 }];
      totals[category] = 0n;
      continue;
    }
    let sum = 0n;
    refs[category] = [];
    const seen = new Set();
    for (const [index, row] of rows.entries()) {
      const value = decimal(row?.emissionsTco2e);
      if (row?.facilityRecordId !== facilityRecordId || !evidenced(row, year) || row.unit !== "tCO2e" || value === null
        || seen.has(row.factVersionId)
        || (category === "processes" && !processes.has(row.processId))) {
        blockers.push(`${category}:${index}:INVALID_FACT`);
        continue;
      }
      seen.add(row.factVersionId);
      sum += value;
      refs[category].push({ factVersionId: row.factVersionId, evidenceSha256: row.evidenceSha256, confirmedBy: row.confirmedBy });
    }
    totals[category] = sum;
  }

  const difference = (totals.sourceStreams || 0n) - (totals.nonCbam || 0n) - (totals.processes || 0n);
  if (difference < 0n) blockers.push("PROCESS_EXCEEDS_FACILITY");
  if (difference !== 0n && !reviewedDecision(differenceDecision, year, facilityRecordId)) blockers.push("UNEXPLAINED_DIFFERENCE");
  return {
    readyForReview: blockers.length === 0,
    emissionsReconciled: blockers.length === 0 && difference === 0n,
    blockers,
    facilityEmissionsTco2e: formatted(totals.sourceStreams || 0n),
    nonCbamEmissionsTco2e: formatted(totals.nonCbam || 0n),
    processEmissionsTco2e: formatted(totals.processes || 0n),
    differenceTco2e: formatted(difference),
    refs,
  };
}

module.exports = { assessFacilityBalance };
