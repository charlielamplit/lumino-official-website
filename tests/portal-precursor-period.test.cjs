"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const ui = vm.runInNewContext(`${source}\n({ customerLedgerGroups, customerLedger, customerLedgerPanel, customerPlanFiles, customerPlanStatus })`, {
  safe, statusChip: (value) => `<chip>${value}</chip>`,
  customerDataItems: { PRODUCTION_T: { units: [["t", "吨"]] }, PRECURSOR_T: { perPrecursor: true, units: [["t", "吨"]] } },
  customerItemLabel: (code) => code, customerProductLabel: (item) => item.name,
  customerPrecursorLabel: (item) => `前体 ${item.cnCode}`, customerStepLabel: () => "",
  customerMonthRanges: () => "全年", customerFilingTypes: () => ["MATERIAL_ISSUE"],
  customerFilingDocuments: { MATERIAL_ISSUE: "领料单" },
});

test("a signed default-method plan exposes its declaration evidence task", () => {
  const project = { id: "project-1", year: 2026 };
  const request = { id: "scope-request", projectId: project.id, kind: "material_request", dataItemCode: "SCOPE_DOCUMENTS", title: "2026 年度范围资料" };
  const data = { records: [request], evidence: [], user: { roles: ["customer_admin"] }, monitoringPlan: [{ projectId: project.id,
    signed: { current: true, content: { sections: [{ id: "data", items: [{ dataItemCode: "SCOPE_DOCUMENTS", request: true }] }] } } }] };
  const plans = ui.customerPlanFiles(data, project);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].record.id, request.id);
  assert.deepEqual(Array.from(ui.customerPlanStatus(data, plans[0])), ["待上传申报凭证", "warn"]);
  data.monitoringPlan[0].signed.current = false;
  assert.equal(ui.customerPlanFiles(data, project).length, 0);
});

test("a precursor month opens that quarter's upload plan, never the first empty quarter", () => {
  const project = { id: "project-1", year: 2026, status: "ACTIVE" };
  const records = [
    { id: "facility-1", projectId: project.id, kind: "facility", name: "一厂" },
    { id: "product-1", projectId: project.id, kind: "product", name: "钢材", precursors: [{ cnCode: "72083900", sourcing: "PURCHASED", supplier: "甲厂" }] },
    { id: "link-1", projectId: project.id, kind: "production_link", facilityId: "facility-1", productId: "product-1" },
    { id: "request-q1", projectId: project.id, kind: "material_request", facilityId: "facility-1", dataItemCode: "PRECURSOR_T", period: "2026-Q1", title: "一厂 · Q1 前体" },
    { id: "request-q3", projectId: project.id, kind: "material_request", facilityId: "facility-1", dataItemCode: "PRECURSOR_T", period: "2026-Q3", title: "一厂 · Q3 前体" },
  ];
  const data = { records, evidence: [], usage: { facts: [], candidates: [] }, user: { roles: ["customer_admin"] } };
  const group = ui.customerLedgerGroups(data, project, records, null).find((item) => item.item === "PRECURSOR_T");
  const strip = ui.customerLedger(data, project, records, null, true);
  assert.match(strip, /data-ledger-open="[^"]*PRECURSOR_T[^"]*" data-month="1"/);
  const january = ui.customerLedgerPanel(data, project, group.key, { month: 1, mode: "upload" });
  assert.match(january, /data-request-id="request-q1"/);
  assert.doesNotMatch(january, /data-request-id="request-q3"/);
  const august = ui.customerLedgerPanel(data, project, group.key, { month: 8, mode: "upload" });
  assert.match(august, /data-request-id="request-q3"/);
});
