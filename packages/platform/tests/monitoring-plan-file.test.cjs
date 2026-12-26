"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { monitoringPlanWorkbook } = require("../monitoring-plan-file.js");
const { draftPlan } = require("../monitoring-plan.js");

function zipEntries(bytes) {
  const entries = new Map();
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    entries.set(name, zlib.inflateRawSync(bytes.subarray(start, start + size)).toString("utf8"));
    offset = start + size;
  }
  return entries;
}

test("monitoring plan file contains the frozen version, data items and controls", () => {
  const content = draftPlan({ products: [{ id: "p1", name: "钢板", cnCode: "72091690", cbamMethod: "ACTUAL", precursors: [] }],
    facilities: [{ id: "f1", name: "一厂", location: "佛山", noFuelYear: "2026" }],
    links: [{ facilityId: "f1", productId: "p1", outsourced: [] }] }, { year: 2026 });
  const plan = { revision: 2, status: "SIGNED", content, contentSha256: "a".repeat(64), current: true,
    preparedBy: "专家甲", reviewedBy: "复核乙", decidedBy: "企业丙" };
  const file = monitoringPlanWorkbook(plan, 2026);
  assert.equal(file.filename, "CBAM-监测计划摘要-2026-第2版.xlsx");
  assert.equal(file.bytes.subarray(0, 4).toString("hex"), "504b0304");
  const entries = zipEntries(file.bytes);
  assert.match(entries.get("xl/worksheets/sheet1.xml"), /专家甲/);
  assert.match(entries.get("xl/worksheets/sheet1.xml"), /企业丙/);
  assert.match(entries.get("xl/worksheets/sheet1.xml"), /不等于完整的正式英文监测计划书/);
  assert.match(entries.get("xl/worksheets/sheet3.xml"), /产品合格产量/);
  assert.match(entries.get("xl/worksheets/sheet3.xml"), /成品入库、出库与出口/);
  assert.match(entries.get("xl/worksheets/sheet3.xml"), /交叉核对与差异处理/);
  assert.match(entries.get("xl/worksheets/sheet4.xml"), /计量设备质量保证/);
  assert.throws(() => monitoringPlanWorkbook({ ...plan, status: "DRAFT" }, 2026), /已发布/);
});
