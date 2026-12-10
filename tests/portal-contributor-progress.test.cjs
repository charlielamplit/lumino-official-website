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
