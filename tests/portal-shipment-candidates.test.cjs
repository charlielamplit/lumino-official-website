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

test("a named China-to-EU code mapping is visible on the shipment review", () => {
  const project = { id: "project-1", year: 2026 };
  const data = { user: { roles: ["customer_owner"] }, capabilities: { evidenceUpload: true },
    deliveryPlans: [{ projectId: project.id, importerId: "importer-1", importer: "NordWerk GmbH", quarter: 1 }],
    records: [{ id: "product-1", projectId: project.id, kind: "product", name: "钢结构件", cnCode: "73089098" }],
    exportShipments: [{ id: "shipment-1", projectId: project.id, productId: "product-1", importerId: "importer-1",
      shippedOn: "2026-12-01", quarter: 4, importer: "NordWerk GmbH", product: "钢结构件",
      cnCode: "73089098", quantityT: "12.500", sourceRef: "312620260000123" }],
    evidence: [{ id: "file-1", projectId: project.id, declaredDocumentType: "CUSTOMS_EXPORT",
      scanStatus: "CLEAN", filename: "报关单.pdf", version: 1 }],
    shipmentReviews: [{ shipmentId: "shipment-1", status: "MATCHED", reviewedBy: "企业负责人",
      filename: "报关单.pdf", sourceLocator: "第 1 页", cnMappingConfirmed: true,
      observedCnCode: "7308909000", productCnCodeAtReview: "73089098" }] };
  const html = render(data, project);
  assert.match(html, /中国编码 7308909000 → 欧盟 CN 73089098，由 企业负责人 具名确认/);
  assert.match(html, /data-cn-mapping-confirm hidden/);
  assert.match(html, /登记值有误时先作废再重新登记/);
});

test("quarterly export evidence packet shows version, staleness, and a clear scope boundary", () => {
  const project = { id: "project-1", year: 2026 };
  const plan = { projectId: project.id, importerId: "importer-1", importer: "NordWerk GmbH", quarter: 2,
    shipmentCount: 1, declaredQuantityT: "12.500" };
  const pack = { ...plan, versionId: "version-1", revision: 2, sha256: "a".repeat(64), current: false,
    summary: { shipmentCount: 1, reviewedCount: 1, quantityT: "12.500", status: "EXPORT_EVIDENCE_READY" } };
  const html = render({ user: { roles: ["customer_owner"] }, deliveryPlans: [plan], quarterExportPacks: [pack] }, project);
  assert.match(html, /资料包未就绪/);
  assert.match(html, /0\/1 笔排放适用性有效/);
  assert.match(html, /源数据已变化，需生成新版本/);
  assert.match(html, /data-quarter-export-pack-download="version-1"/);
  assert.match(html, /data-quarter-export-pack-create="project-1"/);
  const current = render({ user: { roles: ["customer_owner"] }, deliveryPlans: [plan],
    quarterExportPacks: [{ ...pack, current: true }] }, project);
  assert.doesNotMatch(current, /data-quarter-export-pack-create=/);
});

test("a current ready packet offers a factual share record, while stale packets do not", () => {
  const project = { id: "project-1", year: 2026 };
  const plan = { projectId: project.id, importerId: "importer-1", importer: "NordWerk GmbH",
    quarter: 2, shipmentCount: 1, declaredQuantityT: "12.500" };
  const pack = { ...plan, versionId: "version-1", revision: 2, sha256: "a".repeat(64), current: true,
    summary: { shipmentCount: 1, reviewedCount: 1, reportingConfirmedCount: 1,
      emissionConfirmedCount: 1, embeddedTco2e: "15.425000", status: "QUARTER_DATA_READY" } };
  const data = { user: { roles: ["customer_owner"] }, deliveryPlans: [plan], quarterExportPacks: [pack] };
  const ready = render(data, project);
  assert.match(ready, /data-quarter-packet-share="project-1"/);
  assert.match(ready, /下载文件或填写本表都不代表进口商已收到/);
  const shared = render({ ...data, quarterPacketShares: [{ id: "share-1", projectId: project.id,
    importerId: plan.importerId, quarter: 2, versionId: pack.versionId, revision: 2,
    sharedAt: "2027-03-01T10:00:00Z", channel: "EMAIL", recipient: "Anna",
    recipientContact: "anna@example.com", deliveryRef: "message-001", recordedBy: "企业负责人" }] }, project);
  assert.match(shared, /已记录 1 次分享/);
  assert.match(shared, /待进口商回执/);
  assert.match(shared, /data-importer-access-issue="share-1"/);
  const received = render({ ...data, quarterPacketShares: [{ id: "share-1", projectId: project.id,
    importerId: plan.importerId, quarter: 2, versionId: pack.versionId, revision: 2,
    sharedAt: "2027-03-01T10:00:00Z", channel: "EMAIL", recipient: "Anna",
    recipientContact: "anna@example.com", deliveryRef: "message-001", recordedBy: "企业负责人" }],
    quarterPacketReceipts: [{ projectId: project.id, shareId: "share-1", recipientName: "Anna", confirmedAt: "2027-03-02T10:00:00Z" }] }, project);
  assert.match(received, /受邀链接确认收到/);
  assert.doesNotMatch(received, /data-importer-access-issue=/);
  const stale = render({ ...data, quarterExportPacks: [{ ...pack, current: false }] }, project);
  assert.doesNotMatch(stale, /data-quarter-packet-share=/);
});

test("shipment facility confirmation does not mistake the current project's estimate for batch emissions", () => {
  const project = { id: "project-1", year: 2026 };
  const records = [
    { id: "product-1", projectId: project.id, kind: "product", name: "钢结构件", cnCode: "73089098" },
    { id: "facility-1", projectId: project.id, kind: "facility", name: "一厂" },
    { id: "facility-2", projectId: project.id, kind: "facility", name: "二厂" },
    { id: "link-1", projectId: project.id, kind: "production_link", productId: "product-1", facilityId: "facility-1" },
    { id: "link-2", projectId: project.id, kind: "production_link", productId: "product-1", facilityId: "facility-2" },
  ];
  const data = { user: { roles: ["customer_owner"] }, records,
    exportShipments: [{ id: "shipment-1", projectId: project.id, productId: "product-1", shippedOn: "2026-06-12",
      quarter: 2, importer: "NordWerk GmbH", product: "钢结构件", cnCode: "73089098",
      quantityT: "12.500", sourceRef: "EXP-2026-004", enteredBy: "企业负责人" }] };
  const before = render(data, project);
  assert.match(before, /尚未确认生产设施/);
  assert.match(before, /data-shipment-production-assign="shipment-1"/);
  assert.match(before, /一厂/);
  assert.match(before, /二厂/);
  assert.doesNotMatch(before, /当前专家批准测算/);

  const assigned = { ...data, shipmentProduction: [{ shipmentId: "shipment-1", facilityId: "facility-1",
    facility: "一厂", revision: 1, current: true, assignedBy: "企业负责人", id: "assignment-1" }],
  cbam: [{ projectId: project.id, snapshots: [{ current: true, revision: 3 }],
    review: { current: true, decision: "APPROVED" }, estimate: { sha256: "a".repeat(64),
      products: [{ productRecordId: "product-1", facilityRecordId: "facility-1", see: 1.234 }] } }] };
  const after = render(assigned, project);
  assert.match(after, /生产年度待确认/);
  assert.doesNotMatch(after, /本笔嵌入排放/);
  assert.match(after, /value="1"/);
  const candidate = { ...assigned, shipmentProduction: [{ ...assigned.shipmentProduction[0],
    reporting: { current: true, productionOn: "2026-05-20", reportingYear: 2026,
      filename: "生产台账.pdf", sourceLocator: "第 2 页", decidedBy: "企业负责人", batchRef: "B-204" } }],
  shipmentEmissions: [{ shipmentId: "shipment-1", candidate: { reportingYear: 2026,
    product: "钢结构件", facility: "一厂", see: 1.234, snapshotRevision: 3,
    reviewer: "李专家", estimateSha256: "a".repeat(64) }, decision: null }] };
  const eligible = render(candidate, project);
  assert.match(eligible, /候选年度来源：2026 年/);
  assert.match(eligible, /data-shipment-emission-confirm="shipment-1"/);
  assert.doesNotMatch(eligible, /本笔嵌入排放/);
  const confirmed = render({ ...candidate, shipmentEmissions: [{ ...candidate.shipmentEmissions[0],
    decision: { current: true, revision: 1, see: 1.234, embeddedTco2e: "15.425000",
      note: "批次与年度工艺一致", confirmedBy: "企业负责人" } }] }, project);
  assert.match(confirmed, /本笔嵌入排放 15.425000 tCO₂e/);
});

test("shipment production year requires a scanned production record and shows stale decisions", () => {
  const project = { id: "project-1", year: 2026 };
  const data = { user: { roles: ["customer_owner"] },
    records: [{ id: "facility-1", projectId: project.id, kind: "facility", name: "一厂" },
      { id: "product-1", projectId: project.id, kind: "product", name: "钢结构件", cnCode: "73089098" },
      { id: "link-1", projectId: project.id, kind: "production_link", productId: "product-1", facilityId: "facility-1" }],
    exportShipments: [{ id: "shipment-1", projectId: project.id, productId: "product-1", shippedOn: "2026-06-12",
      quarter: 2, importer: "NordWerk GmbH", product: "钢结构件", cnCode: "73089098",
      quantityT: "12.500", sourceRef: "EXP-001", enteredBy: "企业负责人" }],
    shipmentProduction: [{ shipmentId: "shipment-1", facilityId: "facility-1", facility: "一厂",
      revision: 1, current: true, assignedBy: "企业负责人", id: "assignment-1" }],
    evidence: [{ id: "production-1", projectId: project.id, declaredDocumentType: "PRODUCTION_RECORD",
      scanStatus: "CLEAN", filename: "生产台账.pdf" }] };
  const pending = render(data, project);
  assert.match(pending, /待确认，不能按发运季度自动推定/);
  assert.match(pending, /data-shipment-reporting-period="shipment-1"/);
  assert.match(pending, /生产台账.pdf/);
  const reporting = { revision: 1, current: true, reportingYear: 2026, productionOn: "2026-05-20",
    evidenceId: "production-1", filename: "生产台账.pdf", sourceLocator: "第 2 页", sourceQuote: "批次 B-204",
    batchRef: "B-204", traceabilityNote: "批次和发运单关联", decidedBy: "企业负责人", sourceSha256: "a".repeat(64) };
  const confirmed = render({ ...data, shipmentProduction: [{ ...data.shipmentProduction[0], reporting }] }, project);
  assert.match(confirmed, /2026 年 · 实际生产日期 2026-05-20/);
  assert.match(confirmed, /原文：“批次 B-204”/);
  const stale = render({ ...data, shipmentProduction: [{ ...data.shipmentProduction[0], reporting: { ...reporting, current: false } }] }, project);
  assert.match(stale, /原决定已失效，需重新确认/);
  const noSource = render({ ...data, evidence: [] }, project);
  assert.match(noSource, /请先在“数据与核算 → 材料与数据”上传并归类生产记录原件/);
  assert.doesNotMatch(noSource, /data-shipment-reporting-period=/);
});
