const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Client } = require("pg");
const db = require("../db/index.js");
const { processParseJob } = require("../evidence-parse-job.js");
const { processShipmentSourceJob } = require("../shipment-source-job.js");

const suffix = crypto.randomBytes(4).toString("hex");
const dbName = `lumino_shipment_source_${suffix}`;
const baseUrl = process.env.DATABASE_URL;
const password = `Shipment-${suffix}-2026!`;
const objects = new Map();
const store = { put: async (key, bytes) => objects.set(key, Buffer.from(bytes)), get: async (key) => objects.get(key) };
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const query = async (sql, args) => (await db.withClient((client) => client.query(sql, args))).rows;
const doc = (destination = "德国") => `出口报关单号 EXP-001 最终目的国 ${destination}\n商品编码 7308909800 净重 12500 KG`;
const item = (destination = "德国") => ({ reference: "EXP-001", referenceRef: "L1", referenceQuote: "报关单号 EXP-001",
  cnCode: "7308909800", cnCodeRef: "L2", cnCodeQuote: "商品编码 7308909800",
  quantity: "12500", quantityRef: "L2", quantityQuote: "净重 12500",
  unit: "KG", unitRef: "L2", unitQuote: "12500 KG",
  destinationRef: "L1", destinationQuote: `最终目的国 ${destination}` });
const extractor = (slug, data, version) => ({ version, provider: "stub", model: "stub", tenants: [slug],
  locate: async () => ({ payload: { items: [data] }, usage: null }) });
let who;

async function admin(sql) {
  const client = new Client({ connectionString: baseUrl });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}
async function upload(content, supersedesEvidenceId = null) {
  const bytes = Buffer.from(content);
  const evidence = await db.reservePortalEvidence(who.session, { materialRequestId: who.requestId,
    filename: `customs-${sha(bytes).slice(0, 8)}.txt`, mediaType: "text/plain; charset=utf-8",
    byteLength: bytes.length, sha256: sha(bytes), declaredDocumentType: "CUSTOMS_EXPORT", supersedesEvidenceId });
  objects.set(evidence.objectKey, bytes);
  await db.setPortalEvidenceStatus(who.session, evidence.id, "STORED");
  const scan = await db.claimEvidenceScanJob();
  assert.ok(scan);
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempt, status: "CLEAN" });
  assert.equal((await processParseJob(db, store)).status, "SUCCEEDED");
  return evidence;
}
const candidateFor = async (evidenceId) => (await db.portalWorkspace(who.session)).shipmentCandidates.find((row) => row.evidenceId === evidenceId);
const review = (candidate, changes = {}) => db.reviewShipmentEvidence(who.session, {
  shipmentId: who.shipment.id, evidenceId: candidate.evidenceId, candidateId: candidate.id,
  expectedRevision: candidate.revision, ...candidate.proposal, ...changes,
});

test.before(async () => {
  await admin(`CREATE DATABASE "${dbName}"`);
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
  process.env.LEADS_STORE = "postgres";
  await db.migrate();
  const account = await db.provisionPortalAccount({ email: `source-${suffix}@example.com`, password,
    name: "企业负责人", tenantSlug: `source-${suffix}`, tenantName: "合成出口企业" });
  const session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product",
    record: { name: "钢结构件", cnCode: "73089098" } });
  const importer = await db.addImporter(session, { projectId: project.id, name: "NordWerk GmbH" });
  const shipment = await db.addExportShipment(session, { projectId: project.id, productId: product.id,
    importerId: importer.id, shippedOn: "2026-12-01", quantityT: "12.500", sourceRef: "EXP-001" });
  const facility = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility",
    record: { name: "一厂", location: "上海" } });
  const requestId = (await db.createPortalMaterialRequest(session, { projectId: project.id,
    facilityId: facility.id, dataItemCode: "SCOPE_DOCUMENTS" })).record.id;
  who = { session, project, shipment, requestId, slug: account.tenant.slug };
});
test.after(async () => {
  await db.closePool();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
});

test("quoted fields become a candidate, then a named comparison with source locations", async () => {
  const evidence = await upload(doc());
  const result = await processShipmentSourceJob(db, store, extractor(who.slug, item(), "shipment-1"));
  assert.deepEqual([result.status, result.candidates], ["SUCCEEDED", 1]);
  const candidate = await candidateFor(evidence.id);
  assert.equal(candidate.current, true);
  assert.deepEqual(candidate.flags, []);
  assert.equal(candidate.proposal.suggestedShipmentId, who.shipment.id);
  await assert.rejects(review(candidate, { observedQuantity: "12501" }), { code: "CANDIDATE_CHANGED" });
  const other = await db.provisionPortalAccount({ email: `other-source-${suffix}@example.com`, password,
    name: "其他企业", tenantSlug: `other-source-${suffix}`, tenantName: "其他企业" });
  const outsider = await db.resolvePortalSession((await db.authenticatePortal({ email: other.user.email, password })).token);
  await assert.rejects(db.rejectShipmentSourceCandidate(outsider, { candidateId: candidate.id,
    expectedRevision: candidate.revision, reason: "其他企业无权拒绝" }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.reviewShipmentEvidence(outsider, { shipmentId: who.shipment.id,
    evidenceId: candidate.evidenceId, candidateId: candidate.id, expectedRevision: candidate.revision,
    ...candidate.proposal }), { code: "RESOURCE_NOT_FOUND" });
  const invited = await db.inviteMember(who.session, { email: `viewer-source-${suffix}@example.com`,
    name: "审批人", role: "customer_approver" });
  await db.completeAccountSetup({ token: invited.link.token, password });
  const viewer = await db.resolvePortalSession((await db.authenticatePortal({
    email: `viewer-source-${suffix}@example.com`, password })).token);
  await assert.rejects(db.rejectShipmentSourceCandidate(viewer, { candidateId: candidate.id,
    expectedRevision: candidate.revision, reason: "审批人无权拒绝" }), { code: "RESOURCE_NOT_FOUND" });
  const applied = await review(candidate);
  assert.equal(applied.matched, true);
  const [saved] = await query("SELECT source_locators, reviewed_by FROM cbam_shipment_evidence_reviews WHERE id = $1", [applied.id]);
  assert.equal(saved.source_locators.cnCode.quote, "商品编码 7308909800");
  assert.equal(saved.reviewed_by, who.session.userId);
  assert.equal((await db.portalWorkspace(who.session)).shipmentReviews.find((row) => row.shipmentId === who.shipment.id).status, "MATCHED");
  await assert.rejects(review(candidate), { code: "CANDIDATE_STALE" });
});

test("a new reading can be rejected; non-EU and replaced originals cannot be applied", async () => {
  const evidence = await upload(`${doc()}\n第二份扫描件`);
  assert.equal((await processShipmentSourceJob(db, store, extractor(who.slug, item(), "shipment-1"))).status, "SUCCEEDED");
  const candidate = await candidateFor(evidence.id);
  await db.rejectShipmentSourceCandidate(who.session, { candidateId: candidate.id, expectedRevision: candidate.revision, reason: "原件扫描不清" });
  assert.equal(await candidateFor(evidence.id), undefined);
  await assert.rejects(review(candidate), { code: "CANDIDATE_STALE" });

  const nonEu = await upload(doc("越南"));
  assert.equal((await processShipmentSourceJob(db, store, extractor(who.slug, item("越南"), "shipment-1"))).status, "SUCCEEDED");
  const nonEuCandidate = await candidateFor(nonEu.id);
  assert.ok(nonEuCandidate.flags.includes("NOT_EU_DESTINATION"));
  await assert.rejects(review(nonEuCandidate), { code: "CANDIDATE_STALE" });
  await upload(`${doc("越南")}\n替换件`, nonEu.id);
  assert.equal((await candidateFor(nonEu.id)).current, false);
  assert.equal((await processShipmentSourceJob(db, store, extractor(who.slug, item("越南"), "shipment-1"))).status, "SUCCEEDED");
});

test("unquoted model values stay in manual review", async () => {
  const evidence = await upload(`${doc()}\n第三份扫描件`);
  const result = await processShipmentSourceJob(db, store, extractor(who.slug, { ...item(), quantity: "12501" }, "shipment-1"));
  assert.deepEqual([result.status, result.errorCode], ["NEEDS_MANUAL_REVIEW", "SOURCE_MISMATCH"]);
  assert.equal(await candidateFor(evidence.id), undefined);
});

test("an original uploaded before shipment reading is read only when the enterprise asks", async () => {
  const evidence = await upload(doc("法国"));
  // The feature arrives after this file: move the 045 rollout time past its upload.
  await query("UPDATE schema_migrations SET applied_at = now() + interval '1 minute' WHERE id = '045_cbam_shipment_source_candidates'");
  assert.equal(await processShipmentSourceJob(db, store, extractor(who.slug, item("法国"), "shipment-old")), null,
    "a historical customs original is not queued by itself");
  let read = (await db.portalWorkspace(who.session)).shipmentReads.find((row) => row.evidenceId === evidence.id);
  assert.deepEqual([read.auto, read.status, read.requestedAt], [false, null, null]);
  await assert.rejects(db.requestShipmentSourceRead(who.session, { evidenceId: evidence.id, agentOn: false }), { code: "DEPENDENCY_UNAVAILABLE" });
  const asked = await db.requestShipmentSourceRead(who.session, { evidenceId: evidence.id, agentOn: true });
  assert.deepEqual([asked.requested, asked.alreadyRequested], [true, false]);
  assert.equal((await db.requestShipmentSourceRead(who.session, { evidenceId: evidence.id, agentOn: true })).alreadyRequested, true);
  const result = await processShipmentSourceJob(db, store, extractor(who.slug, item("法国"), "shipment-old"));
  assert.deepEqual([result.evidenceId, result.status], [evidence.id, "SUCCEEDED"]);
  read = (await db.portalWorkspace(who.session)).shipmentReads.find((row) => row.evidenceId === evidence.id);
  assert.deepEqual([read.status, read.candidates, read.requestedBy], ["SUCCEEDED", 1, "企业负责人"]);
  // The shipment reading does not stand in for the file's scope or usage reading.
  assert.equal((await db.portalUsage(who.session)).extractions.find((row) => row.evidenceId === evidence.id), undefined);
  const audit = await query("SELECT action FROM audit_events WHERE entity_id = $1 AND action = 'portal.cbam.shipment.source_read_request'", [evidence.id]);
  assert.equal(audit.length, 1);
});
