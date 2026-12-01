import { getCalculatorLookup } from "./cbam-lookup.js";
import { suggestPrecursorsWithModel } from "./precursor-model.js";

// Shared by the public calculator and the customer Portal: the model proposes
// structure only, and every code and factor is checked against the tables.
export function digitsOnly(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function valueFor(code, lookup, country, year) {
  const info = lookup.getCnCodeInfo(code);
  const def = lookup.getDefaultEmission(code, country, year);
  const benchmark = lookup.getPrecursorBenchmark(code, country, year);
  if (!info || !def || !(benchmark?.columnB > 0)) return null;
  const defaultValue = info.hasIndirectEmissions || !(def.total > 0)
    ? def.seeWithMarkup : def.seeWithMarkup * def.direct / def.total;
  const full = lookup.actualFull.byCnCode?.[code]
    || lookup.actualFull._fallbackByCategory?.[info.aggregatedCategory];
  const estimateValue = full
    ? full.direct + (info.hasIndirectEmissions ? full.indirect || 0 : 0) : null;
  return { info, def, benchmark, defaultValue, estimateValue };
}

export function normalizePrecursorCode(code, lookup, country, year) {
  if (valueFor(code, lookup, country, year)) return { code, mappedFrom: null };
  // An LLM sometimes invents a suffix 00. Only map within the same six-digit
  // category when all valid children have identical costing factors and BM.
  if (!/^\d{6}00$/.test(code)) return null;
  const candidates = lookup.cnCodes.map((item) => item.cnCode)
    .filter((candidate) => candidate.startsWith(code.slice(0, 6)))
    .map((candidate) => ({ code: candidate, values: valueFor(candidate, lookup, country, year) }))
    .filter((candidate) => candidate.values);
  if (!candidates.length) return null;
  const first = candidates[0].values;
  if (!candidates.every(({ values }) =>
    values.defaultValue === first.defaultValue
    && values.benchmark.columnB === first.benchmark.columnB
    && values.estimateValue === first.estimateValue
    && values.info.hasIndirectEmissions === first.info.hasIndirectEmissions)) return null;
  return { code: candidates[0].code, mappedFrom: code };
}

export function checkPrecursorProposals(precursorsRaw, { lookup, cnCode, country, year }) {
  const { actualFull } = lookup;
  const seen = new Set();
  const precursors = [];
  const rejected = [];
  for (const item of precursorsRaw) {
    const rawCode = digitsOnly(item?.cnCode);
    const normalized = normalizePrecursorCode(rawCode, lookup, country, year);
    if (!normalized) { rejected.push(rawCode || "missing"); continue; }
    const code = normalized.code;
    if (code === cnCode) { rejected.push(`${code}:same_as_finished_good`); continue; }
    if (seen.has(code)) continue;
    const consumption = Number(item?.consumption);
    if (!Number.isFinite(consumption) || consumption <= 0 || consumption > 10) {
      rejected.push(`${code}:consumption`);
      continue;
    }
    seen.add(code);
    const { info, def, benchmark: bench, defaultValue } = valueFor(code, lookup, country, year);
    const full = actualFull.byCnCode?.[code] || actualFull._fallbackByCategory?.[info.aggregatedCategory];
    let estimateValue = null;
    if (full) {
      estimateValue = full.direct + (info.hasIndirectEmissions ? full.indirect || 0 : 0);
    }
    if (!(estimateValue >= 0)) { rejected.push(`${code}:actual`); continue; }
    precursors.push({
      name: String(item?.name ?? ""),
      cnCode: code,
      mappedFrom: normalized.mappedFrom,
      estimateValue,
      consumption,
      reason: String(item?.reason ?? ""),
      defaultValue,
      defaultIsGlobalWorst: Boolean(def.isGlobalWorst || def.usingGlobalWorst),
      benchmarkA: bench?.columnA ?? null,
      benchmarkB: bench?.columnB ?? null,
    });
  }
  return { precursors, rejected };
}

export function precursorModelContext(desc, productionRoute, lookup) {
  return `${desc}\n用户描述的工艺与直接外购投入：${productionRoute || "未提供；请标明仅按典型路线推测"}\n当前数据表可用的 8 位 CN 码（只能从中选）：${lookup.cnCodes.map((item) => item.cnCode).join(",")}`;
}

// Portal use: off unless enabled, aiberm over https only, listed tenants only.
export function precursorSuggestConfig(env = process.env) {
  const tenants = String(env.PORTAL_PRECURSOR_SUGGEST_TENANTS || "").split(",").map((item) => item.trim()).filter(Boolean);
  let allowedHost = false;
  try {
    const url = new URL(String(env.ADVISOR_OPENAI_BASE_URL || ""));
    allowedHost = url.protocol === "https:" && (url.hostname === "aiberm.com" || url.hostname.endsWith(".aiberm.com"));
  } catch { allowedHost = false; }
  return { enabled: env.PORTAL_PRECURSOR_SUGGEST_ENABLED === "1" && tenants.length > 0 && allowedHost && Boolean(env.ADVISOR_OPENAI_API_KEY), tenants };
}

// Sends the CN code, the public catalogue description and the route text only.
export async function suggestForProduct({ cnCode, productionRoute = "", year }) {
  const lookup = await getCalculatorLookup();
  const info = lookup.getCnCodeInfo(cnCode);
  if (!info) return { precursors: [], model: null, reason: "NOT_IN_TABLE" };
  if (cnCode === "26011200") return { precursors: [], model: null, reason: "UPSTREAM" };
  const desc = String(info.zh || info.description || "").slice(0, 250);
  const suggested = await suggestPrecursorsWithModel({ cnCode, productDesc: precursorModelContext(desc, productionRoute, lookup), signal: AbortSignal.timeout(50_000) });
  const { precursors, rejected } = checkPrecursorProposals(suggested.precursors, { lookup, cnCode, country: "China", year });
  // Unlike a cost estimate, a partly valid proposal still helps a person fill the form.
  return { model: suggested.model, rejected: rejected.length, reason: precursors.length ? null : rejected.length ? "NOT_VERIFIABLE" : "NONE_FOUND",
    precursors: precursors.map(({ cnCode: code, name, consumption, reason }) => ({ cnCode: code, name: name.slice(0, 80), consumption, reason: reason.slice(0, 200) })) };
}
