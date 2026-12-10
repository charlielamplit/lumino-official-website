"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const usageSection = vm.runInNewContext(`${source}\ncustomerUsageSection`, {
  safe, statusChip: (value) => value, customerDataItems: { PRODUCTION_T: {} },
  customerItemLabel: () => "产量",
});
const mineAll = vm.runInNewContext(`${source}\ncustomerMineAll`, {
  safe, window: { LuminoCbamProgress: { cbamProgress: (_data, projectId) => ({ mine: [{ title: `处理 ${projectId}` }] }) } },
});

test("a sealed project keeps assets readable without offering manual entry", () => {
  const data = { user: { roles: ["customer_owner"] }, usage: { candidates: [], facts: [] },
    assets: [{ evidenceId: "file-1", projectId: "project-1", dataItemCode: "PRODUCTION_T",
      scanStatus: "CLEAN", filename: "产量.csv", facilityName: "一厂", requestedPeriod: "2026-Q1" }] };
  assert.match(usageSection(data, { id: "project-1" }), /id="customerUsageForm"/);
  assert.doesNotMatch(usageSection(data, { id: "project-1", sealedAt: "2027-01-01T00:00:00Z" }), /id="customerUsageForm"/);
});

test("a sealed project's tasks no longer appear as actions to take", () => {
  const data = { projects: [{ id: "sealed", year: 2026, sealedAt: "2027-01-01T00:00:00Z" },
    { id: "open", year: 2027 }] };
  assert.deepEqual(Array.from(mineAll(data, data.projects[0]), (item) => item.projectId), ["open"]);
});
