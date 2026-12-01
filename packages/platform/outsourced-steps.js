"use strict";

// Work done on a product outside this installation. Whether a step counts follows the
// step and its energy; undeclared is unknown, an empty list is "none".
const STEPS = Object.freeze({ COATING: "IN", HEAT_TREATMENT: "IN", BLASTING: "IN", PLATING: "OUT", OTHER: "REVIEW" });
const ENERGY = new Set(["ELECTRIC", "NATURAL_GAS", "OTHER_FUEL", "UNKNOWN"]);
const BASE_UNITS = new Set(["PIECES", "KG", "M2"]);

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

module.exports = { normalizeOutsourced, normalizeAllocation, stepKey, stepStatus };
