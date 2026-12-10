const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/real-cbam-pages.js"), "utf8");
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const helpers = source.slice(source.indexOf("const realWhen"), source.indexOf("// Each quarter's"));
const rows = source.slice(source.indexOf("function realDeliverableRows"), source.indexOf("// 分配给我"));
const render = vm.runInNewContext(`${helpers}\n${rows}\nrealDeliverableRows`, { safe, statusChip: (value) => value });
const project = { id: "year-2026", year: 2026 };
const slot = { projectId: project.id, importerId: "importer-1", importer: "NordWerk <GmbH>",
  quarter: 2, dueDate: "2027-03-31", shipmentCount: 1 };
const shipment = { id: "shipment-1", projectId: project.id, importerId: slot.importerId,
  quarter: 2, voidedAt: null };
const base = { user: { roles: ["customer_owner"] }, deliveryPlans: [slot], exportShipments: [shipment] };

test("a prior verification result is identified as history after a correction", () => {
  const verification = { projectId: project.id, case: { status: "CLOSED", conclusion: "VERIFIED",
    verifier: "核查机构", reportRef: "VR-2026", snapshotId: "snapshot-1", snapshotRevision: 1,
    estimateSha256: "a".repeat(64) } };
  const cbam = { projectId: project.id, snapshots: [{ id: "snapshot-1", current: false }],
    estimate: { sha256: "a".repeat(64) } };
  const corrected = render({ ...base, cbam: [cbam], verification: [verification] }, project);
  assert.match(corrected, /上一版 · 核查机构 · 报告 VR-2026/);
  assert.match(corrected, /送核查快照第 1 版；本版待核查/);
  assert.doesNotMatch(corrected, /<td data-label="状态">核查通过<\/td>/);
  const current = render({ ...base, cbam: [{ ...cbam, snapshots: [{ id: "snapshot-1", current: true }] }],
    verification: [verification] }, project);
  assert.match(current, /<td data-label="状态">核查通过<\/td>/);
});

test("delivery center shows the actual importer-quarter blockers and the year-specific path to fix them", () => {
  const html = render(base, project, { service: true });
  assert.match(html, /2026 Q2 · NordWerk &lt;GmbH&gt;/);
  assert.match(html, /资料待补齐/);
  assert.match(html, /报关原件核对 1 笔、生产年度归属 1 笔、排放适用性 1 笔/);
  assert.match(html, /data-customer-switch-project="year-2026" data-then-view="cbam-deliverables" data-then-focus="#quarter-delivery-year-2026"/);
  assert.doesNotMatch(html, /季度数据就绪/);
  assert.doesNotMatch(html, /NordWerk <GmbH>/);
});

test("only a current complete packet is data-ready; a stale version remains downloadable as history", () => {
  const complete = { ...base, shipmentReviews: [{ shipmentId: shipment.id, status: "MATCHED" }],
    shipmentProduction: [{ shipmentId: shipment.id, reporting: { current: true } }],
    shipmentEmissions: [{ shipmentId: shipment.id, decision: { current: true } }],
    quarterExportPacks: [{ ...slot, versionId: "version-1", revision: 2, current: true,
      summary: { status: "QUARTER_DATA_READY" } }] };
  const ready = render(complete, project);
  assert.match(ready, /季度数据就绪 · 待分享/);
  assert.match(ready, /查看季度包/);
  assert.match(ready, /下载不代表对方收到/);
  assert.doesNotMatch(ready, /已回执/);
  const shared = render({ ...complete, quarterPacketShares: [{ id: "share-1", versionId: "version-1",
    recordedBy: "企业负责人" }] }, project);
  assert.match(shared, /已记录分享 · 待回执/);
  assert.doesNotMatch(shared, /季度数据就绪 · 待分享/);
  const received = render({ ...complete, quarterPacketShares: [{ id: "share-1", versionId: "version-1" }],
    quarterPacketReceipts: [{ shareId: "share-1", recipientName: "Anna", recipientEmail: "anna@example.com" }] }, project);
  assert.match(received, /受邀链接已确认收到/);
  assert.match(received, /Anna（anna@example.com）通过受邀链接确认收到/);
  const oldReceipt = render({ ...complete, quarterExportPacks: [{ ...complete.quarterExportPacks[0],
    versionId: "version-2" }], quarterPacketShares: [{ id: "share-1", versionId: "version-1" }],
    quarterPacketReceipts: [{ shareId: "share-1" }] }, project);
  assert.doesNotMatch(oldReceipt, /受邀链接已确认收到/);
  const claimed = render({ ...complete, quarterPacketShares: [{ id: "share-1", versionId: "version-1" }],
    quarterPacketReceiptClaims: [{ shareId: "share-1", recordedBy: "企业负责人", evidenceCurrent: true }] }, project);
  assert.match(claimed, /客户代录回执 · 待进口商确认/);
  assert.doesNotMatch(claimed, /已回执|已收到/);
  const obsoleteClaim = render({ ...complete, quarterExportPacks: [{ ...complete.quarterExportPacks[0],
    versionId: "version-2" }], quarterPacketShares: [{ id: "share-1", versionId: "version-1" }],
    quarterPacketReceiptClaims: [{ shareId: "share-1", recordedBy: "企业负责人" }] }, project);
  assert.doesNotMatch(obsoleteClaim, /客户代录回执 · 待进口商确认/);
  const invalidClaim = render({ ...complete, quarterPacketShares: [{ id: "share-1", versionId: "version-1" }],
    quarterPacketReceiptClaims: [{ shareId: "share-1", evidenceCurrent: false }] }, project);
  assert.match(invalidClaim, /代录原件已失效 · 需更换/);
  const stale = render({ ...complete, quarterExportPacks: [{ ...complete.quarterExportPacks[0], current: false }] }, project);
  assert.match(stale, /资料包已过期/);
  assert.match(stale, /去处理/);
  assert.doesNotMatch(stale, /季度数据就绪 · 待分享/);
  const draft = render({ ...complete, quarterExportPacks: [] }, project);
  assert.match(draft, /待生成季度包/);
});

test("quarter packet details follow the same viewer roles as the server", () => {
  assert.match(render({ ...base, user: { roles: ["customer_approver"] } }, project), /2026 Q2/);
  assert.doesNotMatch(render({ ...base, user: { roles: ["customer_contrib"] } }, project), /2026 Q2/);
});

test("importer quarters with no shipment and no pack are not listed as deliverables", () => {
  const empty = { projectId: project.id, importerId: "importer-2", importer: "Delta Bouw BV", quarter: 1, shipmentCount: 0 };
  const packed = { ...empty, quarter: 3 };
  const html = render({ ...base, deliveryPlans: [slot, empty, packed],
    quarterExportPacks: [{ projectId: project.id, importerId: "importer-2", quarter: 3, versionId: "v-1", revision: 1, current: false }] }, project, { service: true });
  assert.match(html, /2026 Q2 · NordWerk/);
  assert.doesNotMatch(html, /2026 Q1 · Delta Bouw BV/, "nothing shipped, nothing made: not a deliverable");
  assert.match(html, /2026 Q3 · Delta Bouw BV/, "a quarter whose pack exists stays listed");
});
