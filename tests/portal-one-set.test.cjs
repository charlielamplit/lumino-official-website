"use strict";

// One portal, one set of pages (docs/pitfalls.md #1). The product never carries the
// prototype's sample state or its browser-side simulation; the prototype lives frozen
// in apps/portal-prototype and is compared against, not copied.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PORTAL = path.join(__dirname, "..", "apps", "portal");
const scripts = () => {
  const out = [];
  const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else if (full.endsWith(".js")) out.push(full); } };
  walk(PORTAL);
  return out.map((file) => [path.relative(PORTAL, file), fs.readFileSync(file, "utf8")]);
};

test("the product has no sample state or browser-side simulation", () => {
  const forbidden = /\b(demoWorkspace|workflowEngine|cbamGoldenPath|assetRegistry|agentTaskEngine|sharedCenterViews|LuminoAgentRuntime|portalDemoBootstrap)\b/;
  for (const [file, source] of scripts()) assert.doesNotMatch(source, forbidden, `${file} 引用了原型的样例状态或模拟后端`);
});

test("no sample enterprise is written into the product's pages", () => {
  for (const [file, source] of scripts()) assert.doesNotMatch(source, /华星钢铁|TNT-0018|FND-PRE-004|Run-0412/, `${file} 写死了原型的样例内容`);
});

test("each page has one renderer: the prototype's page functions are gone", () => {
  const all = scripts().map(([, source]) => source).join("\n");
  for (const name of ["renderCustomer", "renderResults", "renderRoadmap", "renderAnnualProject", "renderProducts", "renderDeliverables", "renderApprovals",
    "renderContributorWork", "renderMonitoringPlan", "renderWorkbench", "renderSharedTasks", "renderStaffSecondary", "renderExternalRole", "renderPlatformRole"]) {
    assert.doesNotMatch(all, new RegExp(`function ${name}\\(`), `${name} 是原型页面，产品里不应再有`);
  }
});

test("the product page loads only product scripts", () => {
  const html = fs.readFileSync(path.join(PORTAL, "index.html"), "utf8");
  const sources = [...html.matchAll(/<script src="([^"?]+)/g)].map((match) => match[1]);
  for (const src of sources) assert.doesNotMatch(src, /workflow-engine|data-asset-engine|golden-path|stage-gates|agent-runtime|agent-catalog|pcf-|portal-prototype/, src);
});
