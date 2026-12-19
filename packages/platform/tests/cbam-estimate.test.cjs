const test = require("node:test");
const assert = require("node:assert/strict");
const { estimate, originCountry } = require("../cbam-estimate.js");
const { allocationProblems } = require("../outsourced-steps.js");

let lookup;
test.before(async () => { lookup = await (await import("../../../api/_lib/cbam-lookup.js")).getCalculatorLookup(); });

const ZINC = { cnCode: "72104900", sourcing: "PURCHASED", supplier: "甲", country: "中国", producer: "", consumption: "1.1" };
const INOX = { ...ZINC, cnCode: "72193310", supplier: "乙", consumption: "1.2" };
const product = (id, cnCode, precursors, extra = {}) => ({ recordId: id, name: id, cnCode, variant: id, origin: "OWN", precursors, ...extra });
const output = (id, value, extra = {}) => ({ dataItemCode: "PRODUCTION_T", facilityRecordId: "f", productRecordId: id, outputBasis: "QUALIFIED_OUTPUT", value, periodStart: "2026-01-01", periodEnd: "2026-12-31", ...extra });
const doc = (precursor, basis, value, productRecordId = null, date = "2026-03-01") => ({ dataItemCode: "PRECURSOR_T", facilityRecordId: "f", productRecordId, outputBasis: basis, precursor, value, periodStart: date, periodEnd: date });
// Mirrors how a snapshot summarises quantities.
function content({ products, inputs, declared = [], facility = { noFuelYear: 2026 }, year = 2026, outsourced }) {
  const all = [...new Map(products.flatMap((item) => item.precursors).map((item) => [JSON.stringify([item.cnCode, item.supplier, item.producer]), item])).values()];
  const same = (a, b) => a.cnCode === b.cnCode && a.supplier === b.supplier && a.producer === b.producer;
  return { schemaVersion: 10, serviceYear: year, inputs, supplierEmissions: declared.map((item) => ({ facilityRecordId: "f", allocations: [], ...item })),
    scope: { products, facilities: [{ recordId: "f", noFuelYear: null, fuelRecorded: false, ...facility }], productionLinks: products.map((item) => ({ productId: item.recordId, facilityId: "f", outsourced: outsourced === undefined ? [] : outsourced })) },
    precursorQuantity: all.map((precursor) => {
      const totals = ["ISSUED_QUANTITY", "RECEIVED_QUANTITY", "PURCHASED_QUANTITY"].map((basis) => {
        const rows = inputs.filter((item) => item.dataItemCode === "PRECURSOR_T" && item.outputBasis === basis && same(item.precursor, precursor));
        const byProduct = new Map();
        for (const item of rows) byProduct.set(item.productRecordId, (byProduct.get(item.productRecordId) || 0) + Number(item.value));
        return { basis, values: [...byProduct].map(([productRecordId, total]) => ({ productRecordId, total: String(total) })) };
      }).filter((item) => item.values.length);
      return { facilityRecordId: "f", precursor, basis: totals[0]?.basis || null, totals };
    }) };
}
const run = (input) => estimate(content(input), lookup);
const codes = (row) => row.issues.map((issue) => issue.code);

test("a cold-formed good is its precursor at the published default, with the year's mark-up", () => {
  const input = { products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] };
  const result = run(input);
  assert.equal(result.products[0].see, 3.87805, "1.1 t/t × 3.5255");
  assert.deepEqual([result.products[0].precursors[0].source, result.products[0].precursors[0].sourceCountry, result.products[0].ownDirect, result.products[0].fullYear], ["EU_DEFAULT", "China", 0, true]);
  assert.deepEqual(result.notes, ["INTERNAL_ONLY", "DIRECT_ONLY", "OUTSOURCED_AS_DECLARED", "COST_PER_TONNE", "LISTED_PRECURSORS_ONLY"]);
  assert.equal(estimate(content({ ...input, inputs: input.inputs.map((item) => ({ ...item, periodStart: item.periodStart.replace("2026", "2027"), periodEnd: item.periodEnd.replace("2026", "2027") })), facility: { noFuelYear: 2027 }, year: 2027 }), lookup).products[0].see, 4.2306, "1.1 × 3.846");
});

test("a verified declaration replaces the default and must cover the produced period", () => {
  const value = (periodStart, periodEnd) => ({ value: "1.85", unit: "tCO2e/t", periodStart, periodEnd, factVersionId: "v" });
  const input = { products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] };
  const ok = run({ ...input, declared: [{ precursor: ZINC, values: [value("2026-01-01", "2026-12-31")] }] }).products[0];
  assert.deepEqual([ok.see, ok.precursors[0].source], [2.035, "VERIFIED_SUPPLIER"]);
  assert.deepEqual(codes(run({ ...input, declared: [{ precursor: ZINC, values: [value("2026-01-01", "2026-06-30")] }] }).products[0]), ["DECLARATION_PERIOD"]);
  assert.deepEqual(codes(run({ ...input, declared: [{ precursor: ZINC, values: [value("2026-01-01", "2026-06-30"), value("2026-07-01", "2026-12-31")] }] }).products[0]), ["SEVERAL_DECLARATIONS"]);
});

test("missing inputs give a reason and no number", () => {
  const base = { products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] };
  const check = (change, ...expected) => { const [row] = run({ ...base, ...change }).products; assert.equal(row.see, null); assert.deepEqual(codes(row), expected); };
  check({ inputs: [base.inputs[1]] }, "OUTPUT_MISSING");
  check({ inputs: [output("p1", "1000", { outputBasis: "EXPORTED_QUANTITY" }), base.inputs[1]] }, "OUTPUT_NOT_QUALIFIED");
  check({ inputs: [output("p1", "1000", { outputBasis: "TOTAL_OUTPUT" }), base.inputs[1]] }, "OUTPUT_NOT_QUALIFIED");
  check({ inputs: [base.inputs[0]] }, "PRECURSOR_QUANTITY_MISSING");
  check({ facility: {} }, "FUEL_STATUS_UNKNOWN");
  check({ facility: { noFuelYear: 2025 } }, "FUEL_STATUS_UNKNOWN");
  check({ facility: { noFuelYear: 2026, fuelRecorded: true } }, "FUEL_CONTRADICTION");
  check({ inputs: [...base.inputs, { dataItemCode: "DIESEL_L", facilityRecordId: "f", value: "5" }] }, "FUEL_CONTRADICTION");
  check({ facility: {}, inputs: [...base.inputs, { dataItemCode: "DIESEL_L", facilityRecordId: "f", value: "5" }] }, "FUEL_FACTOR_NOT_APPROVED");
  check({ products: [product("p1", "73089098", [])] }, "PRECURSORS_NOT_LISTED");
  check({ products: [product("p1", "25232900", [ZINC])] }, "SECTOR_NOT_SUPPORTED");
  check({ inputs: [output("p1", "500", { periodEnd: "2026-06-30" }), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1", "2026-07-01")] }, "PRECURSOR_OUTSIDE_OUTPUT_PERIOD");
  for (const [country, code] of [["", "ORIGIN_UNKNOWN"], ["亚特兰蒂斯", "ORIGIN_UNKNOWN"]]) {
    const odd = { ...ZINC, country };
    check({ products: [product("p1", "73089098", [odd])], inputs: [output("p1", "1000"), doc(odd, "ISSUED_QUANTITY", "1100", "p1")] }, code);
  }
  const own = { ...ZINC, sourcing: "OWN", supplier: "", country: "" };
  check({ products: [product("p1", "73089098", [own])] }, "OWN_PRECURSOR_NOT_SUPPORTED");
  assert.throws(() => estimate({ ...content(base), schemaVersion: 9 }, lookup), { code: "VALIDATION_FAILED" });
});

test("outsourced steps are settled by declaration, or stop the number", () => {
  const base = { products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] };
  const step = (name, energy) => ({ step: name, contractor: "丁厂", energy });
  const check = (outsourced, expected, inputs = []) => { const [row] = run({ ...base, inputs: [...base.inputs, ...inputs], outsourced }).products; assert.deepEqual(codes(row), expected); assert.equal(row.see, expected.length ? null : 3.87805); };
  const gas = (outputBasis) => ({ dataItemCode: "OUTSOURCED_GAS_NM3", facilityRecordId: "f", productRecordId: "p1", stepKey: JSON.stringify(["COATING", "丁厂"]), outputBasis, value: "500", periodStart: "2026-01-01", periodEnd: "2026-12-31" });
  check(null, ["OUTSOURCED_STATUS_UNKNOWN"]);
  check([], []);
  check([step("PLATING", "NATURAL_GAS"), step("HEAT_TREATMENT", "ELECTRIC"), step("BLASTING", "ELECTRIC")], []);
  check([step("COATING", "NATURAL_GAS")], ["OUTSOURCED_GAP"]);
  // Hot-dip galvanizing counts; electroplating does not, whatever it burns.
  check([step("GALVANIZING", "NATURAL_GAS")], ["OUTSOURCED_GAP"]);
  check([step("GALVANIZING", "ELECTRIC")], []);
  check([step("COATING", "UNKNOWN")], ["OUTSOURCED_ENERGY_UNKNOWN"]);
  check([step("COATING", "OTHER_FUEL")], ["OUTSOURCED_FUEL_NOT_SUPPORTED"]);
  check([step("OTHER", "ELECTRIC")], ["OUTSOURCED_REVIEW"]);
  check([step("COATING", "NATURAL_GAS")], ["OUTSOURCED_FACTOR_NOT_APPROVED"], [gas("BATCH_METERED")]);
  check([step("COATING", "NATURAL_GAS")], ["OUTSOURCED_MIXED_BASIS"], [gas("BATCH_METERED"), gas("SHARE_ALLOCATED")]);
  check([{ ...step("COATING", "NATURAL_GAS"), contractor: "戊厂" }], ["OUTSOURCED_GAP"], [gas("BATCH_METERED")]);
});

test("a missing table entry is never replaced by the worst country", () => {
  const fake = { ...lookup, getDefaultEmission: () => ({ seeWithMarkup: 9, direct: 9, total: 9, usingGlobalWorst: true }) };
  const [row] = estimate(content({ products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] }), fake).products;
  assert.deepEqual([row.see, codes(row)], [null, ["DEFAULT_NOT_AVAILABLE"]]);
});

test("bought quantity goes to its only user, or is shared by output and confirmed consumption", () => {
  const one = run({ products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "PURCHASED_QUANTITY", "1200")] });
  assert.deepEqual([one.products[0].precursors[0].quantity, one.products[0].precursors[0].allocated, one.notes.includes("STOCK_CHANGE_NOT_INCLUDED")], [1200, false, true]);
  const two = { products: [product("p1", "73089098", [ZINC]), product("p2", "73083000", [{ ...ZINC, consumption: "1.3" }])], inputs: [output("p1", "1000"), output("p2", "500"), doc(ZINC, "PURCHASED_QUANTITY", "1750")] };
  const shared = run(two).products;
  assert.deepEqual(shared.map((row) => row.precursors[0].quantity), [1100, 650]);
  assert.equal(shared[0].precursors[0].quantity + shared[1].precursors[0].quantity, 1750, "nothing is lost or counted twice");
  for (const change of [{ products: [two.products[0], product("p2", "73083000", [{ ...ZINC, consumption: "" }])] }, { inputs: [two.inputs[0], two.inputs[2]] }]) {
    assert.ok(run({ ...two, ...change }).products.every((row) => row.see === null && codes(row).includes("ALLOCATION_NOT_POSSIBLE")));
  }
  const issued = run({ ...two, inputs: [...two.inputs, doc(ZINC, "ISSUED_QUANTITY", "900", "p1")] }).products;
  assert.deepEqual([issued[0].precursors[0].quantity, codes(issued[1])], [900, ["PRECURSOR_ISSUE_MISSING"]], "issued outranks bought and is not topped up");
});

test("one CN code with different precursors is the output-weighted average, only when all are known", () => {
  const input = { products: [product("p4", "73083000", [ZINC]), product("p5", "73083000", [INOX]), product("trade", "73083000", [], { origin: "RESALE" })],
    inputs: [output("p4", "300"), output("p5", "100"), doc(ZINC, "ISSUED_QUANTITY", "330", "p4"), doc(INOX, "ISSUED_QUANTITY", "120", "p5")] };
  const { byCn, products } = run(input);
  assert.deepEqual(products.map((row) => row.see), [3.87805, 7.3788, null]);
  assert.deepEqual([byCn.length, byCn[0].products, byCn[0].see], [1, 2, 4.753238], "resale does not enter the average");
  assert.equal(run({ ...input, inputs: input.inputs.slice(0, 3) }).byCn[0].see, null);
});

test("the mill separates precursors of one trader", () => {
  const a = { ...ZINC, producer: "A 厂" }, b = { ...ZINC, producer: "B 厂" };
  const [row] = run({ products: [product("p1", "73089098", [a, b])], inputs: [output("p1", "1000"), doc(a, "ISSUED_QUANTITY", "500", "p1"), doc(b, "ISSUED_QUANTITY", "600", "p1")],
    declared: [{ precursor: b, values: [{ value: "2", periodStart: "2026-01-01", periodEnd: "2026-12-31" }] }] }).products;
  assert.deepEqual(row.precursors.map((line) => line.source), ["EU_DEFAULT", "VERIFIED_SUPPLIER"]);
  assert.equal(row.see, 2.96275);
});

test("origin names are matched exactly or through known names", () => {
  assert.deepEqual(["韩国", "中国", "China", " china ", "越南", "土耳其", "俄罗斯"].map((name) => originCountry(name, lookup.countries)), ["Korea, Republic of (South Korea", "China", "China", "China", "Viet Nam", "Türkiye", "Russian Federation"]);
  for (const name of ["Chi", "中", "", "constructor"]) assert.equal(originCountry(name, lookup.countries), null);
});

const STEP = JSON.stringify(["COATING", "丁厂"]);
const shared = (productRecordId, ownBase, extra = {}, allocation = {}) => ({ dataItemCode: "OUTSOURCED_GAS_NM3", facilityRecordId: "f", productRecordId, stepKey: STEP, outputBasis: "SHARE_ALLOCATED", rawValue: "900", rawUnit: "Nm3",
  periodStart: "2026-01-01", periodEnd: "2026-12-31", allocation: { totalBase: "3", ownBase, baseUnit: "PIECES", sha256: "a", ...allocation }, ...extra });

test("shares of one contractor bill may not exceed it or disagree about it", () => {
  const found = (...rows) => allocationProblems(rows).map((item) => item.code);
  assert.deepEqual(found(shared("p1", "1"), shared("p2", "2")), []);
  assert.deepEqual(found(shared("p1", "0.1", {}, { totalBase: "0.3" }), shared("p2", "0.2", {}, { totalBase: "0.30" })), [], "decimal shares add up exactly");
  assert.deepEqual(found(shared("p1", "1.000001"), shared("p2", "2")), ["OUTSOURCED_OVER_ALLOCATED"]);
  assert.deepEqual(found(shared("p1", "2"), shared("p2", "2", { facilityRecordId: "g" })), ["OUTSOURCED_OVER_ALLOCATED"], "across facilities");
  for (const other of [shared("p2", "1", { rawValue: "901" }), shared("p2", "1", {}, { totalBase: "4" }), shared("p2", "1", {}, { baseUnit: "KG" }), shared("p2", "1", { periodEnd: "2026-06-30" })]) assert.deepEqual(found(shared("p1", "1"), other), ["OUTSOURCED_TOTALS_DIFFER"]);
  assert.deepEqual(found(shared("p1", "1", { rawValue: "10,000" }), shared("p2", "2", { rawValue: "1", rawUnit: "万Nm3" })), [], "the same total in another unit");
  assert.deepEqual(found(shared("p1", "2"), shared("p2", "2", {}, { sha256: "b" })), [], "another bill");
  assert.deepEqual(found(shared("p1", "2", { periodEnd: "2026-06-30" }), shared("p1", "2", { periodStart: "2026-07-01" })), [], "the next period");
  assert.deepEqual(found({ dataItemCode: "OUTSOURCED_GAS_NM3", allocation: null }, { dataItemCode: "PRODUCTION_T" }), []);
});

test("contractor gas has to belong to the produced period", () => {
  const row = (outputPeriod, gas) => codes(run({ products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000", outputPeriod), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1"), ...gas], outsourced: [{ step: "COATING", contractor: "丁厂", energy: "NATURAL_GAS" }] }).products[0]);
  const half = { periodEnd: "2026-06-30" };
  assert.deepEqual(row({}, [shared("p1", "1")]), ["OUTSOURCED_FACTOR_NOT_APPROVED"]);
  assert.deepEqual(row(half, [shared("p1", "1")]), ["OUTSOURCED_OUTSIDE_OUTPUT_PERIOD", "OUTSOURCED_FACTOR_NOT_APPROVED"]);
  assert.deepEqual(row({}, [shared("p1", "1", half)]), ["OUTSOURCED_PERIOD_GAP", "OUTSOURCED_FACTOR_NOT_APPROVED"]);
  assert.deepEqual(row({}, [shared("p1", "1", half), shared("p1", "1", { periodStart: "2026-07-01" }, { sha256: "b" })]), ["OUTSOURCED_FACTOR_NOT_APPROVED"]);
  assert.deepEqual(row({}, [shared("p1", "1", { outputBasis: "BATCH_METERED", allocation: null, periodStart: "2026-03-01", periodEnd: "2026-03-02" })]), ["OUTSOURCED_FACTOR_NOT_APPROVED"]);
  assert.deepEqual(row({}, [shared("p1", "4")]), ["OUTSOURCED_OVER_ALLOCATED", "OUTSOURCED_FACTOR_NOT_APPROVED"]);
});

test("benchmarks by route follow Regulation (EU) 2025/2620", () => {
  const b = (code) => lookup.getBenchmarks(code);
  // Rows printed in the Commission's guidance document 4, table 2-3.
  assert.deepEqual(b("72071111"), { a: [[0.188, "C", null], [0.065, "D", null], [0.065, "E", null]], b: [[1.364, "C", null], [0.475, "D", null], [0.066, "E", null]] });
  assert.deepEqual(b("73181535"), { a: [[0.038, null, null]], b: [[1.154, null, 1], [1.116, null, 2]] });
  assert.deepEqual(b("72021120"), { a: [[1.361, null, 1], [1.277, null, 2]], b: [[1.361, null, 1], [1.277, null, 2]] });
  assert.equal(b("constructor"), null);
  assert.deepEqual([lookup.cbamFactor(2026), lookup.cscf, lookup.cbamFactor(1999)], [0.975, 1, null]);
});

test("free allocation is the process plus each precursor at its origin's default route", () => {
  const base = { products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] };
  const [row] = run(base).products;
  const [[process]] = lookup.getBenchmarks("73089098").a;
  assert.deepEqual([process, row.allocation.processBenchmark, row.allocation.precursors[0].benchmark, row.allocation.precursors[0].routes], [0.112, 0.112, 1.491, ["C"]]);
  assert.equal(row.allocation.sefa, 1.708298, "0.975 × (0.112 + 1.1 × 1.491)");
  assert.equal(row.certificates, 2.169752);
  assert.deepEqual(row.costs.map((item) => [item.quarter, item.perTonne]), [["Q1", 163.51], ["Q2", 163.34], ["Q3", 178.61]]);
  const alloy = { ...ZINC, cnCode: "72254090" };
  assert.deepEqual(run({ products: [product("p1", "73089098", [alloy])], inputs: [output("p1", "1000"), doc(alloy, "ISSUED_QUANTITY", "1100", "p1")] }).products[0].allocation.precursors[0].routes, ["F"]);
  for (const [country, routes, benchmark] of [["中国", ["K"], 1.485], ["越南", ["L"], lookup.getBenchmarks("76061191").b[1][0]]]) {
    const foil = { ...ZINC, cnCode: "76061191", country };
    const [line] = run({ products: [product("p1", "76169990", [foil])], inputs: [output("p1", "1000"), doc(foil, "ISSUED_QUANTITY", "1100", "p1")] }).products[0].allocation.precursors;
    assert.deepEqual([line.routes, line.benchmark], [routes, benchmark]);
  }
});

test("no free allocation is better than one of another route or year", () => {
  const base = { products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] };
  const check = (row, code, see) => { assert.deepEqual([row.allocation.sefa, row.certificates, row.costs, row.allocation.issues.map((issue) => issue.code)], [null, null, [], [code]]); assert.equal(row.see === null, see === null); };
  check(run({ ...base, declared: [{ precursor: ZINC, values: [{ value: "0.4", periodStart: "2026-01-01", periodEnd: "2026-12-31" }] }] }).products[0], "SUPPLIER_ALLOCATION_MISSING");
  check(run({ ...base, inputs: base.inputs.map((item) => ({ ...item, periodStart: item.periodStart.replace("2026", "2027"), periodEnd: item.periodEnd.replace("2026", "2027") })), facility: { noFuelYear: 2027 }, year: 2027 }).products[0], "COST_YEAR_NOT_SUPPORTED");
  check(run({ ...base, products: [product("p1", "72071111", [ZINC])] }).products[0], "PRODUCTION_ROUTE_NEEDED");
  check(estimate(content(base), { ...lookup, getBenchmarks: (code) => (code === "72104900" ? null : lookup.getBenchmarks(code)) }).products[0], "BENCHMARK_MISSING");
  check(estimate(content(base), { ...lookup, getDefaultEmission: (...args) => ({ ...lookup.getDefaultEmission(...args), route: null }) }).products[0], "PRECURSOR_ROUTE_UNKNOWN");
});

test("certificates of a CN code use its weighted values and never fall below zero", () => {
  const input = { products: [product("p4", "73083000", [ZINC]), product("p5", "73083000", [INOX])], inputs: [output("p4", "300"), output("p5", "100"), doc(ZINC, "ISSUED_QUANTITY", "330", "p4"), doc(INOX, "ISSUED_QUANTITY", "120", "p5")] };
  const { byCn: [row], products } = run(input);
  assert.equal(row.sefa, Number(((products[0].allocation.sefa * 300 + products[1].allocation.sefa * 100) / 400).toFixed(6)));
  assert.equal(row.certificates, Number((row.see - row.sefa).toFixed(6)));
  const partly = run({ ...input, declared: [{ precursor: INOX, values: [{ value: "2", periodStart: "2026-01-01", periodEnd: "2026-12-31" }] }] }).byCn[0];
  assert.deepEqual([partly.sefa, partly.certificates, partly.see !== null], [null, null, true]);
  const low = estimate(content(input), { ...lookup, getDefaultEmission: (...args) => ({ ...lookup.getDefaultEmission(...args), seeWithMarkup: 0.1, direct: 1, total: 1 }) });
  assert.deepEqual([low.products[0].certificates, low.byCn[0].certificates], [0, 0]);
});

test("a verified allocation counts only beside the emissions of the same declaration", () => {
  const same = { periodStart: "2026-01-01", periodEnd: "2026-12-31", documentRef: "SD-1", reportSha256: "r" };
  const at = (allocations) => run({ products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")], declared: [{ precursor: ZINC, values: [{ value: "0.4", factVersionId: "v", ...same }], allocations }] }).products[0];
  const ok = at([{ value: "0.06", factVersionId: "w", ...same }]);
  assert.equal(ok.allocation.sefa, 0.1752, "0.975 × 0.112 + 1.1 × 0.06; the declared value already carries its factors");
  assert.equal(ok.certificates, Number((ok.see - 0.1752).toFixed(6)));
  assert.deepEqual([ok.allocation.precursors[0].source, ok.allocation.precursors[0].factVersionId], ["VERIFIED_SUPPLIER", "w"]);
  for (const change of [{ documentRef: "SD-2" }, { reportSha256: "x" }, { reportSha256: null }, { periodEnd: "2026-06-30" }]) assert.deepEqual(at([{ value: "0.06", ...same, ...change }]).allocation.issues.map((issue) => issue.code), ["SUPPLIER_ALLOCATION_MISMATCH"]);
  assert.equal(at([{ value: "0.06", ...same }, { value: "0.07", ...same }]).certificates, null);
  assert.deepEqual(at([]).allocation.issues.map((issue) => issue.code), ["SUPPLIER_ALLOCATION_MISSING"]);
  const alone = run({ products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")], declared: [{ precursor: ZINC, values: [], allocations: [{ value: "9", ...same }] }] }).products[0];
  assert.equal(alone.allocation.sefa, 1.708298, "an allocation without verified emissions is not mixed with default emissions");
});

test("each estimated good is shown next to the EU default value for the good itself", () => {
  const { defaultComparison } = require("../cbam-estimate.js");
  const result = run({ products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] });
  const compared = defaultComparison(result, lookup);
  const row = compared.products[0];
  const own = lookup.getDefaultEmission("73089098", "China", 2026);
  assert.equal(row.current.see, result.products[0].see);
  assert.equal(row.defaults.see, Number((own.seeWithMarkup * own.direct / own.total).toFixed(6)));
  assert.deepEqual([row.defaults.benchmark, row.defaults.route, row.defaults.sefa], [1.491, "(C)", 1.453725]);
  assert.equal(row.defaults.certificates, Number((row.defaults.see - 1.453725).toFixed(6)),
    "finished-good default cost uses the matching Column B benchmark, not actual precursor allocation");
  assert.notEqual(row.defaults.sefa, result.products[0].allocation.sefa);
  assert.equal(row.defaults.costs[0].perTonne, Number((row.defaults.certificates * row.defaults.costs[0].price).toFixed(2)));
  assert.equal(row.defaults.costs[0].total, Number((row.defaults.certificates * row.defaults.costs[0].price * row.output).toFixed(2)));
  assert.equal(row.current.precursorDefaults, 1, "the precursor itself still uses its default value");
  assert.equal(row.fullChain, null, "no verified supplier declaration, so no full-chain measured figure");
  const unknown = defaultComparison(result, { ...lookup, getDefaultEmission: (...args) => ({ ...lookup.getDefaultEmission(...args), route: null }) });
  assert.deepEqual([unknown.products[0].defaults.issue, unknown.products[0].defaults.certificates, unknown.products[0].defaults.costs],
    ["DEFAULT_ROUTE_UNKNOWN", null, []], "an ambiguous default route must not produce a cost");
  const noBenchmark = defaultComparison(result, { ...lookup, getBenchmarks: () => null });
  assert.equal(noBenchmark.products[0].defaults.issue, "BENCHMARK_MISSING");
  // Nothing is estimated for a product without a result.
  assert.equal(defaultComparison({ ...result, products: [{ ...result.products[0], see: null }] }, lookup).products.length, 0);
});

test("a standalone finished-good default estimate uses origin, quantity and matching default benchmark", () => {
  const { estimateDefaultGoods } = require("../cbam-estimate.js");
  const goods = [{ productRecordId: "p1", name: "钢结构件", cnCode: "73089098", country: "中国", quantityTonnes: "100" }];
  const [row] = estimateDefaultGoods({ serviceYear: 2026, products: goods }, lookup).products;
  assert.deepEqual([row.method, row.country, row.see, row.allocation.benchmark, row.allocation.sefa, row.issues],
    ["EU_DEFAULT", "China", 6.6385, 1.491, 1.453725, []]);
  assert.equal(row.certificates, 5.184775);
  assert.equal(row.totalCosts[0].total, Number((row.certificates * row.costs[0].price * 100).toFixed(2)));
  const missingOrigin = estimateDefaultGoods({ serviceYear: 2026, products: [{ ...goods[0], country: "" }] }, lookup).products[0];
  assert.deepEqual([missingOrigin.see, missingOrigin.certificates, missingOrigin.issues.map((issue) => issue.code)],
    [null, null, ["ORIGIN_UNKNOWN"]]);
  const missingQuantity = estimateDefaultGoods({ serviceYear: 2026, products: [{ ...goods[0], quantityTonnes: null }] }, lookup).products[0];
  assert.deepEqual([missingQuantity.quantityTonnes, missingQuantity.totalCosts, missingQuantity.issues.map((issue) => issue.code)],
    [null, [], ["QUANTITY_MISSING"]]);
  const ambiguous = estimateDefaultGoods({ serviceYear: 2026, products: goods },
    { ...lookup, getDefaultEmission: (...args) => ({ ...lookup.getDefaultEmission(...args), route: null }) }).products[0];
  assert.deepEqual([ambiguous.allocation.issue, ambiguous.certificates, ambiguous.totalCosts], ["DEFAULT_ROUTE_UNKNOWN", null, []]);
});

test("one snapshot can carry default, mixed and actual products without blending their methods", () => {
  const defaults = product("default", "73089098", [], { cbamMethod: "EU_DEFAULT", country: "中国", quantityTonnes: 80 });
  const mixed = product("mixed", "73083000", [ZINC], { cbamMethod: "MIXED", country: "中国", quantityTonnes: 60 });
  const actual = product("actual", "73083000", [INOX], { cbamMethod: "ACTUAL", country: "中国", quantityTonnes: 40 });
  const input = content({ products: [defaults, mixed, actual], inputs: [output("mixed", "100"), output("actual", "100"),
    doc(ZINC, "ISSUED_QUANTITY", "110", "mixed"), doc(INOX, "ISSUED_QUANTITY", "120", "actual")] });
  input.scope.productionLinks = input.scope.productionLinks.filter((link) => link.productId !== "default");
  const rows = estimate(input, lookup).products;
  assert.deepEqual(rows.map((row) => row.method), ["MIXED", "ACTUAL", "EU_DEFAULT"]);
  assert.deepEqual([rows[0].precursors[0].source, rows[1].see, codes(rows[1]), rows[2].output, rows[2].facilityRecordId],
    ["EU_DEFAULT", null, ["SUPPLIER_DECLARATION_MISSING"], 80, null]);
  assert.equal(rows[0].totalCosts[0].total, Number((rows[0].certificates * rows[0].costs[0].price * 60).toFixed(2)),
    "mixed cost uses declared import tonnes, not the 100 t of factory output");
  assert.deepEqual(rows[1].totalCosts, [], "blocked actual values cannot produce a total cost");
  assert.equal(rows[2].totalCosts[0].total, Number((rows[2].certificates * rows[2].costs[0].price * 80).toFixed(2)));
  assert.equal(estimate(input, lookup).byCn.length, 3, "same CN products with different methods retain separate values");
  const proof = { documentRef: "SD-1", reportSha256: "verified-report", periodStart: "2026-01-01", periodEnd: "2026-12-31" };
  const statement = { precursor: INOX, values: [{ value: "2", factVersionId: "verified", ...proof }], allocations: [{ value: "0.5", ...proof }] };
  const verified = content({ products: [mixed, actual], inputs: input.inputs, declared: [statement] });
  verified.scope.productionLinks = verified.scope.productionLinks.filter((link) => link.productId !== "default");
  const [mixedRow, actualRow] = estimate(verified, lookup).products;
  assert.equal(mixedRow.precursors[0].source, "EU_DEFAULT", "mixed stays on defaults even when a supplier statement exists");
  assert.equal(actualRow.precursors[0].source, "VERIFIED_SUPPLIER");
  assert.equal(actualRow.totalCosts[0].total, Number((actualRow.certificates * actualRow.costs[0].price * 40).toFixed(2)),
    "actual cost also uses declared import tonnes");
  const { defaultComparison } = require("../cbam-estimate.js");
  const [mixedScenario, actualScenario] = defaultComparison(estimate(verified, lookup), lookup).products;
  assert.equal(mixedScenario.current.costs[0].total, mixedRow.totalCosts[0].total,
    "cost comparison and stored estimate must agree for mixed goods");
  assert.equal(actualScenario.current.costs[0].total, actualRow.totalCosts[0].total,
    "cost comparison and stored estimate must agree for measured goods");
  assert.equal(mixedScenario.fullChain, null, "a mixed result cannot masquerade as actual supplier data");
  assert.equal(actualScenario.fullChain?.see, actualRow.see, "the all-actual card uses the verified actual result");
});
