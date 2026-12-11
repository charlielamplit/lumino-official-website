const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const db = require("../db/index.js");

const suffix = crypto.randomBytes(4).toString("hex");
const password = "ShipmentEvidence-2026!";
let session;
let project;
let product;
let shipment;
let requestId;

async function original(content, supersedesEvidenceId = null, type = "CUSTOMS_EXPORT") {
  const bytes = Buffer.from(content);
  const reserved = await db.reservePortalEvidence(session, { materialRequestId: requestId, filename: `报关单-${suffix}.txt`,
    mediaType: "text/plain; charset=utf-8", byteLength: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"), declaredDocumentType: type, supersedesEvidenceId });
  await db.setPortalEvidenceStatus(session, reserved.id, "STORED");
  return reserved;
}
async function cleanScan(evidenceId) {
  // Parallel test files share a queue; claim only the original created by this fixture.
  const job = (await db.withClient((client) => client.query(
    `UPDATE evidence_processing_jobs SET status = 'RUNNING', attempts = attempts + 1,
       lease_until = now() + interval '10 minutes' WHERE evidence_id = $1 AND stage = 'SCAN'
       RETURNING id, attempts`, [evidenceId],
  ))).rows[0];
  assert.ok(job);
  await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempts, status: "CLEAN" });
}
const compare = (evidenceId, changes = {}) => db.reviewShipmentEvidence(session, {
  shipmentId: shipment.id, evidenceId, sourceLocator: "第 1 页第 3 行", observedRef: "EXP-001",
  observedCnCode: "73089098", observedQuantity: "12500", observedUnit: "KG", ...changes,
});

test.before(async () => {
  await db.migrate();
  const account = await db.provisionPortalAccount({ email: `review-${suffix}@example.com`, password,
    name: "项目负责人", tenantSlug: `review-${suffix}`, tenantName: "发运核对企业" });
  session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: { name: "钢结构件", cnCode: "73089098" } });
  const importer = await db.addImporter(session, { projectId: project.id, name: "NordWerk GmbH" });
  shipment = await db.addExportShipment(session, { projectId: project.id, productId: product.id, importerId: importer.id,
    shippedOn: "2026-12-01", quantityT: "12.500", sourceRef: "EXP-001" });
  const facility = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility", record: { name: "一厂", location: "上海" } });
  requestId = (await db.createPortalMaterialRequest(session, { projectId: project.id, facilityId: facility.id, dataItemCode: "SCOPE_DOCUMENTS" })).record.id;
});
test.after(async () => db.closePool());

test("only a clean customs original in this project can support a named comparison", async () => {
  const pending = await original("pending customs original");
  await assert.rejects(compare(pending.id), { code: "RESOURCE_NOT_FOUND" });
  await cleanScan(pending.id);
  const matched = await compare(pending.id);
  assert.equal(matched.matched, true, "12.500 tonnes equals 12500 kg");
  assert.deepEqual(await compare(pending.id), { ...matched, unchanged: true });
  assert.equal((await compare(pending.id, { observedCnCode: "7308909800" })).matched, true,
    "the customs ten-digit code uses the same CN8 product classification");
  let workspace = await db.portalWorkspace(session);
  assert.equal(workspace.shipmentReviews.find((row) => row.shipmentId === shipment.id).status, "MATCHED");

  const mismatch = await compare(pending.id, { observedQuantity: "12499" });
  assert.equal(mismatch.matched, false);
  workspace = await db.portalWorkspace(session);
  assert.equal(workspace.shipmentReviews.find((row) => row.shipmentId === shipment.id).status, "MISMATCH");
  assert.equal((await compare(pending.id, { observedRef: "OTHER-001" })).matched, false);
  assert.equal((await compare(pending.id, { observedRef: "报关单 EXP-001" })).matched, true,
    "a descriptive prefix and whitespace do not change the customs reference");
  await assert.rejects(compare(pending.id, { observedCnCode: "7308909000" }), (error) => error.code === "CN_MAPPING_CONFIRMATION_REQUIRED"
    && error.fieldErrors?.[0]?.code === "CN_MAPPING_CONFIRMATION_REQUIRED" && error.fieldErrors[0].field === "confirmCnMapping",
  "the reason travels as a field error the API keeps");
  const unequal = await compare(pending.id, { observedCnCode: "7308909000", observedQuantity: "12499", confirmCnMapping: true });
  assert.deepEqual([unequal.matched, unequal.cnMappingConfirmed], [false, false], "a mismatched review does not record the correspondence as confirmed");
  const mapped = await compare(pending.id, { observedCnCode: "7308909000", confirmCnMapping: true });
  assert.equal(mapped.matched, true, "China code and EU CN share HS6 after named confirmation");
  workspace = await db.portalWorkspace(session);
  const mapping = workspace.shipmentReviews.find((row) => row.shipmentId === shipment.id);
  assert.deepEqual([mapping.status, mapping.observedCnCode, mapping.productCnCodeAtReview, mapping.cnMappingConfirmed,
    mapping.reviewedBy], ["MATCHED", "7308909000", "73089098", true, "项目负责人"]);
  assert.equal((await compare(pending.id, { observedCnCode: "73081099", confirmCnMapping: true })).matched, false,
    "confirmation cannot bridge different HS6 codes");
  assert.equal((await compare(pending.id)).matched, true, "later comparison replaces the current result, preserving history");

  const other = await db.provisionPortalAccount({ email: `other-${suffix}@example.com`, password,
    name: "其他企业", tenantSlug: `other-review-${suffix}`, tenantName: "其他企业" });
  const outsider = await db.resolvePortalSession((await db.authenticatePortal({ email: other.user.email, password })).token);
  await assert.rejects(db.reviewShipmentEvidence(outsider, { shipmentId: shipment.id, evidenceId: pending.id,
    sourceLocator: "第 1 页第 3 行", observedRef: "EXP-001", observedCnCode: "73089098",
    observedQuantity: "12.500", observedUnit: "T" }), { code: "RESOURCE_NOT_FOUND" });
  assert.deepEqual((await db.portalWorkspace(outsider)).shipmentReviews, []);

  const viewerEmail = `viewer-${suffix}@example.com`;
  const invited = await db.inviteMember(session, { email: viewerEmail, name: "审批人", role: "customer_approver" });
  await db.completeAccountSetup({ token: invited.link.token, password });
  const viewer = await db.resolvePortalSession((await db.authenticatePortal({ email: viewerEmail, password })).token);
  await assert.rejects(db.reviewShipmentEvidence(viewer, { shipmentId: shipment.id, evidenceId: pending.id,
    sourceLocator: "第 1 页第 3 行", observedRef: "EXP-001", observedCnCode: "73089098",
    observedQuantity: "12.500", observedUnit: "T" }), { code: "RESOURCE_NOT_FOUND" });

  const wrongType = await original("not a customs original", null, "SHIPMENT_LEDGER");
  await cleanScan(wrongType.id);
  await assert.rejects(compare(wrongType.id), { code: "RESOURCE_NOT_FOUND" });
  const replacement = await original("corrected customs original", pending.id);
  workspace = await db.portalWorkspace(session);
  assert.equal(workspace.shipmentReviews.find((row) => row.shipmentId === shipment.id).status, "STALE");
  await assert.rejects(compare(pending.id), { code: "RESOURCE_NOT_FOUND" });
  await cleanScan(replacement.id);
  assert.equal((await compare(replacement.id)).matched, true);
  await db.voidPortalEvidence(session, { evidenceId: replacement.id, reason: "文件上传错误" });
  assert.equal((await db.portalWorkspace(session)).shipmentReviews.find((row) => row.shipmentId === shipment.id).status, "STALE");
  const finalOriginal = await original("final customs original");
  await cleanScan(finalOriginal.id);
  assert.equal((await compare(finalOriginal.id)).matched, true);
  await db.updatePortalProjectRecord(session, { recordId: product.id, kind: "product", record: { name: "钢结构件", cnCode: "73089059" } });
  assert.equal((await db.portalWorkspace(session)).shipmentReviews.find((row) => row.shipmentId === shipment.id).status, "STALE",
    "changing the product CN code invalidates the earlier comparison");
  assert.equal((await compare(finalOriginal.id, { observedCnCode: "73089059" })).matched, true);
  await db.voidExportShipment(session, { shipmentId: shipment.id, reason: "报关单号更正" });
  assert.equal((await db.portalWorkspace(session)).shipmentReviews.find((row) => row.shipmentId === shipment.id).status, "STALE");
});
