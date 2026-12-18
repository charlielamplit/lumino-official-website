"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { draftPlan, editControl } = require("../packages/platform/monitoring-plan.js");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const ui = vm.runInNewContext(`${source}\n({ customerLedgerGroups, customerLedgerPanel })`, {
  safe, statusChip: (value) => `<chip>${value}</chip>`, customerDataItems: { PRODUCTION_T: { units: [["t", "吨"]] } },
  customerItemLabel: () => "产品产量", customerProductLabel: (item) => item.name,
  customerPrecursorLabel: () => "", customerStepLabel: () => "",
});

test("a missing ledger month opens a named review record against the signed facility control", () => {
  const project = { id: "project-1", year: 2026, status: "ACTIVE" };
  const records = [
    { id: "facility-1", projectId: project.id, kind: "facility", name: "一厂" },
    { id: "product-1", projectId: project.id, kind: "product", name: "钢板" },
    { id: "link-1", projectId: project.id, kind: "production_link", facilityId: "facility-1", productId: "product-1" },
  ];
  const content = draftPlan({ products: [{ id: "product-1", name: "钢板", cnCode: "72085120" }],
    facilities: [{ id: "facility-1", name: "一厂", location: "上海" }], links: [{ facilityId: "facility-1", productId: "product-1" }] }, { year: 2026 });
  const control = content.sections.find((section) => section.id === "controls").items.find((item) => item.code === "REVIEW");
  editControl(content, control.key, { applicability: "APPLICABLE", procedure: "逐月交叉核对产量台账和原件", frequency: "每月", ownerRole: "生产主管", record: "复核记录" });
  const data = { records, cbam: [], evidence: [], usage: { facts: [], candidates: [] }, user: { roles: ["customer_admin"] },
    monitoringPlan: [{ projectId: project.id, signed: { id: "plan-1", current: true, content }, findings: [] }] };
  const key = ui.customerLedgerGroups(data, project, records, null).find((item) => item.item === "PRODUCTION_T").key;
  const html = ui.customerLedgerPanel(data, project, key, { month: 6, mode: "finding" });
  assert.match(html, /data-control-finding="project-1"/);
  assert.match(html, /data-product-id="product-1"/);
  assert.match(html, /value="2026-06-01"/);
  assert.match(html, /value="2026-06-30"/);
  assert.match(html, /缺口：尚无可确认原件或数值/);
  assert.match(html, /内部复核与数据验证/);
  assert.match(html, /登记本身不表示已完成复核或纠正/);
});
