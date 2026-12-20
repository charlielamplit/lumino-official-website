"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..", "apps", "portal");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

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

test("staff and enterprise login routes follow an explicit choice, not the email domain", () => {
  const html = read("index.html");
  const events = read("runtime/portal-events.js");
  assert.match(html, /name="loginAccountType" value="customer"/);
  assert.match(html, /name="loginAccountType" value="staff"/);
  assert.doesNotMatch(html, /name="loginAccountType" value="(?:customer|staff)" checked/);
  assert.match(html, /value="sample-staff:[^"]+@/);
  assert.match(events, /elements\.loginAccountType\.value === "staff"/);
  assert.match(events, /if \(!loginAccountType\) \{/);
  assert.match(events, /staffPasswordLogin\(email, password\)/);
  assert.match(events, /portalCustomerPasswordLogin\(email, password\)/);
  assert.doesNotMatch(events, /isStaffEmail|domain === "lumino\.tech"/);
});

test("a reviewer-only colleague lands in the expert workbench, named as reviewer", () => {
  const events = read("runtime/portal-events.js");
  const core = read("runtime/portal-core.js");
  // Sign-in picks the view the same way the role switcher does; "reviewer" has no page of its own.
  assert.match(events, /const staffRole = staffViews\(/);
  assert.match(core, /has\("expert"\) \|\| has\("reviewer"\) \? "expert"/);
  assert.match(core, /reviewerOnly \? "CBAM 复核专家"/);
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
