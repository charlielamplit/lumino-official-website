"use strict";

// Work done on a product outside this installation. Whether a step counts follows the
// step and its energy; undeclared is unknown, an empty list is "none". 2025/2547 Annex I
// 3.16.2 lists coating and galvanizing (hot-dip) and excludes plating (electrolytic).
const STEPS = Object.freeze({ COATING: "IN", HEAT_TREATMENT: "IN", BLASTING: "IN", GALVANIZING: "IN", PLATING: "OUT", OTHER: "REVIEW" });
const ENERGY = new Set(["ELECTRIC", "NATURAL_GAS", "OTHER_FUEL", "UNKNOWN"]);
const BASE_UNITS = new Set(["PIECES", "KG", "T", "M2"]);

function invalid(message) {
  return Object.assign(new Error(message), { code: "VALIDATION_FAILED", httpStatus: 400 });
}

function normalizeOutsourced(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length > 10) throw invalid("外协工序不正确");
  const rows = raw.map((item) => {
    const contractor = String(item?.contractor ?? "").replace(/\s+/g, " ").trim();
    if (!Object.hasOwn(STEPS, String(item?.step)) || !ENERGY.has(item?.energy)) throw invalid("请选择外协工序和用能方式");
    if (contractor.length < 2 || contractor.length > 120) throw invalid("请填写外协厂名称");
    return { step: item.step, contractor, energy: item.energy };
  });
  if (new Set(rows.map(stepKey)).size !== rows.length) throw invalid("外协工序重复");
  return rows.sort((a, b) => (stepKey(a) < stepKey(b) ? -1 : 1));
}

function stepKey(row) {
  return JSON.stringify([row.step, row.contractor.toLowerCase()]);
}

// COUNTED steps need gas data; everything else is settled by the declaration itself.
function stepStatus(row) {
  if (STEPS[row.step] === "OUT") return "EXCLUDED";
  if (STEPS[row.step] === "REVIEW") return "REVIEW";
  return { ELECTRIC: "INDIRECT_ONLY", NATURAL_GAS: "COUNTED", OTHER_FUEL: "FUEL_NOT_SUPPORTED", UNKNOWN: "ENERGY_UNKNOWN" }[row.energy];
}

function normalizeAllocation(raw, parse) {
  const number = (value) => { try { return parse(String(value ?? "")); } catch { throw invalid("请填写分摊总量和本企业数量"); } };
  const total = number(raw?.totalBase);
  const own = number(raw?.ownBase);
  if (!BASE_UNITS.has(raw?.baseUnit)) throw invalid("请选择分摊依据");
  if (Number(own) > Number(total)) throw invalid("本企业数量不能大于总量");
  return { totalBase: total, ownBase: own, baseUnit: raw.baseUnit };
}

// Rows read off one bill for one step must agree on its period and totals, and must
// not claim more than all of it. Other customers' shares are unknown, so less is normal.
function allocationProblems(inputs) {
  const groups = new Map();
  for (const row of inputs.filter((item) => item.dataItemCode === "OUTSOURCED_GAS_NM3" && item.allocation)) {
    const key = JSON.stringify([row.stepKey, row.allocation.sha256]);
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  // Integers, so that decimal shares add up exactly.
  const scaled = (value) => { const [whole, part = ""] = String(value).split("."); return BigInt(whole + part.slice(0, 12).padEnd(12, "0")); };
  const total = (row) => scaled(String(row.rawValue).replaceAll(",", "")) * (row.rawUnit === "万Nm3" ? 10000n : 1n);
  const problems = [];
  for (const rows of groups.values()) {
    const overlap = (one, two) => one.periodStart <= two.periodEnd && two.periodStart <= one.periodEnd;
    const agree = (one, two) => one.periodStart === two.periodStart && one.periodEnd === two.periodEnd && total(one) === total(two)
      && one.allocation.baseUnit === two.allocation.baseUnit && scaled(one.allocation.totalBase) === scaled(two.allocation.totalBase);
    const [step, contractor] = JSON.parse(rows[0].stepKey);
    if (rows.some((one) => rows.some((two) => overlap(one, two) && !agree(one, two)))) problems.push({ code: "OUTSOURCED_TOTALS_DIFFER", step, contractor });
    else if (rows.some((one) => rows.filter((two) => agree(one, two)).reduce((sum, row) => sum + scaled(row.allocation.ownBase), 0n) > scaled(one.allocation.totalBase))) problems.push({ code: "OUTSOURCED_OVER_ALLOCATED", step, contractor });
  }
  return problems;
}

module.exports = { allocationProblems, normalizeOutsourced, normalizeAllocation, stepKey, stepStatus };
