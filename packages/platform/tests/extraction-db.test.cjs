const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Client } = require("pg");

// Extraction workers claim jobs globally, so this file owns a database of its own.
const suffix = crypto.randomBytes(4).toString("hex");
const dbName = `lumino_extract_${suffix}`;
const baseUrl = process.env.DATABASE_URL;
const db = require("../db/index.js");
const { processParseJob } = require("../evidence-parse-job.js");
const { processExtractionJob } = require("../extraction-job.js");

const password = `Parse-${suffix}-2026!`;
const objects = new Map();
let offline = false;
const guard = () => { if (offline) throw new Error("storage offline"); };
const store = {
  put: async (key, bytes) => { guard(); objects.set(key, Buffer.from(bytes)); },
  get: async (key) => { guard(); return objects.get(key); },
};
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const query = async (sql, values) => (await db.withClient((client) => client.query(sql, values))).rows;
async function grantReviewer(staff, projectId) {
  await query(`UPDATE tenant_memberships SET roles = array_append(roles, 'reviewer') WHERE user_id = $1 AND NOT ('reviewer' = ANY(roles))`, [staff.userId]);
  await query(`INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by)
    SELECT tenant_id, id, $2, 'REVIEWER', '测试' FROM portal_annual_projects WHERE id = $1`, [projectId, staff.userId]);
  return { ...staff, roles: [...staff.roles, "reviewer"] };
}
// The customer's signature on the monitoring plan of the scope as it stands (the plan flow
// itself is tested in scope-db); submitting and verifying require it.
async function signedPlan(projectId, userId) {
  const { scopeContent } = require("../db/scope-repository");
  await db.withClient(async (client) => {
    const [{ tenant_id: tenantId }] = (await client.query("SELECT tenant_id FROM portal_annual_projects WHERE id = $1", [projectId])).rows;
    const { sha256 } = await scopeContent(client, tenantId, projectId);
    const latest = (await client.query("SELECT status, scope_sha256 FROM monitoring_plans WHERE project_id = $1 AND status <> 'DRAFT' ORDER BY revision DESC LIMIT 1", [projectId])).rows[0];
    if (latest?.status === "SIGNED" && latest.scope_sha256 === sha256) return;
    await client.query(`INSERT INTO monitoring_plans (tenant_id, project_id, revision, scope_sha256, content, content_sha256, status, prepared_by, published_by, published_at, decided_by, decided_at)
      SELECT $1, $2, COALESCE(max(revision), 0) + 1, $3, '{}'::jsonb, $3, 'SIGNED', $4, $4, now(), $4, now() FROM monitoring_plans WHERE project_id = $2`,
    [tenantId, projectId, sha256, userId]);
  });
}
async function submitEstimate(who, expert, reviewer) {
  const current = await cbam(who);
  if (current.estimatePreparation) return;
  for (const product of current.estimate.products) for (const [index, line] of product.precursors.entries()) {
    if (line.source !== "EU_DEFAULT" || line.value === null) continue;
    const proposal = await db.proposeDefaultPath(expert, { projectId: current.project.id, snapshotId: current.snapshots[0].id,
      estimateSha256: current.estimate.sha256, productRecordId: product.productRecordId, facilityRecordId: product.facilityRecordId,
      precursorIndex: index, reason: "供应商尚未提供经核查的排放声明，本版按欧盟默认值测算" });
    await db.reviewDefaultPath(reviewer, { projectId: current.project.id, proposalId: proposal.id, decision: "APPROVED",
      samePersonReason: reviewer.userId === expert.userId ? "本次仅一名专家在岗" : null });
  }
  await signedPlan(current.project.id, expert.userId);
  await db.prepareEstimate(expert, { projectId: current.project.id,
    snapshotId: current.snapshots[0].id, estimateSha256: current.estimate.sha256 });
}
let owner;
let other;
let isolated;

async function admin(sql) {
  const client = new Client({ connectionString: baseUrl });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}

async function tenant(slug) {
  const account = await db.provisionPortalAccount({ email: `${slug}-${suffix}@example.com`, password, name: "负责人", tenantSlug: `${slug}-${suffix}`, tenantName: slug });
  const session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120" } });
  const facility = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility", record: { name: "一厂", location: "上海" } });
  await db.createPortalProjectRecord(session, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id } });
  const materialRequestId = (await db.createPortalMaterialRequest(session, { projectId: project.id, facilityId: facility.id, quarter: 1 })).record.id;
  return { session, materialRequestId, slug: account.tenant.slug };
}

const usage = (who) => db.portalUsage(who.session);
const TEXT = "一厂 天然气用量 单位 Nm3\n2026-01 100\n2026-02 200\n";
const item = (quantity, ref, period) => ({ quantity, quantityRef: ref, quantityQuote: `${period} ${quantity}`, unitRef: "L1", unitQuote: "Nm3",
  periodRef: ref, periodQuote: period, metricRef: "L1", metricQuote: "天然气用量" });
const january = () => ({ items: [item("100", "L2", "2026-01")] });
const calls = [];
const extractor = (respond, extra = {}) => ({ version: "test-1", provider: "stub", model: "stub", tenants: [`extract-a-${suffix}`],
  locate: async (segments) => { calls.push(segments); return { payload: await respond(segments), usage: { inputTokens: 1, outputTokens: 1 } }; }, ...extra });
const decide = (who, candidate, decision, extra = {}) => db.decideExtractionCandidate(who.session, { candidateId: candidate.id, expectedRevision: candidate.revision, decision, ...extra });

// Each upload is a distinct file: the same content twice is refused (trailing newlines are ignored when read).
let uploads = 0;
const unique = (content) => (typeof content === "string" ? `${content}${"\n".repeat(++uploads)}` : content);
async function upload(who, content, { supersedes = null, parse = true, declared = "UNCLASSIFIED" } = {}) {
  const bytes = Buffer.from(unique(content));
  const reserved = await db.reservePortalEvidence(who.session, { materialRequestId: who.materialRequestId, filename: "gas.txt",
    mediaType: "text/plain; charset=utf-8", byteLength: bytes.length, sha256: sha(bytes), supersedesEvidenceId: supersedes, declaredDocumentType: declared });
  objects.set(reserved.objectKey, bytes);
  await db.setPortalEvidenceStatus(who.session, reserved.id, "STORED");
  const job = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status: "CLEAN" });
  if (parse) assert.equal((await processParseJob(db, store)).status, "SUCCEEDED");
  return reserved;
}

async function propose(who, payload = january(), options = {}) {
  const file = await upload(who, TEXT, options);
  const result = await processExtractionJob(db, store, extractor(() => payload, { tenants: [who.slug] }));
  assert.equal(result.status, "SUCCEEDED", result.errorCode);
  return (await usage(who)).candidates.filter((candidate) => candidate.evidenceId === file.id);
}

async function member(who, role) {
  const email = `${role}-${crypto.randomBytes(3).toString("hex")}@example.com`;
  const account = await db.provisionPortalAccount({ email, password, name: role, tenantSlug: `tmp-${crypto.randomBytes(3).toString("hex")}`, tenantName: "临时" });
  await query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3)", [who.session.tenantId, account.user.id, [role]]);
  return { session: { ...who.session, userId: account.user.id, email, roles: [role] } };
}

test.before(async () => {
  await admin(`CREATE DATABASE "${dbName}"`);
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
  process.env.LEADS_STORE = "postgres";
  await db.migrate();
  owner = await tenant("extract-a");
  other = await tenant("extract-b");
  isolated = await tenant("extract-c");
});

test.after(async () => {
  await db.closePool();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
});

test("every project-owned table created by migrations has the seal write guard", async () => {
  // Run after all migrations: a table added after 059 must install this trigger
  // in its own migration. The exceptions are immutable archives, audit events,
  // and importer receipts that must remain writable after a project is sealed.
  const unguarded = await query(`SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'project_id' AND NOT a.attisdropped
    WHERE n.nspname = current_schema() AND c.relkind = 'r' AND a.atttypid = 'uuid'::regtype
      AND c.relname NOT IN ('annual_project_seals', 'annual_project_corrections', 'audit_events',
        'cbam_importer_packet_receipts', 'cbam_quarter_packet_receipt_claims', 'cbam_importer_packet_links')
      AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid
        AND t.tgname = 'annual_project_write_guard' AND NOT t.tgisinternal
        AND t.tgfoid = 'reject_sealed_project_write()'::regprocedure
        AND (t.tgtype & 31) = 31)
    ORDER BY c.relname`);
  assert.deepEqual(unguarded, [], "new project-owned tables must guard INSERT, UPDATE and DELETE when sealed");
});

test("only listed tenants are sent to the model", async () => {
  await upload(other, TEXT);
  calls.length = 0;
  assert.equal(await processExtractionJob(db, store, extractor(january)), null);
  assert.equal(await processExtractionJob(db, store, extractor(january, { tenants: [] })), null);
  assert.equal(calls.length, 0);
  assert.deepEqual((await usage(other)).candidates, []);
});

test("removing a tenant stops work that was already queued", async () => {
  await upload(isolated, TEXT);
  const identity = { extractorVersion: "test-1", provider: "stub", model: "stub", tenantSlugs: [isolated.slug] };
  assert.equal(await db.enqueueExtractionJobs(identity), 1);
  assert.equal(await db.claimExtractionJob({ ...identity, tenantSlugs: [] }), null);
  // Switched on for the enterprise by the administrator: read without a server list, and off again stops it.
  await query("UPDATE tenants SET agent_enabled = true WHERE slug = $1", [isolated.slug]);
  const claimed = await db.claimExtractionJob({ ...identity, tenantSlugs: [] });
  assert.ok(claimed);
  await query("UPDATE extraction_jobs SET status = 'QUEUED', lease_until = NULL WHERE id = $1", [claimed.id]);
  await query("UPDATE tenants SET agent_enabled = false WHERE slug = $1", [isolated.slug]);
  assert.equal(await db.claimExtractionJob({ ...identity, tenantSlugs: [] }), null);
  assert.ok(await db.claimExtractionJob(identity));
});

test("a candidate becomes a fact only through a named confirmer", async () => {
  const who = await tenant("flow");
  const [candidate] = await propose(who);
  assert.deepEqual([candidate.value, candidate.periodStart, candidate.periodEnd, candidate.facilityName], ["100", "2026-01-01", "2026-01-31", "一厂"]);
  assert.deepEqual((await usage(who)).facts, []);
  const contributor = await member(who, "customer_contrib");
  await assert.rejects(decide(contributor, candidate, "confirm"), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(decide(other, candidate, "confirm"), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(decide(who, { ...candidate, revision: 9 }, "confirm"), { code: "REVISION_CONFLICT" });
  const applied = await decide(who, candidate, "confirm", { note: "已核对" });
  assert.equal(applied.status, "APPLIED");
  await assert.rejects(decide(who, candidate, "confirm"), { code: "REVISION_CONFLICT" });
  const view = await usage(who);
  assert.deepEqual([view.candidates.length, view.facts.length], [0, 1]);
  assert.deepEqual([view.facts[0].value, view.facts[0].confirmedBy, view.facts[0].revision], ["100", "负责人", 1]);
  assert.equal(view.facts[0].sourceLocators.quantity.line, 2);
  await assert.rejects(query("UPDATE activity_fact_versions SET value = 1 WHERE id = $1", [view.facts[0].versionId]), /immutable/);
  await assert.rejects(query("DELETE FROM activity_fact_versions WHERE id = $1", [view.facts[0].versionId]), /immutable/);
  assert.deepEqual((await usage(other)).facts, []);
  assert.equal((await query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'portal.candidate.confirm' AND entity_id = $1 AND actor_user_id = $2", [candidate.id, who.session.userId]))[0].n, 1);
});

test("contributors may reject, and a rejected candidate never becomes a fact", async () => {
  const who = await tenant("reject");
  const [candidate] = await propose(who);
  // A rejection says why.
  await assert.rejects(decide(who, candidate, "reject"), { code: "VALIDATION_FAILED" });
  const contributor = await member(who, "customer_contrib");
  assert.deepEqual((await db.portalUsage(contributor.session)).candidates, []);
  await assert.rejects(decide(contributor, candidate, "reject", { note: "数值与原件不符" }), { code: "RESOURCE_NOT_FOUND" });
  await db.assignPortalMaterialRequest(who.session, { materialRequestId: who.materialRequestId, assigneeUserId: contributor.session.userId });
  assert.equal((await db.portalUsage(contributor.session)).candidates.length, 1);
  assert.equal((await decide(contributor, candidate, "reject", { note: "数值与原件不符" })).status, "REJECTED");
  await assert.rejects(decide(who, { ...candidate, revision: candidate.revision + 1 }, "confirm"), { code: "REVISION_CONFLICT" });
  assert.deepEqual(await usage(who).then((view) => [view.candidates, view.facts]), [[], []]);
});

test("overlapping usage is refused unless it explicitly corrects the one existing fact", async () => {
  const who = await tenant("overlap");
  const [first] = await propose(who);
  const { fact } = await decide(who, first, "confirm");
  const [second] = await propose(who);
  assert.deepEqual(second.conflictingFactIds, [fact.id]);
  await assert.rejects(decide(who, second, "confirm"), { code: "REVISION_CONFLICT" });
  await assert.rejects(decide(who, second, "confirm", { replacesFactId: crypto.randomUUID() }), { code: "REVISION_CONFLICT" });
  const corrected = await decide(who, second, "confirm", { replacesFactId: fact.id });
  assert.deepEqual([corrected.fact.id, corrected.fact.revision], [fact.id, 2]);
  const versions = await query("SELECT revision, parent_version_id FROM activity_fact_versions WHERE fact_id = $1 ORDER BY revision", [fact.id]);
  assert.deepEqual(versions.map((row) => [row.revision, row.parent_version_id]), [[1, null], [2, fact.versionId]]);
  assert.equal((await usage(who)).facts.length, 1);
});

test("parallel confirmations of the same period create one fact", async () => {
  const who = await tenant("race");
  const [first] = await propose(who);
  const [second] = await propose(who);
  const results = await Promise.allSettled([decide(who, first, "confirm"), decide(who, second, "confirm"), decide(who, first, "confirm")]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await usage(who)).facts.length, 1);
});

test("a corrected original blocks confirmation of the old candidate", async () => {
  const who = await tenant("correct");
  const [stale] = await propose(who);
  const [fresh] = await propose(who, january(), { supersedes: stale.evidenceId });
  const view = await usage(who);
  assert.equal(view.candidates.find((candidate) => candidate.id === stale.id).outdated, true);
  await assert.rejects(decide(who, stale, "confirm"), { code: "REVISION_CONFLICT" });
  assert.equal((await decide(who, fresh, "confirm")).status, "APPLIED");
});

test("re-extraction supersedes open candidates and stops after a fact exists", async () => {
  const who = await tenant("again");
  const [old] = await propose(who);
  const next = (model) => processExtractionJob(db, store, extractor(january, { model, tenants: [who.slug] }));
  assert.equal((await next("stub-2")).status, "SUCCEEDED");
  const [current] = (await usage(who)).candidates;
  assert.notEqual(current.id, old.id);
  await assert.rejects(decide(who, old, "confirm"), { code: "REVISION_CONFLICT" });
  await decide(who, current, "confirm");
  assert.equal(await next("stub-3"), null);
});

test("unproven model output creates no candidate and leaks nothing", async () => {
  const who = await tenant("invent");
  const file = await upload(who, TEXT);
  const result = await processExtractionJob(db, store, extractor(() => ({ items: [item("999", "L2", "2026-01")] }), { tenants: [who.slug] }));
  assert.deepEqual([result.status, result.errorCode, result.candidates], ["NEEDS_MANUAL_REVIEW", "SOURCE_MISMATCH", 0]);
  const view = await usage(who);
  assert.deepEqual(view.candidates, []);
  assert.deepEqual(view.extractions, [{ evidenceId: file.id, status: "NEEDS_MANUAL_REVIEW", errorCode: "SOURCE_MISMATCH" }]);
});

test("provider outages retry three times and every attempt is recorded", async () => {
  const who = await tenant("outage");
  const file = await upload(who, TEXT);
  const down = extractor(() => { throw Object.assign(new Error("x"), { code: "PROVIDER_UNAVAILABLE", retryable: true }); }, { tenants: [who.slug] });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.equal((await processExtractionJob(db, store, down)).errorCode, "PROVIDER_UNAVAILABLE");
    assert.equal(await processExtractionJob(db, store, down), null);
    await query("UPDATE extraction_jobs SET not_before = now() WHERE evidence_id = $1", [file.id]);
  }
  assert.equal(await processExtractionJob(db, store, down), null);
  const rows = await query("SELECT j.status AS job, x.status, x.attempt FROM extraction_jobs j JOIN extraction_executions x ON x.job_id = j.id WHERE j.evidence_id = $1 ORDER BY x.attempt", [file.id]);
  assert.deepEqual(rows.map((row) => [row.job, row.status, row.attempt]), [["FAILED", "FAILED", 1], ["FAILED", "FAILED", 2], ["FAILED", "FAILED", 3]]);

  // Operations see the failure on the system page and put it back in the queue; it then runs again.
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `sysops-${suffix}@lumino.tech:Sysops-${suffix}-2026!:ops:运营`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const ops = await db.resolveOpsSession((await db.authenticateStaff({ email: `sysops-${suffix}@lumino.tech`, password: `Sysops-${suffix}-2026!` })).token);
  const status = await db.systemStatus(ops);
  const problem = status.stages.extract.problems.find((item) => item.filename === file.filename);
  assert.deepEqual([problem.status, problem.errorCode, problem.attempts], ["FAILED", "PROVIDER_UNAVAILABLE", 3]);
  await db.retryJob(ops, { stage: "extract", jobId: problem.jobId });
  await assert.rejects(db.retryJob(ops, { stage: "extract", jobId: problem.jobId }), { code: "RESOURCE_NOT_FOUND" }, "only a failed job is retried");
  assert.equal((await processExtractionJob(db, store, down)).errorCode, "PROVIDER_UNAVAILABLE", "it runs again");
  assert.equal((await query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'ops.job.retry' AND entity_id = $1", [file.id]))[0].n, 1);
});

test("a picture or scan that went to a person can be read again once text recognition is on", async () => {
  const who = await tenant("ocrretry");
  const file = await upload(who, TEXT);
  const [job] = await query("SELECT id FROM evidence_parse_jobs WHERE evidence_id = $1", [file.id]);
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `ocrops-${suffix}@lumino.tech:Ocrops-${suffix}-2026!:ops:运营`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const ops = await db.resolveOpsSession((await db.authenticateStaff({ email: `ocrops-${suffix}@lumino.tech`, password: `Ocrops-${suffix}-2026!` })).token);
  try {
    await query("UPDATE evidence_parse_jobs SET status = 'NEEDS_MANUAL_REVIEW', error_code = 'ROTATED_TEXT' WHERE id = $1", [job.id]);
    await assert.rejects(db.retryJob(ops, { stage: "parse", jobId: job.id }), { code: "RESOURCE_NOT_FOUND" }, "other reasons stay with a person");
    await query("UPDATE evidence_parse_jobs SET status = 'NEEDS_MANUAL_REVIEW', error_code = 'SCANNED_PAGE' WHERE id = $1", [job.id]);
    assert.equal((await db.retryJob(ops, { stage: "parse", jobId: job.id })).status, "QUEUED");
    assert.equal((await query("SELECT status FROM evidence_parse_jobs WHERE id = $1", [job.id]))[0].status, "QUEUED");
  } finally {
    // Leave no job in the queue for the tests that follow.
    await query("UPDATE evidence_parse_jobs SET status = 'SUCCEEDED', error_code = NULL, finished_at = now() WHERE id = $1", [job.id]);
  }
});

test("a lost lease cannot write candidates", async () => {
  const who = await tenant("lease");
  const file = await upload(who, TEXT);
  const slow = extractor(async () => {
    await query("UPDATE extraction_jobs SET lease_until = now() - interval '1 second' WHERE evidence_id = $1", [file.id]);
    return january();
  }, { tenants: [who.slug] });
  assert.equal((await processExtractionJob(db, store, slow)).accepted, false);
  assert.deepEqual((await usage(who)).candidates, []);
  assert.equal((await processExtractionJob(db, store, extractor(january, { tenants: [who.slug] }))).accepted, true);
  assert.equal((await usage(who)).candidates.length, 1);
});

test("a tampered derivative is not sent to the model", async () => {
  const who = await tenant("tamper");
  const file = await upload(who, TEXT);
  const [{ object_key: key }] = await query("SELECT object_key FROM evidence_derivatives WHERE evidence_id = $1", [file.id]);
  objects.set(key, Buffer.from("{}"));
  calls.length = 0;
  assert.equal((await processExtractionJob(db, store, extractor(january, { tenants: [who.slug] }))).errorCode, "DERIVATIVE_INTEGRITY_MISMATCH");
  assert.equal(calls.length, 0);
});

test("deactivated members and bad input cannot decide", async () => {
  const who = await tenant("input");
  const [candidate] = await propose(who);
  for (const bad of [{ decision: "apply" }, { expectedRevision: "1" }, { candidateId: "x" }, { decision: "reject", replacesFactId: crypto.randomUUID() }]) {
    await assert.rejects(db.decideExtractionCandidate(who.session, { candidateId: candidate.id, expectedRevision: 1, decision: "confirm", ...bad }), { code: "VALIDATION_FAILED" });
  }
  await query("UPDATE tenant_memberships SET is_active = false WHERE tenant_id = $1 AND user_id = $2", [who.session.tenantId, who.session.userId]);
  await assert.rejects(decide(who, candidate, "confirm"), { code: "RESOURCE_NOT_FOUND" });
});

test("the workspace API exposes usage and maps decision errors", async () => {
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const handler = (await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-workspace.js")).href)).default;
  const who = await tenant("api");
  const [candidate] = await propose(who);
  const token = (await db.authenticatePortal({ email: `api-${suffix}@example.com`, password })).token;
  const otherToken = (await db.authenticatePortal({ email: `extract-b-${suffix}@example.com`, password })).token;
  process.env.PORTAL_AUTH_ENABLED = "1";
  const call = async (method, auth, body) => {
    const result = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, setHeader() { return this; }, end(value) { this.body = value; return this; } };
    await handler({ method, headers: auth ? { authorization: `Bearer ${auth}` } : {}, body }, result);
    return { status: result.statusCode, data: JSON.parse(result.body).data };
  };
  const confirm = { operation: "decide_candidate", candidateId: candidate.id, expectedRevision: candidate.revision, decision: "confirm" };
  assert.equal((await call("PATCH", null, confirm)).status, 401);
  assert.equal((await call("PATCH", otherToken, confirm)).status, 404);
  assert.equal((await call("PATCH", token, { ...confirm, decision: "x" })).status, 400);
  assert.equal((await call("PATCH", token, confirm)).status, 200);
  assert.equal((await call("PATCH", token, confirm)).status, 409);
  const view = (await call("GET", token)).data;
  assert.equal(view.usage.facts[0].value, "100");
  assert.equal(JSON.stringify(view).includes("portal-evidence/"), false, "object keys stay on the server");
  assert.deepEqual((await call("GET", otherToken)).data.usage.facts, []);
});

const entry = (file, extra = {}) => ({ evidenceId: file.id, value: "1,234.5", unit: "Nm3", periodStart: "2026-01-01", periodEnd: "2026-01-31", sourceNote: "第 1 页合计行", ...extra });

test("manual usage needs a named confirmer and records both people", async () => {
  const who = await tenant("manual");
  const file = await upload(who, TEXT);
  const contributor = await member(who, "customer_contrib");
  await assert.rejects(db.enterManualUsage(contributor.session, entry(file, { value: "1.5", unit: "万Nm3" })), { code: "RESOURCE_NOT_FOUND" });
  await db.assignPortalMaterialRequest(who.session, { materialRequestId: who.materialRequestId, assigneeUserId: contributor.session.userId });
  const { candidateId } = await db.enterManualUsage(contributor.session, entry(file, { value: "1.5", unit: "万Nm3" }));
  const [candidate] = (await usage(who)).candidates;
  assert.deepEqual([candidate.id, Number(candidate.value), candidate.rawUnit, candidate.origin, candidate.enteredBy],
    [candidateId, 15000, "万Nm3", "MANUAL", "customer_contrib"]);
  await assert.rejects(decide(contributor, candidate, "confirm"), { code: "CAPABILITY_FORBIDDEN" });
  await decide(who, candidate, "confirm");
  const [fact] = (await usage(who)).facts;
  assert.deepEqual([Number(fact.value), fact.origin, fact.enteredBy, fact.confirmedBy], [15000, "MANUAL", "customer_contrib", "负责人"]);
  assert.equal(fact.sourceLocators.manual.note, "第 1 页合计行");
  assert.equal((await query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'portal.candidate.enter' AND entity_id = $1", [candidateId]))[0].n, 1);
});

test("a file the parser cannot read can still become usage", async () => {
  const who = await tenant("unreadable");
  const file = await upload(who, "\u0020 \n", { parse: false });
  assert.equal((await processParseJob(db, store)).status, "NEEDS_MANUAL_REVIEW");
  const { candidateId } = await db.enterManualUsage(who.session, entry(file));
  assert.equal((await decide(who, { id: candidateId, revision: 1 }, "confirm")).status, "APPLIED");
});

test("manual usage is limited to checked, current originals of the same tenant and an editing role", async () => {
  const who = await tenant("limits");
  const file = await upload(who, TEXT);
  await assert.rejects(db.enterManualUsage(other.session, entry(file)), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.enterManualUsage((await member(who, "customer_approver")).session, entry(file)), { code: "CAPABILITY_FORBIDDEN" });
  const bytes = Buffer.from("unscanned");
  const unscanned = await db.reservePortalEvidence(who.session, { materialRequestId: who.materialRequestId, filename: "x.txt",
    mediaType: "text/plain; charset=utf-8", byteLength: bytes.length, sha256: sha(bytes) });
  await db.setPortalEvidenceStatus(who.session, unscanned.id, "STORED");
  await assert.rejects(db.enterManualUsage(who.session, entry(unscanned)), { code: "RESOURCE_NOT_FOUND" });
  const scan = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempt, status: "REJECTED" });
  await assert.rejects(db.enterManualUsage(who.session, entry(unscanned)), { code: "RESOURCE_NOT_FOUND" });
  await db.enterManualUsage(who.session, entry(file));
  const [old] = (await usage(who)).candidates;
  await upload(who, `${TEXT} `, { supersedes: file.id });
  await assert.rejects(db.enterManualUsage(who.session, entry(file, { value: "7" })), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(decide(who, old, "confirm"), { code: "REVISION_CONFLICT" });
});

test("invalid manual input is refused", async () => {
  const who = await tenant("badinput");
  const file = await upload(who, TEXT);
  for (const bad of [{ value: "0" }, { value: "-1" }, { value: "1.234,5" }, { value: "1e3" }, { value: "" }, { value: null }, { unit: "m3" }, { unit: "toString" }, { unit: null },
    { periodStart: "2026-02-30" }, { periodStart: "2026-02-01", periodEnd: "2026-01-31" }, { periodEnd: "2026-04-01" }, { periodStart: "2025-12-31" },
    { sourceNote: " " }, { sourceNote: "x".repeat(301) }, { evidenceId: "x" }]) {
    await assert.rejects(db.enterManualUsage(who.session, entry(file, bad)), { code: "VALIDATION_FAILED" }, JSON.stringify(bad));
  }
  assert.deepEqual((await usage(who)).candidates, []);
});

test("duplicate manual entries are refused, parallel ones create one candidate", async () => {
  const who = await tenant("dup");
  const file = await upload(who, TEXT);
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => db.enterManualUsage(who.session, entry(file))));
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.ok(results.filter((result) => result.status === "rejected").every((result) => result.reason.code === "REVISION_CONFLICT"));
  await assert.rejects(db.enterManualUsage(who.session, entry(file, { value: "1234.50" })), { code: "REVISION_CONFLICT" });
  const [candidate] = (await usage(who)).candidates;
  await decide(who, candidate, "reject", { note: "数值与原件不符" });
  assert.equal((await db.enterManualUsage(who.session, entry(file))).status, "READY_FOR_REVIEW");
});

test("extraction does not discard manual entries, and both cannot be confirmed for one period", async () => {
  const who = await tenant("mixed");
  const file = await upload(who, TEXT);
  await db.enterManualUsage(who.session, entry(file, { value: "100" }));
  assert.equal((await processExtractionJob(db, store, extractor(january, { tenants: [who.slug] }))).status, "SUCCEEDED");
  const { candidates } = await usage(who);
  assert.deepEqual(candidates.map((candidate) => candidate.origin).sort(), ["MANUAL", "MODEL"]);
  await decide(who, candidates[0], "confirm");
  await assert.rejects(decide(who, candidates[1], "confirm"), { code: "REVISION_CONFLICT" });
});

test("the workspace API accepts manual usage", async () => {
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const handler = (await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-workspace.js")).href)).default;
  const who = await tenant("apimanual");
  const file = await upload(who, TEXT);
  const token = (await db.authenticatePortal({ email: `apimanual-${suffix}@example.com`, password })).token;
  const call = async (body, auth = token) => {
    const result = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, setHeader() { return this; }, end(value) { this.body = value; return this; } };
    await handler({ method: "PUT", headers: { authorization: `Bearer ${auth}` }, body: { operation: "enter_usage", ...body } }, result);
    return result.statusCode;
  };
  assert.equal(await call(entry(file), "bad"), 401);
  assert.equal(await call(entry(file, { value: "abc" })), 400);
  assert.equal(await call(entry(file)), 201);
  assert.equal(await call(entry(file)), 409);
});

test("a fact keeps the facility identity and the version it was confirmed against", async () => {
  const who = await tenant("pinned");
  const [candidate] = await propose(who);
  await decide(who, candidate, "confirm");
  const [master] = (await db.portalMasters(who.session)).filter((item) => item.kind === "facility");
  const [fact] = (await usage(who)).facts;
  assert.equal(fact.facilityMasterId, master.id);
  await db.updatePortalProjectRecord(who.session, { recordId: fact.facilityRecordId, kind: "facility", record: { name: "改名厂", location: "上海" } });
  assert.equal((await usage(who)).facts[0].facilityName, "一厂");
  const next = await db.createPortalAnnualProject(who.session, { serviceYear: 2027, confirmedTenantName: "pinned" });
  const { created: [copy] } = await db.reusePortalMasters(who.session, { projectId: next.id, masterIds: [master.id] });
  const facts = (await usage(who)).facts;
  assert.deepEqual(facts.map((item) => item.facilityRecordId), [fact.facilityRecordId], "2026 usage is not copied into 2027");
  assert.notEqual(copy.recordId, fact.facilityRecordId);
});

async function cbam(who) {
  const [project] = (await db.portalWorkspace(who.session)).projects;
  const state = (await db.portalCbam(who.session)).find((item) => item.projectId === project.id);
  return { project, ...state };
}
async function confirmed(who, value = "100", month = "01", replacesFactId = null) {
  const last = { "01": "31", "02": "28" }[month];
  const file = await upload(who, TEXT);
  const { candidateId } = await db.enterManualUsage(who.session, entry(file, { value, periodStart: `2026-${month}-01`, periodEnd: `2026-${month}-${last}` }));
  return (await decide(who, { id: candidateId, revision: 1 }, "confirm", { replacesFactId })).fact;
}
const bind = async (who, fact, extra = {}) => db.bindCbamUsage(who.session, { projectId: (await cbam(who)).project.id, factId: fact.id, factVersionId: fact.versionId, ...extra });
const snapshot = async (who) => db.createCbamSnapshot(who.session, { projectId: (await cbam(who)).project.id });

test("the confirmer may state the temperature a gas volume refers to", async () => {
  const who = await tenant("gastemp");
  const file = await upload(who, TEXT);
  await db.enterManualUsage(who.session, entry(file));
  const first = (await usage(who)).candidates[0];
  for (const bad of ["C15", "", "toString"]) await assert.rejects(decide(who, first, "confirm", { volumeReference: bad }), { code: "VALIDATION_FAILED" });
  await assert.rejects(decide(who, first, "reject", { volumeReference: "C0" }), { code: "VALIDATION_FAILED" });
  const { fact } = await decide(who, first, "confirm");
  assert.equal((await usage(who)).facts[0].volumeReference, null, "not stated is kept as not stated");
  await db.enterManualUsage(who.session, entry(file));
  await decide(who, (await usage(who)).candidates[0], "confirm", { replacesFactId: fact.id, volumeReference: "C20" });
  const [stated] = (await usage(who)).facts;
  assert.deepEqual([stated.volumeReference, stated.value, stated.revision], ["C20", "1234.5", 2], "stated, not converted");
});

test("a kind of coal is collected on its own and has no gas temperature", async () => {
  const who = await producer("coalkind");
  const anthracite = await uploadTo(who, await who.request("ANTHRACITE_T"));
  await db.enterManualUsage(who.session, entry(anthracite, { unit: "t", value: "5" }));
  const kind = (await usage(who)).candidates[0];
  assert.deepEqual([kind.dataItemCode, kind.unit], ["ANTHRACITE_T", "t"]);
  await assert.rejects(decide(who, kind, "confirm", { volumeReference: "C0" }), { code: "VALIDATION_FAILED" });
  await decide(who, kind, "reject", { note: "数值与原件不符" });
});

test("the confirmer may correct a value against the original, and a unit not stated as standard must be chosen", async () => {
  const who = await tenant("edit-confirm");
  // A bill in m³: the value is kept, flagged, instead of the whole file going to manual entry.
  const bill = "一厂 天然气用量 单位 m³\n2026-01 100\n2026-02 200\n";
  const file = await upload(who, bill);
  const read = (quantity, ref, period) => ({ ...item(quantity, ref, period), unitQuote: "m³" });
  const result = await processExtractionJob(db, store, extractor(() => ({ items: [read("100", "L2", "2026-01"), read("200", "L3", "2026-02")] }), { tenants: [who.slug] }));
  assert.equal(result.status, "SUCCEEDED", result.errorCode);
  const [january, february] = (await db.portalUsage(who.session)).candidates.filter((candidate) => candidate.evidenceId === file.id)
    .sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  assert.ok(january.flags.includes("UNIT_UNCONFIRMED") && january.rawUnit === "m³");
  await assert.rejects(decide(who, january, "confirm"), (error) => error.code === "VALIDATION_FAILED" && /单位/.test(error.message), "the unit is chosen, not assumed");
  await decide(who, january, "confirm", { edit: { value: "100", unit: "Nm3", periodStart: "2026-01-01", periodEnd: "2026-01-31" } });
  // A wrong reading is corrected while confirming; what was read stays on record.
  await assert.rejects(decide(who, february, "confirm", { edit: { value: "210", unit: "Nm3", periodStart: "2026-04-01", periodEnd: "2026-04-30" } }), { code: "VALIDATION_FAILED" }, "inside the requested quarter");
  await decide(who, february, "confirm", { edit: { value: "210", unit: "Nm3", periodStart: "2026-02-01", periodEnd: "2026-02-28" } });
  const facts = (await db.portalUsage(who.session)).facts.filter((fact) => fact.evidenceId === file.id).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  assert.deepEqual(facts.map((fact) => [fact.value, fact.periodStart]), [["100", "2026-01-01"], ["210", "2026-02-01"]]);
  assert.deepEqual([facts[1].sourceLocators.edited.before.rawValue, facts[1].sourceLocators.edited.by], ["200", "负责人"]);
  assert.equal((await query("SELECT raw_value FROM extraction_candidates WHERE id = $1", [february.id]))[0].raw_value, "200", "the read value is kept on the candidate");
  await assert.rejects(decide(who, { ...january, revision: january.revision }, "reject", { note: "x", edit: { value: "1" } }), { code: "VALIDATION_FAILED" });
});

test("a file's months are confirmed at once and chosen for the year, read, corrected or entered", async () => {
  const who = await tenant("file-confirm");
  const bill = "一厂 天然气用量 单位 Nm?\n2026-01 100\n2026-02 200\n";
  const file = await upload(who, bill);
  const read = (quantity, ref, period) => ({ ...item(quantity, ref, period), unitQuote: "Nm?" });
  assert.equal((await processExtractionJob(db, store, extractor(() => ({ items: [read("100", "L2", "2026-01"), read("200", "L3", "2026-02")] }), { tenants: [who.slug] }))).status, "SUCCEEDED");
  const [january, february] = (await usage(who)).candidates.filter((c) => c.evidenceId === file.id).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const projectId = january.projectId;
  const edit = (candidate, value) => ({ value, unit: "Nm3", periodStart: candidate.periodStart, periodEnd: candidate.periodEnd });
  const result = await db.submitEvidenceValues(who.session, { evidenceId: file.id, projectId, volumeReference: "C20", rows: [
    { label: "1 月", candidateId: january.id, revision: january.revision, edit: edit(january, "100") },
    { label: "2 月", candidateId: february.id, revision: february.revision, edit: edit(february, "205") },
    { label: "3 月", value: "300", unit: "Nm3", periodStart: "2026-03-01", periodEnd: "2026-03-31" }] });
  assert.deepEqual([result.confirmed, result.bound, result.failed], [3, 3, 0], JSON.stringify(result.results));
  const facts = (await usage(who)).facts.filter((fact) => fact.evidenceId === file.id).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  assert.deepEqual(facts.map((fact) => [fact.value, fact.volumeReference]), [["100", "C20"], ["205", "C20"], ["300", "C20"]]);
  assert.equal(facts[1].sourceLocators.edited.before.rawValue, "200");
  assert.match(facts[2].sourceLocators.manual.note, /对照原件/);
  const inputs = (await db.portalCbam(who.session)).find((item) => item.projectId === projectId).bindings;
  assert.ok(facts.every((fact) => inputs.some((binding) => binding.factId === fact.id)), "confirmed on the CBAM page means used for the year");
  // A contributor's entries wait for a coordinator; nothing is confirmed in their name.
  const contributor = await member(who, "customer_contrib");
  const entered = await db.submitEvidenceValues(contributor.session, { evidenceId: file.id, projectId, confirm: true,
    rows: [{ label: "3 月", value: "1", unit: "Nm3", periodStart: "2026-03-01", periodEnd: "2026-03-31" }] });
  assert.equal(entered.confirmed, 0);
});

test("a file submission cannot confirm another file's candidate or enter into another project", async () => {
  const who = await tenant("file-provenance");
  const first = await upload(who, TEXT);
  const second = await upload(who, TEXT);
  const read = (quantity, ref, period) => ({ ...item(quantity, ref, period), unitQuote: "Nm3" });
  assert.equal((await processExtractionJob(db, store, extractor(() => ({ items: [read("100", "L2", "2026-01")] }), { tenants: [who.slug] }))).status, "SUCCEEDED");
  assert.equal((await processExtractionJob(db, store, extractor(() => ({ items: [read("200", "L3", "2026-02")] }), { tenants: [who.slug] }))).status, "SUCCEEDED");
  const candidate = (await usage(who)).candidates.find((entry) => entry.evidenceId === second.id);
  const projectId = candidate.projectId;
  const wrongFile = await db.submitEvidenceValues(who.session, { evidenceId: first.id, projectId,
    rows: [{ label: "2 月", candidateId: candidate.id, revision: candidate.revision }] });
  assert.deepEqual([wrongFile.confirmed, wrongFile.failed, wrongFile.results[0].code], [0, 1, "RESOURCE_NOT_FOUND"]);
  const otherProjectId = (await db.portalWorkspace(other.session)).projects[0].id;
  const wrongProject = await db.submitEvidenceValues(who.session, { evidenceId: first.id, projectId: otherProjectId,
    rows: [{ label: "3 月", value: "300", unit: "Nm3", periodStart: "2026-03-01", periodEnd: "2026-03-31" }] });
  assert.deepEqual([wrongProject.confirmed, wrongProject.failed, wrongProject.results[0].code], [0, 1, "RESOURCE_NOT_FOUND"]);
  assert.ok((await usage(who)).candidates.some((entry) => entry.id === candidate.id), "the unrelated candidate remains for its own file");
});

test("a binding keeps its fact version and a correction must be adopted explicitly", async () => {
  const who = await tenant("bind");
  const fact = await confirmed(who);
  const { bindingId } = await bind(who, fact);
  await assert.rejects(bind(who, fact), { code: "REVISION_CONFLICT" });
  assert.equal((await snapshot(who)).created, true);
  const corrected = await confirmed(who, "120", "01", fact.id);
  let state = await cbam(who);
  assert.deepEqual([state.bindings[0].value, state.bindings[0].revision, state.bindings[0].latestRevision, state.ready, state.snapshots[0].current], ["100", 1, 2, false, false]);
  await assert.rejects(snapshot(who), { code: "REVISION_CONFLICT" });
  await assert.rejects(bind(who, fact, { replacesBindingId: bindingId }), { code: "REVISION_CONFLICT" });
  await assert.rejects(bind(who, corrected), { code: "REVISION_CONFLICT" });
  await bind(who, corrected, { replacesBindingId: bindingId });
  assert.equal((await snapshot(who)).revision, 2);
  state = await cbam(who);
  assert.deepEqual(state.snapshots.map((item) => [item.revision, item.inputs[0].value, item.current]), [[2, "120", true], [1, "100", false]]);
  assert.deepEqual((await query("SELECT status FROM service_asset_bindings WHERE fact_id = $1 ORDER BY confirmed_at", [fact.id])).map((row) => row.status), ["WITHDRAWN", "ACTIVE"]);
});

test("snapshots are verifiable, immutable and not duplicated", async () => {
  const who = await tenant("snap");
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
  const first = await confirmed(who, "1.50", "01");
  const second = await confirmed(who, "900", "02");
  await bind(who, first);
  await bind(who, second);
  const results = await Promise.all([snapshot(who), snapshot(who), snapshot(who)]);
  assert.deepEqual(results.map((item) => item.created).sort(), [false, false, true]);
  const [row] = await query("SELECT * FROM service_input_snapshots WHERE id = $1", [results[0].snapshotId]);
  assert.equal(sha(Buffer.from(row.content)), row.content_sha256);
  const content = JSON.parse(row.content);
  assert.deepEqual(content.inputs.map((item) => item.value).sort(), ["1.5", "900"]);
  assert.ok(content.inputs.every((item) => item.facilityMasterVersionId && item.evidenceSha256));
  assert.deepEqual(content.coverage.map((item) => [item.coveredDays, item.daysInYear]), [[59, 365]]);
  assert.equal((await query("SELECT count(*)::int AS n FROM service_input_snapshot_items WHERE snapshot_id = $1", [row.id]))[0].n, 2);
  for (const sql of ["UPDATE service_input_snapshots SET content = '{}' WHERE id = $1", "DELETE FROM service_input_snapshots WHERE id = $1",
    "UPDATE service_input_snapshot_items SET fact_id = fact_id WHERE snapshot_id = $1", "DELETE FROM service_input_snapshot_items WHERE snapshot_id = $1"]) {
    await assert.rejects(query(sql, [row.id]), /immutable/, sql);
  }
  const state = await cbam(who);
  await db.withdrawCbamBinding(who.session, { bindingId: state.bindings[0].id });
  await assert.rejects(db.withdrawCbamBinding(who.session, { bindingId: state.bindings[0].id }), { code: "REVISION_CONFLICT" });
  assert.equal((await cbam(who)).snapshots[0].current, false);
  assert.equal((await snapshot(who)).revision, 2);
  await assert.rejects(query("UPDATE service_asset_bindings SET status = 'ACTIVE', withdrawn_by = NULL, withdrawn_at = NULL WHERE id = $1", [state.bindings[0].id]), /only be withdrawn/);
  await assert.rejects(query("UPDATE service_asset_bindings SET fact_version_id = fact_version_id WHERE id = $1", [state.bindings[1].id]), /only be withdrawn/);
});

test("a scope change makes the snapshot outdated without changing it", async () => {
  const who = await tenant("scope");
  await bind(who, await confirmed(who));
  await snapshot(who);
  const { project } = await cbam(who);
  await db.createPortalProductBatch(who.session, { projectId: project.id, cnCodes: ["72085198"] });
  const [old] = (await cbam(who)).snapshots;
  assert.equal(old.current, false);
  await snapshot(who);
  const { snapshots } = await cbam(who);
  assert.deepEqual([snapshots[0].revision, snapshots[1].sha256], [2, old.sha256]);
});

test("binding needs an export-linked facility, the right year, tenant and role", async () => {
  const who = await tenant("rules");
  const fact = await confirmed(who);
  const { project } = await cbam(who);
  const args = { projectId: project.id, factId: fact.id, factVersionId: fact.versionId };
  await assert.rejects(db.bindCbamUsage(other.session, args), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(bind(other, fact), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.bindCbamUsage((await member(who, "customer_contrib")).session, args), { code: "CAPABILITY_FORBIDDEN" });
  const next = await db.createPortalAnnualProject(who.session, { serviceYear: 2027, confirmedTenantName: "rules" });
  await db.reusePortalMasters(who.session, { projectId: next.id, masterIds: (await db.portalMasters(who.session)).map((item) => item.id) });
  await assert.rejects(db.bindCbamUsage(who.session, { ...args, projectId: next.id }), { code: "RESOURCE_NOT_FOUND" });
  for (const bad of [{ projectId: "x" }, { factId: null }, { replacesBindingId: "x" }]) await assert.rejects(db.bindCbamUsage(who.session, { ...args, ...bad }), { code: "VALIDATION_FAILED" });
  const { bindingId } = await db.bindCbamUsage(who.session, args);
  await assert.rejects(db.withdrawCbamBinding(other.session, { bindingId }), { code: "RESOURCE_NOT_FOUND" });
  await query("DELETE FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'production_link'", [who.session.tenantId, project.id]);
  await assert.rejects(db.createCbamSnapshot(who.session, { projectId: project.id }), { code: "VALIDATION_FAILED" });
  await db.withdrawCbamBinding(who.session, { bindingId });
  await assert.rejects(db.bindCbamUsage(who.session, args), { code: "VALIDATION_FAILED" });
  assert.deepEqual(await db.portalCbam(other.session).then((list) => list.flatMap((item) => item.bindings)), []);
});

test("a correction racing with bind or snapshot never leaves a silently stale snapshot", async () => {
  const who = await tenant("race2");
  const fact = await confirmed(who);
  await bind(who, fact);
  const file = await upload(who, TEXT);
  const { candidateId } = await db.enterManualUsage(who.session, entry(file, { value: "777" }));
  const outcomes = await Promise.allSettled([
    decide(who, { id: candidateId, revision: 1 }, "confirm", { replacesFactId: fact.id }),
    snapshot(who), snapshot(who),
  ]);
  assert.equal(outcomes[0].status, "fulfilled", outcomes[0].reason?.message);
  for (const outcome of outcomes.slice(1)) assert.ok(outcome.status === "fulfilled" || outcome.reason.code === "REVISION_CONFLICT", outcome.reason?.message);
  const state = await cbam(who);
  assert.equal(state.ready, false);
  assert.ok(state.snapshots.every((item) => item.inputs[0].value === "100" && item.current === false));
});

test("the workspace API binds, snapshots and withdraws", async () => {
  const path = require("node:path");
  const { pathToFileURL } = require("node:url");
  const handler = (await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-workspace.js")).href)).default;
  const who = await tenant("apicbam");
  const fact = await confirmed(who);
  const token = (await db.authenticatePortal({ email: `apicbam-${suffix}@example.com`, password })).token;
  const call = async (method, body) => {
    const result = { statusCode: 200, status(code) { this.statusCode = code; return this; }, setHeader() { return this; }, end(value) { this.body = value; return this; } };
    await handler({ method, headers: { authorization: `Bearer ${token}` }, body }, result);
    return { status: result.statusCode, data: JSON.parse(result.body).data };
  };
  const { project } = await cbam(who);
  const bound = await call("PUT", { operation: "bind_cbam_usage", projectId: project.id, factId: fact.id, factVersionId: fact.versionId });
  assert.equal(bound.status, 201);
  const lock = { operation: "create_cbam_snapshot", projectId: project.id };
  assert.deepEqual([(await call("PUT", lock)).status, (await call("PUT", lock)).status], [201, 200]);
  assert.equal((await call("GET")).data.cbam[0].snapshots[0].current, true);
  assert.equal((await call("PATCH", { operation: "withdraw_cbam_binding", bindingId: bound.data.bindingId })).status, 200);
  assert.equal((await call("PUT", lock)).status, 400);
});

async function producer(slug) {
  const who = await tenant(slug);
  const { project } = await cbam(who);
  const records = (await db.portalWorkspace(who.session)).records;
  const pick = (kind) => records.find((item) => item.kind === kind);
  const site = pick("facility");
  const steel = pick("product");
  const wire = await db.createPortalProjectRecord(who.session, { projectId: project.id, kind: "product", record: { name: "线材", cnCode: "72139110" } });
  const request = async (dataItemCode, facilityId = site.id) => (await db.createPortalMaterialRequest(who.session, { projectId: project.id, facilityId, quarter: 1, dataItemCode })).record.id;
  return { ...who, project, site, steel, wire, gasRequest: who.materialRequestId, outputRequest: await request("PRODUCTION_T"), request };
}
const output = (file, product, extra = {}) => entry(file, { value: "1,000", unit: "t", productRecordId: product.id, outputBasis: "QUALIFIED_OUTPUT", ...extra });
const uploadTo = (who, requestId, declared = requestId === who.outputRequest ? "PRODUCTION_RECORD" : "UNCLASSIFIED") => upload({ ...who, materialRequestId: requestId }, TEXT, { declared });

test("the Agent reads a production record into a per-product candidate", async () => {
  const who = await producer("prodread");
  const record = "生产记录 一厂\n期间 2026-01-01 至 2026-03-31\n热轧钢板 合格品产量 300 吨\n";
  const file = await upload({ ...who, materialRequestId: who.outputRequest }, record, { declared: "PRODUCTION_RECORD" });
  const answer = () => ({ items: [{ quantity: "300", quantityRef: "L3", quantityQuote: "300 吨", unitRef: "L3", unitQuote: "吨", periodRef: "L2", periodQuote: "期间 2026-01-01 至 2026-03-31",
    productRef: "L3", productQuote: "热轧钢板", basisRef: "L3", basisQuote: "合格品产量" }] });
  const result = await processExtractionJob(db, store, extractor(answer, { tenants: [who.slug] }));
  assert.deepEqual([result.evidenceId, result.status, result.candidates], [file.id, "SUCCEEDED", 1]);
  const [made] = (await usage(who)).candidates.filter((item) => item.evidenceId === file.id);
  assert.deepEqual([made.origin, made.productRecordId, made.outputBasis, made.value, made.documentRef], ["MODEL", who.steel.id, "QUALIFIED_OUTPUT", "300", null]);
  const { fact } = await decide(who, made, "confirm");
  assert.ok((await bind(who, fact)).bindingId);
  assert.equal((await cbam(who)).coverage.find((line) => line.dataItemCode === "PRODUCTION_T" && line.productRecordId === who.steel.id).coveredDays, 90);
});

test("a production figure whose product name does not match waits for the confirmer to choose the product", async () => {
  const who = await producer("prodpick");
  const record = "生产记录 一厂\n期间 2026-01-01 至 2026-03-31\n卷板 合格品产量 280 吨\n";
  const file = await upload({ ...who, materialRequestId: who.outputRequest }, record, { declared: "PRODUCTION_RECORD" });
  const answer = () => ({ items: [{ quantity: "280", quantityRef: "L3", quantityQuote: "280 吨", unitRef: "L3", unitQuote: "吨", periodRef: "L2", periodQuote: "期间 2026-01-01 至 2026-03-31",
    productRef: "L3", productQuote: "卷板", basisRef: "L3", basisQuote: "合格品产量" }] });
  const result = await processExtractionJob(db, store, extractor(answer, { tenants: [who.slug] }));
  assert.deepEqual([result.status, result.candidates], ["SUCCEEDED", 1], "kept, not sent wholesale to manual entry");
  const [kept] = (await usage(who)).candidates.filter((item) => item.evidenceId === file.id);
  assert.deepEqual([kept.productRecordId, kept.flags.includes("PRODUCT_UNRESOLVED"), kept.value], [null, true, "280"]);
  await assert.rejects(decide(who, kept, "confirm"), (error) => error.code === "VALIDATION_FAILED" && /产品/.test(error.message));
  await assert.rejects(decide(who, kept, "confirm", { productRecordId: who.wire.id }), (error) => /不在此设施/.test(error.message), "only a product made here");
  const { fact } = await decide(who, kept, "confirm", { productRecordId: who.steel.id });
  assert.equal((await usage(who)).facts.find((item) => item.id === fact.id).productRecordId, who.steel.id);
  await assert.rejects(query("UPDATE extraction_candidates SET status = 'APPLIED', decided_by = $2, product_record_id = NULL WHERE id = $1", [kept.id, who.session.userId]),
    /extraction_candidates_product|immutable|violates/, "an applied production figure always names its product");
});

test("production is recorded per product and keeps the product version", async () => {
  const who = await producer("prod");
  const link = (product) => db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: product.id, facilityId: who.site.id } });
  await link(who.wire);
  const file = await uploadTo(who, who.outputRequest);
  await db.enterManualUsage(who.session, output(file, who.steel));
  await db.enterManualUsage(who.session, output(file, who.wire, { value: "250000", unit: "kg" }));
  const { candidates } = await usage(who);
  assert.deepEqual(candidates.map((item) => [item.productName, Number(item.value), item.unit]).sort(), [["热轧钢板", 1000, "t"], ["线材", 250, "t"]].sort());
  for (const candidate of candidates) await decide(who, candidate, "confirm");
  const { facts } = await usage(who);
  assert.equal(facts.length, 2, "two products may share a period");
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "改名", cnCode: "72085120" } });
  assert.ok((await usage(who)).facts.some((item) => item.productName === "热轧钢板"));
  await db.enterManualUsage(who.session, output(file, who.steel, { value: "900" }));
  const [again] = (await usage(who)).candidates;
  assert.equal(again.conflictingFactIds.length, 1);
  await assert.rejects(decide(who, again, "confirm"), { code: "REVISION_CONFLICT" });
});

test("production input is checked against item, unit, product and production link", async () => {
  const who = await producer("prodbad");
  const file = await uploadTo(who, who.outputRequest);
  const gas = await uploadTo(who, who.gasRequest);
  for (const bad of [output(file, who.steel, { productRecordId: null }), output(file, who.steel, { unit: "Nm3" }), output(file, who.wire), output(file, who.site),
    output(file, { id: crypto.randomUUID() }), output(file, who.steel, { productRecordId: "x" }), output(gas, who.steel), entry(gas, { unit: "t" }), output(gas, who.steel, { unit: "Nm3" })]) {
    await assert.rejects(db.enterManualUsage(who.session, bad), { code: "VALIDATION_FAILED" });
  }
  await assert.rejects(who.request("OTHER"), { code: "VALIDATION_FAILED" });
  await assert.rejects(who.request("toString"), { code: "VALIDATION_FAILED" });
  await assert.rejects(query("UPDATE extraction_candidates SET product_record_id = NULL WHERE product_record_id IS NOT NULL AND tenant_id <> $1", [who.session.tenantId]), /extraction_candidates_product/);
});

test("production is read with its own prompt, never as gas", async () => {
  const who = await producer("prodllm");
  await uploadTo(who, who.outputRequest);
  const prompts = [];
  const result = await processExtractionJob(db, store, extractor(january, { tenants: [who.slug], locate: async (segments, prompt) => { prompts.push(prompt(segments)); return { payload: january(), usage: null }; } }));
  assert.match(prompts[0], /产量资料定位器/);
  assert.deepEqual([result.status, result.errorCode], ["NEEDS_MANUAL_REVIEW", "SOURCE_MISMATCH"]);
});

test("a removed production link blocks confirmation, binding and snapshots", async () => {
  const who = await producer("prodlink");
  const file = await uploadTo(who, who.outputRequest);
  await db.enterManualUsage(who.session, output(file, who.steel));
  await db.enterManualUsage(who.session, output(file, who.steel, { periodStart: "2026-02-01", periodEnd: "2026-02-28" }));
  const [first, second] = (await usage(who)).candidates;
  const { fact } = await decide(who, first, "confirm");
  await bind(who, fact);
  assert.equal((await snapshot(who)).created, true);
  const [link] = (await db.portalWorkspace(who.session)).records.filter((item) => item.kind === "production_link");
  await db.updatePortalProjectRecord(who.session, { recordId: link.id, kind: "production_link", record: { productId: who.wire.id, facilityId: who.site.id } });
  await assert.rejects(decide(who, second, "confirm"), { code: "REVISION_CONFLICT" });
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
  assert.equal((await cbam(who)).snapshots[0].current, false);
  await db.withdrawCbamBinding(who.session, { bindingId: (await cbam(who)).bindings[0].id });
  await assert.rejects(bind(who, fact), { code: "VALIDATION_FAILED" });
});

test("a snapshot carries gas and production with separate coverage", async () => {
  const who = await producer("prodsnap");
  // Scope and unfiled documents belong to the project: they have no days to cover.
  for (const dataItemCode of ["UNFILED_DOCUMENTS", "SCOPE_DOCUMENTS"]) await db.createPortalMaterialRequest(who.session, { projectId: who.project.id, dataItemCode });
  const file = await uploadTo(who, who.outputRequest);
  await db.enterManualUsage(who.session, output(file, who.steel));
  const [made] = (await usage(who)).candidates;
  await bind(who, (await decide(who, made, "confirm")).fact);
  await bind(who, await confirmed(who, "50", "02"));
  await snapshot(who);
  const [{ inputs, coverage }] = (await cbam(who)).snapshots;
  assert.deepEqual(inputs.map((item) => [item.usagePurpose, item.unit, Boolean(item.productMasterVersionId)]).sort(), [["FUEL_CONSUMPTION", "Nm3", false], ["PRODUCTION_OUTPUT", "t", true]]);
  assert.deepEqual(coverage.map((item) => [item.dataItemCode, item.productRecordId, item.coveredDays]).sort(), [["NATURAL_GAS_NM3", null, 28], ["PRODUCTION_T", who.steel.id, 31]]);
});

const billet = (supplier, extra = {}) => ({ cnCode: "72071210", sourcing: "PURCHASED", supplier, country: "CN", consumption: "1.05", ...extra });
const variantOf = (who, variant, precursors, extra = {}) => db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "product",
  record: { name: "热轧钢板", cnCode: "72085120", variant, precursors, ...extra } });

test("same CN code with different precursors are separate products all the way to the snapshot", async () => {
  const who = await producer("variant");
  const edit = (id, record) => db.updatePortalProjectRecord(who.session, { recordId: id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", ...record } });
  await assert.rejects(variantOf(who, "", [billet("甲厂")]), { code: "VALIDATION_FAILED" });
  const second = await variantOf(who, "乙厂方坯", [billet("乙厂")]);
  await edit(who.steel.id, { variant: "甲厂方坯", precursors: [billet("甲厂")] });
  await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: second.id, facilityId: who.site.id } });
  const file = await uploadTo(who, who.outputRequest);
  await db.enterManualUsage(who.session, output(file, who.steel, { value: "600" }));
  await db.enterManualUsage(who.session, output(file, second, { value: "400" }));
  for (const candidate of (await usage(who)).candidates) await bind(who, (await decide(who, candidate, "confirm")).fact);
  await snapshot(who);
  const [row] = await query("SELECT content FROM service_input_snapshots WHERE project_id = $1", [who.project.id]);
  const content = JSON.parse(row.content);
  const same = content.scope.products.filter((item) => item.cnCode === "72085120");
  assert.deepEqual(same.map((item) => [item.variant, item.precursors[0].supplier]).sort(), [["乙厂方坯", "乙厂"], ["甲厂方坯", "甲厂"]].sort());
  assert.deepEqual(content.inputs.map((item) => item.value).sort(), ["400", "600"]);
  assert.equal(content.coverage.filter((item) => item.dataItemCode === "PRODUCTION_T").length, 2);
  await edit(second.id, { precursors: [billet("丙厂")] });
  assert.equal((await cbam(who)).snapshots[0].current, false, "a precursor change outdates the snapshot");
  assert.ok((await usage(who)).facts.some((item) => item.productVariant === "乙厂方坯"));
});

test("variants must differ in name and precursors, and plain edits keep them", async () => {
  const who = await producer("variantrules");
  const first = await variantOf(who, "A", [billet("甲厂")]);
  await assert.rejects(variantOf(who, "a", [billet("乙厂")]), { code: "VALIDATION_FAILED" });
  await assert.rejects(variantOf(who, "B", [billet("甲厂", { consumption: "1.20" })]), { code: "VALIDATION_FAILED" }, "consumption alone is not a different precursor");
  await assert.rejects(variantOf(who, "B", [billet(" 甲厂 ")]), { code: "VALIDATION_FAILED" });
  for (const [label, rows] of [["B", [billet("甲厂", { country: "IN" })]], ["C", [billet("", { sourcing: "OWN" })]], ["D", [billet("甲厂"), billet("乙厂")]], ["E", [billet("甲厂", { cnCode: "72071114" })]]]) {
    assert.ok((await variantOf(who, label, rows)).id, label);
  }
  const bad = [[billet("")], [billet("x", { cnCode: "00000000" })], [billet("x", { sourcing: "STOLEN" })], [billet("x", { consumption: "-1" })], [billet("x", { consumption: "0" })],
    [billet("x"), billet("X")], Array.from({ length: 11 }, (_, i) => billet(`s${i}`)), "text", [null]];
  for (const rows of bad) await assert.rejects(variantOf(who, "Z", rows), { code: "VALIDATION_FAILED" }, JSON.stringify(rows).slice(0, 80));
  await db.updatePortalProjectRecord(who.session, { recordId: first.id, kind: "product", record: { name: "新名", cnCode: "72085120" } });
  const kept = (await db.portalWorkspace(who.session)).records.find((item) => item.id === first.id);
  assert.deepEqual([kept.name, kept.variant, kept.precursors[0].supplier], ["新名", "A", "甲厂"]);
  const race = await Promise.allSettled([1, 2, 3].map(() => variantOf(who, "同名", [billet("同厂")])));
  assert.equal(race.filter((item) => item.status === "fulfilled").length, 1);
});

test("reused variants keep their precursors in the next year", async () => {
  const who = await producer("variantyear");
  await variantOf(who, "A", [billet("甲厂")]);
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", variant: "原线" } });
  const next = await db.createPortalAnnualProject(who.session, { serviceYear: 2027, confirmedTenantName: "variantyear" });
  const ids = (await db.portalMasters(who.session)).filter((item) => item.cnCode === "72085120").map((item) => item.id);
  assert.equal((await db.reusePortalMasters(who.session, { projectId: next.id, masterIds: ids })).created.length, 2);
  const copies = (await db.portalWorkspace(who.session)).records.filter((item) => item.projectId === next.id);
  assert.deepEqual(copies.map((item) => item.variant).sort(), ["A", "原线"].sort());
});

test("a same-CN product without precursors blocks the snapshot", async () => {
  const who = await producer("variantblock");
  await variantOf(who, "B", [billet("甲厂")]);
  const file = await uploadTo(who, who.outputRequest);
  await db.enterManualUsage(who.session, output(file, who.steel));
  const [candidate] = (await usage(who)).candidates;
  await bind(who, (await decide(who, candidate, "confirm")).fact);
  assert.deepEqual((await cbam(who)).blockers, ["VARIANT_WITHOUT_PRECURSORS"]);
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", variant: "A", precursors: [billet("乙厂")] } });
  assert.equal((await snapshot(who)).created, true);
});

test("output needs a production record or customs document and a matching basis", async () => {
  const who = await producer("basis");
  for (const declared of ["UNCLASSIFIED", "USAGE_LEDGER", "ENERGY_INVOICE", "OTHER"]) {
    await assert.rejects(db.enterManualUsage(who.session, output(await uploadTo(who, who.outputRequest, declared), who.steel)), { code: "VALIDATION_FAILED" }, declared);
  }
  const record = await uploadTo(who, who.outputRequest);
  const customs = await uploadTo(who, who.outputRequest, "CUSTOMS_EXPORT");
  for (const [file, basis] of [[record, "EXPORTED_QUANTITY"], [record, null], [record, "toString"], [customs, "QUALIFIED_OUTPUT"], [customs, "TOTAL_OUTPUT"]]) {
    await assert.rejects(db.enterManualUsage(who.session, output(file, who.steel, { outputBasis: basis })), { code: "VALIDATION_FAILED" }, String(basis));
  }
  await assert.rejects(db.enterManualUsage(who.session, entry(await uploadTo(who, who.gasRequest), { outputBasis: "TOTAL_OUTPUT" })), { code: "VALIDATION_FAILED" });
  await db.enterManualUsage(who.session, output(record, who.steel));
  await db.enterManualUsage(who.session, output(customs, who.steel, { outputBasis: "EXPORTED_QUANTITY", value: "700" }));
  const bindings = [];
  for (const candidate of (await usage(who)).candidates) bindings.push(await bind(who, (await decide(who, candidate, "confirm")).fact));
  assert.deepEqual((await cbam(who)).blockers, ["MIXED_OUTPUT_BASIS"]);
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
  await db.withdrawCbamBinding(who.session, { bindingId: bindings[0].bindingId });
  assert.equal((await snapshot(who)).created, true);
});

test("one indistinct same-CN master does not stop the others from being reused", async () => {
  const who = await producer("reuseconflict");
  const next = await db.createPortalAnnualProject(who.session, { serviceYear: 2027, confirmedTenantName: "reuseconflict" });
  await db.createPortalProjectRecord(who.session, { projectId: next.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120" } });
  const ids = (await db.portalMasters(who.session)).filter((item) => item.uses.every((use) => use.year === 2026)).map((item) => item.id);
  const result = await db.reusePortalMasters(who.session, { projectId: next.id, masterIds: ids });
  assert.deepEqual([result.created.length, result.conflicts.length], [2, 1]);
});

// Precursor quantities: from purchase, receipt and issue documents only.
const BILLET = { cnCode: "72071114", sourcing: "PURCHASED", supplier: "甲钢厂", country: "中国" };
const BLOOM = { ...BILLET, supplier: "乙钢厂" };
const RECEIPT = "一厂 入库台账 数量(吨)\nRK-001 2026-01-05 甲钢厂 方坯 120.5\nRK-002 2026-01-05 丙贸易 方坯 30\n";
const receiptItem = (line, no, supplier, quantity) => ({ quantity, quantityRef: line, quantityQuote: quantity, unitRef: "L1", unitQuote: "数量(吨)", periodRef: line, periodQuote: "2026-01-05",
  materialRef: line, materialQuote: "方坯", documentNo: no, documentRef: line, documentQuote: no, supplierRef: line, supplierQuote: supplier });
const receipts = () => ({ items: [receiptItem("L2", "RK-001", "甲钢厂", "120.5"), receiptItem("L3", "RK-002", "丙贸易", "30")] });
async function roller(slug) {
  const who = await producer(slug);
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", precursors: [BILLET] } });
  return { ...who, precursorRequest: await who.request("PRECURSOR_T") };
}
const precursorFile = (who, declared, text = RECEIPT) => upload({ ...who, materialRequestId: who.precursorRequest }, text, { declared });
const issued = (file, who, extra = {}) => entry(file, { value: "50", unit: "t", productRecordId: who.steel.id, outputBasis: "ISSUED_QUANTITY", precursor: BILLET, documentRef: "LL-1", ...extra });

test("precursor quantities are extracted from the document and the confirmer settles the precursor", async () => {
  const who = await roller("prec");
  await precursorFile(who, "GOODS_RECEIPT");
  assert.equal((await processExtractionJob(db, store, extractor(receipts, { tenants: [who.slug] }))).status, "SUCCEEDED");
  const [known, unknown] = (await usage(who)).candidates.sort((a, b) => a.documentRef.localeCompare(b.documentRef));
  assert.deepEqual([known.value, known.outputBasis, known.documentRef, known.precursor.supplier, known.productRecordId], ["120.5", "RECEIVED_QUANTITY", "RK-001", "甲钢厂", null]);
  assert.equal(unknown.precursor, null);
  await assert.rejects(decide(who, unknown, "confirm"), { code: "VALIDATION_FAILED" });
  await assert.rejects(decide(who, unknown, "confirm", { precursor: BLOOM }), { code: "VALIDATION_FAILED" }, "not on the product list");
  await assert.rejects(decide(who, known, "confirm", { productRecordId: who.steel.id }), { code: "VALIDATION_FAILED" }, "a receipt is not one product's consumption");
  await assert.rejects(decide(who, known, "reject", { precursor: BILLET }), { code: "VALIDATION_FAILED" });
  await decide(who, known, "confirm");
  await assert.rejects(decide(who, unknown, "confirm", { precursor: BILLET }), { code: "VALIDATION_FAILED" }, "the document names another supplier");
  await decide(who, unknown, "confirm", { precursor: BILLET, note: "丙为贸易商，甲钢厂生产" });
  assert.deepEqual((await query("SELECT note FROM activity_fact_versions WHERE candidate_id = $1", [unknown.id]))[0].note, "丙为贸易商，甲钢厂生产");
  const { facts } = await usage(who);
  assert.deepEqual(facts.map((fact) => [fact.documentRef, fact.precursor.supplier]).sort(), [["RK-001", "甲钢厂"], ["RK-002", "甲钢厂"]], "two documents of one day are two facts");
});

test("documents whose type cannot prove a precursor quantity never reach the model", async () => {
  const who = await roller("precdoc");
  for (const declared of ["UNCLASSIFIED", "PRODUCTION_RECORD", "OTHER"]) {
    const file = await precursorFile(who, declared);
    calls.length = 0;
    const result = await processExtractionJob(db, store, extractor(receipts, { tenants: [who.slug] }));
    assert.deepEqual([result.status, result.errorCode, calls.length], ["NEEDS_MANUAL_REVIEW", "DOCUMENT_TYPE_UNSUPPORTED", 0]);
    await assert.rejects(db.enterManualUsage(who.session, issued(file, who)), { code: "VALIDATION_FAILED" });
  }
});

test("the same document is not counted twice, whatever date was read", async () => {
  const who = await roller("precdup");
  const file = await precursorFile(who, "MATERIAL_ISSUE");
  await db.enterManualUsage(who.session, issued(file, who));
  await assert.rejects(db.enterManualUsage(who.session, issued(file, who)), { code: "REVISION_CONFLICT" });
  const [one] = (await usage(who)).candidates;
  const { fact } = await decide(who, one, "confirm");
  await db.enterManualUsage(who.session, issued(file, who, { documentRef: " ll-1 ", value: "40", periodStart: "2026-03-01", periodEnd: "2026-03-01" }));
  const [again] = (await usage(who)).candidates;
  assert.deepEqual(again.conflictingFactIds, [fact.id]);
  await assert.rejects(decide(who, again, "confirm"), { code: "REVISION_CONFLICT" });
  assert.equal((await decide(who, again, "confirm", { replacesFactId: fact.id })).fact.revision, 2);
});

test("precursor entries are checked against basis, product, precursor and document", async () => {
  const who = await roller("precbad");
  const issue = await precursorFile(who, "MATERIAL_ISSUE");
  const invoice = await precursorFile(who, "PURCHASE_INVOICE");
  const gas = await uploadTo(who, who.gasRequest);
  for (const bad of [issued(issue, who, { productRecordId: null }), issued(issue, who, { outputBasis: "PURCHASED_QUANTITY", productRecordId: null }), issued(issue, who, { outputBasis: "QUALIFIED_OUTPUT" }),
    issued(issue, who, { precursor: null }), issued(issue, who, { precursor: BLOOM }), issued(issue, who, { documentRef: null }), issued(issue, who, { documentRef: "x".repeat(61) }), issued(issue, who, { unit: "Nm3" }),
    issued(issue, who, { productRecordId: who.wire.id }), issued(invoice, who), issued(invoice, who, { outputBasis: "PURCHASED_QUANTITY" }), entry(gas, { precursor: BILLET }), entry(gas, { documentRef: "1" })]) {
    await assert.rejects(db.enterManualUsage(who.session, bad), { code: "VALIDATION_FAILED" });
  }
  await db.enterManualUsage(who.session, issued(issue, who));
  const [candidate] = (await usage(who)).candidates;
  await assert.rejects(decide(who, candidate, "confirm", { precursor: BLOOM }), { code: "VALIDATION_FAILED" });
  await assert.rejects(decide(other, candidate, "confirm"), { code: "RESOURCE_NOT_FOUND" });
});

test("bought, received and issued stay apart into the snapshot, and an undeclared precursor blocks it", async () => {
  const who = await roller("precsnap");
  const add = async (declared, fields) => {
    const file = await precursorFile(who, declared);
    await db.enterManualUsage(who.session, issued(file, who, fields));
    const [candidate] = (await usage(who)).candidates;
    const { fact } = await decide(who, candidate, "confirm");
    return bind(who, fact);
  };
  await add("PURCHASE_INVOICE", { outputBasis: "PURCHASED_QUANTITY", productRecordId: null, value: "100", documentRef: "FP-1" });
  await add("MATERIAL_ISSUE", { value: "50", documentRef: "LL-1" });
  await add("MATERIAL_ISSUE", { value: "0.25", documentRef: "LL-2" });
  const state = await cbam(who);
  assert.deepEqual(state.precursorUse.map((item) => [item.basis, item.total, item.documents]), [["PURCHASED_QUANTITY", "100", 1], ["RECEIVED_QUANTITY", null, 0], ["ISSUED_QUANTITY", "50.25", 2]]);
  assert.ok(!state.coverage.some((line) => line.dataItemCode === "PRECURSOR_T"));
  assert.deepEqual((await query("SELECT usage_purpose FROM service_asset_bindings WHERE tenant_id = $1 ORDER BY confirmed_at", [who.session.tenantId])).map((row) => row.usage_purpose),
    ["PRECURSOR_SUPPLY", "PRECURSOR_CONSUMPTION", "PRECURSOR_CONSUMPTION"]);
  assert.equal((await snapshot(who)).created, true);
  const { snapshots } = await cbam(who);
  assert.equal(snapshots[0].inputs.find((item) => item.documentRef === "LL-1").precursor.supplier, "甲钢厂");
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", precursors: [BLOOM] } });
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
  assert.equal((await cbam(who)).snapshots[0].current, false);
});

test("the workspace API carries precursor fields", async () => {
  const who = await roller("precapi");
  const file = await precursorFile(who, "MATERIAL_ISSUE");
  process.env.PORTAL_AUTH_ENABLED = "1";
  const { default: handler } = await import("../../../api/portal-workspace.js");
  const account = (await query("SELECT email FROM users WHERE id = $1", [who.session.userId]))[0];
  const { token } = await db.authenticatePortal({ email: account.email, password });
  const call = async (method, body) => {
    const result = { statusCode: 200, setHeader() {}, end(value) { this.body = value; }, status(value) { this.statusCode = value; return this; }, json(value) { this.body = JSON.stringify(value); return this; } };
    await handler({ method, headers: { authorization: `Bearer ${token}` }, body }, result);
    return { status: result.statusCode, data: JSON.parse(result.body).data };
  };
  assert.equal((await call("PUT", { operation: "enter_usage", ...issued(file, who) })).status, 201);
  const [candidate] = (await call("GET")).data.usage.candidates;
  assert.equal(candidate.precursor.supplier, "甲钢厂");
  assert.equal((await call("PATCH", { operation: "decide_candidate", candidateId: candidate.id, expectedRevision: candidate.revision, decision: "confirm", precursor: BILLET, productRecordId: who.steel.id })).status, 200);
});

test("a scanned picture is kept, checked and transcribed, and is never sent to the model", async () => {
  const who = await roller("picture");
  const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const file = await db.reservePortalEvidence(who.session, { materialRequestId: who.precursorRequest, filename: "领料单.jpg", mediaType: "image/jpeg", byteLength: bytes.length, sha256: sha(bytes), declaredDocumentType: "MATERIAL_ISSUE" });
  objects.set(file.objectKey, bytes);
  await db.setPortalEvidenceStatus(who.session, file.id, "STORED");
  const job = await db.claimEvidenceScanJob();
  await assert.rejects(db.enterManualUsage(who.session, issued(file, who)), { code: "RESOURCE_NOT_FOUND" }, "not before the scan");
  await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status: "CLEAN" });
  const parsed = await processParseJob(db, store);
  assert.deepEqual([parsed.status, parsed.errorCode], ["NEEDS_MANUAL_REVIEW", "IMAGE_NO_TEXT"]);
  calls.length = 0;
  assert.equal(await processExtractionJob(db, store, extractor(receipts, { tenants: [who.slug] })), null);
  assert.equal(calls.length, 0);
  await db.enterManualUsage(who.session, issued(file, who));
  assert.equal((await decide(who, (await usage(who)).candidates[0], "confirm")).status, "APPLIED");
});

test("only supported types and sizes can be registered", async () => {
  const who = await roller("types");
  const base = { materialRequestId: who.precursorRequest, filename: "a.pdf", mediaType: "application/pdf", byteLength: 3145728, sha256: "a".repeat(64) };
  assert.ok(await db.reservePortalEvidence(who.session, base));
  for (const bad of [{ byteLength: 3145729 }, { mediaType: "image/svg+xml" }, { mediaType: "text/html" }, { mediaType: "constructor" }]) await assert.rejects(db.reservePortalEvidence(who.session, { ...base, ...bad }), { code: "VALIDATION_FAILED" });
  await assert.rejects(query("UPDATE portal_evidence SET media_type = 'image/svg+xml' WHERE tenant_id = $1", [who.session.tenantId]), /media_type/);
});

test("a PDF reader that is missing is an outage, not a verdict on the file", async () => {
  const who = await roller("nopdf");
  await precursorFile(who, "GOODS_RECEIPT", RECEIPT).catch(() => null);
  const file = await upload({ ...who, materialRequestId: who.precursorRequest }, "text", { parse: false, declared: "GOODS_RECEIPT" });
  const { PARSER_NAME, PARSER_VERSION } = require("../evidence-parse.js");
  const result = await processParseJob(db, store, { name: PARSER_NAME, version: PARSER_VERSION, parse: async () => { throw Object.assign(new Error("x"), { code: "PDF_READER_UNAVAILABLE" }); } });
  assert.deepEqual([result.evidenceId, result.status], [file.id, "FAILED"]);
  assert.equal((await query("SELECT status FROM evidence_parse_jobs WHERE evidence_id = $1", [file.id]))[0].status, "QUEUED");
});

// Supplier declarations count only with a verification report on file.
async function declarant(slug) {
  const who = await roller(slug);
  return { ...who, seeRequest: await who.request("PRECURSOR_SEE") };
}
const seeFile = (who, declared, options = {}) => upload({ ...who, materialRequestId: who.seeRequest }, RECEIPT, { declared, ...options });
const see = (file, extra = {}) => entry(file, { value: "1.85", unit: "tCO2e/t", outputBasis: "DIRECT_SEE", precursor: BILLET, documentRef: "SD-1", periodStart: "2026-01-01", periodEnd: "2026-12-31", ...extra });
const proof = (report, extra = {}) => ({ verification: { evidenceId: report.id, verifier: "丁核查公司", reportNo: "VR-9", ...extra } });

test("an unverified declaration is kept but cannot be used until verified", async () => {
  const who = await declarant("see");
  const file = await seeFile(who, "SUPPLIER_DECLARATION");
  await db.enterManualUsage(who.session, see(file));
  const { fact } = await decide(who, (await usage(who)).candidates[0], "confirm");
  assert.equal((await usage(who)).facts[0].verification, null);
  await assert.rejects(bind(who, fact), { code: "VALIDATION_FAILED" });
  assert.deepEqual((await cbam(who)).supplierEmissions.map((line) => line.values), [[]], "absence is shown, not filled in");
  const report = await seeFile(who, "VERIFICATION_REPORT");
  await db.enterManualUsage(who.session, see(file));
  const again = (await usage(who)).candidates[0];
  const fixed = (await decide(who, again, "confirm", { replacesFactId: fact.id, ...proof(report) })).fact;
  assert.equal((await usage(who)).facts[0].verification.verifier, "丁核查公司");
  await bind(who, fixed);
  assert.equal((await snapshot(who)).created, true);
  const state = await cbam(who);
  assert.equal(state.supplierEmissions[0].values[0].value, "1.85");
  assert.equal(state.snapshots[0].inputs[0].verification.reportNo, "VR-9");
  assert.equal((await query("SELECT usage_purpose FROM service_asset_bindings WHERE tenant_id = $1", [who.session.tenantId]))[0].usage_purpose, "PRECURSOR_EMISSIONS");
  await seeFile(who, "VERIFICATION_REPORT", { supersedes: report.id });
  assert.deepEqual((await cbam(who)).blockers, ["VERIFICATION_OUTDATED"]);
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
});

test("a declared free allocation is a separate verified value of the same declaration", async () => {
  const who = await declarant("sefa");
  const file = await seeFile(who, "SUPPLIER_DECLARATION");
  const report = await seeFile(who, "VERIFICATION_REPORT");
  const keep = async (fields, extra = proof(report)) => { await db.enterManualUsage(who.session, see(file, fields)); return (await decide(who, (await usage(who)).candidates[0], "confirm", extra)).fact; };
  await assert.rejects(db.enterManualUsage(who.session, see(file, { outputBasis: "ISSUED_QUANTITY" })), { code: "VALIDATION_FAILED" });
  await bind(who, await keep({}));
  const allocation = await keep({ outputBasis: "EMBEDDED_ALLOCATION", value: "0.06" }, {});
  await assert.rejects(bind(who, allocation), { code: "VALIDATION_FAILED" });
  await db.enterManualUsage(who.session, see(file, { outputBasis: "EMBEDDED_ALLOCATION", value: "0.06" }));
  await bind(who, (await decide(who, (await usage(who)).candidates[0], "confirm", { replacesFactId: allocation.id, ...proof(report) })).fact);
  const [line] = (await cbam(who)).supplierEmissions;
  assert.deepEqual([line.values.map((item) => item.value), line.allocations.map((item) => item.value)], [["1.85"], ["0.06"]]);
  assert.ok(line.allocations[0].reportSha256 && line.allocations[0].reportSha256 === line.values[0].reportSha256 && line.allocations[0].documentRef === "SD-1");
  await bind(who, await keep({ outputBasis: "EMBEDDED_ALLOCATION", value: "0.07", documentRef: "SD-2" }));
  assert.ok((await cbam(who)).blockers.includes("OVERLAPPING_SUPPLIER_VALUES"));
});

test("verification must be a checked report of the same request", async () => {
  const who = await declarant("seebad");
  const file = await seeFile(who, "SUPPLIER_DECLARATION");
  const elsewhere = await precursorFile(who, "VERIFICATION_REPORT");
  const stranger = await declarant("seeother");
  const theirs = await seeFile(stranger, "VERIFICATION_REPORT");
  const replaced = await seeFile(who, "VERIFICATION_REPORT");
  const report = await seeFile(who, "VERIFICATION_REPORT", { supersedes: replaced.id });
  await db.enterManualUsage(who.session, see(file));
  const [candidate] = (await usage(who)).candidates;
  for (const bad of [proof(file), proof(elsewhere), proof(theirs), proof(replaced), proof(report, { verifier: " " }), proof(report, { reportNo: "" }), proof({ id: "x" }), { verification: {} }]) {
    await assert.rejects(decide(who, candidate, "confirm", bad), { code: "VALIDATION_FAILED" });
  }
  await assert.rejects(decide(who, candidate, "reject", proof(report)), { code: "VALIDATION_FAILED" });
  await decide(who, candidate, "confirm", proof(report));
  const gas = await uploadTo(who, who.gasRequest);
  await db.enterManualUsage(who.session, entry(gas));
  await assert.rejects(decide(who, (await usage(who)).candidates[0], "confirm", proof(report)), { code: "VALIDATION_FAILED" }, "only declarations are verified");
});

test("declarations are checked against supplier, unit, size, period and document type", async () => {
  const who = await declarant("seecheck");
  const file = await seeFile(who, "SUPPLIER_DECLARATION");
  const report = await seeFile(who, "VERIFICATION_REPORT");
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", precursors: [BILLET, { cnCode: "72071210", sourcing: "OWN" }] } });
  for (const bad of [see(file, { precursor: { cnCode: "72071210", sourcing: "OWN", supplier: "", country: "" } }), see(file, { unit: "t" }), see(file, { value: "101" }), see(file, { value: "1850000", unit: "kgCO2e/t" }), see(file, { periodStart: "2024-12-31" }),
    see(file, { periodEnd: "2027-01-01" }), see(file, { productRecordId: who.steel.id }), see(file, { outputBasis: "ISSUED_QUANTITY" }), see(report), see(file, { documentRef: null })]) {
    await assert.rejects(db.enterManualUsage(who.session, bad), { code: "VALIDATION_FAILED" });
  }
  await db.enterManualUsage(who.session, see(file, { value: "1850", unit: "kgCO2e/t", periodStart: "2025-01-01", periodEnd: "2025-12-31" }));
  const { fact } = await decide(who, (await usage(who)).candidates[0], "confirm", proof(report));
  assert.equal(Number((await usage(who)).facts[0].value), 1.85);
  await assert.rejects(bind(who, fact), { code: "VALIDATION_FAILED" }, "last year's value is kept but not used");
});

test("two values of one period for one precursor cannot both be locked", async () => {
  const who = await declarant("seetwo");
  const report = await seeFile(who, "VERIFICATION_REPORT");
  for (const documentRef of ["SD-1", "SD-2"]) {
    await db.enterManualUsage(who.session, see(await seeFile(who, "SUPPLIER_DECLARATION"), { documentRef }));
    const { fact } = await decide(who, (await usage(who)).candidates[0], "confirm", proof(report));
    await bind(who, fact);
  }
  assert.deepEqual((await cbam(who)).blockers, ["OVERLAPPING_SUPPLIER_VALUES"]);
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
});

test("declarations are requested once a year and located by the model only when declared as such", async () => {
  const who = await declarant("seeyear");
  const records = (await db.portalWorkspace(who.session)).records;
  assert.equal(records.find((item) => item.id === who.seeRequest).period, "2026");
  await seeFile(who, "VERIFICATION_REPORT");
  calls.length = 0;
  const result = await processExtractionJob(db, store, extractor(receipts, { tenants: [who.slug] }));
  assert.deepEqual([result.errorCode, calls.length], ["DOCUMENT_TYPE_UNSUPPORTED", 0]);
  const text = "供应商：甲钢厂 声明编号 SD-7\n报告期 2026年度\n产品 直接排放 tCO2e/t\n方坯 1.85\n";
  await upload({ ...who, materialRequestId: who.seeRequest }, text, { declared: "SUPPLIER_DECLARATION" });
  const payload = { items: [{ quantity: "1.85", quantityRef: "L4", quantityQuote: "1.85", unitRef: "L3", unitQuote: "tCO2e/t", periodRef: "L2", periodQuote: "2026年度", metricRef: "L3", metricQuote: "直接排放", materialRef: "L4", materialQuote: "方坯",
    documentNo: "SD-7", documentRef: "L1", documentQuote: "SD-7", supplierRef: "L1", supplierQuote: "甲钢厂" }] };
  assert.equal((await processExtractionJob(db, store, extractor(() => payload, { tenants: [who.slug] }))).status, "SUCCEEDED");
  const [candidate] = (await usage(who)).candidates;
  assert.deepEqual([candidate.precursor.supplier, candidate.value, candidate.periodEnd], ["甲钢厂", "1.85", "2026-12-31"]);
});

test("other fuels run the same chain and stay apart from gas", async () => {
  const who = await producer("fuel");
  const request = await who.request("COAL_T");
  await upload({ ...who, materialRequestId: request }, "一厂 烟煤 用量 单位 吨\n2026-01 100\n2026-02 200\n");
  const payload = { items: [{ quantity: "100", quantityRef: "L2", quantityQuote: "2026-01 100", unitRef: "L1", unitQuote: "单位 吨", periodRef: "L2", periodQuote: "2026-01", metricRef: "L1", metricQuote: "烟煤" }] };
  assert.equal((await processExtractionJob(db, store, extractor(() => payload, { tenants: [who.slug] }))).status, "SUCCEEDED");
  const [coal] = (await usage(who)).candidates;
  assert.deepEqual([coal.dataItemCode, coal.value, coal.unit], ["COAL_T", "100", "t"]);
  await bind(who, (await decide(who, coal, "confirm")).fact);
  const diesel = await upload({ ...who, materialRequestId: await who.request("DIESEL_L") }, "柴油\n");
  await assert.rejects(db.enterManualUsage(who.session, entry(diesel, { unit: "t" })), { code: "VALIDATION_FAILED" });
  await db.enterManualUsage(who.session, entry(diesel, { unit: "kL", value: "1.5" }));
  assert.equal(Number((await usage(who)).candidates[0].value), 1500);
  assert.equal((await snapshot(who)).created, true);
  assert.ok((await cbam(who)).coverage.some((line) => line.dataItemCode === "COAL_T" && line.coveredDays === 31));
});

test("issued quantity outranks received, received outranks bought", async () => {
  const who = await roller("rank");
  await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: who.wire.id, facilityId: who.site.id } });
  await db.updatePortalProjectRecord(who.session, { recordId: who.wire.id, kind: "product", record: { name: "线材", cnCode: "72139110", precursors: [BILLET] } });
  const add = async (declared, fields) => {
    await db.enterManualUsage(who.session, issued(await precursorFile(who, declared), who, fields));
    await bind(who, (await decide(who, (await usage(who)).candidates[0], "confirm")).fact);
    return (await cbam(who)).precursorQuantity[0];
  };
  assert.equal((await cbam(who)).precursorQuantity[0].basis, null);
  const bought = await add("PURCHASE_INVOICE", { outputBasis: "PURCHASED_QUANTITY", productRecordId: null, value: "100", documentRef: "FP-1" });
  assert.deepEqual([bought.basis, bought.needsAllocation], ["PURCHASED_QUANTITY", true]);
  assert.equal((await add("GOODS_RECEIPT", { outputBasis: "RECEIVED_QUANTITY", productRecordId: null, value: "90", documentRef: "RK-1" })).basis, "RECEIVED_QUANTITY");
  const used = await add("MATERIAL_ISSUE", { value: "80", documentRef: "LL-1" });
  assert.deepEqual([used.basis, used.needsAllocation, used.missingProducts], ["ISSUED_QUANTITY", false, [who.wire.id]]);
  assert.deepEqual(used.totals.map((item) => [item.basis, item.values[0].total]), [["ISSUED_QUANTITY", "80"], ["RECEIVED_QUANTITY", "90"], ["PURCHASED_QUANTITY", "100"]]);
});

// Internal estimate from a locked snapshot.
const loadLookup = async () => (await import("../../../api/_lib/cbam-lookup.js")).getCalculatorLookup();
async function outsource(who, outsourced) {
  const link = (await db.portalWorkspace(who.session)).records.find((item) => item.kind === "production_link" && item.productId === who.steel.id);
  return db.updatePortalProjectRecord(who.session, { recordId: link.id, kind: "production_link", record: { productId: who.steel.id, facilityId: who.site.id, ...(outsourced === undefined ? {} : { outsourced }) } });
}
async function estimable(slug, fullYear = false) {
  let who = await roller(slug);
  if (fullYear) {
    const request = async (dataItemCode) => (await db.withTransaction((client) => db.yearRequestWith(client,
      who.session, { projectId: who.project.id, facilityId: who.site.id, dataItemCode }))).record.id;
    who = { ...who, outputRequest: await request("PRODUCTION_T"), precursorRequest: await request("PRECURSOR_T") };
  }
  const confirm = async (file, fields) => { await db.enterManualUsage(who.session, { ...fields, evidenceId: file.id }); return bind(who, (await decide(who, (await usage(who)).candidates[0], "confirm")).fact); };
  const period = fullYear ? { periodStart: "2026-01-01", periodEnd: "2026-12-31" } : {};
  await confirm(await uploadTo(who, who.outputRequest), output({ id: null }, who.steel, { value: "100", ...period }));
  const slip = await precursorFile(who, "MATERIAL_ISSUE");
  await confirm(slip, issued(slip, who, { value: "110", ...period }));
  await outsource(who, []);
  const state = (noFuel) => db.updatePortalProjectRecord(who.session, { recordId: who.site.id, kind: "facility", record: { name: "一厂", location: "上海", noFuel } });
  return { ...who, state, confirm };
}
const calculate = async (who, extra = {}) => db.createCbamEstimate(who.session, { snapshotId: extra.snapshotId || (await cbam(who)).snapshots[0].id, lookup: await loadLookup() });

test("an estimate belongs to the latest snapshot, is repeatable and cannot be changed", async () => {
  const who = await estimable("est");
  await who.state(true);
  await snapshot(who);
  assert.equal((await cbam(who)).estimate, null);
  assert.equal((await calculate(who)).created, true);
  assert.equal((await calculate(who)).created, false, "same inputs, same row");
  const result = (await cbam(who)).estimate;
  const [row] = result.products;
  assert.deepEqual([row.issues, row.output, row.precursors[0].quantity, row.precursors[0].source], [[], 100, 110, "EU_DEFAULT"]);
  assert.equal(row.see, Number((1.1 * row.precursors[0].value).toFixed(6)));
  assert.ok(result.dataPack.includes("2025/2621"));
  await assert.rejects(query("UPDATE cbam_estimates SET content = '{}' WHERE tenant_id = $1", [who.session.tenantId]), /immutable/);
  const old = (await cbam(who)).snapshots[0].id;
  await assert.rejects(calculate(await member(who, "customer_contrib"), { snapshotId: old }), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(calculate(other, { snapshotId: old }), { code: "RESOURCE_NOT_FOUND" });
  await who.state(false);
  assert.equal((await cbam(who)).snapshots[0].current, false);
  await snapshot(who);
  await assert.rejects(calculate(who, { snapshotId: old }), { code: "REVISION_CONFLICT" });
  await calculate(who);
  const blocked = (await cbam(who)).estimate.products[0];
  assert.deepEqual([blocked.see, blocked.issues.map((issue) => issue.code)], [null, ["FUEL_STATUS_UNKNOWN"]]);
});

test("a no-fuel statement is for one year and never beside fuel data", async () => {
  const who = await estimable("nofuel");
  await who.state(true);
  const facility = async () => (await db.portalWorkspace(who.session)).records.find((item) => item.id === who.site.id);
  assert.equal((await facility()).noFuelYear, 2026);
  await db.updatePortalProjectRecord(who.session, { recordId: who.site.id, kind: "facility", record: { name: "一厂", location: "北京" } });
  assert.equal((await facility()).noFuelYear, 2026, "an ordinary edit keeps it");
  await assert.rejects(db.updatePortalProjectRecord(who.session, { recordId: who.site.id, kind: "facility", record: { name: "一厂", location: "上海", noFuel: "yes" } }), { code: "VALIDATION_FAILED" });
  const gas = await uploadTo(who, who.gasRequest);
  await db.enterManualUsage(who.session, entry(gas));
  await decide(who, (await usage(who)).candidates[0], "confirm");
  await snapshot(who);
  await calculate(who);
  assert.deepEqual((await cbam(who)).estimate.products[0].issues.map((issue) => issue.code), ["FUEL_CONTRADICTION"], "unbound fuel data counts too");
  await who.state(false);
  await assert.rejects(who.state(true), { code: "VALIDATION_FAILED" });
});

test("resale goods have no precursors and are not made here", async () => {
  const who = await roller("resale");
  const base = { name: "外购钢板", cnCode: "72085120", variant: "转售", origin: "RESALE" };
  await assert.rejects(db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "product", record: { ...base, precursors: [BILLET] } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "product", record: { ...base, origin: "OTHER" } }), { code: "VALIDATION_FAILED" });
  const resale = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "product", record: base });
  await assert.rejects(db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: resale.id, facilityId: who.site.id } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", origin: "RESALE", precursors: [] } }), { code: "VALIDATION_FAILED" });
  await db.updatePortalProjectRecord(who.session, { recordId: resale.id, kind: "product", record: { name: "外购钢板二", cnCode: "72085120" } });
  assert.equal((await db.portalWorkspace(who.session)).records.find((item) => item.id === resale.id).origin, "RESALE");
});

test("the mill distinguishes precursors and may be the company a document names", async () => {
  const who = await roller("mill");
  const milled = { ...BILLET, producer: "丙贸易" };
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120", precursors: [milled, BILLET] } });
  await precursorFile(who, "GOODS_RECEIPT");
  await processExtractionJob(db, store, extractor(receipts, { tenants: [who.slug] }));
  const list = (await usage(who)).candidates.sort((a, b) => a.documentRef.localeCompare(b.documentRef));
  assert.equal(list[0].precursor, null, "the trader alone does not tell the mill");
  assert.equal(list[1].precursor.producer, "丙贸易");
  await decide(who, list[1], "confirm");
  await assert.rejects(decide(who, list[0], "confirm", { precursor: { ...BILLET, producer: "丁" } }), { code: "VALIDATION_FAILED" });
  await decide(who, list[0], "confirm", { precursor: milled });
});

test("the workspace API runs an estimate with the published tables", async () => {
  const who = await estimable("estapi");
  await who.state(true);
  await snapshot(who);
  process.env.PORTAL_AUTH_ENABLED = "1";
  const { default: handler } = await import("../../../api/portal-workspace.js");
  const account = (await query("SELECT email FROM users WHERE id = $1", [who.session.userId]))[0];
  const { token } = await db.authenticatePortal({ email: account.email, password });
  const call = async (method, body) => {
    const result = { statusCode: 200, setHeader() {}, end(value) { this.body = value; }, status(value) { this.statusCode = value; return this; }, json(value) { this.body = JSON.stringify(value); return this; } };
    await handler({ method, headers: { authorization: `Bearer ${token}` }, body }, result);
    return { status: result.statusCode, data: JSON.parse(result.body).data };
  };
  const body = { operation: "create_cbam_estimate", snapshotId: (await cbam(who)).snapshots[0].id };
  assert.deepEqual([(await call("PUT", body)).status, (await call("PUT", body)).status, (await call("PUT", { ...body, snapshotId: "x" })).status], [201, 200, 400]);
  assert.ok((await call("GET")).data.cbam[0].estimate.products[0].see > 0);
});

// Work done by contractors.
const COAT = { step: "COATING", contractor: "丁喷涂厂", energy: "NATURAL_GAS" };
async function coater(slug) {
  const who = await estimable(slug);
  await who.state(true);
  await outsource(who, [COAT, { step: "PLATING", contractor: "戊电镀厂", energy: "NATURAL_GAS" }]);
  const requestId = await who.request("OUTSOURCED_GAS_NM3");
  const file = (declared, options = {}) => upload({ ...who, materialRequestId: requestId }, TEXT, { declared, ...options });
  const gas = (evidence, extra = {}) => entry(evidence, { value: "500", unit: "Nm3", productRecordId: who.steel.id, outputBasis: "BATCH_METERED", outsourcedStep: { step: "COATING", contractor: "丁喷涂厂" }, periodStart: "2026-01-01", periodEnd: "2026-06-30", ...extra });
  return { ...who, file, gas };
}
const sharing = (support, extra = {}) => ({ outputBasis: "SHARE_ALLOCATED", allocation: { totalBase: "3", ownBase: "1", baseUnit: "PIECES", evidenceId: support.id, ...extra } });

test("an outsourced statement survives plain edits but not another product or facility", async () => {
  const who = await estimable("outs");
  const link = async () => (await db.portalWorkspace(who.session)).records.find((item) => item.kind === "production_link" && item.facilityId === who.site.id);
  assert.deepEqual((await link()).outsourced, []);
  await outsource(who, [COAT]);
  await outsource(who, undefined);
  assert.deepEqual((await link()).outsourced, [COAT]);
  for (const bad of [[{ ...COAT, step: "toString" }], [{ ...COAT, energy: "X" }], [{ ...COAT, contractor: "" }], [COAT, COAT], "x"]) await assert.rejects(outsource(who, bad), { code: "VALIDATION_FAILED" });
  const site2 = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "facility", record: { name: "二厂", location: "苏州" } });
  await db.updatePortalProjectRecord(who.session, { recordId: (await link()).id, kind: "production_link", record: { productId: who.steel.id, facilityId: site2.id } });
  const moved = (await db.portalWorkspace(who.session)).records.find((item) => item.kind === "production_link" && item.facilityId === site2.id);
  assert.equal(moved.outsourced, undefined);
});

test("contractor gas belongs to a declared gas step and an allocated share is worked out exactly", async () => {
  const who = await coater("coat");
  const batch = await who.file("CONTRACTOR_BATCH_RECORD");
  const letter = await who.file("CONTRACTOR_CONFIRMATION");
  const bill = await who.file("ENERGY_INVOICE");
  for (const bad of [who.gas(batch, { outsourcedStep: null }), who.gas(batch, { outsourcedStep: { step: "PLATING", contractor: "戊电镀厂" } }), who.gas(batch, { outsourcedStep: { step: "COATING", contractor: "别家" } }), who.gas(batch, { productRecordId: who.wire.id }),
    who.gas(batch, { productRecordId: null }), who.gas(batch, sharing(bill)), who.gas(batch, { allocation: sharing(bill).allocation }), who.gas(letter), who.gas(letter, { outputBasis: "SHARE_ALLOCATED" }), who.gas(letter, sharing(batch)), who.gas(letter, sharing({ id: "x" })),
    who.gas(letter, sharing(bill, { ownBase: "4" })), who.gas(letter, sharing(bill, { ownBase: "0" })), who.gas(letter, sharing(bill, { baseUnit: "TON" })), who.gas(bill), who.gas(batch, { periodStart: "2025-12-31" }), who.gas(batch, { unit: "t" })]) {
    await assert.rejects(db.enterManualUsage(who.session, bad), { code: "VALIDATION_FAILED" });
  }
  const gasFile = await uploadTo(who, who.gasRequest);
  await assert.rejects(db.enterManualUsage(who.session, entry(gasFile, { outsourcedStep: COAT })), { code: "VALIDATION_FAILED" });
  await db.enterManualUsage(who.session, who.gas(letter, { value: "0.1", unit: "万Nm3", ...sharing(bill) }));
  const [candidate] = (await usage(who)).candidates;
  assert.deepEqual([candidate.value, candidate.outsourcedStep.contractor, candidate.sourceLocators.allocation.ownBase], ["333.333333", "丁喷涂厂", "1"]);
  const { fact } = await decide(who, candidate, "confirm");
  await db.enterManualUsage(who.session, who.gas(batch));
  assert.deepEqual((await usage(who)).candidates[0].conflictingFactIds, [], "another basis is a separate fact");
  await bind(who, fact);
  await snapshot(who);
  await calculate(who);
  const row = (await cbam(who)).estimate.products[0];
  assert.equal(row.see, null);
  assert.ok(row.issues.some((issue) => issue.code === "OUTSOURCED_FACTOR_NOT_APPROVED"));
  assert.equal((await query("SELECT usage_purpose FROM service_asset_bindings WHERE fact_id = $1", [fact.id]))[0].usage_purpose, "OUTSOURCED_FUEL");
  await who.file("ENERGY_INVOICE", { supersedes: bill.id });
  assert.deepEqual((await cbam(who)).blockers, ["ALLOCATION_OUTDATED"]);
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
});

test("two products may not claim more than one contractor bill", async () => {
  const who = await coater("overshare");
  await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: who.wire.id, facilityId: who.site.id, outsourced: [COAT] } });
  const letter = await who.file("CONTRACTOR_CONFIRMATION");
  const bill = await who.file("ENERGY_INVOICE");
  const claim = async (product, ownBase, extra = {}) => {
    await db.enterManualUsage(who.session, who.gas(letter, { value: "900", productRecordId: product.id, ...sharing(bill, { ownBase }), ...extra }));
    return bind(who, (await decide(who, (await usage(who)).candidates[0], "confirm")).fact);
  };
  await claim(who.steel, "2");
  const second = await claim(who.wire, "2");
  assert.ok((await cbam(who)).blockers.includes("OUTSOURCED_OVER_ALLOCATED"));
  await assert.rejects(snapshot(who), /合计超过外协厂总量/);
  await db.withdrawCbamBinding(who.session, { bindingId: second.bindingId });
  assert.ok(!(await cbam(who)).blockers.includes("OUTSOURCED_OVER_ALLOCATED"));
});

test("gas of a step that is no longer declared cannot be confirmed or locked", async () => {
  const who = await coater("coatgone");
  const batch = await who.file("CONTRACTOR_BATCH_RECORD");
  await db.enterManualUsage(who.session, who.gas(batch));
  await db.enterManualUsage(who.session, who.gas(batch, { periodStart: "2026-07-01", periodEnd: "2026-12-31" }));
  const [first, second] = (await usage(who)).candidates;
  await bind(who, (await decide(who, first, "confirm")).fact);
  await outsource(who, [{ ...COAT, energy: "ELECTRIC" }]);
  await assert.rejects(decide(who, second, "confirm"), { code: "VALIDATION_FAILED" });
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED" });
});

test("a gas step without data is a named gap, and plating or electric steps do not stop the number", async () => {
  const who = await coater("gap");
  await snapshot(who);
  await calculate(who);
  assert.deepEqual((await cbam(who)).estimate.products[0].issues.map((issue) => issue.code), ["OUTSOURCED_GAP"]);
  await outsource(who, [{ ...COAT, energy: "ELECTRIC" }, { step: "PLATING", contractor: "戊电镀厂", energy: "UNKNOWN" }]);
  await snapshot(who);
  await calculate(who);
  assert.ok((await cbam(who)).estimate.products[0].see > 0);
});

test("an assigned expert signs or returns the latest estimate, and nobody else can", async () => {
  const who = await estimable("review");
  await who.state(true);
  await snapshot(who);
  await calculate(who);
  const staffPassword = `Expert-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `expert-${suffix}@lumino.tech:${staffPassword}:expert:王晨,other-${suffix}@lumino.tech:${staffPassword}:expert:李专家,ops-${suffix}@lumino.tech:${staffPassword}:ops:林晓`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const staff = async (email) => db.resolveExpertSession((await db.authenticateStaff({ email, password: staffPassword })).token);
  const expert = await staff(`expert-${suffix}@lumino.tech`);
  assert.equal(await staff(`ops-${suffix}@lumino.tech`), null, "operations staff do not review");
  const projectId = (await cbam(who)).project.id;

  // Nothing is visible until the project is assigned.
  assert.deepEqual(await db.listExpertProjects(expert), []);
  await assert.rejects(db.expertProject(expert, projectId), { code: "RESOURCE_NOT_FOUND" });
  await db.assignExpert({ staffEmail: `expert-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  assert.equal((await db.listExpertProjects(expert))[0].projectId, projectId);
  const detail = await db.expertProject(expert, projectId);
  assert.ok(detail.cbam.estimate.products.length);
  assert.ok(detail.scope.counts.products >= 1);
  // Each value used this year carries where it came from, and its original can be opened (and is recorded).
  assert.equal(detail.facts.length, detail.cbam.bindings.length);
  const withFile = detail.facts.find((fact) => fact.evidenceId);
  assert.ok(withFile && withFile.filename && withFile.confirmedBy, "facts name their file and confirmer");
  const original = await db.expertEvidence(expert, withFile.evidenceId, "req-test");
  assert.equal(original.id, withFile.evidenceId);
  assert.equal((await query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'expert.evidence.download' AND entity_id = $1", [withFile.evidenceId]))[0].n, 1);
  const unassigned = await staff(`other-${suffix}@lumino.tech`);
  await assert.rejects(db.expertEvidence(unassigned, withFile.evidenceId), { code: "RESOURCE_NOT_FOUND" }, "an expert not assigned cannot open the file");
  await assert.rejects(db.reviewEstimate(expert, { projectId, snapshotId: (await cbam(who)).snapshots[0].id,
    estimateSha256: (await cbam(who)).estimate.sha256, decision: "APPROVED" }), { code: "CAPABILITY_FORBIDDEN" }, "preparer cannot self-sign without reviewer role");
  const reviewer = await grantReviewer(unassigned, projectId);
  await assert.rejects(db.reviewEstimate(reviewer, { projectId, snapshotId: (await cbam(who)).snapshots[0].id,
    estimateSha256: (await cbam(who)).estimate.sha256, decision: "APPROVED" }), { code: "VALIDATION_FAILED" }, "review requires preparer submission");
  await submitEstimate(who, expert, reviewer);

  const state = await cbam(who);
  const target = { projectId, snapshotId: state.snapshots[0].id, estimateSha256: state.estimate.sha256 };
  await assert.rejects(db.reviewEstimate(reviewer, { ...target, decision: "RETURNED", comment: "" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.reviewEstimate(reviewer, { ...target, estimateSha256: "0".repeat(64), decision: "APPROVED" }), { code: "CONFLICT" });
  // Lumino publishes a revised plan the customer has not signed: no signature until it is, a return still goes.
  await query(`INSERT INTO monitoring_plans (tenant_id, project_id, revision, scope_sha256, content, content_sha256, status, prepared_by, published_by, published_at)
    SELECT tenant_id, project_id, revision + 1, scope_sha256, content, content_sha256, 'PUBLISHED', prepared_by, prepared_by, now() FROM monitoring_plans
    WHERE project_id = $1 ORDER BY revision DESC LIMIT 1`, [projectId]);
  await assert.rejects(db.reviewEstimate(reviewer, { ...target, decision: "APPROVED" }), { code: "VALIDATION_FAILED", message: /监测计划/ });
  await signedPlan(projectId, expert.userId);
  await db.reviewEstimate(reviewer, { ...target, decision: "RETURNED", comment: "请补充钢坯供应商声明" });
  await assert.rejects(db.cbamDeliverable(who.session, { projectId }), { code: "VALIDATION_FAILED" }, "returned estimates are not delivered");
  assert.deepEqual((await cbam(who)).review, { ...(await cbam(who)).review, decision: "RETURNED", reviewer: "李专家", comment: "请补充钢坯供应商声明", independentReview: true, current: true });
  await assert.rejects(db.reviewEstimate(reviewer, { ...target, decision: "APPROVED" }), { code: "CONFLICT" });
  await assert.rejects(query("UPDATE cbam_reviews SET decision = 'APPROVED'"), /immutable/);

  // The customer changes the inputs: the old review no longer covers them.
  await who.state(false);
  await who.state(true);
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product", record: { name: "热轧钢板（卷）", cnCode: "72085120", precursors: [BILLET] } });
  await snapshot(who);
  assert.equal((await cbam(who)).review.current, false);
  await assert.rejects(db.reviewEstimate(reviewer, { ...target, snapshotId: (await cbam(who)).snapshots[0].id, decision: "APPROVED" }), { code: "VALIDATION_FAILED" });
  await calculate(who);
  const latest = await cbam(who);
  await submitEstimate(who, expert, reviewer);
  await db.reviewEstimate(reviewer, { projectId, snapshotId: latest.snapshots[0].id, estimateSha256: latest.estimate.sha256, decision: "APPROVED" });
  assert.deepEqual([(await cbam(who)).review.decision, (await cbam(who)).review.current], ["APPROVED", true]);
  const actions = (await query("SELECT action FROM audit_events WHERE tenant_id = $1 AND action LIKE 'portal.cbam.review.%' ORDER BY id", [who.session.tenantId])).map((row) => row.action);
  assert.deepEqual(actions, ["portal.cbam.review.return", "portal.cbam.review.approve"]);

  // The signed estimate's deliverable: the same file every time, readable, matching the estimate.
  const { parseXlsx } = require("../evidence-xlsx.js");
  const file = await db.cbamDeliverable(who.session, { projectId });
  assert.ok(file.filename.endsWith(`快照第${latest.snapshots[0].revision}版.xlsx`));
  assert.ok(file.bytes.equals((await db.cbamDeliverable(who.session, { projectId })).bytes));
  assert.ok(file.bytes.equals((await db.cbamDeliverable(expert, { projectId, asExpert: true })).bytes));
  const book = parseXlsx(file.bytes);
  assert.deepEqual(book.sheets.map((sheet) => sheet.name), ["说明", "产品汇总", "前体", "外协工序", "计算底稿-输入", "年度范围"]);
  const cells = (name) => book.sheets.find((sheet) => sheet.name === name).rows.map((row) => row.cells.map((cell) => cell.text));
  assert.ok(cells("说明").some((row) => row[0] === "专家复核" && row[1].startsWith("李专家 · 独立复核 · 复核通过并签字") && row[1].endsWith("（北京时间）")));
  assert.ok(cells("说明").some((row) => row[0] === "企业批准" && row[1] === "尚未经企业批准，仅供审阅，请勿发给进口商"));
  const summary = cells("产品汇总");
  const product = latest.estimate.products[0];
  assert.equal(Number(book.sheets.find((sheet) => sheet.name === "产品汇总").rows[1].cells.find((cell) => cell.col === "J")?.text), product.see);
  assert.equal(summary[1][2], "72085120");
  assert.equal(cells("计算底稿-输入").length - 1, latest.bindings.length);
  await assert.rejects(db.cbamDeliverable((await member(who, "customer_contrib")).session, { projectId }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.cbamDeliverable(other.session, { projectId }), { code: "RESOURCE_NOT_FOUND" });
  assert.equal((await query("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id = $1 AND action = 'portal.cbam.deliverable.download'", [who.session.tenantId]))[0].n, 3);
});

test("expert asks for one material, customer links its original, and default paths need a named second review", async () => {
  const who = await estimable("judgement");
  await who.state(true);
  await snapshot(who);
  await calculate(who);
  const staffPassword = `Judgement-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `judgement-expert-${suffix}@lumino.tech:${staffPassword}:expert:制备专家,judgement-reviewer-${suffix}@lumino.tech:${staffPassword}:expert:复核专家`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const staff = async (email) => db.resolveExpertSession((await db.authenticateStaff({ email, password: staffPassword })).token);
  const expert = await staff(`judgement-expert-${suffix}@lumino.tech`);
  const reviewer = await grantReviewer(await staff(`judgement-reviewer-${suffix}@lumino.tech`), who.project.id);
  const outsider = await staff(`judgement-reviewer-${suffix}@lumino.tech`);
  await db.assignExpert({ staffEmail: `judgement-expert-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  const target = { projectId: who.project.id, snapshotId: (await cbam(who)).snapshots[0].id,
    estimateSha256: (await cbam(who)).estimate.sha256 };
  const [product] = (await cbam(who)).estimate.products;
  await assert.rejects(db.prepareEstimate(expert, target), { code: "VALIDATION_FAILED", message: /前体默认值/ });
  await assert.rejects(db.askForMaterial(outsider, { projectId: who.project.id, materialRequestId: who.outputRequest, question: "请补充产量原件" }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.askForMaterial(expert, { projectId: who.project.id, materialRequestId: other.materialRequestId, question: "请补充产量原件" }), { code: "RESOURCE_NOT_FOUND" });
  const asked = await db.askForMaterial(expert, { projectId: who.project.id, materialRequestId: who.outputRequest, question: "请补充产量原件并说明生产期间" });
  const contributor = await member(who, "customer_contrib");
  assert.deepEqual((await db.portalExpertJudgements(contributor.session)).questions, []);
  await assert.rejects(db.answerMaterialQuestion(contributor.session, { projectId: who.project.id, questionId: asked.id, text: "已补充原件" }), { code: "RESOURCE_NOT_FOUND" });
  await db.assignPortalMaterialRequest(who.session, { materialRequestId: who.outputRequest, assigneeUserId: contributor.session.userId });
  assert.equal((await db.portalExpertJudgements(contributor.session)).questions[0].id, asked.id);
  assert.deepEqual((await db.portalExpertJudgements(contributor.session)).defaultPaths, []);
  const source = await uploadTo(who, who.outputRequest);
  const precursorFile = await uploadTo(who, who.precursorRequest);
  await assert.rejects(db.answerMaterialQuestion(who.session, { projectId: who.project.id, questionId: asked.id, text: "请见原件", evidenceId: precursorFile.id }), { code: "RESOURCE_NOT_FOUND" });
  await db.answerMaterialQuestion(who.session, { projectId: who.project.id, questionId: asked.id, text: "已补充产量原件，覆盖全年", evidenceId: source.id });
  assert.equal((await db.expertJudgements(expert, who.project.id)).questions[0].status, "ANSWERED");
  assert.equal((await db.listExpertProjects(expert)).find((item) => item.projectId === who.project.id && item.assignmentRole === "EXPERT").attention, "MATERIAL_ANSWER");
  await db.closeMaterialQuestion(expert, { projectId: who.project.id, questionId: asked.id, text: "已核对原件和期间" });
  const planQuestion = await db.askForMaterial(expert, { projectId: who.project.id, materialRequestId: who.outputRequest,
    question: "【监测计划·第1版·14章】请确认前体供应商声明与本产品的对应关系。" });
  await db.answerMaterialQuestion(who.session, { projectId: who.project.id, questionId: planQuestion.id,
    text: "该声明对应本产品，已关联此前上传的供应商文件。", evidenceId: precursorFile.id });
  await db.closeMaterialQuestion(expert, { projectId: who.project.id, questionId: planQuestion.id, text: "已核对供应商文件的对应关系。" });
  assert.equal((await db.portalExpertJudgements(who.session)).questions[0].status, "CLOSED");
  assert.deepEqual((await db.portalExpertJudgements(other.session)).questions, []);
  await assert.rejects(db.answerMaterialQuestion(who.session, { projectId: who.project.id, questionId: asked.id, text: "再次回复" }), { code: "CONFLICT" });
  const line = { ...target, productRecordId: product.productRecordId, facilityRecordId: product.facilityRecordId, precursorIndex: 0 };
  await assert.rejects(db.proposeDefaultPath(expert, { ...line, reason: "太短" }), { code: "VALIDATION_FAILED" });
  const first = await db.proposeDefaultPath(expert, { ...line, reason: "供应商声明尚未取得，使用官方默认值进行本版测算" });
  assert.equal((await db.listExpertProjects(reviewer)).find((item) => item.projectId === who.project.id && item.assignmentRole === "REVIEWER").attention, "DEFAULT_REVIEW");
  await assert.rejects(db.prepareEstimate(expert, target), { code: "VALIDATION_FAILED", message: /前体默认值/ });
  await assert.rejects(db.reviewDefaultPath(expert, { projectId: who.project.id, proposalId: first.id, decision: "APPROVED" }), { code: "CAPABILITY_FORBIDDEN" });
  await db.reviewDefaultPath(reviewer, { projectId: who.project.id, proposalId: first.id, decision: "RETURNED", note: "请写明索取供应商声明的情况" });
  const second = await db.proposeDefaultPath(expert, { ...line, reason: "已向供应商索取排放声明，但本版尚未取得经核查的有效声明" });
  await db.reviewDefaultPath(reviewer, { projectId: who.project.id, proposalId: second.id, decision: "APPROVED", note: "同意本版采用默认值" });
  await assert.rejects(query("UPDATE cbam_default_path_proposals SET reason = '改写' WHERE id = $1", [second.id]), /immutable/);
  assert.equal((await db.portalExpertJudgements(who.session)).defaultPaths[0].decision, "APPROVED");
  assert.equal((await db.expertJudgements(expert, who.project.id)).defaultPaths[0].reviewedBy, "复核专家");
  process.env.PORTAL_AUTH_ENABLED = "1";
  const { default: workspaceHandler } = await import("../../../api/portal-workspace.js");
  const email = (await query("SELECT email FROM users WHERE id = $1", [who.session.userId]))[0].email;
  const customerToken = (await db.authenticatePortal({ email, password })).token;
  const expertToken = (await db.authenticateStaff({ email: `judgement-expert-${suffix}@lumino.tech`, password: staffPassword })).token;
  const api = async (token, query = {}) => {
    const response = { statusCode: 200, setHeader() {}, end(value) { this.body = value; }, status(value) { this.statusCode = value; return this; } };
    await workspaceHandler({ method: "GET", headers: { authorization: `Bearer ${token}` }, query }, response);
    return { status: response.statusCode, data: JSON.parse(response.body).data };
  };
  assert.equal((await api(customerToken)).data.questions[0].status, "CLOSED");
  assert.equal((await api(customerToken)).data.defaultPaths[0].decision, "APPROVED");
  assert.equal((await api(expertToken, { as: "expert", projectId: who.project.id })).data.materialRequests.some((item) => item.id === who.outputRequest), true);
  // Every default path is reviewed, but the customer has not signed the monitoring plan.
  await assert.rejects(db.prepareEstimate(expert, target), { code: "VALIDATION_FAILED", message: /监测计划/ });
  await signedPlan(target.projectId, expert.userId);
  await db.prepareEstimate(expert, target);
  await who.state(false);
  await assert.rejects(db.proposeDefaultPath(expert, { ...line, reason: "旧快照不能再接受新的默认值判断" }), { code: "CONFLICT" });
});

test("a shipment pins a reviewed full-year intensity only after named batch applicability confirmation", async () => {
  const who = await estimable("ship-emission", true);
  await who.state(true);
  await snapshot(who);
  await calculate(who);
  const projectId = who.project.id;
  const before = await cbam(who);
  const calculated = before.estimate.products.find((item) => item.productRecordId === who.steel.id);
  assert.equal(calculated.fullYear, true);
  assert.ok(calculated.see > 0);

  const staffPassword = `Ship-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `ship-expert-${suffix}@lumino.tech:${staffPassword}:expert:王专家,ship-reviewer-${suffix}@lumino.tech:${staffPassword}:expert:李专家`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const staff = async (email) => db.resolveExpertSession((await db.authenticateStaff({ email, password: staffPassword })).token);
  const expert = await staff(`ship-expert-${suffix}@lumino.tech`);
  const reviewer = await grantReviewer(await staff(`ship-reviewer-${suffix}@lumino.tech`), projectId);
  await db.assignExpert({ staffEmail: `ship-expert-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  await submitEstimate(who, expert, reviewer);
  await db.reviewEstimate(reviewer, { projectId, snapshotId: before.snapshots[0].id,
    estimateSha256: before.estimate.sha256, decision: "APPROVED" });

  const importer = await db.addImporter(who.session, { projectId, name: "Importer GmbH" });
  const shipment = await db.addExportShipment(who.session, { projectId, importerId: importer.id,
    productId: who.steel.id, shippedOn: "2026-06-12", quantityT: "12.500", sourceRef: "SHIP-001" });
  await db.assignShipmentProduction(who.session, { shipmentId: shipment.id, facilityId: who.site.id, expectedRevision: 0 });
  const request = await db.createPortalMaterialRequest(who.session, { projectId, facilityId: who.site.id,
    dataItemCode: "SCOPE_DOCUMENTS" });
  const source = await upload({ ...who, materialRequestId: request.record.id },
    "批次 B-204 于 2026-05-20 生产，发运单 SHIP-001", { declared: "PRODUCTION_RECORD" });
  await db.assignShipmentReportingPeriod(who.session, { shipmentId: shipment.id, evidenceId: source.id,
    productionOn: "2026-05-20", sourceLocator: "第 1 行", sourceQuote: "批次 B-204 于 2026-05-20 生产",
    batchRef: "B-204", traceabilityNote: "批次 B-204 对应发运单 SHIP-001", expectedRevision: 0 });
  const duringYear = (await db.listShipmentEmissions(who.session, { asOf: "2026-12-30" }))
    .find((item) => item.shipmentId === shipment.id);
  assert.match(duringYear.candidate.reason, /生产年度尚未结束/);
  const future = { asOf: "2027-03-02" };
  const pending = (await db.listShipmentEmissions(who.session, future)).find((item) => item.shipmentId === shipment.id);
  assert.equal(pending.candidate.see, calculated.see);
  assert.equal(pending.decision, null);
  const note = "批次 B-204 使用本年度一厂相同生产工艺和原料，适用专家批准的年度平均强度";
  await assert.rejects(db.confirmShipmentEmission(other.session, { shipmentId: shipment.id,
    applicabilityNote: note, expectedRevision: 0 }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.confirmShipmentEmission(who.session, { shipmentId: shipment.id,
    applicabilityNote: note, expectedRevision: 0 }, { asOf: "2026-12-30" }), { code: "VALIDATION_FAILED" });
  const first = await db.confirmShipmentEmission(who.session, { shipmentId: shipment.id,
    applicabilityNote: note, expectedRevision: 0 }, future);
  assert.equal(first.revision, 1);
  assert.equal(Number(first.embeddedTco2e), Number((calculated.see * 12.5).toFixed(6)));
  const decided = (await db.listShipmentEmissions(who.session, future)).find((item) => item.shipmentId === shipment.id);
  assert.deepEqual([decided.decision.current, decided.decision.confirmedBy], [true, "负责人"]);
  await assert.rejects(db.confirmShipmentEmission(who.session, { shipmentId: shipment.id,
    applicabilityNote: `${note}。`, expectedRevision: 0 }, future), { code: "REVISION_CONFLICT" });

  const customs = await upload({ ...who, materialRequestId: request.record.id },
    "出口报关单 SHIP-001，CN 72085120，12.500 吨", { declared: "CUSTOMS_EXPORT" });
  await db.reviewShipmentEvidence(who.session, { shipmentId: shipment.id, evidenceId: customs.id,
    sourceLocator: "第 1 行", observedRef: "SHIP-001", observedCnCode: "72085120",
    observedQuantity: "12.500", observedUnit: "T" });
  const pack = await db.createQuarterExportPack(who.session, { projectId, importerId: importer.id, quarter: 2 }, future);
  const current = (await db.listQuarterExportPacks(who.session, future)).find((item) => item.versionId === pack.id);
  assert.deepEqual([current.summary.status, current.summary.emissionConfirmedCount,
    Number(current.summary.embeddedTco2e), current.current],
  ["QUARTER_DATA_READY", 1, Number(first.embeddedTco2e), true]);
  const file = await db.quarterExportPackFile(who.session, { versionId: pack.id });
  assert.match(file.filename, /CBAM季度数据包/);
  const book = require("../evidence-xlsx.js").parseXlsx(file.bytes);
  const lines = book.sheets.find((item) => item.name === "发运与出处").rows.map((line) => line.cells.map((cell) => cell.text));
  assert.equal(Number(lines[1][28]), Number(first.embeddedTco2e));
  const transfer = { projectId, importerId: importer.id, quarter: 2, versionId: pack.id,
    recipient: "Anna Buyer", recipientContact: "anna@importer.example", channel: "EMAIL",
    deliveryRef: "message-2027-001", sharedAt: new Date().toISOString() };
  await assert.rejects(db.recordQuarterPacketShare(other.session, transfer, future), { code: "RESOURCE_NOT_FOUND" });
  const share = await db.recordQuarterPacketShare(who.session, transfer, future);
  assert.equal(share.created, true);
  assert.deepEqual(await db.recordQuarterPacketShare(who.session, transfer, future), { id: share.id, created: false });
  await assert.rejects(db.recordQuarterPacketShare(who.session, { ...transfer,
    recipient: "Different Buyer" }, future), { code: "REVISION_CONFLICT" });
  const shared = await db.listQuarterPacketShares(who.session);
  assert.deepEqual([shared.find((row) => row.id === share.id)?.versionId,
    shared.find((row) => row.id === share.id)?.recordedBy], [pack.id, "负责人"]);
  assert.deepEqual(await db.listQuarterPacketShares(other.session), []);
  await assert.rejects(db.withClient((client) => client.query(
    "UPDATE cbam_quarter_packet_shares SET recipient = 'Changed' WHERE id = $1", [share.id],
  )), /immutable/, "a recorded transfer cannot be rewritten");

  await assert.rejects(db.issueImporterPacketLink(other.session, { shareId: share.id }, future),
    { code: "RESOURCE_NOT_FOUND" });
  const firstInvite = await db.issueImporterPacketLink(who.session, { shareId: share.id }, future);
  const invite = await db.issueImporterPacketLink(who.session, { shareId: share.id }, future);
  await assert.rejects(db.redeemImporterPacketLink({ token: firstInvite.token,
    email: "anna@importer.example", name: "Anna Buyer" }, future), { code: "RESOURCE_NOT_FOUND" },
  "reissuing revokes the old link");
  await assert.rejects(db.redeemImporterPacketLink({ token: invite.token,
    email: "other@importer.example", name: "Anna Buyer" }, future), { code: "RESOURCE_NOT_FOUND" });
  const external = await db.redeemImporterPacketLink({ token: invite.token,
    email: "anna@importer.example", name: "Anna Buyer" }, future);
  await assert.rejects(db.redeemImporterPacketLink({ token: invite.token,
    email: "anna@importer.example", name: "Anna Buyer" }, future), { code: "RESOURCE_NOT_FOUND" },
  "one-time invitation cannot be redeemed twice");
  assert.equal((await db.importerPacketView(external.token, future)).sha256, current.sha256);
  await assert.rejects(db.importerPacketView("invalid"), { code: "AUTH_REQUIRED" });
  assert.equal((await db.importerPacketFile(external.token)).bytes.equals(file.bytes), true,
    "the external recipient downloads only the pinned packet version");
  await assert.rejects(db.confirmImporterPacketReceipt(external.token, { accepted: false }, future),
    { code: "VALIDATION_FAILED" });
  const directReceipt = await db.confirmImporterPacketReceipt(external.token, { accepted: true }, future);
  assert.equal(directReceipt.created, true);
  assert.deepEqual(await db.confirmImporterPacketReceipt(external.token, { accepted: true }, future),
    { id: directReceipt.id, created: false });
  assert.equal((await db.listImporterPacketReceipts(who.session))[0].versionId, pack.id);
  assert.deepEqual(await db.listImporterPacketReceipts(other.session), []);
  assert.equal((await db.importerPacketView(external.token, future)).receipt.id, directReceipt.id);
  await assert.rejects(db.withClient((client) => client.query(
    "UPDATE cbam_importer_packet_receipts SET recipient_name = 'Changed' WHERE id = $1", [directReceipt.id],
  )), /immutable/);
  const secondShare = await db.recordQuarterPacketShare(who.session,
    { ...transfer, deliveryRef: "message-2027-003" }, future);
  const secondInvite = await db.issueImporterPacketLink(who.session, { shareId: secondShare.id }, future);
  const secondSession = await db.redeemImporterPacketLink({ token: secondInvite.token,
    email: "anna@importer.example", name: "Anna Buyer" }, future);
  const rotatedInvite = await db.issueImporterPacketLink(who.session, { shareId: secondShare.id }, future);
  await assert.rejects(db.importerPacketView(secondSession.token, future), { code: "AUTH_REQUIRED" },
  "reissuing also revokes an already redeemed session");

  const claimSource = await upload({ ...who, materialRequestId: request.record.id },
    "Importer acknowledgement for message-2027-001; Anna Buyer received the Q2 packet", { parse: false });
  const claimInput = { projectId, shareId: share.id, evidenceId: claimSource.id,
    sourceLocator: "第 1 行收件确认", sourceQuote: "Anna Buyer received the Q2 packet",
    receivedBy: "Anna Buyer", receivedAt: new Date().toISOString() };
  await assert.rejects(db.recordQuarterPacketReceiptClaim(other.session, claimInput, future), { code: "RESOURCE_NOT_FOUND" });
  const approver = await member(who, "customer_approver");
  await assert.rejects(db.recordQuarterPacketReceiptClaim(approver.session, claimInput, future), { code: "RESOURCE_NOT_FOUND" });
  assert.equal((await db.listQuarterPacketReceiptClaims(approver.session)).length, 0);
  await assert.rejects(db.recordQuarterPacketReceiptClaim(who.session,
    { ...claimInput, receivedAt: "2026-01-01T00:00:00.000Z" }, future), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.recordQuarterPacketReceiptClaim(who.session,
    { ...claimInput, evidenceId: customs.id }, future), { code: "RESOURCE_NOT_FOUND" },
  "a customs document cannot be silently reclassified as importer acknowledgement");
  const receiptClaim = await db.recordQuarterPacketReceiptClaim(who.session, claimInput, future);
  assert.equal(receiptClaim.status, "CUSTOMER_CLAIM_PENDING_IMPORTER_CONFIRMATION");
  const claims = await db.listQuarterPacketReceiptClaims(who.session);
  assert.deepEqual([claims[0].shareId, claims[0].versionId, claims[0].evidenceCurrent,
    claims[0].status], [share.id, pack.id, true, "CUSTOMER_CLAIM_PENDING_IMPORTER_CONFIRMATION"]);
  assert.deepEqual(await db.listQuarterPacketReceiptClaims(other.session), []);
  assert.equal((await db.listQuarterPacketReceiptClaims(approver.session))[0].id, receiptClaim.id);
  await assert.rejects(db.withClient((client) => client.query(
    "UPDATE cbam_quarter_packet_receipt_claims SET received_by = 'Changed' WHERE id = $1", [receiptClaim.id],
  )), /immutable/);
  await db.voidPortalEvidence(who.session, { evidenceId: claimSource.id, reason: "收到更正后的回执" });
  assert.equal((await db.listQuarterPacketReceiptClaims(who.session))[0].evidenceCurrent, false);

  const next = await db.createPortalAnnualProject(who.session, { serviceYear: 2027, confirmedTenantName: "ship-emission" });
  const masterRecords = (await db.portalWorkspace(who.session)).records;
  const masterIds = [who.steel.id, who.site.id].map((id) => masterRecords.find((item) => item.id === id).masterId);
  const reused = await db.reusePortalMasters(who.session, { projectId: next.id, masterIds });
  const nextRecords = (await db.portalWorkspace(who.session)).records.filter((item) => item.projectId === next.id);
  const nextProduct = nextRecords.find((item) => item.kind === "product");
  const nextFacility = nextRecords.find((item) => item.kind === "facility");
  assert.equal(reused.created.length, 2);
  await db.createPortalProjectRecord(who.session, { projectId: next.id, kind: "production_link",
    record: { productId: nextProduct.id, facilityId: nextFacility.id } });
  const nextImporter = await db.addImporter(who.session, { projectId: next.id, name: "Importer 2027 GmbH" });
  // The public ledger rejects future shipments today; this fixture simulates a 2027 import.
  const crossYear = (await query(
    `INSERT INTO cbam_export_shipments (tenant_id, project_id, product_record_id, importer_id,
       shipped_on, quantity_t, source_ref, created_by)
     VALUES ($1,$2,$3,$4,'2027-02-01',1.000,'NEXT-001',$5) RETURNING id`,
    [who.session.tenantId, next.id, nextProduct.id, nextImporter.id, who.session.userId],
  ))[0];
  await db.assignShipmentProduction(who.session, { shipmentId: crossYear.id,
    facilityId: nextFacility.id, expectedRevision: 0 });
  await db.assignShipmentReportingPeriod(who.session, { shipmentId: crossYear.id, evidenceId: source.id,
    productionOn: "2026-05-20", sourceLocator: "第 1 行", sourceQuote: "批次 B-204 于 2026-05-20 生产",
    batchRef: "B-204", traceabilityNote: "2026 生产批次 B-204 留存到 2027 发运单 NEXT-001", expectedRevision: 0 });
  const crossCandidate = (await db.listShipmentEmissions(who.session, future)).find((item) => item.shipmentId === crossYear.id);
  assert.deepEqual([crossCandidate.candidate.sourceProjectId, crossCandidate.candidate.reportingYear,
    crossCandidate.candidate.sourceProductId, crossCandidate.candidate.sourceFacilityId],
  [projectId, 2026, who.steel.id, who.site.id]);
  const crossDecision = await db.confirmShipmentEmission(who.session, { shipmentId: crossYear.id,
    applicabilityNote: "2026 年同一工厂与产品主档的批次 B-204 留存后于 2027 年发运，工艺与年度测算一致",
    expectedRevision: 0 }, future);
  assert.equal(Number(crossDecision.embeddedTco2e), calculated.see);

  await who.state(false);
  assert.equal((await db.listShipmentEmissions(who.session, future)).find((item) => item.shipmentId === shipment.id).decision.current, false,
    "a changed annual source invalidates the shipment's pinned intensity");
  assert.equal((await db.listQuarterExportPacks(who.session, future)).find((item) => item.versionId === pack.id).current, false);
  assert.equal((await db.importerPacketView(external.token, future)).current, false,
    "the old direct receipt remains historical when its packet source changes");
  await assert.rejects(db.redeemImporterPacketLink({ token: rotatedInvite.token,
    email: "anna@importer.example", name: "Anna Buyer" }, future), { code: "VALIDATION_FAILED" },
  "a current invitation cannot be redeemed for a packet whose source became stale");
  await assert.rejects(db.recordQuarterPacketReceiptClaim(who.session,
    { ...claimInput, sourceLocator: "第 2 行收件确认" }, future), { code: "VALIDATION_FAILED" },
  "a stale packet cannot gain a new receipt claim");
  await assert.rejects(db.recordQuarterPacketShare(who.session, { ...transfer,
    deliveryRef: "message-2027-002" }, future), { code: "VALIDATION_FAILED" },
  "a stale packet cannot be newly marked as shared");
  await db.assignShipmentReportingPeriod(who.session, { shipmentId: shipment.id, evidenceId: source.id,
    productionOn: "2026-05-21", sourceLocator: "第 1 行", sourceQuote: "批次 B-204 于 2026-05-21 生产",
    batchRef: "B-204", traceabilityNote: "批次 B-204 对应发运单 SHIP-001", expectedRevision: 1 });
  assert.equal((await db.listShipmentEmissions(who.session, future)).find((item) => item.shipmentId === shipment.id).decision.current, false);
  assert.equal((await db.listQuarterExportPacks(who.session, future)).find((item) => item.versionId === pack.id).current, false);
});

test("verification: invited verifier alone raises and closes findings for the authorized snapshot", async () => {
  const who = await estimable("verify");
  await who.state(true);
  await snapshot(who);
  await calculate(who);
  const staffPassword = `Verify-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `verify-${suffix}@lumino.tech:${staffPassword}:expert:李娜`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const expert = await db.resolveExpertSession((await db.authenticateStaff({ email: `verify-${suffix}@lumino.tech`, password: staffPassword })).token);
  const projectId = (await cbam(who)).project.id;
  await db.assignExpert({ staffEmail: `verify-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  const reviewer = await grantReviewer(expert, projectId);
  const state = async () => (await db.portalVerification(who.session)).find((item) => item.projectId === projectId).case;

  const sign = async () => { await submitEstimate(who, expert, reviewer); const latest = await cbam(who); await db.reviewEstimate(reviewer, { projectId, snapshotId: latest.snapshots[0].id, estimateSha256: latest.estimate.sha256, decision: "APPROVED", samePersonReason: "本次仅一名专家在岗" }); };
  // Only a signed estimate goes to the verifier, and only once the year is covered.
  await assert.rejects(db.openVerification(expert, { projectId, verifier: "某核查机构" }), { code: "VALIDATION_FAILED" });
  await sign();
  await assert.rejects(db.openVerification(expert, { projectId, verifier: "某核查机构" }), { code: "VALIDATION_FAILED", message: /全年/ });
  // The no-fuel statement leaves no gas days to cover; production fills the rest of the year.
  assert.deepEqual((await cbam(who)).coverage.map((line) => line.dataItemCode), ["PRODUCTION_T"]);
  const quarters = [[who.outputRequest, "2026-02-01", "2026-03-31"]];
  for (const [quarter, end] of [[2, "2026-06-30"], [3, "2026-09-30"], [4, "2026-12-31"]]) {
    quarters.push([(await db.createPortalMaterialRequest(who.session, { projectId, facilityId: who.site.id, quarter, dataItemCode: "PRODUCTION_T" })).record.id, `2026-${String(quarter * 3 - 2).padStart(2, "0")}-01`, end]);
  }
  for (const [requestId, periodStart, periodEnd] of quarters) await who.confirm(await uploadTo({ ...who, outputRequest: requestId }, requestId), output({ id: null }, who.steel, { value: "100", periodStart, periodEnd }));
  // The precursor issue covers January only: locked with a stated reason.
  await db.acceptPeriodMismatch(who.session, { projectId, reason: "全年领料汇总单待归档" });
  await snapshot(who);
  await calculate(who);
  await sign();
  // A newer plan revision the customer has not signed yet: nothing to verify against.
  await query(`INSERT INTO monitoring_plans (tenant_id, project_id, revision, scope_sha256, content, content_sha256, status, prepared_by, published_by, published_at)
    SELECT tenant_id, project_id, revision + 1, scope_sha256, content, content_sha256, 'PUBLISHED', prepared_by, prepared_by, now() FROM monitoring_plans
    WHERE project_id = $1 ORDER BY revision DESC LIMIT 1`, [projectId]);
  await assert.rejects(db.openVerification(expert, { projectId, verifier: "某核查机构" }), { code: "VALIDATION_FAILED", message: /监测计划/ });
  await signedPlan(projectId, expert.userId);
  const opened = await db.openVerification(expert, { projectId, verifier: "某核查机构" });
  const signed = await cbam(who);
  await assert.rejects(db.openVerification(expert, { projectId, verifier: "另一家" }), { code: "CONFLICT" });

  await assert.rejects(db.addFinding(expert, { projectId, ref: "X", text: "代录", severity: "RECOMMENDATION" }), { code: "CAPABILITY_FORBIDDEN" });
  const firstInvite = await db.issueVerifierInvite(expert, { projectId, caseId: opened.id, email: "verifier@example.org" });
  await assert.rejects(db.redeemVerifierInvite({ token: firstInvite.token, email: "wrong@example.org", name: "独立核查员" }), { code: "RESOURCE_NOT_FOUND" });
  const firstSession = await db.redeemVerifierInvite({ token: firstInvite.token, email: "verifier@example.org", name: "独立核查员" });
  await assert.rejects(db.redeemVerifierInvite({ token: firstInvite.token, email: "verifier@example.org", name: "独立核查员" }), { code: "RESOURCE_NOT_FOUND" });
  assert.equal((await db.externalVerifierView(firstSession.token)).case.snapshotId, signed.snapshots[0].id);
  process.env.PORTAL_AUTH_ENABLED = "1";
  const { default: verifierHandler } = await import("../../../api/portal-workspace.js");
  const verifierApi = async (method, token, body = null) => {
    const response = { statusCode: 200, setHeader() { return this; }, status(code) { this.statusCode = code; return this; },
      end(value) { this.body = value; return this; } };
    await verifierHandler({ method, query: { external: "verifier" },
      headers: token ? { authorization: `Bearer ${token}` } : {}, body }, response);
    return { status: response.statusCode, body: JSON.parse(response.body) };
  };
  assert.equal((await verifierApi("GET", firstSession.token)).body.data.case.snapshotId, signed.snapshots[0].id);
  assert.equal((await verifierApi("GET", null)).status, 401);
  const secondInvite = await db.issueVerifierInvite(expert, { projectId, caseId: opened.id, email: "second@example.org" });
  await assert.rejects(db.externalVerifierView(firstSession.token), { code: "AUTH_REQUIRED" });
  assert.equal((await verifierApi("GET", firstSession.token)).status, 401);
  const verifier = await db.redeemVerifierInvite({ token: secondInvite.token, email: "second@example.org", name: "独立核查员" });

  const binding = signed.bindings[0];
  assert.equal((await verifierApi("PATCH", verifier.token, { operation: "add_finding", ref: "F-1",
    text: "钢坯领料单与产量期间不一致", severity: "MISSTATEMENT", bindingId: binding.id })).status, 200);
  await db.externalAddFinding(verifier.token, { ref: "F-2", text: "建议补充计量器具校准记录", severity: "RECOMMENDATION" });
  await assert.rejects(db.externalAddFinding(verifier.token, { ref: "F-1", text: "重复编号", severity: "RECOMMENDATION" }), { code: "CONFLICT" });
  await assert.rejects(db.externalAddFinding(verifier.token, { ref: "F-3", text: "不在快照里的数据", severity: "RECOMMENDATION", bindingId: "00000000-0000-4000-8000-000000000000" }), { code: "VALIDATION_FAILED" });
  let current = await state();
  assert.deepEqual(current.findings.map((item) => [item.ref, item.status]), [["F-1", "OPEN"], ["F-2", "OPEN"]]);
  assert.equal(current.findings[0].bindingId, binding.id);
  // The linked value is named, with the original it came from, for the customer and the verifier.
  assert.equal(current.findings[0].binding.bindingId, binding.id);
  assert.ok(current.findings[0].binding.evidenceId && current.findings[0].binding.label && current.findings[0].binding.value, "label, value and original");
  assert.equal(current.findings[1].binding, null);
  const offered = (await db.externalVerifierView(verifier.token)).case.snapshotItems.map((item) => item.bindingId);
  assert.ok(offered.includes(binding.id), "the verifier may choose from the authorised snapshot's values");

  // The customer answers; a contributor may not; Lumino cannot close on behalf of the verifier.
  const [first, second] = current.findings;
  await assert.rejects(db.recordFindingEvent((await member(who, "customer_contrib")).session, { projectId, findingId: first.id, kind: "RESPONSE", text: "说明" }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.recordFindingEvent(who.session, { projectId, findingId: first.id, kind: "CLOSED", text: "自行关闭" }), { code: "VALIDATION_FAILED" });
  await db.recordFindingEvent(who.session, { projectId, findingId: first.id, kind: "RESPONSE", text: "领料单为 2 月，产量覆盖 1–3 月，口径一致" });
  await assert.rejects(db.recordFindingEvent(expert, { projectId, findingId: first.id, kind: "CLOSED", text: "代关", asExpert: true }), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(db.closeVerification(expert, { projectId, conclusion: "VERIFIED", reportRef: "VR-2026-01", reportDate: "2027-03-15" }), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(query(`UPDATE verification_cases SET status = 'CLOSED', conclusion = 'VERIFIED',
    report_ref = 'VR-2026-01', report_date = '2027-03-15', closed_by = $1, closed_at = now() WHERE id = $2`,
  [expert.userId, opened.id]), /verification_cases_external_closure/, "the database also refuses a staff closure");
  await assert.rejects(db.externalCloseVerification(verifier.token, { conclusion: "VERIFIED", reportRef: "VR-2026-01", reportDate: "2027-03-15" }), { code: "VALIDATION_FAILED" });
  for (const item of [first, second]) await db.externalCloseFinding(verifier.token, { findingId: item.id, text: "已核对补充证据并关闭" });
  await assert.rejects(db.recordFindingEvent(who.session, { projectId, findingId: first.id, kind: "RESPONSE", text: "补充" }), { code: "CONFLICT" });
  current = await state();
  assert.deepEqual(current.findings.map((item) => item.status), ["CLOSED", "CLOSED"]);
  assert.deepEqual(current.findings[0].history.map((event) => [event.kind, event.side]), [["RESPONSE", "CUSTOMER"], ["CLOSED", "VERIFIER"]]);

  // The package for the verifier: the deliverable, the source of every input and the findings.
  const { parseXlsx } = require("../evidence-xlsx.js");
  const book = parseXlsx((await db.externalVerificationPackage(verifier.token)).bytes);
  const sheet = (name) => book.sheets.find((item) => item.name === name).rows.map((row) => row.cells.map((cell) => cell.text));
  assert.ok(sheet("监测控制清单")[1].includes("历史计划无结构化控制项"), "legacy signed plans stay exportable");
  assert.equal(sheet("控制证据索引").length, 1);
  assert.equal(sheet("证据索引").length - 1, signed.bindings.length);
  assert.ok(sheet("证据索引").slice(1).every((row) => /^[0-9a-f]{64}$/.test(row[8])));
  assert.deepEqual(sheet("核查发现").slice(1).map((row) => [row[0], row[3]]), [["F-1", "已关闭"], ["F-2", "已关闭"]]);
  assert.ok(sheet("说明").some((row) => row[0] === "核查机构" && row[1] === "某核查机构"));

  await db.externalCloseVerification(verifier.token, { conclusion: "VERIFIED_WITH_COMMENTS", reportRef: "VR-2026-01", reportDate: "2027-03-15" });
  current = await state();
  assert.deepEqual([current.status, current.conclusion, current.reportRef, current.reportDate, current.closedBy], ["CLOSED", "VERIFIED_WITH_COMMENTS", "VR-2026-01", "2027-03-15", "独立核查员"]);
  await assert.rejects(db.externalAddFinding(verifier.token, { ref: "F-9", text: "结束后", severity: "RECOMMENDATION" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.sealAnnualProject(who.session, { projectId }), { code: "VALIDATION_FAILED" }, "approval and dispatch are required");
  await db.approveDeliverable(who.session, { projectId, reviewId: signed.review.id, note: "年度核查通过" });
  await db.recordDispatch(who.session, { projectId, importer: "NordWerk GmbH", sentOn: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10) });
  await assert.rejects(db.sealAnnualProject(other.session, { projectId }), { code: "RESOURCE_NOT_FOUND" });
  // A file uploaded and parsed but not yet read by the Agent: it must not be queued once sealed.
  await upload(who, "一厂 天然气用量 单位 Nm3\n2026-03 50\n");
  const sealed = await db.sealAnnualProject(who.session, { projectId });
  // A new reader version queues work everywhere; a sealed year is skipped, not a failed batch.
  assert.equal(await db.enqueueExtractionJobs({ extractorVersion: `after-seal-${suffix}`, provider: "stub", model: "stub", tenantSlugs: [who.slug] }), 0);
  assert.equal(sealed.revision, 1);
  const archive = await db.portalAnnualArchive(who.session);
  assert.deepEqual(archive.seals.map((item) => item.id), [sealed.id]);
  const frozen = parseXlsx((await db.annualSealedPackage(who.session, { sealId: sealed.id })).bytes);
  assert.ok(frozen.sheets.some((item) => item.name === "年度封存"));
  assert.equal(frozen.sheets.find((item) => item.name === "封存来源索引").rows.length - 1, signed.bindings.length);
  // The package names who sealed it and when, and each value with its original, not just IDs.
  const sealSheet = frozen.sheets.find((item) => item.name === "年度封存").rows.map((row) => row.cells.map((cell) => cell.text));
  assert.ok(sealSheet.some(([label, value]) => label === "封存人" && value), "who sealed it");
  assert.ok(sealSheet.some(([label, value]) => label === "封存时间（北京时间）" && value), "and when");
  const index = frozen.sheets.find((item) => item.name === "封存来源索引").rows.map((row) => row.cells.map((cell) => cell.text));
  assert.deepEqual(index[0].slice(0, 6), ["数据项", "设施", "产品", "期间", "数值", "原件文件名"]);
  assert.ok(index.slice(1).every((row) => row[0] && row[3] && row[5]), "every value has its item, period and file name");
  const download = await db.annualSealedPackage(who.session, { sealId: sealed.id });
  assert.match(download.asciiName, /^cbam-annual-seal-\d{4}-r1\.xlsx$/);
  await assert.rejects(db.createPortalProjectRecord(who.session, { projectId, kind: "facility", record: { name: "新厂", location: "上海" } }), { code: "FORBIDDEN_ROLE" });
  await assert.rejects(query("UPDATE portal_project_records SET payload = payload WHERE id = $1", [who.site.id]), { code: "P2370" });
  await assert.rejects(db.beginAnnualCorrection(who.session, { projectId, reason: "太短" }), { code: "VALIDATION_FAILED" });
  await db.beginAnnualCorrection(who.session, { projectId, reason: "核查后发现原始单据需要补充与重新测算" });
  assert.equal((await db.portalWorkspace(who.session)).projects.find((item) => item.id === projectId).revision, 2);
  assert.equal((await db.portalAnnualArchive(who.session)).seals[0].correction.revision, 2);
  assert.equal((await cbam(who)).snapshots[0].current, false);
  await assert.rejects(db.createCbamSnapshot(who.session, { projectId }), { code: "VALIDATION_FAILED" }, "a correction needs changed data");
  await assert.rejects(db.createCbamEstimate(who.session, { snapshotId: signed.snapshots[0].id }), { code: "REVISION_CONFLICT" });
  await assert.rejects(db.sealAnnualProject(who.session, { projectId }), { code: "VALIDATION_FAILED" }, "a correction needs a fresh snapshot");
  await assert.rejects(db.addFinding(expert, { projectId, ref: "F-9", text: "结束后", severity: "RECOMMENDATION" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(query("UPDATE verification_findings SET text = 'x'"), /immutable/);
  await assert.rejects(db.portalVerification(other.session).then((list) => { if (list.some((item) => item.projectId === projectId)) throw new Error("leak"); throw Object.assign(new Error("ok"), { code: "NONE" }); }), { code: "NONE" });
  // After the customer's data moves on, the package that went to the verifier can still be fetched as it was.
  assert.equal(current.packageFrozen, true);
  await who.state(false);
  const again = parseXlsx((await db.verificationPackage(expert, { projectId, asExpert: true })).bytes);
  const frozenAgain = parseXlsx((await db.annualSealedPackage(who.session, { sealId: sealed.id })).bytes);
  assert.deepEqual(frozenAgain.sheets.find((item) => item.name === "产品汇总"), frozen.sheets.find((item) => item.name === "产品汇总"));
  const before = (name) => again.sheets.find((item) => item.name === name).rows.map((row) => row.cells.map((cell) => cell.text));
  assert.deepEqual(before("产品汇总"), sheet("产品汇总"));
  assert.equal(before("证据索引").length - 1, signed.bindings.length);
  assert.deepEqual(before("监测控制清单"), sheet("监测控制清单"));
  assert.deepEqual(before("控制证据索引"), sheet("控制证据索引"));
  // A corrected revision must create and review a genuinely new baseline; the old seal remains downloadable.
  await who.state(true);
  await db.updatePortalProjectRecord(who.session, { recordId: who.steel.id, kind: "product",
    record: { name: "热轧钢板（卷）更正", cnCode: "72085120", precursors: [BILLET] } });
  await snapshot(who);
  await calculate(who);
  await sign();
  const corrected = await cbam(who);
  assert.notEqual(corrected.snapshots[0].id, signed.snapshots[0].id);
  await db.approveDeliverable(who.session, { projectId, reviewId: corrected.review.id, note: "已核对更正数值" });
  await db.recordDispatch(who.session, { projectId, importer: "NordWerk GmbH", sentOn: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10) });
  const reopened = await db.openVerification(expert, { projectId, verifier: "某核查机构" });
  const earlier = await db.externalVerifierView(verifier.token);
  assert.deepEqual([earlier.case.id, earlier.case.status, earlier.case.snapshotId], [opened.id, "CLOSED", signed.snapshots[0].id],
    "the first case's verifier keeps seeing only that closed case, not the new one");
  const thirdInvite = await db.issueVerifierInvite(expert, { projectId, caseId: reopened.id, email: "verifier@example.org" });
  const reverifier = await db.redeemVerifierInvite({ token: thirdInvite.token, email: "verifier@example.org", name: "独立核查员" });
  assert.equal((await db.externalVerifierView(reverifier.token)).case.snapshotId, corrected.snapshots[0].id);
  await db.externalCloseVerification(reverifier.token, { conclusion: "VERIFIED", reportRef: "VR-2026-02", reportDate: "2027-04-15" });
  const resealed = await db.sealAnnualProject(who.session, { projectId });
  assert.equal(resealed.revision, 2);
  assert.deepEqual((await db.portalAnnualArchive(who.session)).seals.map((item) => item.revision), [2, 1]);
  assert.deepEqual(parseXlsx((await db.annualSealedPackage(who.session, { sealId: sealed.id })).bytes).sheets.find((item) => item.name === "产品汇总"),
    frozen.sheets.find((item) => item.name === "产品汇总"));
});

test("the expert's list puts work first and a new year keeps last year's expert", async () => {
  const who = await estimable("queue");
  await who.state(true);
  const staffPassword = `Queue-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `queue-${suffix}@lumino.tech:${staffPassword}:expert:周专`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const expert = await db.resolveExpertSession((await db.authenticateStaff({ email: `queue-${suffix}@lumino.tech`, password: staffPassword })).token);
  await db.assignExpert({ staffEmail: `queue-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  const projectId = (await cbam(who)).project.id;
  const reviewer = await grantReviewer(expert, projectId);
  const mine = async () => (await db.listExpertProjects(expert)).find((item) => item.projectId === projectId);
  assert.equal((await mine()).attention, "WAITING");
  await snapshot(who);
  await calculate(who);
  assert.deepEqual([(await mine()).attention, (await mine()).attentionLabel], ["DEFAULT_PATH", "前体默认值待说明"]);
  const latest = await cbam(who);
  await submitEstimate(who, expert, reviewer);
  await db.reviewEstimate(reviewer, { projectId, snapshotId: latest.snapshots[0].id, estimateSha256: latest.estimate.sha256, decision: "APPROVED", samePersonReason: "本次仅一名专家在岗" });
  assert.equal((await mine()).attention, "DONE");
  await who.state(false);
  assert.equal((await mine()).attention, "STALE");
  // The customer's next year comes with the same expert, marked as carried over.
  const next = await db.createPortalAnnualProject(who.session, { serviceYear: 2027, confirmedTenantName: (await db.portalWorkspace(who.session)).tenant.name });
  assert.deepEqual(await db.carryOverExpert(who.session, { projectId: next.id }), { carried: 1 });
  assert.deepEqual(await db.carryOverExpert(who.session, { projectId: next.id }), { carried: 0 });
  const carried = (await db.listExpertProjects(expert)).find((item) => item.projectId === next.id);
  assert.deepEqual([carried.year, carried.carriedOver], ["2027", true]);
});

test("the enterprise's approver releases the signed deliverable; a newer version needs a new approval", async () => {
  const who = await estimable("approve");
  await who.state(true);
  await snapshot(who);
  await calculate(who);
  const staffPassword = `Approve-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `approve-${suffix}@lumino.tech:${staffPassword}:expert:李娜`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const expert = await db.resolveExpertSession((await db.authenticateStaff({ email: `approve-${suffix}@lumino.tech`, password: staffPassword })).token);
  await db.assignExpert({ staffEmail: `approve-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  const projectId = (await cbam(who)).project.id;
  const reviewer = await grantReviewer(expert, projectId);
  const sign = async () => { await submitEstimate(who, expert, reviewer); const latest = await cbam(who); await db.reviewEstimate(reviewer, { projectId, snapshotId: latest.snapshots[0].id, estimateSha256: latest.estimate.sha256, decision: "APPROVED", samePersonReason: "本次仅一名专家在岗" }); return (await cbam(who)).review.id; };
  const approve = (actor, reviewId) => db.approveDeliverable(actor.session, { projectId, reviewId, note: "已核对出口数量" });
  // Nothing to approve before the expert signs.
  await assert.rejects(approve(who, "00000000-0000-0000-0000-000000000000"), { code: "VALIDATION_FAILED" });
  const reviewId = await sign();
  // Without an approver or owner the administrator may approve; with one, only they may.
  assert.deepEqual((await cbam(who)).approvalRoles, ["customer_approver", "customer_owner", "customer_admin"]);
  const approver = await member(who, "customer_approver");
  assert.deepEqual((await cbam(who)).approvalRoles, ["customer_approver", "customer_owner"]);
  await assert.rejects(approve(who, reviewId), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(approve(await member(who, "customer_contrib"), reviewId), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(approve(other, reviewId), { code: "CAPABILITY_FORBIDDEN" });
  const return_ = (actor, id, reason) => db.returnDeliverable(actor.session, { projectId, reviewId: id, reason });
  await assert.rejects(return_(approver, reviewId, ""), { code: "VALIDATION_FAILED" });
  await assert.rejects(return_(who, reviewId, "请补充报关单"), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(return_(other, reviewId, "请补充报关单"), { code: "CAPABILITY_FORBIDDEN" });
  await return_(approver, reviewId, "请补充报关单并核对产量");
  assert.equal((await cbam(who)).approvalReturn.reason, "请补充报关单并核对产量");
  await assert.rejects(db.openVerification(expert, { projectId, verifier: "核查机构" }), /审批人退回/);
  await assert.rejects(return_(approver, reviewId, "重复退回"), { code: "CONFLICT" });
  await assert.rejects(approve(approver, reviewId), { code: "CONFLICT" }, "a returned signature cannot be released");
  await assert.rejects(query("UPDATE deliverable_returns SET reason = 'x' WHERE tenant_id = $1", [who.session.tenantId]), /immutable/);
  const previous = await cbam(who);
  await assert.rejects(db.reviewEstimate(reviewer, { projectId, snapshotId: previous.snapshots[0].id, estimateSha256: previous.estimate.sha256,
    decision: "APPROVED", samePersonReason: "本次仅一名专家在岗" }), { code: "CONFLICT" }, "re-signing unchanged numbers needs a resolution note");
  await db.reviewEstimate(reviewer, { projectId, snapshotId: previous.snapshots[0].id, estimateSha256: previous.estimate.sha256,
    decision: "APPROVED", comment: "已检查补充的报关单，原测算数量正确", samePersonReason: "本次仅一名专家在岗" });
  const resigned = (await cbam(who)).review.id;
  assert.equal((await cbam(who)).approvalReturn.current, false);
  await approve(approver, resigned);
  await assert.rejects(approve(approver, resigned), { code: "CONFLICT" });
  await assert.rejects(return_(approver, resigned, "批准后不能再退回"), { code: "CONFLICT" });
  const approved = (await cbam(who)).approval;
  assert.deepEqual([approved.current, approved.note], [true, "已核对出口数量"]);
  await assert.rejects(query("UPDATE deliverable_approvals SET note = 'x' WHERE tenant_id = $1", [who.session.tenantId]), /immutable/);
  // A new snapshot and signature: the old approval no longer counts.
  await who.confirm(await uploadTo(who, who.outputRequest), output({ id: null }, who.steel, { value: "50", periodStart: "2026-02-01", periodEnd: "2026-02-28" }));
  await snapshot(who);
  await calculate(who);
  const newer = await sign();
  assert.equal((await cbam(who)).approval.current, false);
  await assert.rejects(approve(approver, reviewId), { code: "CONFLICT" });
  await approve(approver, newer);
  assert.equal((await cbam(who)).approval.current, true);
  // The coordinator records to whom and when it was sent; approvers do not.
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const send = (actor, extra = {}) => db.recordDispatch(actor.session, { projectId, importer: "NordWerk GmbH", sentOn: today, ...extra });
  await assert.rejects(send(approver), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(send(who, { sentOn: "2026-01-01" }), { code: "VALIDATION_FAILED" }, "not before the approval");
  await assert.rejects(send(who, { sentOn: "2099-01-01" }), { code: "VALIDATION_FAILED" }, "not in the future");
  await assert.rejects(send(who, { importer: "x" }), { code: "VALIDATION_FAILED" });
  await send(who);
  await send(who, { importer: "Second Importer BV", note: "邮件发出" });
  assert.deepEqual((await cbam(who)).approval.dispatches.map((row) => [row.importer, row.sentOn]), [["NordWerk GmbH", today], ["Second Importer BV", today]]);
  // The file now says who released it.
  const { parseXlsx } = require("../evidence-xlsx.js");
  const cover = parseXlsx((await db.cbamDeliverable(who.session, { projectId })).bytes).sheets[0].rows.map((row) => row.cells.map((cell) => cell.text));
  assert.ok(cover.some((row) => row[0] === "企业批准" && row[1].startsWith("customer_approver · 批准发给进口商") && row[1].endsWith("已核对出口数量")));
});

test("production and precursors over different quarters block the lock unless a reason is given", async () => {
  const who = await estimable("period");
  await who.state(true);
  const projectId = (await cbam(who)).project.id;
  // Production in Q1 and Q2; the precursor issue only in Q1.
  const q2 = (await db.createPortalMaterialRequest(who.session, { projectId, facilityId: who.site.id, quarter: 2, dataItemCode: "PRODUCTION_T" })).record.id;
  await who.confirm(await uploadTo({ ...who, outputRequest: q2 }, q2), output({ id: null }, who.steel, { value: "100", periodStart: "2026-04-01", periodEnd: "2026-06-30" }));
  const state = await cbam(who);
  assert.ok(state.blockers.includes("PERIOD_MISMATCH"));
  assert.deepEqual(state.periodMismatches.map((item) => [item.productRecordId, item.production, item.precursor]), [[who.steel.id, ["Q1", "Q2"], ["Q1"]]]);
  await assert.rejects(snapshot(who), { code: "VALIDATION_FAILED", message: /季度不一致/ });
  // Only editors, only with a reason; then the lock goes through and carries the reason.
  await assert.rejects(db.acceptPeriodMismatch((await member(who, "customer_contrib")).session, { projectId, reason: "先出季度包" }), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(db.acceptPeriodMismatch(who.session, { projectId, reason: " " }), { code: "VALIDATION_FAILED" });
  await db.acceptPeriodMismatch(who.session, { projectId, reason: "Q2 领料单尚未归档，先出季度包" });
  assert.equal((await snapshot(who)).created, true);
  const locked = (await cbam(who)).snapshots[0];
  assert.deepEqual([locked.current, locked.periodException.reason], [true, "Q2 领料单尚未归档，先出季度包"]);
  await assert.rejects(query("UPDATE cbam_period_exceptions SET reason = 'x' WHERE project_id = $1", [projectId]), /immutable/);
  // A different mismatch needs its own reason.
  const q3 = (await db.createPortalMaterialRequest(who.session, { projectId, facilityId: who.site.id, quarter: 3, dataItemCode: "PRODUCTION_T" })).record.id;
  await who.confirm(await uploadTo({ ...who, outputRequest: q3 }, q3), output({ id: null }, who.steel, { value: "100", periodStart: "2026-07-01", periodEnd: "2026-09-30" }));
  assert.ok((await cbam(who)).blockers.includes("PERIOD_MISMATCH"));
});

test("fuel counts once the expert sets its factor, and an estimate without numbers cannot be signed", async () => {
  const who = await estimable("factor");
  // The facility burns natural gas in January.
  await bind(who, await confirmed(who, "1000", "01"));
  const staffPassword = `Factor-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `factor-${suffix}@lumino.tech:${staffPassword}:expert:王工`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const expert = await db.resolveExpertSession((await db.authenticateStaff({ email: `factor-${suffix}@lumino.tech`, password: staffPassword })).token);
  await db.assignExpert({ staffEmail: `factor-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  const projectId = (await cbam(who)).project.id;
  const reviewer = await grantReviewer(expert, projectId);
  assert.deepEqual((await cbam(who)).missingFactors, ["NATURAL_GAS_NM3"]);
  assert.equal((await db.listExpertProjects(expert)).find((item) => item.projectId === projectId).attention, "FACTORS");
  await snapshot(who);
  await calculate(who);
  const before = await cbam(who);
  assert.deepEqual([before.estimate.products[0].see, before.estimate.products[0].issues.map((issue) => issue.code)], [null, ["FUEL_FACTOR_NOT_APPROVED"]]);
  await submitEstimate(who, expert, reviewer);
  await assert.rejects(db.reviewEstimate(reviewer, { projectId, snapshotId: before.snapshots[0].id, estimateSha256: before.estimate.sha256, decision: "APPROVED", samePersonReason: "本次仅一名专家在岗" }), { code: "VALIDATION_FAILED", message: /没有算出数值/ });
  // The preparer proposes; the reviewer determines whether it enters the calculation.
  await assert.rejects(db.proposeFuelFactor(expert, { projectId, dataItemCode: "NATURAL_GAS_NM3", ncv: "0.038931", ef: "0.0561", source: "" }), { code: "VALIDATION_FAILED" });
  const first = await db.proposeFuelFactor(expert, { projectId, dataItemCode: "NATURAL_GAS_NM3", ncv: "0.038931", ef: "0.0561", source: "供气方热值；IPCC 2006 表 1.4" });
  await assert.rejects(db.proposeFuelFactor(expert, { projectId, dataItemCode: "NATURAL_GAS_NM3", ncv: "0.038931", ef: "0.0561", source: "供气方热值；IPCC 2006 表 1.4" }), { code: "CONFLICT" });
  assert.deepEqual((await cbam(who)).missingFactors, ["NATURAL_GAS_NM3"], "unreviewed values are excluded");
  await db.reviewFuelFactor(reviewer, { projectId, proposalId: first.id, decision: "RETURNED", note: "请确认发热量对应的供气期间", samePersonReason: "本次仅一名专家在岗" });
  assert.deepEqual((await cbam(who)).missingFactors, ["NATURAL_GAS_NM3"], "returned values are excluded");
  const proposal = await db.proposeFuelFactor(expert, { projectId, dataItemCode: "NATURAL_GAS_NM3", ncv: "0.038931", ef: "0.0561", source: "供气方热值；IPCC 2006 表 1.4" });
  await assert.rejects(db.reviewFuelFactor(reviewer, { projectId, proposalId: proposal.id, decision: "APPROVED" }), { code: "VALIDATION_FAILED" });
  await db.reviewFuelFactor(reviewer, { projectId, proposalId: proposal.id, decision: "APPROVED", samePersonReason: "本次仅一名专家在岗" });
  await assert.rejects(query("UPDATE cbam_fuel_factors SET ncv_gj = 1 WHERE project_id = $1", [projectId]), /immutable/);
  // The factor is locked with the inputs: the old snapshot is no longer current.
  const after = await cbam(who);
  assert.deepEqual([after.missingFactors, after.snapshots[0].current], [[], false]);
  await snapshot(who);
  await calculate(who);
  const [row] = (await cbam(who)).estimate.products;
  const fuel = 1000 * 0.038931 * 0.0561 / 100;
  assert.equal(row.ownDirect, Number(fuel.toFixed(6)));
  assert.equal(row.see, Number((row.precursors[0].quantity * row.precursors[0].value / 100 + fuel).toFixed(6)));
  assert.deepEqual((await cbam(who)).estimate.fuelFactors.NATURAL_GAS_NM3.approvedBy, "王工");
  const latest = await cbam(who);
  await submitEstimate(who, expert, reviewer);
  await assert.rejects(db.reviewEstimate(reviewer, { projectId, snapshotId: latest.snapshots[0].id, estimateSha256: latest.estimate.sha256,
    decision: "APPROVED" }), { code: "VALIDATION_FAILED", message: /同一人/ });
  await db.reviewEstimate(reviewer, { projectId, snapshotId: latest.snapshots[0].id, estimateSha256: latest.estimate.sha256, decision: "APPROVED", samePersonReason: "本次仅一名专家在岗" });
  assert.equal((await cbam(who)).review.independentReview, false);
  // The deliverable names the factor and its source.
  const { parseXlsx } = require("../evidence-xlsx.js");
  const book = parseXlsx((await db.cbamDeliverable(who.session, { projectId })).bytes);
  assert.ok(book.sheets.find((item) => item.name === "说明").rows.some((r) => r.cells.some((cell) => /低位发热量 0.038931/.test(cell.text))));
});

test("a ledger for the year with a sheet per facility is read sheet by sheet into each facility and quarter", async () => {
  const { writeXlsx } = require("../xlsx-writer.js");
  const who = await producer("ledger");
  const two = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "facility", record: { name: "二厂", location: "清远" } });
  await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: who.wire.id, facilityId: two.id } });
  const sheet = (name, product, values) => ({ name, rows: [[`2026 年度产量台账 ${name}`], ["单位：吨"], ["月份", `${product}合格品产量`], ...values.map((value, index) => [`2026-0${index + 1}`, value]), ["合计", values.reduce((a, b) => a + b, 0)]] });
  const bytes = writeXlsx([sheet("一厂", "热轧钢板", [100, 110, 120, 130]), sheet("二厂", "线材", [50, 60, 70, 80]), { name: "汇总", rows: [["一厂与二厂合计"], ["单位：吨"], ["2026-01", 150]] }]);
  // Uploaded unfiled, then filed for the year and several facilities.
  const inbox = (await db.createPortalMaterialRequest(who.session, { projectId: who.project.id, dataItemCode: "UNFILED_DOCUMENTS" })).record;
  const reserved = await db.reservePortalEvidence(who.session, { materialRequestId: inbox.id, filename: "产量台账.xlsx",
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", byteLength: bytes.length, sha256: sha(bytes) });
  objects.set(reserved.objectKey, bytes);
  await db.setPortalEvidenceStatus(who.session, reserved.id, "STORED");
  const scan = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempt, status: "CLEAN" });
  assert.equal((await processParseJob(db, store)).status, "SUCCEEDED");
  await assert.rejects(db.fileEvidence(who.session, { evidenceId: reserved.id, dataItemCode: "PRODUCTION_T", documentType: "PRODUCTION_RECORD", facilityId: "ALL", quarter: 1 }), { code: "VALIDATION_FAILED" });
  await db.fileEvidence(who.session, { evidenceId: reserved.id, dataItemCode: "PRODUCTION_T", documentType: "PRODUCTION_RECORD", facilityId: "ALL", quarter: 1, span: "YEAR" });
  // A model answer quoting every month row of every sheet, and one row of the summary sheet.
  const answer = (segments) => {
    const items = [];
    for (const row of segments.filter((item) => /^2026-0\d \|/.test(item.text))) {
      const head = segments.find((item) => item.scope === row.scope && /合格品产量/.test(item.text)) || segments.find((item) => item.scope === row.scope && item.locator.line === 1);
      const unit = segments.find((item) => item.scope === row.scope && /单位/.test(item.text));
      const [month, value] = row.text.split(" | ");
      const product = /热轧钢板/.test(head.text) ? "热轧钢板" : /线材/.test(head.text) ? "线材" : "热轧钢板";
      items.push({ quantity: value, quantityRef: row.ref, quantityQuote: value, unitRef: unit.ref, unitQuote: "吨", periodRef: row.ref, periodQuote: month,
        productRef: head.ref, productQuote: product === "热轧钢板" && !/热轧钢板/.test(head.text) ? head.text.slice(0, 2) : product, basisRef: head.ref, basisQuote: /合格品产量/.test(head.text) ? "合格品产量" : head.text.slice(0, 4) });
    }
    return { items };
  };
  const result = await processExtractionJob(db, store, extractor(answer, { tenants: [who.slug] }));
  assert.equal(result.status, "SUCCEEDED");
  const read = (await usage(who)).candidates.filter((item) => item.evidenceId === reserved.id);
  const byFacility = (id) => read.filter((item) => item.facilityRecordId === id).map((item) => [item.value, item.periodStart]).sort();
  assert.deepEqual(byFacility(who.site.id), [["100", "2026-01-01"], ["110", "2026-02-01"], ["120", "2026-03-01"], ["130", "2026-04-01"]]);
  assert.deepEqual(byFacility(two.id), [["50", "2026-01-01"], ["60", "2026-02-01"], ["70", "2026-03-01"], ["80", "2026-04-01"]]);
  assert.ok(read.filter((item) => item.facilityRecordId === two.id).every((item) => item.productRecordId === who.wire.id));
  // The summary sheet names both facilities and is left out, said so on the job.
  assert.equal((await usage(who)).extractions.find((item) => item.evidenceId === reserved.id).errorCode, "PARTIAL_FACILITY_UNRESOLVED");
  // A value of a file for several facilities, entered by hand, says whose it is.
  const by = (facilityId) => db.enterManualUsage(who.session, { evidenceId: reserved.id, value: "90", unit: "t", periodStart: "2026-05-01", periodEnd: "2026-05-31", sourceNote: "一厂 第 9 行",
    productRecordId: who.steel.id, outputBasis: "QUALIFIED_OUTPUT", facilityId });
  await assert.rejects(by(null), { code: "VALIDATION_FAILED" });
  await by(who.site.id);
});

test("a returned value comes back with its reason to whoever entered it; an unsure file gets its kind when entered", async () => {
  const who = await roller("returned");
  const file = await precursorFile(who, "UNCLASSIFIED");
  const contributor = await member(who, "customer_contrib");
  await db.assignPortalMaterialRequest(who.session, { materialRequestId: who.precursorRequest, assigneeUserId: contributor.session.userId });
  // Without a kind no basis can be proven; only a kind the plan accepts may be given.
  await assert.rejects(db.enterManualUsage(contributor.session, issued(file, who)), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.enterManualUsage(contributor.session, issued(file, who, { documentType: "CUSTOMS_EXPORT" })), { code: "VALIDATION_FAILED" });
  await db.enterManualUsage(contributor.session, issued(file, who, { documentType: "MATERIAL_ISSUE" }));
  assert.equal((await query("SELECT declared_document_type FROM portal_evidence WHERE id = $1", [file.id]))[0].declared_document_type, "MATERIAL_ISSUE");
  const [one] = (await usage(who)).candidates;
  await decide(who, one, "reject", { note: "数量应按领料单第 2 行" });
  const back = (await db.portalUsage(contributor.session)).returned;
  assert.deepEqual(back.map((item) => [item.note, item.enteredBySelf, item.evidenceId, item.rawValue]), [["数量应按领料单第 2 行", true, file.id, one.rawValue]]);
  assert.equal((await usage(who)).returned[0].enteredBySelf, false, "the coordinator sees it as someone else's");
  // The kind is set once; entering it again clears the return.
  await assert.rejects(db.enterManualUsage(contributor.session, issued(file, who, { documentType: "GOODS_RECEIPT" })), { code: "VALIDATION_FAILED" });
  await db.enterManualUsage(contributor.session, issued(file, who, { value: "41" }));
  assert.deepEqual((await usage(who)).returned, []);
});

test("a contributor is not assigned an administrator's rejected manual value from the same file", async () => {
  const who = await roller("returned-owner");
  const file = await precursorFile(who, "MATERIAL_ISSUE");
  const contributor = await member(who, "customer_contrib");
  await db.assignPortalMaterialRequest(who.session, { materialRequestId: who.precursorRequest, assigneeUserId: contributor.session.userId });
  await db.enterManualUsage(who.session, issued(file, who, { value: "999" }));
  const [wrong] = (await usage(who)).candidates.filter((item) => item.evidenceId === file.id);
  await decide(who, wrong, "reject", { note: "管理员重复录入，不需要资料员重做" });
  assert.deepEqual((await db.portalUsage(contributor.session)).returned, [], "only the entrant receives a manual rejection");
  assert.equal((await usage(who)).returned[0].note, "管理员重复录入，不需要资料员重做");
});
