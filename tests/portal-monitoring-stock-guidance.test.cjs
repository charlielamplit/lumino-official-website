"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const render = vm.runInNewContext(`${source}\nmonitoringPlanHtml`, { safe, statusChip: (label) => label });
const oldRule = "向供应商索取本年度经第三方核查的排放声明与核查报告；上一年度的声明不能用于本年度，没有时使用欧盟默认值。";
const plan = (year, method) => ({ status: "SIGNED", revision: 1, preparedBy: "专家", content: { year: String(year), sections: [
  { id: "data", title: "材料", items: [{ key: "f|PRECURSOR_SEE", facilityName: "一厂", title: "供应商排放声明",
    dataItemCode: "PRECURSOR_SEE", documents: ["供应商排放声明"], method, frequency: "ANNUAL", owner: "采购部" }] },
] } });

test("an older signed 2026 plan retains its record and shows the corrected stock rule", () => {
  const html = render(plan(2026, oldRule));
  assert.match(html, /上一年度的声明不能用于本年度/);
  assert.match(html, /role="note"/);
  assert.match(html, /期初外购库存按 2026 默认值/);
  assert.match(html, /期初自产库存可用 2026 年实际值作代理/);
  assert.match(html, /当前平台尚未完成跨年证据联动/);
});

test("later-year historical plans show the verified-stock route; new plans need no correction banner", () => {
  assert.match(render(plan(2027, oldRule)), /没有时须逐条录入，不能按 stocks 处理/);
  assert.doesNotMatch(render(plan(2027, "新的正确方法")), /role="note"/);
});
