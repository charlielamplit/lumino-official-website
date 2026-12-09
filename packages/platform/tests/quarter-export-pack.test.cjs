const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const db = require("../db/index.js");

const suffix = crypto.randomBytes(4).toString("hex");
const password = `Quarter-${suffix}-2026!`;
let actor;
let other;

const login = async (email) => db.resolvePortalSession((await db.authenticatePortal({ email, password })).token);

test.before(async () => {
  await db.migrate();
  const account = await db.provisionPortalAccount({ email: `quarter-${suffix}@example.com`, password,
    name: "企业负责人", tenantSlug: `quarter-${suffix}`, tenantName: "季度资料包测试企业" });
  actor = await login(account.user.email);
  const another = await db.provisionPortalAccount({ email: `quarter-other-${suffix}@example.com`, password,
    name: "其他企业", tenantSlug: `quarter-other-${suffix}`, tenantName: "其他企业" });
  other = await login(another.user.email);
});
test.after(async () => { await db.closePool(); });

test("quarterly export packets are immutable, tenant-scoped, and become stale after source changes", async () => {
  const project = await db.createPortalAnnualProject(actor, { serviceYear: 2026, confirmedTenantName: "季度资料包测试企业" });
  const importer = await db.addImporter(actor, { projectId: project.id, name: "NordWerk GmbH" });
  const product = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "product",
    record: { name: "钢结构件", cnCode: "73089098" } });
  const shipment = await db.addExportShipment(actor, { projectId: project.id, importerId: importer.id, productId: product.id,
    shippedOn: "2026-06-12", quantityT: "12.500", sourceRef: "EXP-2026-004" });

  await assert.rejects(db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 1 }),
    { code: "VALIDATION_FAILED" });
  await assert.rejects(db.createQuarterExportPack(other, { projectId: project.id, importerId: importer.id, quarter: 2 }),
    { code: "RESOURCE_NOT_FOUND" });
  const first = await db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 2 });
  assert.equal(first.revision, 1);
  assert.equal(first.created, true);
  assert.deepEqual(await db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 2 }),
    { ...first, created: false });
  const listed = (await db.listQuarterExportPacks(actor)).find((row) => row.versionId === first.id);
  assert.equal(listed.current, true);
  assert.deepEqual([listed.summary.shipmentCount, listed.summary.reviewedCount, listed.summary.quantityT, listed.summary.status],
    [1, 0, "12.500", "REVIEW_PENDING"]);
  await assert.rejects(db.recordQuarterPacketShare(actor, { projectId: project.id, importerId: importer.id,
    quarter: 2, versionId: first.id, recipient: "Buyer", recipientContact: "buyer@example.com",
    channel: "EMAIL", deliveryRef: "message-001", sharedAt: new Date().toISOString() }),
  { code: "VALIDATION_FAILED" }, "an evidence-only packet cannot be marked shared");
  assert.deepEqual(await db.listQuarterExportPacks(other), []);
  await assert.rejects(db.quarterExportPackFile(other, { versionId: first.id }), { code: "RESOURCE_NOT_FOUND" });
  const file = await db.quarterExportPackFile(actor, { versionId: first.id });
  assert.match(file.filename, /NordWerk GmbH-2026-Q2-v1\.xlsx$/);
  assert.equal(file.bytes.subarray(0, 2).toString(), "PK");
  const approverEmail = `quarter-approver-${suffix}@example.com`;
  const invited = await db.inviteMember(actor, { email: approverEmail, name: "审批人", role: "customer_approver" });
  await db.completeAccountSetup({ token: invited.link.token, password });
  const approver = await login(approverEmail);
  assert.equal((await db.quarterExportPackFile(approver, { versionId: first.id })).bytes.equals(file.bytes), true);
  await assert.rejects(db.createQuarterExportPack(approver, { projectId: project.id, importerId: importer.id, quarter: 2 }),
    { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.recordQuarterPacketShare(approver, { projectId: project.id,
    importerId: importer.id, quarter: 2, versionId: first.id, recipient: "Buyer",
    recipientContact: "buyer@example.com", channel: "EMAIL", deliveryRef: "message-002",
    sharedAt: new Date().toISOString() }), { code: "RESOURCE_NOT_FOUND" });

  const facility = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "facility",
    record: { name: "一厂", location: "上海" } });
  const request = await db.createPortalMaterialRequest(actor, { projectId: project.id, facilityId: facility.id,
    dataItemCode: "SCOPE_DOCUMENTS" });
  const bytes = Buffer.from("Synthetic customs document EXP-2026-004, CN 73089098, 12.500 tonnes");
  const original = await db.reservePortalEvidence(actor, { materialRequestId: request.record.id,
    filename: "quarter-customs.txt", mediaType: "text/plain; charset=utf-8", byteLength: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"), declaredDocumentType: "CUSTOMS_EXPORT" });
  await db.setPortalEvidenceStatus(actor, original.id, "STORED");
  // A shared test database may have earlier queued files; mark only this fixture's scan.
  const scan = (await db.withClient((client) => client.query(
    `UPDATE evidence_processing_jobs SET status = 'RUNNING', attempts = attempts + 1,
       lease_until = now() + interval '10 minutes' WHERE evidence_id = $1 AND stage = 'SCAN'
       RETURNING id, attempts`, [original.id],
  ))).rows[0];
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempts, status: "CLEAN" });
  await db.reviewShipmentEvidence(actor, { shipmentId: shipment.id, evidenceId: original.id,
    sourceLocator: "第 1 行", observedRef: "EXP-2026-004", observedCnCode: "73089098",
    observedQuantity: "12.500", observedUnit: "T" });
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === first.id).current, false);
  const reviewed = await db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 2 });
  assert.equal(reviewed.revision, 2);
  assert.deepEqual((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === reviewed.id).summary,
    { shipmentCount: 1, reviewedCount: 1, reportingConfirmedCount: 0,
      emissionConfirmedCount: 0, quantityT: "12.500", embeddedTco2e: null,
      status: "EXPORT_EVIDENCE_READY" });
  await db.voidPortalEvidence(actor, { evidenceId: original.id, reason: "原件需要更换" });
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === reviewed.id).current, false,
    "voiding the original invalidates the packet's reviewed-source state");

  await db.addExportShipment(actor, { projectId: project.id, importerId: importer.id, productId: product.id,
    shippedOn: "2026-06-18", quantityT: "0.125", sourceRef: "EXP-2026-005" });
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === reviewed.id).current, false);
  const second = await db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 2 });
  assert.equal(second.revision, 3);
  const latest = (await db.listQuarterExportPacks(actor)).find((row) => row.versionId === second.id);
  assert.deepEqual([latest.summary.shipmentCount, latest.summary.quantityT, latest.current], [2, "12.625", true]);
  assert.equal((await db.quarterExportPackFile(actor, { versionId: first.id })).bytes.equals(file.bytes), true,
    "old version remains downloadable byte for byte");

  await db.renamePortalTenant(actor, { tenantName: "季度资料包测试企业（更名）" });
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === second.id).current, false,
    "changing the enterprise name requires a new packet version");
  assert.equal((await db.quarterExportPackFile(actor, { versionId: first.id })).bytes.equals(file.bytes), true,
    "renaming the enterprise does not alter a previously issued file");

  await db.voidExportShipment(actor, { shipmentId: shipment.id, reason: "发运登记需更正" });
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === second.id).current, false);
});
