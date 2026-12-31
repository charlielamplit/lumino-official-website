"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/real-cbam-pages.js"), "utf8");
const start = source.indexOf("function realCurrentProductResults(");
const end = source.indexOf("// 导入与变更记录", start);
const { realCurrentProductResults, realFacilityOutcome, realFacilityRoutes } = vm.runInNewContext(
  `${source.slice(start, end)}\n({ realCurrentProductResults, realFacilityOutcome, realFacilityRoutes })`,
  { safe: String, realNumber: (value) => Number(value).toFixed(2), statusChip: (label) => label, customerStepLabel: (item) => item.step },
);

const links = [
  { kind: "production_link", facilityId: "f1", productId: "p1", processSummary: "冷轧", outsourced: [] },
  { kind: "production_link", facilityId: "f1", productId: "p2", processSummary: "镀锌", outsourced: [] },
];
const records = [
  { kind: "facility", id: "f1", name: "一厂", location: "广东" },
  { kind: "product", id: "p1", name: "冷轧钢板", cnCode: "72091690", precursors: [] },
  { kind: "product", id: "p2", name: "热镀锌钢板", cnCode: "72104900", precursors: [] },
  ...links,
];
const cbam = { snapshots: [{ current: true }], estimate: { products: [
  { productRecordId: "p1", facilityRecordId: "f1", output: 100, ownDirect: 0.25, see: 2.5 },
  { productRecordId: "p2", facilityRecordId: "f1", output: 50, ownDirect: 0.4, see: 3 },
] } };

test("current product results stay attached to their product and facility", () => {
  assert.equal(realCurrentProductResults(cbam, "p1", "f1").map((row) => row.output).join(","), "100");
  assert.equal(realCurrentProductResults(cbam, "p1", "f2").length, 0);
  assert.equal(realCurrentProductResults({ ...cbam, snapshots: [{ current: false }] }, "p1").length, 0);
});

test("facility preview sums only calculated direct emissions and suppresses old snapshots", () => {
  const current = realFacilityOutcome(cbam, links, "f1");
  assert.deepEqual([current.count, current.total, current.output, current.direct], [2, 2, 150, 45]);
  const incomplete = { ...cbam, estimate: { products: [cbam.estimate.products[0], { ...cbam.estimate.products[1], see: null }] } };
  assert.deepEqual([realFacilityOutcome(incomplete, links, "f1").count, realFacilityOutcome(incomplete, links, "f1").direct], [1, 25]);
  assert.equal(realFacilityOutcome({ ...cbam, snapshots: [{ current: false }] }, links, "f1").count, 0);
  assert.match(realFacilityRoutes(records, cbam), /本关系已计入直接排放 25\.00 tCO₂e/);
  assert.doesNotMatch(realFacilityRoutes(records, { ...cbam, snapshots: [{ current: false }] }), /本关系已计入直接排放/);
});
