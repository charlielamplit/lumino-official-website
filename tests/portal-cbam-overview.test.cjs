"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/real-cbam-pages.js"), "utf8");
const start = source.indexOf("const REAL_OVERVIEW_PHASES =");
const end = source.indexOf("// The five phases as a compact rail panel", start);
const makeRender = ({ role = "customer_admin", quarters = [1, 2, 3, 4].map((n) => ({ q: `Q${n}`, label: "待建立", total: n === 1 ? 1 : 0, ok: 0 })) } = {}) =>
  vm.runInNewContext(`${source.slice(start, end)}\nrealCbamOverviewBoard`, {
    safe: (value) => String(value ?? "").replaceAll("<", "&lt;"),
    statusChip: (label, tone) => `<span class="status-chip ${tone}">${label}</span>`,
    realPlanState: () => null,
    realIsEditor: () => ["customer_admin", "customer_owner"].includes(role),
    customerEnterpriseProgress: (data) => data.enterpriseProgress?.[0] || null,
    customerScopedContributor: () => role === "customer_contrib",
    customerPlanFiles: () => [{ files: 0 }, { files: 1 }],
    realQuarters: () => quarters,
    realCurrentQuarter: (items) => items[0],
  });
const render = makeRender();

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
  assert.match(html, /全年五阶段进度/);
  assert.match(html, /1\/5 阶段已完成/);
  assert.match(html, /cbam-overview__phase is-current[^>]*data-real-road="1"[^>]*aria-current="step"/);
  assert.match(html, /data-real-road="4" data-customer-view="roadmap"/);
  assert.match(html, /收资期间，不是欧盟法定季度申报/);
  assert.match(html, /<details class="cbam-overview__quarter"><summary><strong>Q1<\/strong><span class="status-chip locked">待建立<\/span>/);
  assert.match(html, /本季尚无材料计划/);
  assert.match(html, /data-customer-view="annual"/);
  assert.match(html, /data-customer-view="roadmap"/);
});

test("overview does not ask for a completed quarter to be replenished", () => {
  const completeRender = makeRender({ quarters: [1, 2, 3, 4].map((n) => ({ q: `Q${n}`, label: "已确认", tone: "ok", total: 5, ok: 5, missing: [] })) });
  const html = completeRender({ records: [] }, { id: "2026", year: 2026 }, { phases: { done: 4, current: { title: "核查与交付" } } });
  assert.match(html, /已建立的季度材料均已确认/);
  assert.doesNotMatch(html, /优先补齐 Q4/);
  assert.match(html, /<span class="status-chip ">已确认<\/span>/);
  assert.match(html, /cbam-overview__phase is-current[^>]*data-real-road="4"[^>]*aria-current="step"/);
});

test("approver and contributor see the same project progress frame with scoped work", () => {
  const project = { id: "2026", year: 2026 };
  const data = { enterpriseProgress: [{ projectId: "2026", phaseTitle: "核查与交付", phasesDone: 4,
    nextTitle: "把交付包发给进口商并记录", nextWho: "沈悦" }] };
  const approver = makeRender({ role: "customer_approver" })(data, project, { phases: { done: 4, current: { title: "核查与交付" } } });
  const contributor = makeRender({ role: "customer_contrib" })(data, project, null);
  for (const html of [approver, contributor]) {
    assert.match(html, /全年五阶段进度/);
    assert.match(html, /4\/5 阶段已完成/);
    assert.match(html, /当前：核查与交付/);
    assert.match(html, /cbam-overview__phase is-current[^>]*data-real-road="4"[^>]*aria-current="step"/);
    assert.match(html, /data-real-road="4" data-customer-view="roadmap"/);
  }
  assert.match(approver, /产品档案/);
  assert.doesNotMatch(approver, /data-customer-view="products"/);
  assert.doesNotMatch(approver, /data-customer-view="data-calculation"/);
  assert.doesNotMatch(contributor, /产品档案/);
  assert.match(contributor, /查看分配给我的材料/);
  assert.match(contributor, /已分配 2 项材料/);
  assert.match(contributor, /1 项尚未上传/);
});

test("workbench next step opens project overview while task rows can keep deep links", () => {
  const pageSource = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
  const pageStart = pageSource.indexOf("function renderTenantWorkbench(");
  const pageEnd = pageSource.indexOf("const customerDataItems =", pageStart);
  const panel = { innerHTML: "" };
  const run = vm.runInNewContext(`${pageSource.slice(pageStart, pageEnd)}\nrenderTenantWorkbench`, {
    tenantNextStep: () => ({ title: "把交付包发给进口商并记录", detail: "待发出", view: "cbam-deliverables", label: "去处理" }),
    customerEnterpriseProgress: () => null,
    customerScopedContributor: () => false,
    customerPlanFiles: () => [],
    customerMineList: () => "",
    customerMineAll: () => [],
    customerOtherYears: () => "",
    safe: String,
    orgShortName: String,
    serviceRegistry: { cbam: { name: "CBAM" } },
    window: { LuminoCbamProgress: { cbamProgress: () => ({ next: { phaseTitle: "核查与交付", title: "待发出" } }) } },
    workbenchMarkup: ({ nextAction }) => nextAction,
    document: { querySelector: () => panel },
  });
  run({ tenant: { name: "华东精工", isDemo: true }, user: { name: "沈悦" } }, { id: "p", year: 2026 }, { product: 3, facility: 2 });
  assert.match(panel.innerHTML, /查看项目总览/);
  assert.match(panel.innerHTML, /data-customer-view="cbam"/);
  assert.doesNotMatch(panel.innerHTML, /data-customer-view="cbam-deliverables"/);
});
