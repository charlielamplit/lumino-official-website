const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const db = require("../db/index.js");

const suffix = crypto.randomBytes(4).toString("hex");
const password = `Production-${suffix}-2026!`;
const login = async (email) => db.resolvePortalSession((await db.authenticatePortal({ email, password })).token);
let actor;
let other;

test.before(async () => {
  await db.migrate();
  const account = await db.provisionPortalAccount({ email: `production-${suffix}@example.com`, password,
    name: "企业负责人", tenantSlug: `production-${suffix}`, tenantName: "发运来源测试企业" });
  actor = await login(account.user.email);
  const another = await db.provisionPortalAccount({ email: `production-other-${suffix}@example.com`, password,
    name: "其他企业", tenantSlug: `production-other-${suffix}`, tenantName: "其他企业" });
  other = await login(another.user.email);
});
test.after(async () => { await db.closePool(); });

test("shipment facility decisions are named, versioned and never inferred across products or tenants", async () => {
  const project = await db.createPortalAnnualProject(actor, { serviceYear: 2026, confirmedTenantName: "发运来源测试企业" });
  const product = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "product",
    record: { name: "钢结构件", cnCode: "73089098" } });
  const otherProduct = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "product",
    record: { name: "铝箔", cnCode: "76072099" } });
  const facilityA = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "facility",
    record: { name: "一厂", location: "上海" } });
  const facilityB = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "facility",
    record: { name: "二厂", location: "江苏" } });
  const facilityC = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "facility",
    record: { name: "三厂", location: "浙江" } });
  await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "production_link",
    record: { productId: product.id, facilityId: facilityA.id } });
  const linkB = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "production_link",
    record: { productId: product.id, facilityId: facilityB.id } });
  const importer = await db.addImporter(actor, { projectId: project.id, name: "NordWerk GmbH" });
  const shipment = await db.addExportShipment(actor, { projectId: project.id, importerId: importer.id,
    productId: product.id, shippedOn: "2026-06-12", quantityT: "12.500", sourceRef: "EXP-2026-004" });
  const before = (await db.listShipmentProduction(actor)).find((row) => row.shipmentId === shipment.id);
  assert.deepEqual([before.facilityId, before.revision, before.current], [null, 0, false]);
  const evidencePack = await db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 2 });
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === evidencePack.id).current, true);
  await assert.rejects(db.assignShipmentProduction(actor, { shipmentId: shipment.id, facilityId: facilityC.id, expectedRevision: 0 }),
    { code: "VALIDATION_FAILED" });
  await assert.rejects(db.assignShipmentProduction(other, { shipmentId: shipment.id, facilityId: facilityA.id, expectedRevision: 0 }),
    { code: "RESOURCE_NOT_FOUND" });
  assert.deepEqual(await db.listShipmentProduction(other), []);

  const first = await db.assignShipmentProduction(actor, { shipmentId: shipment.id, facilityId: facilityA.id, expectedRevision: 0 });
  assert.deepEqual([first.revision, first.created], [1, true]);
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === evidencePack.id).current, false,
    "facility attribution changes the frozen source packet");
  const evidencePack2 = await db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 2 });
  assert.equal(evidencePack2.revision, 2);
  assert.equal((await db.listQuarterExportPacks(actor)).find((row) => row.versionId === evidencePack2.id).current, true);
  assert.deepEqual(await db.assignShipmentProduction(actor, { shipmentId: shipment.id, facilityId: facilityA.id, expectedRevision: 1 }),
    { ...first, created: false });
  await assert.rejects(db.assignShipmentProduction(actor, { shipmentId: shipment.id, facilityId: facilityB.id, expectedRevision: 0 }),
    { code: "REVISION_CONFLICT" });
  const approverEmail = `production-approver-${suffix}@example.com`;
  const invited = await db.inviteMember(actor, { email: approverEmail, name: "审批人", role: "customer_approver" });
  await db.completeAccountSetup({ token: invited.link.token, password });
  const approver = await login(approverEmail);
  assert.equal((await db.listShipmentProduction(approver)).find((row) => row.shipmentId === shipment.id).facilityId, facilityA.id);
  await assert.rejects(db.assignShipmentProduction(approver, { shipmentId: shipment.id, facilityId: facilityB.id, expectedRevision: 1 }),
    { code: "RESOURCE_NOT_FOUND" });

  const second = await db.assignShipmentProduction(actor, { shipmentId: shipment.id, facilityId: facilityB.id, expectedRevision: 1 });
  assert.equal(second.revision, 2);
  assert.deepEqual([(await db.listShipmentProduction(actor)).find((row) => row.shipmentId === shipment.id).facilityId,
    (await db.listShipmentProduction(actor)).find((row) => row.shipmentId === shipment.id).current], [facilityB.id, true]);
  await db.updatePortalProjectRecord(actor, { recordId: linkB.id, kind: "production_link",
    record: { productId: otherProduct.id, facilityId: facilityB.id } });
  assert.equal((await db.listShipmentProduction(actor)).find((row) => row.shipmentId === shipment.id).current, false);
  await db.voidExportShipment(actor, { shipmentId: shipment.id, reason: "登记需更正" });
  assert.equal((await db.listShipmentProduction(actor)).some((row) => row.shipmentId === shipment.id), false);
});
