const test = require("node:test");
const assert = require("node:assert/strict");
const { toSegments } = require("../energy-extraction.js");
const { fuelPlan } = require("../fuel-extraction.js");
const { DATA_ITEMS } = require("../data-items.js");

const run = (code, name, header, quantity, row = [], unitQuote = header) => {
  const segments = toSegments({ format: "CSV", rows: [[`一厂 ${name}`], ["月份", header], ["2026-01", quantity, ...row]].map((cells, i) => ({ line: i + 1, cells })) });
  return fuelPlan(code).validate({ items: [{ quantity, quantityRef: "L3", quantityQuote: quantity, unitRef: "L2", unitQuote, periodRef: "L3", periodQuote: "2026-01", metricRef: "L1", metricQuote: name }] },
    { segments, requestedPeriod: "2026-Q1", facilityName: "一厂" })[0];
};
const refused = (code, ...args) => assert.throws(() => run(...args), { code });

test("each fuel is proven by name and kept in its own unit", () => {
  assert.deepEqual([run("COAL_T", "烟煤消耗", "用量(吨)", "1,200").value, run("COAL_T", "烟煤消耗", "用量(吨)", "1,200").unit], ["1200", "t"]);
  assert.equal(run("COKE_T", "焦炭用量", "用量(万吨)", "0.5").value, "5000");
  assert.equal(run("LPG_T", "液化石油气", "用量(kg)", "350.5").value, "0.3505");
  assert.deepEqual([run("DIESEL_L", "柴油", "用量(L)", "1850.5").value, run("DIESEL_L", "柴油", "用量(L)", "1850.5").unit], ["1850.5", "L"]);
  assert.equal(run("DIESEL_L", "0号柴油", "用量(千升)", "1.2345").value, "1234.5");
  assert.equal(run("DIESEL_L", "柴油", "用量(kL)", "0.05").value, "50");
});

test("one fuel is never taken for another, nor litres for tonnes", () => {
  refused("METRIC_NOT_PROVEN", "COAL_T", "煤气用量", "用量(吨)", "10");
  refused("METRIC_NOT_PROVEN", "COAL_T", "焦炭用量", "用量(吨)", "10");
  refused("METRIC_NOT_PROVEN", "COKE_T", "焦煤用量", "用量(吨)", "10");
  refused("METRIC_NOT_PROVEN", "LPG_T", "天然气用量", "用量(吨)", "10");
  refused("UNIT_UNSUPPORTED", "DIESEL_L", "柴油", "用量(吨)", "10");
  refused("UNIT_UNSUPPORTED", "LPG_T", "液化石油气", "用量(瓶)", "10");
  refused("UNIT_SCALED", "DIESEL_L", "柴油", "用量(万升)", "10", [], "升");
  refused("UNIT_ROW_MISMATCH", "DIESEL_L", "柴油", "用量(L)", "10", ["5 kL"]);
  refused("UNIT_SCALED", "COAL_T", "煤", "用量(千吨)", "10");
  assert.equal(run("ANTHRACITE_T", "无烟煤", "用量(吨)", "10").value, "10");
  assert.equal(run("BITUMINOUS_T", "烟煤", "用量(吨)", "10").value, "10");
  for (const name of ["烟煤", "煤", "焦炭"]) refused("METRIC_NOT_PROVEN", "ANTHRACITE_T", name, "用量(吨)", "10");
  for (const name of ["无烟煤", "煤", "sub-bituminous coal"]) refused("METRIC_NOT_PROVEN", "BITUMINOUS_T", name, "用量(吨)", "10");
});

test("every extracted fuel has a plan and gas keeps its own", () => {
  for (const code of ["ANTHRACITE_T", "BITUMINOUS_T", "COAL_T", "COKE_T", "DIESEL_L", "LPG_T"]) assert.ok(fuelPlan(code).prompt([]).includes(DATA_ITEMS[code].title.replace(/用量资料.*/, "")), code);
  assert.equal(fuelPlan("PRODUCTION_T"), null);
  assert.equal(fuelPlan("toString"), null);
});
