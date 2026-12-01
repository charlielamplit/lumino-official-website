const test = require("node:test");
const assert = require("node:assert/strict");
const { estimate, originCountry } = require("../cbam-estimate.js");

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
  return { schemaVersion: 8, serviceYear: year, inputs, supplierEmissions: declared.map((item) => ({ facilityRecordId: "f", ...item })),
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
  assert.deepEqual(result.notes, ["INTERNAL_ONLY", "DIRECT_ONLY", "OUTSOURCED_AS_DECLARED"]);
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
  assert.throws(() => estimate({ ...content(base), schemaVersion: 7 }, lookup), { code: "VALIDATION_FAILED" });
});

test("outsourced steps are settled by declaration, or stop the number", () => {
  const base = { products: [product("p1", "73089098", [ZINC])], inputs: [output("p1", "1000"), doc(ZINC, "ISSUED_QUANTITY", "1100", "p1")] };
  const step = (name, energy) => ({ step: name, contractor: "丁厂", energy });
  const check = (outsourced, expected, inputs = []) => { const [row] = run({ ...base, inputs: [...base.inputs, ...inputs], outsourced }).products; assert.deepEqual(codes(row), expected); assert.equal(row.see, expected.length ? null : 3.87805); };
  const gas = (outputBasis) => ({ dataItemCode: "OUTSOURCED_GAS_NM3", facilityRecordId: "f", productRecordId: "p1", stepKey: JSON.stringify(["COATING", "丁厂"]), outputBasis, value: "500" });
  check(null, ["OUTSOURCED_STATUS_UNKNOWN"]);
  check([], []);
  check([step("PLATING", "NATURAL_GAS"), step("HEAT_TREATMENT", "ELECTRIC"), step("BLASTING", "ELECTRIC")], []);
  check([step("COATING", "NATURAL_GAS")], ["OUTSOURCED_GAP"]);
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
