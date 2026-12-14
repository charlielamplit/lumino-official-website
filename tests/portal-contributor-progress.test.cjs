"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const nextStep = vm.runInNewContext(`${source}\ntenantNextStep`, {
  window: { LuminoCbamProgress: { cbamProgress: () => ({ mine: [], next: { title: "登记生产设施" } }) } },
});

test("an unassigned contributor sees the server company phase and waits for materials", () => {
  const project = { id: "year-2026", year: 2026 };
  const data = { user: { roles: ["customer_contrib"] }, projects: [project], records: [], evidence: [],
    enterpriseProgress: [{ projectId: project.id, phaseTitle: "核查与交付", nextTitle: "把交付包发给进口商并记录",
      nextWho: "企业负责人", phasesDone: 4, phasesTotal: 5 }] };
  const step = nextStep(data, project);
  assert.equal(step.title, "等待项目协调人分配材料");
  assert.match(step.detail, /企业整体：核查与交付 · 把交付包发给进口商并记录，由企业负责人处理/);
  assert.doesNotMatch(step.detail, /登记生产设施/);
});

const deliverables = vm.runInNewContext(`${source}\ncontributorDeliverablesBody`, {
  window: {}, safe: (value) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`),
});

test("a contributor's delivery centre shows the company phase, not deliverable states it cannot see", () => {
  const project = { id: "year-2026", year: 2026 };
  const data = { user: { roles: ["customer_contrib"] }, projects: [project],
    enterpriseProgress: [{ projectId: project.id, phaseTitle: "核查与交付", nextTitle: "把交付包发给进口商并记录",
      nextWho: "沈悦（企业管理员）", phasesDone: 4, phasesTotal: 5 }] };
  const html = deliverables(data);
  assert.match(html, /2026 年度 CBAM/);
  assert.match(html, /核查与交付（4\/5 阶段已完成）/);
  assert.match(html, /把交付包发给进口商并记录 · 由沈悦（企业管理员）处理/);
  assert.doesNotMatch(html, /未就绪|起草中|专家复核签字后生成/);
});

const coverage = vm.runInNewContext(`${source}\ncustomerEvidenceCoverage`, { window: {} });

test("a file with confirmed values shows the period those values cover, not 'still to be checked' (#311)", () => {
  const usage = { facts: [
    { evidenceId: "ev-1", periodStart: "2026-11-01", periodEnd: "2026-11-30" },
    { evidenceId: "ev-1", periodStart: "2026-10-01", periodEnd: "2026-10-31" },
    { evidenceId: "ev-1", periodStart: "2026-12-01", periodEnd: "2026-12-31" },
    { evidenceId: "ev-2", periodStart: "2026-01-01", periodEnd: "2026-01-31" },
  ], candidates: [{ evidenceId: "ev-3" }] };
  assert.equal(coverage({ evidenceId: "ev-1" }, usage), "已确认覆盖 2026-10-01 至 2026-12-31");
  assert.equal(coverage({ evidenceId: "ev-3" }, usage), "文件实际覆盖期待确认数值后核定");
  assert.equal(coverage({ evidenceId: "ev-4" }, usage), "文件实际覆盖期仍待核验");
});
