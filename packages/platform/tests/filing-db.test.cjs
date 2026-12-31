const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Client } = require("pg");

// Extraction workers claim jobs globally, so this file owns a database of its own.
const suffix = crypto.randomBytes(4).toString("hex");
const dbName = `lumino_filing_${suffix}`;
const baseUrl = process.env.DATABASE_URL;
const db = require("../db/index.js");
const { processParseJob } = require("../evidence-parse-job.js");
const { processExtractionJob } = require("../extraction-job.js");

const password = `Filing-${suffix}-2026!`;
const objects = new Map();
const store = { put: async (key, bytes) => { objects.set(key, Buffer.from(bytes)); }, get: async (key) => objects.get(key) };
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const query = async (sql, values) => (await db.withClient((client) => client.query(sql, values))).rows;

async function admin(sql) {
  const client = new Client({ connectionString: baseUrl });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}

// Synthetic gas bill; nothing on it says which plan it belongs to.
const BILL = ["燃气公司 天然气缴费通知单 用户 一厂", "计费期 2026-02-01 至 2026-02-28", "用气量 1200 Nm3"].join("\n");
const USES = [
  { dataItem: "NATURAL_GAS_NM3", documentType: "ENERGY_INVOICE", subjectRef: "L1", subjectQuote: "天然气缴费通知单", facilityRef: "L1", facilityQuote: "用户 一厂",
    periodRef: "L2", periodQuote: "计费期 2026-02-01 至 2026-02-28" },
  { dataItem: "OUTSOURCED_GAS_NM3", documentType: "ENERGY_INVOICE", subjectRef: "L1", subjectQuote: "天然气缴费通知单" },
];
const GAS = { items: [{ quantity: "1200", quantityRef: "L3", quantityQuote: "用气量 1200", unitRef: "L3", unitQuote: "Nm3",
  periodRef: "L2", periodQuote: "计费期 2026-02-01 至 2026-02-28", metricRef: "L1", metricQuote: "天然气" }] };
// One model stands in for both tasks; the prompt says which one is asked.
const extractor = (slug) => ({ version: "file-1", provider: "stub", model: "stub", tenants: [slug],
  locate: async (segments, prompt) => ({ payload: prompt(segments).includes("企业资料归类器") ? { uses: USES } : GAS, usage: null }) });

async function tenant(slug) {
  const account = await db.provisionPortalAccount({ email: `${slug}-${suffix}@example.com`, password, name: "协调人", tenantSlug: `${slug}-${suffix}`, tenantName: slug });
  const session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120" } });
  const one = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility", record: { name: "一厂", location: "上海" } });
  const two = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility", record: { name: "二厂", location: "苏州" } });
  await db.createPortalProjectRecord(session, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: one.id } });
  return { session, project, one, two, slug: account.tenant.slug };
}

async function contributor(who) {
  const email = `contrib-${crypto.randomBytes(3).toString("hex")}@example.com`;
  const account = await db.provisionPortalAccount({ email, password, name: "资料员", tenantSlug: `tmp-${crypto.randomBytes(3).toString("hex")}`, tenantName: "临时" });
  await query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3)", [who.session.tenantId, account.user.id, ["customer_contrib"]]);
  return { ...who.session, userId: account.user.id, email, roles: ["customer_contrib"] };
}

// Each upload is a distinct file: the same content twice is refused (trailing newlines are ignored when read).
let uploads = 0;
// The coordinator controls the year's unfiled inbox; contributors use assigned facility plans.
async function drop(who, session, content = BILL) {
  const inbox = (await db.createPortalMaterialRequest(session, { projectId: who.project.id, dataItemCode: "UNFILED_DOCUMENTS" })).record;
  const bytes = Buffer.from(`${content}${"\n".repeat(++uploads)}`);
  const reserved = await db.reservePortalEvidence(session, { materialRequestId: inbox.id, filename: "bill.txt", mediaType: "text/plain; charset=utf-8",
    byteLength: bytes.length, sha256: sha(bytes) });
  objects.set(reserved.objectKey, bytes);
  await db.setPortalEvidenceStatus(session, reserved.id, "STORED");
  const job = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status: "CLEAN" });
  assert.equal((await processParseJob(db, store)).status, "SUCCEEDED");
  return { inbox, evidence: reserved };
}

const asset = async (who, evidenceId) => (await db.portalWorkspace(who.session, { includeEvidence: true })).assets.find((item) => item.evidenceId === evidenceId);

test.before(async () => {
  await admin(`CREATE DATABASE "${dbName}"`);
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
  process.env.LEADS_STORE = "postgres";
  await db.migrate();
});

test.after(async () => {
  await db.closePool();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
});

test("an unfiled bill gets quoted filing proposals, is filed by name, and is then read for quantities", async () => {
  const who = await tenant("flow");
  const helper = await contributor(who);
  const { inbox, evidence } = await drop(who, who.session);
  await assert.rejects(db.createPortalMaterialRequest(helper, { projectId: who.project.id, dataItemCode: "UNFILED_DOCUMENTS" }), { code: "RESOURCE_NOT_FOUND" });
  assert.equal(inbox.facilityId, null);
  const unfiled = await asset(who, evidence.id);
  assert.deepEqual([unfiled.dataItemCode, unfiled.facilityRecordId], ["UNFILED_DOCUMENTS", null]);

  const triage = await processExtractionJob(db, store, extractor(who.slug));
  assert.deepEqual([triage.status, triage.candidates], ["SUCCEEDED", 2]);
  const [first, second] = (await db.listFilingCandidates(who.session)).sort((a, b) => a.ordinal - b.ordinal);
  assert.deepEqual(first.proposal, { dataItemCode: "NATURAL_GAS_NM3", documentType: "ENERGY_INVOICE", facilityRecordId: who.one.id, quarter: 1,
    periodStart: "2026-02-01", periodEnd: "2026-02-28", span: "QUARTER" });
  assert.deepEqual(first.flags, []);
  assert.equal(first.sourceLocators.facility.quote, "用户 一厂");
  // Two facilities and none named: the person chooses.
  assert.deepEqual([second.proposal.facilityRecordId, second.flags], [null, ["FACILITY_UNRESOLVED"]]);
  // Unfiled files are never read for quantities.
  await assert.rejects(db.enterManualUsage(who.session, { evidenceId: evidence.id, value: "1200", unit: "Nm3", periodStart: "2026-02-01", periodEnd: "2026-02-28", sourceNote: "第 3 行" }),
    { code: "RESOURCE_NOT_FOUND" });

  const choice = { evidenceId: evidence.id, candidateId: first.id, dataItemCode: "NATURAL_GAS_NM3", documentType: "ENERGY_INVOICE", facilityId: who.one.id, quarter: 1 };
  await assert.rejects(db.fileEvidence(helper, choice), { code: "RESOURCE_NOT_FOUND" });
  const filed = await db.fileEvidence(who.session, choice);
  assert.equal(filed.period, "2026-Q1");
  const moved = await asset(who, evidence.id);
  assert.deepEqual([moved.dataItemCode, moved.facilityRecordId, moved.requestedPeriod, moved.revision, moved.classificationStatus, moved.classificationSource, moved.declaredDocumentType],
    ["NATURAL_GAS_NM3", who.one.id, "2026-Q1", 2, "CONFIRMED", "FILING", "ENERGY_INVOICE"]);
  assert.deepEqual(await db.listFilingCandidates(who.session), []);
  await assert.rejects(db.fileEvidence(who.session, choice), { code: "RESOURCE_NOT_FOUND" });
  assert.equal((await query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'portal.evidence.file' AND entity_id = $1", [evidence.id]))[0].n, 1);

  // Until the worker queues the reading job, the file counts as being read, not as unreadable.
  assert.deepEqual((await db.portalUsage(who.session)).extractions.find((item) => item.evidenceId === evidence.id), { evidenceId: evidence.id, status: "QUEUED", errorCode: null });

  // The same derivative is now read as a gas bill by the same extractor.
  const read = await processExtractionJob(db, store, extractor(who.slug));
  assert.equal(read.status, "SUCCEEDED", read.errorCode);
  const [candidate] = (await db.portalUsage(who.session)).candidates;
  assert.deepEqual([candidate.dataItemCode, candidate.value, candidate.facilityName, candidate.periodStart], ["NATURAL_GAS_NM3", "1200", "一厂", "2026-02-01"]);

  // The Agent log shows what the Agent did and who decided, newest first, per tenant.
  const log = await db.portalAgentLog(who.session);
  assert.deepEqual(log.slice(0, 3).map((entry) => [entry.by, entry.action]), [["AGENT", "USAGE"], ["PERSON", "evidence.file"], ["AGENT", "FILING"]]);
  assert.equal(log[1].actor, "协调人");
  assert.equal(log[0].filename, "bill.txt");
  assert.ok(log.every((entry) => !("payload" in entry) && !("quote" in entry)));
  const outsider = await tenant("outsider");
  assert.deepEqual(await db.portalAgentLog(outsider.session), []);
});

test("an active year's raw receipt is filed into its annual support task without creating a usage fact", async () => {
  const who = await tenant("support-receipt");
  const { evidence } = await drop(who, who.session, "一厂 2026-04-08 原材料采购发票与入库记录");
  await query("UPDATE portal_annual_projects SET status = 'ACTIVE' WHERE id = $1", [who.project.id]);
  await assert.rejects(db.fileEvidence(who.session, { evidenceId: evidence.id, dataItemCode: "RAW_RECEIPT",
    documentType: "PURCHASE_INVOICE", facilityId: "ALL", span: "YEAR" }), { code: "VALIDATION_FAILED" });
  const filed = await db.fileEvidence(who.session, { evidenceId: evidence.id, dataItemCode: "RAW_RECEIPT",
    documentType: "PURCHASE_INVOICE", facilityId: who.one.id, span: "YEAR" });
  assert.equal(filed.period, "2026");
  const moved = await asset(who, evidence.id);
  assert.deepEqual([moved.dataItemCode, moved.facilityRecordId], ["RAW_RECEIPT", who.one.id]);
  assert.equal((await db.portalUsage(who.session)).facts.filter((item) => item.evidenceId === evidence.id).length, 0);
});

test("filing without a proposal works, and follows the plan rules", async () => {
  const who = await tenant("manual");
  const { evidence } = await drop(who, who.session);
  const base = { evidenceId: evidence.id, dataItemCode: "NATURAL_GAS_NM3", documentType: "ENERGY_INVOICE", quarter: 2 };
  // A facility with no product link cannot hold usage plans; scope documents may.
  await assert.rejects(db.fileEvidence(who.session, { ...base, facilityId: who.two.id }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.fileEvidence(who.session, { ...base, documentType: "BILL_OF_MATERIALS", facilityId: who.one.id }), { code: "VALIDATION_FAILED" });
  const stranger = await tenant("stranger");
  await assert.rejects(db.fileEvidence(who.session, { ...base, facilityId: stranger.one.id }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.fileEvidence(stranger.session, { ...base, facilityId: stranger.one.id }), { code: "RESOURCE_NOT_FOUND" });
  const filed = await db.fileEvidence(who.session, { ...base, dataItemCode: "SCOPE_DOCUMENTS", documentType: "PRODUCT_LIST", facilityId: who.two.id });
  assert.equal(filed.period, "2026");
  assert.equal((await asset(who, evidence.id)).dataItemCode, "SCOPE_DOCUMENTS");
});

test("a mistaken upload is voided with a reason and kept for audit; a file with confirmed values is not", async () => {
  const who = await tenant("void");
  const helper = await contributor(who);
  const { evidence } = await drop(who, who.session);
  await processExtractionJob(db, store, extractor(who.slug));
  assert.equal((await db.listFilingCandidates(who.session)).length, 2);
  // Only editors, only with a reason.
  await assert.rejects(db.voidPortalEvidence(helper, { evidenceId: evidence.id, reason: "传错文件" }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.voidPortalEvidence(who.session, { evidenceId: evidence.id, reason: " " }), { code: "VALIDATION_FAILED" });
  assert.deepEqual(await db.voidPortalEvidence(who.session, { evidenceId: evidence.id, reason: "传错文件" }), { evidenceId: evidence.id, status: "VOIDED" });
  // Gone from the work lists, its proposals withdrawn; listed as voided; never read again.
  assert.equal(await asset(who, evidence.id), undefined);
  assert.deepEqual(await db.listFilingCandidates(who.session), []);
  const workspace = await db.portalWorkspace(who.session, { includeEvidence: true });
  assert.deepEqual(workspace.voidedEvidence.map((item) => [item.id, item.reason, item.voidedBy]), [[evidence.id, "传错文件", "协调人"]]);
  assert.equal(await processExtractionJob(db, store, extractor(who.slug)), null);
  await assert.rejects(db.voidPortalEvidence(who.session, { evidenceId: evidence.id, reason: "再次" }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(query("DELETE FROM evidence_voids WHERE evidence_id = $1", [evidence.id]), /immutable/);
  // The same content may now be uploaded again.
  await drop(who, who.session);

  // A file a confirmed value came from is corrected, not voided.
  const { evidence: used } = await drop(who, who.session, `${BILL}\n备注 第二份`);
  // Two files wait to be filed; run until both are proposed.
  while (await processExtractionJob(db, store, extractor(who.slug)));
  const [proposal] = (await db.listFilingCandidates(who.session)).filter((item) => item.evidenceId === used.id).sort((a, b) => a.ordinal - b.ordinal);
  await db.fileEvidence(who.session, { evidenceId: used.id, candidateId: proposal.id, dataItemCode: "NATURAL_GAS_NM3", documentType: "ENERGY_INVOICE", facilityId: who.one.id, quarter: 1 });
  while (await processExtractionJob(db, store, extractor(who.slug)));
  const candidate = (await db.portalUsage(who.session)).candidates.find((item) => item.evidenceId === used.id);
  await db.decideExtractionCandidate(who.session, { candidateId: candidate.id, expectedRevision: candidate.revision, decision: "confirm" });
  await assert.rejects(db.voidPortalEvidence(who.session, { evidenceId: used.id, reason: "传错文件" }), { code: "REVISION_CONFLICT" });
});

test("a confirmed fact is corrected by a new version, then voided without erasing its evidence or audit", async () => {
  const who = await tenant("fact-correction");
  const helper = await contributor(who);
  const request = (await db.createPortalMaterialRequest(who.session, { projectId: who.project.id, facilityId: who.one.id,
    dataItemCode: "NATURAL_GAS_NM3", quarter: 2 })).record;
  const bytes = Buffer.from("2026 年 6 月天然气 1207 Nm3 原始账单");
  const evidence = await db.reservePortalEvidence(who.session, { materialRequestId: request.id, filename: "gas.txt",
    mediaType: "text/plain; charset=utf-8", byteLength: bytes.length, sha256: sha(bytes), declaredDocumentType: "ENERGY_INVOICE" });
  await db.setPortalEvidenceStatus(who.session, evidence.id, "STORED");
  const scan = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempt, status: "CLEAN" });
  const entered = await db.enterManualUsage(who.session, { evidenceId: evidence.id, value: "1207", unit: "Nm3",
    periodStart: "2026-06-19", periodEnd: "2026-06-19", sourceNote: "原件第 1 行" });
  const first = (await db.decideExtractionCandidate(who.session, { candidateId: entered.candidateId,
    expectedRevision: entered.revision, decision: "confirm" })).fact;
  const binding = await db.bindCbamUsage(who.session, { projectId: who.project.id, factId: first.id, factVersionId: first.versionId });
  await db.createCbamSnapshot(who.session, { projectId: who.project.id });
  assert.equal((await db.portalCbam(who.session)).find((item) => item.projectId === who.project.id).snapshots[0].current, true);
  const correction = { projectId: who.project.id, factId: first.id, versionId: first.versionId, value: "1200", unit: "Nm3",
    periodStart: "2026-06-01", periodEnd: "2026-06-30", reason: "核对原件后改为完整六月计量期" };
  await assert.rejects(db.correctConfirmedFact(helper, correction), { code: "CAPABILITY_FORBIDDEN" });
  const changed = await db.correctConfirmedFact(who.session, correction);
  assert.equal(changed.revision, 2);
  assert.equal(changed.bound, true);
  const versions = await query("SELECT id, revision, raw_value, period_start::text AS start, note FROM activity_fact_versions WHERE fact_id = $1 ORDER BY revision", [first.id]);
  assert.deepEqual(versions.map((row) => [row.id, row.revision, row.raw_value, row.start]),
    [[first.versionId, 1, "1207", "2026-06-19"], [changed.versionId, 2, "1200", "2026-06-01"]]);
  assert.equal(versions[1].note, correction.reason);
  assert.equal((await query("SELECT fact_version_id FROM service_asset_bindings WHERE fact_id = $1 AND status = 'ACTIVE'", [first.id]))[0].fact_version_id, changed.versionId);
  assert.equal((await query("SELECT status FROM service_asset_bindings WHERE id = $1", [binding.bindingId]))[0].status, "WITHDRAWN");
  assert.equal((await db.portalCbam(who.session)).find((item) => item.projectId === who.project.id).snapshots[0].current, false);
  await db.createCbamSnapshot(who.session, { projectId: who.project.id });
  assert.equal((await db.portalCbam(who.session)).find((item) => item.projectId === who.project.id).snapshots[0].current, true);
  assert.deepEqual((await db.portalUsage(who.session)).factVersions.filter((item) => item.factId === first.id)
    .map((item) => [item.revision, item.rawValue, item.periodStart, item.origin, item.enteredBy, item.confirmedBy]),
    [[1, "1207", "2026-06-19", "MANUAL", "协调人", "协调人"], [2, "1200", "2026-06-01", "MANUAL", "协调人", "协调人"]]);
  await assert.rejects(db.correctConfirmedFact(who.session, correction), { code: "REVISION_CONFLICT" });
  await query("UPDATE portal_annual_projects SET sealed_at = now() WHERE id = $1", [who.project.id]);
  await assert.rejects(db.voidConfirmedFact(who.session, { projectId: who.project.id, factId: first.id,
    versionId: changed.versionId, reason: "资料不属于本厂" }), { code: "P2370" });
  await query("UPDATE portal_annual_projects SET sealed_at = NULL WHERE id = $1", [who.project.id]);
  await assert.rejects(db.voidConfirmedFact(helper, { projectId: who.project.id, factId: first.id,
    versionId: changed.versionId, reason: "资料不属于本厂" }), { code: "CAPABILITY_FORBIDDEN" });
  await db.voidConfirmedFact(who.session, { projectId: who.project.id, factId: first.id,
    versionId: changed.versionId, reason: "资料不属于本厂" });
  const usage = await db.portalUsage(who.session);
  assert.equal(usage.facts.some((item) => item.id === first.id), false);
  assert.deepEqual(usage.voidedFacts.map((item) => [item.factId, item.reason, item.voidedBy]), [[first.id, "资料不属于本厂", "协调人"]]);
  assert.equal((await db.portalCbam(who.session)).find((item) => item.projectId === who.project.id).bindings.length, 0);
  assert.equal((await db.portalCbam(who.session)).find((item) => item.projectId === who.project.id).snapshots[0].current, false);
  await assert.rejects(db.bindCbamUsage(who.session, { projectId: who.project.id, factId: first.id,
    factVersionId: changed.versionId }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(query("DELETE FROM activity_fact_voids WHERE fact_id = $1", [first.id]), /immutable/);
  const audit = await query("SELECT action, payload FROM audit_events WHERE entity_id = $1 AND action IN ('portal.fact.correct', 'portal.fact.void') ORDER BY id", [first.id]);
  assert.deepEqual(audit.map((row) => [row.action, row.payload.reason]),
    [["portal.fact.correct", correction.reason], ["portal.fact.void", "资料不属于本厂"]]);
});

test("a fact from a shared annual document keeps its chosen facility when corrected", async () => {
  const who = await tenant("shared-fact-correction");
  const request = (await db.withTransaction((client) => db.yearRequestWith(client, who.session, {
    projectId: who.project.id, dataItemCode: "NATURAL_GAS_NM3",
  }))).record;
  const bytes = Buffer.from("2026 年 2 月一厂天然气 500 Nm3");
  const evidence = await db.reservePortalEvidence(who.session, { materialRequestId: request.id,
    filename: "shared-gas.txt", mediaType: "text/plain; charset=utf-8", byteLength: bytes.length,
    sha256: sha(bytes), declaredDocumentType: "ENERGY_INVOICE" });
  await db.setPortalEvidenceStatus(who.session, evidence.id, "STORED");
  const scan = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempt, status: "CLEAN" });
  const entered = await db.enterManualUsage(who.session, { evidenceId: evidence.id, facilityId: who.one.id,
    value: "500", unit: "Nm3", periodStart: "2026-02-01", periodEnd: "2026-02-28", sourceNote: "原件第 1 行" });
  const first = (await db.decideExtractionCandidate(who.session, { candidateId: entered.candidateId,
    expectedRevision: entered.revision, decision: "confirm" })).fact;
  const changed = await db.correctConfirmedFact(who.session, { projectId: who.project.id, factId: first.id,
    versionId: first.versionId, value: "510", unit: "Nm3", periodStart: "2026-02-01",
    periodEnd: "2026-02-28", reason: "按一厂表具复核读数" });
  assert.equal(changed.revision, 2);
  assert.equal((await query("SELECT facility_record_id FROM activity_facts WHERE id = $1", [first.id]))[0].facility_record_id, who.one.id);
  // A legacy shared file can hold several facilities. A contributor assigned to one
  // facility must not receive the other facility's historical versions.
  await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link",
    record: { productId: (await db.portalWorkspace(who.session)).records.find((item) => item.kind === "product").id, facilityId: who.two.id } });
  const other = await db.enterManualUsage(who.session, { evidenceId: evidence.id, facilityId: who.two.id,
    value: "520", unit: "Nm3", periodStart: "2026-03-01", periodEnd: "2026-03-31", sourceNote: "原件第 2 行" });
  const otherFact = (await db.decideExtractionCandidate(who.session, { candidateId: other.candidateId,
    expectedRevision: other.revision, decision: "confirm" })).fact;
  const helper = await contributor(who);
  await query(`UPDATE portal_project_records SET payload = jsonb_set(jsonb_set(payload,
    '{assigneeUserId}', to_jsonb($2::text), true), '{facilityId}', to_jsonb($3::text), true) WHERE id = $1`,
  [request.id, helper.userId, who.one.id]);
  const scoped = await db.portalUsage(helper);
  assert.deepEqual(scoped.facts.map((item) => item.id), [first.id]);
  assert.deepEqual(scoped.factVersions.map((item) => item.factId), [first.id, first.id]);
  assert.equal(scoped.factVersions.some((item) => item.factId === otherFact.id), false);
});
