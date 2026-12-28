"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const root = path.join(__dirname, "..", "apps", "portal");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const core = read("runtime/portal-core.js");
const phaseHelper = core.slice(core.indexOf("  function cbamProjectPhaseRail("), core.indexOf("  /** Unified in-content system states", core.indexOf("  function cbamProjectPhaseRail(")));
const customerPages = read("pages/customer-pages.js");
const scopeStart = customerPages.indexOf("  function projectScopeWorkspace(");
const scopeHelper = customerPages.slice(scopeStart, customerPages.indexOf("  function renderTenantCbamDetails(", scopeStart));

test("framework shell markers exist in markup and styles", () => {
  const html = read("index.html");
  const css = read("styles.css");
  assert.match(html, /class="shell-rail"/);
  assert.match(html, /class="cmdk-trigger"/);
  assert.match(html, /id="loginEmail"/);
  assert.match(html, /data-login-step="email"/);
  assert.match(css, /\.step-flow-footer\s*\{/);
  assert.match(css, /\.system-state--stale/);
  assert.match(css, /\.system-state--locked/);
});

test("customer entry authenticates separately and never grants a sample workspace", () => {
  const html = read("index.html");
  const events = read("runtime/portal-events.js");
  const core = read("runtime/portal-core.js");
  const config = read("runtime/portal-config.js");
  const boot = read("app.js");
  assert.match(html, /data-step-panel="setup"/);
  assert.match(html, /id="customerTenantEditForm"/);
  assert.match(html, /data-customer-record="product"/);
  assert.match(html, /id="customerCnSearch"/);
  assert.match(html, /id="customerCnPaste"/);
  assert.match(html, /id="customerCnSave"/);
  assert.match(html, /data-customer-record="facility"/);
  assert.match(html, /id="customerPages"/);
  assert.doesNotMatch(html, /id="customerWorkspace"/);
  // The CBAM pages follow the demo workspace, per role.
  assert.match(events, /customerCbamNav\(customerPortalData\.user\.roles\)/);
  assert.match(html, /data-customer-view-panel="roadmap"/);
  assert.match(html, /data-customer-view-panel="plan"/);
  assert.match(html, /data-customer-view-panel="home"/);
  assert.match(html, /data-customer-view-panel="cbam"/);
  assert.match(html, /data-customer-view-panel="tasks"/);
  assert.match(html, /data-customer-view-panel="deliverables"/);
  assert.match(html, /id="customerProductionLinkForm"/);
  assert.doesNotMatch(html, /id="customerCnSector"/);
  assert.match(html, /演示工作区 · 选择角色查看样例数据/);
  assert.match(html, /id="demoRoleSelect"/);
  // 演示工作区: sample enterprises sign in to the product; the prototype opens at its own frozen address.
  const demoSelect = html.match(/<select id="demoRoleSelect"[\s\S]*?<\/select>/)?.[0] || "";
  assert.match(demoSelect, /value="sample:[^"]+@/);
  assert.equal([...demoSelect.matchAll(/value="proto:/g)].length, 11);
  assert.match(events, /\/apps\/portal-prototype\/\?demoRole=/);
  assert.doesNotMatch(html, /data-workspace-role=/);
  assert.match(events, /setLoginStep\("password", true\)/);
  assert.match(events, /portalCustomerPasswordLogin\(email, password\)/);
  assert.match(events, /showCustomerWorkspace\(data\)/);
  assert.match(events, /login\(staffRole, \{ demo: false \}\)/);
  assert.doesNotMatch(events, /login\(role, \{ demo: true \}\)/);
  assert.match(core, /lumino-portal-session-mode/);
  // No sample workspace in the product: the prototype lives at its own frozen address.
  assert.doesNotMatch(config, /portalDemoBootstrap|workflowEngine/);
  assert.match(boot, /lumino-portal-customer-token/);
  assert.match(boot, /sessionMode === "staff" && window\.LuminoLeadsClient\?\.hasStaffSession\(\)/);
});

test("a reviewer-only colleague lands in the expert workbench, named as reviewer", () => {
  const events = read("runtime/portal-events.js");
  const core = read("runtime/portal-core.js");
  // Sign-in picks the view the same way the role switcher does; "reviewer" has no page of its own.
  assert.match(events, /const staffRole = staffViews\(/);
  assert.match(core, /has\("expert"\) \|\| has\("reviewer"\) \? "expert"/);
  assert.match(core, /reviewerOnly \? "CBAM 复核专家"/);
});

test("expert opens a cross-customer project list before any project detail", () => {
  const main = { innerHTML: "" };
  const agentSlot = { innerHTML: "" };
  const agentLayer = { hidden: true, className: "", innerHTML: "" };
  const context = { document: { addEventListener() {}, body: { classList: { toggle() {} } } },
    $: (selector) => ({ "#main": main, "#agentTopbarSlot": agentSlot, "#agentRuntimeLayer": agentLayer })[selector], state: { page: "cbam-reviews" },
    pageHeader: (eyebrow, title, action) => `<header>${title}${action}</header>`, safe: String, statusChip: (label) => label };
  vm.runInNewContext(`${read("pages/role-pages.js")}\nglobalThis.check = { expertReview, renderExpertReviews };`, context);
  context.check.expertReview.projects = [
    { projectId: "a", assignmentRole: "EXPERT", tenantName: "甲企业", year: 2026, attention: "PLAN", attentionLabel: "待起草" },
    { projectId: "b", assignmentRole: "EXPERT", tenantName: "乙企业", year: 2026, attention: "DONE", attentionLabel: "已完成" },
  ];
  context.check.renderExpertReviews();
  assert.match(main.innerHTML, /项目列表/);
  assert.match(main.innerHTML, /甲企业/);
  assert.match(main.innerHTML, /乙企业/);
  assert.doesNotMatch(main.innerHTML, /暂无指派给你的项目/);
  assert.doesNotMatch(main.innerHTML, /返回项目列表|项目工作内容/);
  assert.equal(context.check.expertReview.selected, null);
  assert.equal(agentSlot.innerHTML, "", "the Agent entry requires a selected project");
  assert.equal(agentLayer.hidden, true);
});

test("expert project overview and Agent use the shared project frame instead of an Agent tab", () => {
  const main = { innerHTML: "" };
  const agentSlot = { innerHTML: "" };
  const agentLayer = { hidden: true, className: "", innerHTML: "" };
  const context = { document: { addEventListener() {}, body: { classList: { toggle() {} } } },
    $: (selector) => ({ "#main": main, "#agentTopbarSlot": agentSlot, "#agentRuntimeLayer": agentLayer })[selector],
    state: { page: "cbam-reviews" }, pageHeader: (eyebrow, title, action) => `<header>${title}${action}</header>`,
    safe: (value) => String(value ?? ""), statusChip: (label) => `<span>${label}</span>` };
  vm.runInNewContext(`${phaseHelper}\n${scopeHelper}\n${read("pages/role-pages.js")}\nexpertPlan = () => ""; expertVerification = () => ""; expertFactors = () => ""; expertMaterialQuestions = () => ""; expertDefaultPaths = () => ""; globalThis.check = { expertReview, renderExpertReviews };`, context);
  context.check.expertReview.projects = [];
  context.check.expertReview.detail = { projectId: "p", tenantName: "华东精工", year: 2026, assignmentRole: "EXPERT",
    content: { products: [{ id: "product-1", name: "钢板" }], facilities: [{ id: "facility-1", name: "一厂" }] },
    scope: { confirmation: { current: true, revision: 1 } }, monitoringPlan: { latest: { revision: 2, status: "DRAFT" }, sourceInventory: [],
      agentJobs: [{ topicNumber: 22, status: "NEEDS_SOURCE_REVIEW", questions: ["请提供校准程序"] }] },
    cbam: { bindings: [], snapshots: [], missingFactors: [] }, questions: [], reviews: [] };
  context.check.renderExpertReviews();
  assert.match(main.innerHTML, /全年五阶段进度/);
  assert.match(main.innerHTML, /项目工作概览/);
  assert.match(main.innerHTML, /产品档案<\/dt><dd>1/);
  assert.match(main.innerHTML, /核对并完善监测计划草稿/);
  assert.doesNotMatch(main.innerHTML, /data-expert-pane="agent"/);
  assert.match(agentSlot.innerHTML, /data-expert-agent-open/);
  assert.equal(agentLayer.hidden, true);
  context.check.expertReview.agentOpen = true;
  context.check.renderExpertReviews();
  assert.equal(agentLayer.hidden, false);
  assert.match(agentLayer.innerHTML, /role="dialog" aria-modal="true"/);
  assert.match(agentLayer.innerHTML, /data-expert-agent-mode="ask"/);
  assert.match(agentLayer.innerHTML, /data-expert-agent-mode="plan"/);
  assert.match(agentLayer.innerHTML, /data-expert-agent-ask/);
  assert.match(agentLayer.innerHTML, /候选核实问题<\/dt><dd>1 项/);
  assert.match(agentLayer.innerHTML, /资料不足，待补充/);
  assert.doesNotMatch(agentLayer.innerHTML, /NEEDS_SOURCE_REVIEW/);
});

test("every monitoring plan status has a label, and the next year follows the year rule", () => {
  const pages = read("pages/customer-pages.js");
  const real = read("pages/real-cbam-pages.js");
  for (const status of ["DRAFT", "IN_REVIEW", "PUBLISHED", "CHANGES_REQUESTED", "SIGNED"]) assert.match(pages, new RegExp(`${status}: \\["`), `${status} 缺少中文状态`);
  assert.match(real, /customerNextYear\(\) !== next/);
});

test("an approval of a version whose data changed is not shown as current", () => {
  const real = read("pages/real-cbam-pages.js");
  assert.match(real, /signed && !cbam\.snapshots\[0\]\.current \? "数据已更正，待重新签字"/);
});
