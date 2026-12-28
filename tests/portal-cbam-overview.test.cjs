"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/real-cbam-pages.js"), "utf8");
const coreSource = fs.readFileSync(path.join(__dirname, "../apps/portal/runtime/portal-core.js"), "utf8");
const phaseHelper = coreSource.slice(coreSource.indexOf("  function cbamProjectPhaseRail("), coreSource.indexOf("  /** Unified in-content system states", coreSource.indexOf("  function cbamProjectPhaseRail(")));
const start = source.indexOf("const REAL_OVERVIEW_PHASES =");
const end = source.indexOf("// The five phases as a compact rail panel", start);
const makeRender = ({ role = "customer_admin", quarters = [1, 2, 3, 4].map((n) => ({ q: `Q${n}`, label: "待建立", total: n === 1 ? 1 : 0, ok: 0 })) } = {}) =>
  vm.runInNewContext(`${phaseHelper}\n${source.slice(start, end)}\nrealCbamOverviewBoard`, {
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
  assert.match(html, /年度项目档案<\/strong><span>版本记录、项目团队、封存与更正<\/span>/);
  assert.match(html, /class="button button--secondary" type="button" data-customer-view="annual">查看项目档案 →/);
  assert.match(html, /data-customer-view="roadmap"/);
});

test("an unconfirmed year shows a saved draft entry without changing the confirmation gate", () => {
  const project = { id: "draft", year: 2026, status: "SETUP_DRAFT" };
  const progress = { phases: { done: 2, current: { title: "季度数据循环" } } };
  const draft = render({ records: [] }, project, progress);
  assert.match(draft, /年度范围草稿/);
  assert.match(draft, /已保存草稿/);
  assert.match(draft, /data-customer-view="setup">继续完善启动信息/);
  const confirmed = render({ records: [], scope: { states: [{ projectId: "draft", confirmation: { current: true, revision: 1 } }] } }, project, progress);
  assert.doesNotMatch(confirmed, /年度范围草稿/);
});

test("setup step is restored within its own user and project", () => {
  const events = fs.readFileSync(path.join(__dirname, "../apps/portal/runtime/portal-events.js"), "utf8");
  const from = events.indexOf("const CUSTOMER_SETUP_STEPS =");
  const to = events.indexOf("function setCustomerWorkspaceStep(", from);
  const saved = new Map();
  const restore = vm.runInNewContext(`${events.slice(from, to)}\nrestoredCustomerWorkspaceStep`, {
    window: { sessionStorage: { getItem: (key) => saved.get(key) || null } },
  });
  const who = { tenant: { id: "tenant-a" }, user: { id: "user-a" } };
  saved.set("lumino-portal-setup-step:tenant-a:user-a:2026", "facility");
  assert.equal(restore(who, { id: "2026" }, { product: 0, facility: 0 }, false), "facility");
  assert.equal(restore(who, { id: "2027" }, { product: 0, facility: 0 }, false), "product");
  assert.equal(restore({ ...who, user: { id: "user-b" } }, { id: "2026" }, { product: 1, facility: 0 }, false), "facility");
  saved.set("lumino-portal-setup-step:tenant-a:user-a:2026", "unknown");
  assert.equal(restore(who, { id: "2026" }, { product: 1, facility: 1 }, false), "review");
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

test("roadmap keeps the project phase distinct from the stage being inspected", () => {
  const panel = { innerHTML: "" };
  const names = ["年度范围", "监测计划", "季度数据循环", "计算与年度报告", "核查与交付"];
  const list = names.map((title, index) => ({ n: String(index + 1).padStart(2, "0"), title,
    state: index === 4 ? "CURRENT" : "DONE", when: "2026", who: "项目团队", desc: "阶段说明", view: "products", outputs: ["结果"],
    stages: [{ state: index === 4 ? "OPEN" : "DONE", summary: "已记录", tasks: [{ who: "沈悦" }] }] }));
  const progress = { phases: { list, current: list[4], done: 4 }, next: { title: "发给进口商", who: "沈悦" } };
  const roadmapSource = source.slice(0, source.indexOf("// 监测计划: its own page"));
  const run = (role) => vm.runInNewContext(`${phaseHelper}\n${roadmapSource}\nrealRoadPhase = 0; renderRealRoadmap`, {
    document: { querySelector: () => panel }, window: { LuminoCbamProgress: { cbamProgress: () => progress } },
    pageHeader: (meta, title, aside) => `<header class="page-head"><p>${meta}</p><h1>${title}</h1>${aside}</header>`,
    safe: (value) => String(value ?? ""), statusChip: (label, tone = "") => `<span class="status-chip ${tone}">${label}</span>`,
    customerEnterpriseProgress: () => ({ phaseTitle: "核查与交付", phasesDone: 4, nextTitle: "发给进口商", nextWho: "沈悦" }),
    customerScopedContributor: () => role === "customer_contrib",
  })({ tenant: { name: "华东精工" }, user: { name: "沈悦", roles: [role] },
    team: [{ name: "沈悦", roles: ["customer_admin"] }, { name: "周婷", roles: ["customer_contrib"] }],
    scope: { states: [{ projectId: "2026", confirmation: { confirmedBy: "沈悦", revision: 1 } }] },
    cbam: [{ projectId: "2026", expert: "刘洋" }],
  }, { id: "2026", year: 2026, createdAt: "2026-12-10" });
  run("customer_admin");
  assert.match(panel.innerHTML, /← 返回项目总览/);
  assert.match(panel.innerHTML, /项目当前 · 核查与交付/);
  assert.match(panel.innerHTML, /正在查看 · 阶段 01/);
  assert.match(panel.innerHTML, /阶段核心/);
  assert.match(panel.innerHTML, /确定出口产品、CN 编码与生产设施/);
  assert.match(panel.innerHTML, /负责人及分工/);
  assert.match(panel.innerHTML, /<strong>沈悦<\/strong><small>企业确认<\/small>/);
  assert.match(panel.innerHTML, /<strong>刘洋<\/strong><small>Lumino 专家<\/small>/);
  assert.match(panel.innerHTML, /查看产品与设施 →/);
  assert.doesNotMatch(panel.innerHTML, /你 · Lumino 专家|去这一阶段的页面/);
  run("customer_contrib");
  assert.match(panel.innerHTML, /← 返回项目总览/);
  assert.match(panel.innerHTML, /项目当前 · 核查与交付/);
  assert.match(panel.innerHTML, /正在查看 · 阶段 01/);
  assert.match(panel.innerHTML, /查看分配给我/);
});

test("annual project archive uses the same subpage hierarchy as the roadmap", () => {
  const annualSource = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
  const annual = annualSource.slice(annualSource.indexOf("function renderTenantCbamDetails("), annualSource.indexOf("const productRows =", annualSource.indexOf("function renderTenantCbamDetails(")));
  assert.match(annual, /class="cbam-work cbam-roadmap"/);
  assert.match(annual, /realCbamSubpageHeader\(`/);
  assert.match(annual, /年度项目档案/);
  assert.doesNotMatch(annual, /返回项目总览 →/);
});

test("annual archive contains project records without repeating overview progress", () => {
  const annualSource = source.slice(source.indexOf("function realAnnualCards("), source.indexOf("function renderRealCbamPages("));
  const renderAnnual = vm.runInNewContext(`${annualSource}\nrealAnnualCards`, {
    safe: String,
    statusChip: (label) => label,
    realCbamState: () => null,
    realVerification: () => null,
    realWhen: () => "2026/12/10",
    realIsEditor: () => true,
  });
  const html = renderAnnual({ tenant: { name: "华东精工" }, team: [{ name: "沈悦", roles: ["customer_admin"] }], annualArchive: { ready: true, seals: [] } },
    { id: "2026", year: 2026, revision: 1, createdAt: "2026-12-10" }, [["年度范围", "第 1 版 · 沈悦", "products"]]);
  assert.match(html, /annual-profile__facts/);
  assert.match(html, /annual-profile__team/);
  assert.match(html, /建立日期/);
  assert.match(html, /关键记录与版本/);
  assert.match(html, /年度封存与更正/);
  assert.doesNotMatch(html, /全年进度|五个阶段|年度执行|annual-figures/);
});
