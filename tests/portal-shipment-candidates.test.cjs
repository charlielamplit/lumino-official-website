const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const render = vm.runInNewContext(`${source}\ncustomerDeliveryPlan`, { safe, statusChip: (value) => value });

test("customer sees quoted customs candidates beside the existing named review form", () => {
  const project = { id: "project-1", year: 2026 };
  const candidate = { id: "candidate-1", projectId: project.id, evidenceId: "evidence-1", filename: "报关单.txt",
    current: true, flags: [], proposal: { observedRef: "EXP-001", observedCnCode: "7308909800",
      observedQuantity: "12500", observedUnit: "KG" }, sourceLocators: {
      reference: { ref: "L1", quote: "报关单号 EXP-001" }, cnCode: { ref: "L2", quote: "编码 7308909800" },
      quantity: { ref: "L2", quote: "净重 12500" }, unit: { ref: "L2", quote: "12500 KG" } } };
  const data = { user: { roles: ["customer_admin"] }, capabilities: { evidenceUpload: true },
    deliveryPlans: [{ projectId: project.id, importerId: "importer-1", importer: "NordWerk GmbH", quarter: 1 }],
    records: [{ id: "product-1", projectId: project.id, kind: "product", name: "钢结构件", cnCode: "73089098" }],
    exportShipments: [{ id: "shipment-1", projectId: project.id, shippedOn: "2026-12-01", quarter: 4,
      importer: "NordWerk GmbH", product: "钢结构件", cnCode: "73089098", quantityT: "12.500", sourceRef: "EXP-001" }],
    evidence: [{ id: "evidence-1", projectId: project.id, declaredDocumentType: "CUSTOMS_EXPORT",
      scanStatus: "CLEAN", filename: "报关单.txt", version: 1 }], shipmentCandidates: [candidate],
    shipmentReviews: [{ shipmentId: "shipment-1", status: "MATCHED", reviewedBy: "企业负责人",
      filename: "报关单.txt", sourceLocator: "第 2 行", sourceLocators: candidate.sourceLocators }] };
  const html = render(data, project);
  assert.match(html, /从报关单定位的待核对字段/);
  assert.match(html, /L2: “净重 12500”/);
  assert.match(html, /data-shipment-candidate-fill="candidate-1"/);
  assert.match(html, /data-shipment-evidence-review/);
  assert.match(html, /name="candidateId"/);
  assert.match(html, /我已打开原件并按所标位置核对/);
  assert.match(html, /查看已确认字段的原文出处/);
  const blocked = render({ ...data, shipmentCandidates: [{ ...candidate, flags: ["NOT_EU_DESTINATION"] }] }, project);
  assert.doesNotMatch(blocked, /data-shipment-candidate-fill=/);
  assert.match(blocked, /data-shipment-candidate-reject="candidate-1"/);
  assert.match(blocked, /拒绝原因/);
});

test("quarterly export evidence packet shows version, staleness, and a clear scope boundary", () => {
  const project = { id: "project-1", year: 2026 };
  const plan = { projectId: project.id, importerId: "importer-1", importer: "NordWerk GmbH", quarter: 2,
    shipmentCount: 1, declaredQuantityT: "12.500" };
  const pack = { ...plan, versionId: "version-1", revision: 2, sha256: "a".repeat(64), current: false,
    summary: { shipmentCount: 1, reviewedCount: 1, quantityT: "12.500", status: "EXPORT_EVIDENCE_READY" } };
  const html = render({ user: { roles: ["customer_owner"] }, deliveryPlans: [plan], quarterExportPacks: [pack] }, project);
  assert.match(html, /不包含完整排放数据/);
  assert.match(html, /源数据已变化，需生成新版本/);
  assert.match(html, /data-quarter-export-pack-download="version-1"/);
  assert.match(html, /data-quarter-export-pack-create="project-1"/);
  const current = render({ user: { roles: ["customer_owner"] }, deliveryPlans: [plan],
    quarterExportPacks: [{ ...pack, current: true }] }, project);
  assert.doesNotMatch(current, /data-quarter-export-pack-create=/);
});
