"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/real-cbam-pages.js"), "utf8");
const start = source.indexOf("function realCbamOverviewBoard(");
const end = source.indexOf("// The five phases as a compact rail panel", start);
const render = vm.runInNewContext(`${source.slice(start, end)}\nrealCbamOverviewBoard`, {
  safe: (value) => String(value ?? "").replaceAll("<", "&lt;"),
  statusChip: (label, tone) => `<span class="status-chip ${tone}">${label}</span>`,
  realPlanState: () => null,
  realCbamState: () => null,
  realVerification: () => null,
  realIsEditor: () => true,
  realQuarters: () => [1, 2, 3, 4].map((n) => ({ q: `Q${n}`, label: "待建立", total: n === 1 ? 1 : 0, ok: 0 })),
  realCurrentQuarter: (quarters) => quarters[0],
});

test("overview uses the selected year's records and does not imply verification", () => {
  const project = { id: "2026", year: 2026 };
  const html = render({ records: [
    { projectId: "2026", kind: "product", cnCode: "72091690" },
    { projectId: "2026", kind: "product", cnCode: "72091690" },
    { projectId: "2026", kind: "facility" },
    { projectId: "2025", kind: "product", cnCode: "99999999" },
  ] }, project, { phases: { done: 1, current: { title: "监测计划" } } });
  assert.match(html, /<dt>产品档案<\/dt><dd>2<\/dd><small>按产品逐项统计<\/small>/);
  assert.match(html, /<dt>不同 CN 编码<\/dt><dd>1<\/dd><small>按编码去重<\/small>/);
  assert.match(html, /<dt>生产设施<\/dt><dd>1<\/dd>/);
  assert.match(html, /尚无核查机构结论/);
  assert.match(html, /收资期间，不是欧盟法定季度申报/);
  assert.match(html, /<details class="cbam-overview__quarter"><summary><strong>Q1<\/strong><span class="status-chip locked">待建立<\/span>/);
  assert.match(html, /本季尚无材料计划/);
  assert.match(html, /data-customer-view="annual"/);
  assert.match(html, /data-customer-view="roadmap"/);
});

test("overview does not ask for a completed quarter to be replenished", () => {
  const completeRender = vm.runInNewContext(`${source.slice(start, end)}\nrealCbamOverviewBoard`, {
    safe: String,
    statusChip: (label, tone) => `<span class="status-chip ${tone}">${label}</span>`,
    realPlanState: () => null,
    realCbamState: () => null,
    realVerification: () => null,
    realIsEditor: () => true,
    realQuarters: () => [1, 2, 3, 4].map((n) => ({ q: `Q${n}`, label: "已确认", tone: "ok", total: 5, ok: 5, missing: [] })),
    realCurrentQuarter: (quarters) => quarters[3],
  });
  const html = completeRender({ records: [] }, { id: "2026", year: 2026 }, { phases: { done: 4, current: { title: "核查与交付" } } });
  assert.match(html, /已建立的季度材料均已确认/);
  assert.doesNotMatch(html, /优先补齐 Q4/);
  assert.match(html, /<span class="status-chip ">已确认<\/span>/);
});
