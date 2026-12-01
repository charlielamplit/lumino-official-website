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

async function upload(who, content, { supersedes = null, parse = true } = {}) {
  const bytes = Buffer.from(content);
  const reserved = await db.reservePortalEvidence(who.session, { materialRequestId: who.materialRequestId, filename: "gas.txt",
    mediaType: "text/plain; charset=utf-8", byteLength: bytes.length, sha256: sha(bytes), supersedesEvidenceId: supersedes });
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
  assert.equal((await decide(await member(who, "customer_contrib"), candidate, "reject")).status, "REJECTED");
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
  await decide(who, candidate, "reject");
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
