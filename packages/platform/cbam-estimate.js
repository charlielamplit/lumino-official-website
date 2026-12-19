"use strict";

const { FUEL_ITEMS } = require("./data-items.js");
const { allocationProblems, stepKey, stepStatus } = require("./outsourced-steps.js");
const { precursorKey } = require("./product-variants.js");
const { perUnit } = require("./fuel-factors.js");

// Specific embedded emissions of steel and aluminium goods, from one locked snapshot.
// A missing input is a stated reason and no number; it is never read as zero.
const ENGINE_VERSION = "see-direct-8";
const SECTORS = new Set(["Iron and Steel", "Aluminium"]);
const FUELS = new Set(FUEL_ITEMS);
const COUNTRY_ALIASES = new Map(Object.entries({ 中国: "China", 中华人民共和国: "China", 中国大陆: "China", prc: "China", cn: "China", 日本: "Japan", 印度: "India", 越南: "Viet Nam", 印度尼西亚: "Indonesia", 印尼: "Indonesia",
  土耳其: "Türkiye", 俄罗斯: "Russian Federation", 泰国: "Thailand", 马来西亚: "Malaysia", 巴西: "Brazil", 韩国: "Korea, Republic of (South Korea" }));

const round = (value) => Number(value.toFixed(6));
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
const dayMs = 86400000;
const day = (text) => Date.parse(`${text}T00:00:00Z`) / dayMs;

// Days as merged, sorted spans, so that two sets of periods can be compared.
function spans(rows) {
  const out = [];
  for (const [start, end] of rows.map((row) => [day(row.periodStart), day(row.periodEnd)]).sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}
const inside = (start, end, list) => list.some(([from, to]) => day(start) >= from && day(end) <= to);

function originCountry(raw, countries) {
  const text = String(raw || "").trim();
  const name = COUNTRY_ALIASES.get(text.toLowerCase()) || text;
  return countries.find((item) => item.toLowerCase() === name.toLowerCase()) || null;
}

// The table falls back to the worst country when it has no entry; that is a choice
// for a person, so it is reported instead of used.
function defaultValue(precursor, year, lookup) {
  const country = originCountry(precursor.country, lookup.countries);
  if (!country) return { issue: "ORIGIN_UNKNOWN" };
  const found = lookup.getDefaultEmission(precursor.cnCode, country, year);
  if (!found || found.usingGlobalWorst || !(found.total > 0)) return { issue: "DEFAULT_NOT_AVAILABLE" };
  return { value: round(found.seeWithMarkup * found.direct / found.total), source: "EU_DEFAULT", country, route: found.route || null };
}

const ROUTES = /\(([A-L])\)/g;
// Values in force from 2027 are to be revised from the final ETS benchmarks, so only
// 2026 is offered.
const COST_YEAR = 2026;

// The value of one route, or of every route when they agree. Nothing is picked for the
// reader: the routes differ by more than ten times.
function pick(entries, routes) {
  const usable = entries.filter(([, route, period]) => period !== 2 && (route === null || !routes || routes.includes(route)));
  return new Set(usable.map(([value]) => value)).size === 1 ? usable[0][0] : null;
}

// Embedded free allocation, Regulation (EU) 2025/2620: the process benchmark (column A)
// plus each precursor at its default benchmark (column B, default route of its origin).
function freeAllocation(product, lines, output, year, lookup) {
  const factor = lookup.cbamFactor(year);
  if (year !== COST_YEAR || factor === null) return { sefa: null, issues: [{ code: "COST_YEAR_NOT_SUPPORTED" }] };
  const issues = [];
  const own = lookup.getBenchmarks(product.cnCode.slice(0, 8));
  const process = own && pick(own.a, null);
  if (!own) issues.push({ code: "BENCHMARK_MISSING" });
  else if (process === null) issues.push({ code: "PRODUCTION_ROUTE_NEEDED" });
  const parts = lines.map((line) => {
    const label = { cnCode: line.cnCode, supplier: line.supplier, producer: line.producer, country: line.country, sourcing: line.sourcing };
    // A verified value for emissions needs the verified allocation that goes with it: the
    // default one belongs to another route and could cancel out real emissions.
    if (line.source !== "EU_DEFAULT") {
      const [found, ...more] = line.allocations;
      const pair = found && !more.length && ["documentRef", "reportSha256", "periodStart", "periodEnd"].every((name) => found[name] && found[name] === line.declared[name]);
      if (!pair) { issues.push({ code: found ? "SUPPLIER_ALLOCATION_MISMATCH" : "SUPPLIER_ALLOCATION_MISSING", detail: label }); return null; }
      // The declared value already carries the factors of the precursor's own year.
      return { ...label, sefa: Number(found.value), source: "VERIFIED_SUPPLIER", factVersionId: found.factVersionId };
    }
    const table = lookup.getBenchmarks(line.cnCode.slice(0, 8));
    const routes = [...String(lookup.getDefaultEmission(line.cnCode, line.sourceCountry, year)?.route || "").matchAll(ROUTES)].map((match) => match[1]);
    const benchmark = table && pick(table.b, routes);
    if (benchmark === null) { issues.push({ code: table ? "PRECURSOR_ROUTE_UNKNOWN" : "BENCHMARK_MISSING", detail: label }); return null; }
    return { ...label, sefa: round(factor * lookup.cscf * benchmark), source: "EU_DEFAULT", benchmark, routes };
  });
  if (issues.length) return { sefa: null, issues };
  const embedded = sum(lines.map((line, i) => ({ share: line.quantity / output, ...parts[i] })), (item) => item.share * (item.benchmark === undefined ? item.sefa : factor * lookup.cscf * item.benchmark));
  return { sefa: round(factor * lookup.cscf * process + embedded), processBenchmark: process, precursors: parts, issues };
}

// Certificates per tonne of goods, and their price in each published quarter. Which
// quarter applies follows the import, which the producer does not decide.
function certificates(see, sefa, lookup) {
  if (see === null || sefa === null) return { certificates: null, costs: [] };
  const perTonne = round(Math.max(0, see - sefa));
  return { certificates: perTonne, costs: lookup.certificatePrices.map(({ quarter, price }) => ({ quarter, price, perTonne: Number((perTonne * price).toFixed(2)) })) };
}

function totalCosts(cost, quantity) {
  const tonnes = Number(quantity);
  return Number.isFinite(tonnes) && tonnes > 0 && cost.certificates !== null
    ? cost.costs.map(({ quarter, price }) => ({ quarter, price, total: Number((cost.certificates * price * tonnes).toFixed(2)) })) : [];
}

// When the finished good uses its EU default SEE, Regulation (EU) 2025/2620
// Annex point 4 requires the matching Column B benchmark. The actual-value
// process + precursor allocation cannot be reused for this scenario.
function defaultAllocation(cnCode, route, year, lookup) {
  const factor = lookup.cbamFactor(year);
  if (year !== COST_YEAR || factor === null) return { sefa: null, issue: "COST_YEAR_NOT_SUPPORTED" };
  const table = lookup.getBenchmarks(cnCode.slice(0, 8));
  if (!table) return { sefa: null, issue: "BENCHMARK_MISSING" };
  const routes = [...String(route || "").matchAll(ROUTES)].map((match) => match[1]);
  const benchmark = pick(table.b, routes);
  if (benchmark === null) return { sefa: null, issue: "DEFAULT_ROUTE_UNKNOWN" };
  return { sefa: round(factor * lookup.cscf * benchmark), benchmark, route: route || null };
}

// A finished good using EU defaults does not need an installation's actual
// activity data. The declarant must still provide its origin and quantity.
function estimateDefaultGoods({ serviceYear, products }, lookup) {
  const rows = products.map((product) => {
    const issues = [];
    const info = lookup.getCnCodeInfo(product.cnCode);
    if (!info || !SECTORS.has(info.sector) || info.hasIndirectEmissions) issues.push({ code: "SECTOR_NOT_SUPPORTED" });
    const quantity = Number(product.quantityTonnes);
    if (!Number.isFinite(quantity) || quantity <= 0) issues.push({ code: "QUANTITY_MISSING" });
    const value = defaultValue(product, serviceYear, lookup);
    if (value.issue) issues.push({ code: value.issue });
    const allocation = value.value === undefined ? { sefa: null, issue: value.issue }
      : defaultAllocation(product.cnCode, value.route, serviceYear, lookup);
    if (allocation.issue && allocation.issue !== value.issue) issues.push({ code: allocation.issue });
    const see = issues.some((item) => item.code === "SECTOR_NOT_SUPPORTED") ? null : value.value ?? null;
    const cost = certificates(see, allocation.sefa, lookup);
    return { productRecordId: product.productRecordId, name: product.name, cnCode: product.cnCode,
      country: value.country || null, quantityTonnes: Number.isFinite(quantity) && quantity > 0 ? quantity : null,
      method: "EU_DEFAULT", see, allocation, ...cost,
      totalCosts: totalCosts(cost, quantity),
      issues };
  });
  return { engineVersion: ENGINE_VERSION, serviceYear, dataPack: lookup.dataPack, products: rows };
}

function precursorQuantity(content, precursor, product, facilityId, outputs) {
  const key = precursorKey(precursor);
  const choice = content.precursorQuantity.find((item) => item.facilityRecordId === facilityId && precursorKey(item.precursor) === key);
  const totals = (basis) => choice?.totals.find((item) => item.basis === basis)?.values || [];
  if (!choice?.basis) return { issue: "PRECURSOR_QUANTITY_MISSING" };
  if (choice.basis === "ISSUED_QUANTITY") {
    const own = totals("ISSUED_QUANTITY").find((item) => item.productRecordId === product.recordId);
    return own ? { quantity: Number(own.total), basis: choice.basis, allocated: false } : { issue: "PRECURSOR_ISSUE_MISSING" };
  }
  const total = sum(totals(choice.basis), (item) => Number(item.total));
  const linked = new Set(content.scope.productionLinks.filter((item) => item.facilityId === facilityId).map((item) => item.productId));
  const users = content.scope.products.filter((item) => linked.has(item.recordId)).flatMap((item) => item.precursors.filter((entry) => precursorKey(entry) === key).map((entry) => ({ recordId: item.recordId, consumption: Number(entry.consumption || 0) })));
  if (users.length === 1) return { quantity: total, basis: choice.basis, allocated: false };
  // Output × confirmed unit consumption; one unknown user makes every share unknown.
  const weights = users.map((user) => ({ ...user, weight: (outputs.get(`${facilityId}|${user.recordId}`)?.quantity || 0) * user.consumption }));
  if (weights.some((item) => !(item.weight > 0))) return { issue: "ALLOCATION_NOT_POSSIBLE" };
  const share = weights.find((item) => item.recordId === product.recordId).weight / sum(weights, (item) => item.weight);
  return { quantity: total * share, basis: choice.basis, allocated: true, share: round(share) };
}

function estimate(content, lookup) {
  if (content.schemaVersion !== 10) throw Object.assign(new Error("快照格式过旧，请重新锁定"), { code: "VALIDATION_FAILED", httpStatus: 400 });
  const year = content.serviceYear;
  const facilities = new Map(content.scope.facilities.map((item) => [item.recordId, item]));
  const outputs = new Map();
  for (const link of content.scope.productionLinks) {
    const rows = content.inputs.filter((item) => item.dataItemCode === "PRODUCTION_T" && item.facilityRecordId === link.facilityId && item.productRecordId === link.productId);
    const qualified = rows.every((item) => item.outputBasis === "QUALIFIED_OUTPUT");
    outputs.set(`${link.facilityId}|${link.productId}`, { rows, qualified, quantity: rows.length && qualified ? sum(rows, (item) => Number(item.value)) : null, spans: spans(rows) });
  }
  const problems = allocationProblems(content.inputs);
  // Fuel burned at a facility, in t CO2 with the expert's factors, shared over its products by output.
  const factors = content.fuelFactors || {};
  const facilityFuel = (facilityId) => {
    const rows = content.inputs.filter((item) => item.facilityRecordId === facilityId && FUELS.has(item.dataItemCode));
    const missing = [...new Set(rows.filter((item) => !factors[item.dataItemCode]).map((item) => item.dataItemCode))];
    const made = content.scope.productionLinks.filter((link) => link.facilityId === facilityId).map((link) => outputs.get(`${link.facilityId}|${link.productId}`).quantity);
    return { rows, missing, emissions: missing.length ? null : sum(rows, (item) => Number(item.value) * perUnit(factors[item.dataItemCode])),
      output: made.every((quantity) => quantity !== null) ? sum(made, (quantity) => quantity) : null };
  };
  const results = content.scope.productionLinks.filter((link) => content.scope.products.find((item) => item.recordId === link.productId)?.cbamMethod !== "EU_DEFAULT").map((link) => {
    const product = content.scope.products.find((item) => item.recordId === link.productId);
    const info = lookup.getCnCodeInfo(product.cnCode);
    const output = outputs.get(`${link.facilityId}|${link.productId}`);
    const issues = [];
    const add = (code, detail = null) => issues.push({ code, ...(detail ? { detail } : {}) });
    if (product.origin === "RESALE") add("RESALE_PRODUCT");
    if (!info || !SECTORS.has(info.sector) || info.hasIndirectEmissions) add("SECTOR_NOT_SUPPORTED");
    if (!output.rows.length) add("OUTPUT_MISSING");
    else if (!output.qualified) add("OUTPUT_NOT_QUALIFIED");
    const fuels = content.inputs.filter((item) => item.facilityRecordId === link.facilityId && FUELS.has(item.dataItemCode));
    const facility = facilities.get(link.facilityId);
    // The statement is made for one year and does not follow the facility into the next.
    const declaredNone = facility?.noFuelYear === year;
    if ((fuels.length || facility?.fuelRecorded) && declaredNone) add("FUEL_CONTRADICTION");
    let ownFuel = 0;
    if (!declaredNone && fuels.length) {
      const fuel = facilityFuel(link.facilityId);
      if (fuel.missing.length) add("FUEL_FACTOR_NOT_APPROVED");
      else if (!fuel.output) add("FUEL_ALLOCATION_OUTPUT_MISSING");
      else if (output.quantity !== null) ownFuel = fuel.emissions * output.quantity / fuel.output;
    } else if (!declaredNone && facility?.fuelRecorded) add("FUEL_NOT_SELECTED");
    else if (!declaredNone) add("FUEL_STATUS_UNKNOWN");
    let outsourcedEmissions = 0;
    if (!link.outsourced) add("OUTSOURCED_STATUS_UNKNOWN");
    for (const row of link.outsourced || []) {
      const status = stepStatus(row);
      if (status === "EXCLUDED" || status === "INDIRECT_ONLY") continue;
      if (status !== "COUNTED") { add(`OUTSOURCED_${status}`, row); continue; }
      const used = content.inputs.filter((item) => item.dataItemCode === "OUTSOURCED_GAS_NM3" && item.facilityRecordId === link.facilityId && item.productRecordId === product.recordId && item.stepKey === stepKey(row));
      // A gap is named. It is not zero, and no stand-in value has been approved.
      if (!used.length) add("OUTSOURCED_GAP", row);
      else if (new Set(used.map((item) => item.outputBasis)).size > 1) add("OUTSOURCED_MIXED_BASIS", row);
      else {
        for (const item of problems) if (stepKey(item) === stepKey(row)) add(item.code, row);
        // Gas of months without output, or output of months without gas, is not this output's gas.
        if (output.rows.length && used.some((item) => !inside(item.periodStart, item.periodEnd, output.spans))) add("OUTSOURCED_OUTSIDE_OUTPUT_PERIOD", row);
        const covered = spans(used);
        // Batches are dated by delivery and need not touch every day.
        if (used[0].outputBasis === "SHARE_ALLOCATED" && output.spans.some(([from, to]) => !covered.some(([start, end]) => start <= from && end >= to))) add("OUTSOURCED_PERIOD_GAP", row);
        if (!factors.OUTSOURCED_GAS_NM3) add("OUTSOURCED_FACTOR_NOT_APPROVED", row);
        else outsourcedEmissions += sum(used, (item) => Number(item.value)) * perUnit(factors.OUTSOURCED_GAS_NM3);
      }
    }
    if (!product.precursors.length) add("PRECURSORS_NOT_LISTED");
    const lines = product.precursors.map((precursor) => {
      const label = { cnCode: precursor.cnCode, supplier: precursor.supplier, producer: precursor.producer || "", country: precursor.country, sourcing: precursor.sourcing };
      if (precursor.sourcing !== "PURCHASED") { add("OWN_PRECURSOR_NOT_SUPPORTED", label); return { ...label, quantity: null, value: null }; }
      const amount = precursorQuantity(content, precursor, product, link.facilityId, outputs);
      if (amount.issue) add(amount.issue, label);
      // Issues dated outside the produced periods would be divided by output they did not make.
      const key = precursorKey(precursor);
      const documents = content.inputs.filter((item) => item.dataItemCode === "PRECURSOR_T" && item.facilityRecordId === link.facilityId && item.outputBasis === amount.basis
        && precursorKey({ ...item.precursor }) === key && (item.productRecordId === null || item.productRecordId === product.recordId));
      if (output.rows.length && documents.some((item) => !inside(item.periodStart, item.periodEnd, output.spans))) add("PRECURSOR_OUTSIDE_OUTPUT_PERIOD", label);
      const supplier = content.supplierEmissions.find((item) => item.facilityRecordId === link.facilityId && precursorKey(item.precursor) === key);
      const declared = supplier?.values || [];
      let value;
      if (product.cbamMethod === "MIXED") value = defaultValue(precursor, year, lookup);
      else if (declared.length > 1) value = { issue: "SEVERAL_DECLARATIONS" };
      else if (declared.length && output.spans.some(([from, to]) => from < day(declared[0].periodStart) || to > day(declared[0].periodEnd))) value = { issue: "DECLARATION_PERIOD" };
      else if (declared.length) value = { value: Number(declared[0].value), source: "VERIFIED_SUPPLIER", factVersionId: declared[0].factVersionId };
      else value = product.cbamMethod === "ACTUAL" ? { issue: "SUPPLIER_DECLARATION_MISSING" } : defaultValue(precursor, year, lookup);
      if (value.issue) add(value.issue, label);
      return { ...label, quantity: amount.quantity === undefined ? null : round(amount.quantity), basis: amount.basis || null, allocated: amount.allocated || false, share: amount.share ?? null,
        value: value.value ?? null, source: value.source || null, sourceCountry: value.country || null, ...(value.source === "VERIFIED_SUPPLIER" ? { declared: declared[0], allocations: supplier.allocations } : {}), factVersionId: value.factVersionId || null };
    });
    const direct = ownFuel + outsourcedEmissions;
    const see = issues.length ? null : round((sum(lines, (line) => line.quantity * line.value) + direct) / output.quantity);
    const allocation = see === null ? { sefa: null, issues: [] } : freeAllocation(product, lines, output.quantity, year, lookup);
    const cost = certificates(see, allocation.sefa, lookup);
    return { allocation, ...cost, totalCosts: totalCosts(cost, product.quantityTonnes || (product.cbamMethod ? null : output.quantity)),
      method: product.cbamMethod || "LEGACY_ACTUAL", country: product.country || null, quantityTonnes: product.quantityTonnes || null,
      facilityRecordId: link.facilityId, productRecordId: product.recordId, name: product.name, variant: product.variant, cnCode: product.cnCode, output: output.quantity === null ? null : round(output.quantity),
      fullYear: output.spans.length === 1 && output.spans[0][0] === day(`${year}-01-01`) && output.spans[0][1] === day(`${year}-12-31`),
      ownDirect: see === null ? null : round(direct / output.quantity), outsourced: (link.outsourced || []).map((row) => ({ ...row, status: stepStatus(row) })), precursors: lines, see, issues };
  });
  for (const row of estimateDefaultGoods({ serviceYear: year, products: content.scope.products.filter((item) => item.cbamMethod === "EU_DEFAULT" && item.origin !== "RESALE")
    .map((item) => ({ productRecordId: item.recordId, name: item.name, cnCode: item.cnCode, country: item.country, quantityTonnes: item.quantityTonnes })) }, lookup).products) {
    results.push({ ...row, facilityRecordId: null, variant: content.scope.products.find((item) => item.recordId === row.productRecordId)?.variant || null,
      output: row.quantityTonnes, fullYear: true, ownDirect: null, outsourced: [], precursors: [] });
  }
  // One CN code of one facility is reported as the output-weighted average of its products.
  const groups = new Map();
  for (const row of results.filter((item) => !item.issues.some((issue) => issue.code === "RESALE_PRODUCT"))) {
    const key = row.method === "EU_DEFAULT" ? `default|${row.productRecordId}` : `${row.facilityRecordId}|${row.cnCode}|${row.method}`;
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  const byCn = [...groups.values()].map((rows) => {
    const complete = rows.every((row) => row.see !== null && row.output > 0);
    const output = complete ? sum(rows, (row) => row.output) : null;
    return { facilityRecordId: rows[0].facilityRecordId, cnCode: rows[0].cnCode, products: rows.length, output: output === null ? null : round(output),
      see: complete ? round(sum(rows, (row) => row.see * row.output) / output) : null,
      sefa: complete && rows.every((row) => row.allocation.sefa !== null) ? round(sum(rows, (row) => row.allocation.sefa * row.output) / output) : null };
  }).map((row) => ({ ...row, ...certificates(row.see, row.sefa, lookup) }));
  const bought = results.some((row) => row.precursors.some((line) => line.basis && line.basis !== "ISSUED_QUANTITY"));
  const actualRows = results.filter((row) => row.method !== "EU_DEFAULT");
  return { engineVersion: ENGINE_VERSION, serviceYear: year, unit: "tCO2e/t", costBasis: { cbamFactor: lookup.cbamFactor(year), cscf: lookup.cscf, currency: "EUR" }, products: results, byCn,
    notes: ["INTERNAL_ONLY", "DIRECT_ONLY", ...(results.some((row) => row.method === "EU_DEFAULT") ? ["DEFAULT_GOODS"] : []),
      ...(actualRows.length ? ["OUTSOURCED_AS_DECLARED"] : []), ...(results.some((row) => row.certificates !== null) ? ["COST_PER_TONNE"] : []),
      ...(actualRows.some((row) => row.certificates !== null) ? ["LISTED_PRECURSORS_ONLY"] : []), ...(bought ? ["STOCK_CHANGE_NOT_INCLUDED"] : []), ...(actualRows.some((row) => row.see !== null && !row.fullYear) ? ["PARTIAL_YEAR"] : []),
      ...(content.inputs.some((item) => FUELS.has(item.dataItemCode)) && Object.keys(factors).length ? ["FUEL_BY_OUTPUT"] : [])], fuelFactors: factors };
}

// The same products under the EU default value for the good itself, next to the
// estimate. Worked out when read, so a signed estimate's content never changes. The
// installation is taken to be in China; a full-chain measured figure exists only when
// every precursor value comes from a verified supplier declaration.
function defaultComparison(result, lookup, country = "China") {
  if (!result?.products) return null;
  const withTotal = (scenario, quantity) => {
    const totals = totalCosts(scenario, quantity);
    return { ...scenario, costs: scenario.costs.map((item, index) => ({ ...item, total: totals[index]?.total ?? null })) };
  };
  const products = result.products.filter((row) => row.see !== null && row.see !== undefined).map((row) => {
    const fallback = defaultValue({ cnCode: row.cnCode, country: row.country || country }, result.serviceYear, lookup);
    const own = certificates(row.see, row.allocation?.sefa ?? null, lookup);
    const allocation = fallback.value === undefined ? { sefa: null, issue: fallback.issue }
      : defaultAllocation(row.cnCode, fallback.route, result.serviceYear, lookup);
    const all = certificates(fallback.value ?? null, allocation.sefa, lookup);
    const verified = row.precursors.every((line) => line.source === "VERIFIED_SUPPLIER");
    const quantity = row.quantityTonnes || row.output;
    return { facilityRecordId: row.facilityRecordId, productRecordId: row.productRecordId, name: row.name, variant: row.variant, cnCode: row.cnCode, output: quantity, method: row.method || null, country: row.country || country,
      current: withTotal({ see: row.see, precursorDefaults: row.precursors.filter((line) => line.source === "EU_DEFAULT").length, ...own }, quantity),
      defaults: withTotal({ see: fallback.value ?? null, ...allocation, ...all }, quantity),
      fullChain: row.method === "ACTUAL" || row.method === "LEGACY_ACTUAL" && verified
        ? withTotal({ see: row.see, ...own }, quantity) : null };
  });
  return { country, products };
}

module.exports = { ENGINE_VERSION, estimate, estimateDefaultGoods, originCountry, defaultAllocation, defaultComparison };
