const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Client } = require("pg");

// Parse workers claim jobs globally, so this file owns a database of its own.
const suffix = crypto.randomBytes(4).toString("hex");
const dbName = `lumino_parse_${suffix}`;
const baseUrl = process.env.DATABASE_URL;
const db = require("../db/index.js");
const { processParseJob } = require("../evidence-parse-job.js");
const { parseEvidence, PARSER_NAME, PARSER_VERSION } = require("../evidence-parse.js");

const password = `Parse-${suffix}-2026!`;
const objects = new Map();
let offline = false;
const guard = () => { if (offline) throw new Error("storage offline"); };
const store = {
  put: async (key, bytes) => { guard(); objects.set(key, Buffer.from(bytes)); },
  get: async (key) => { guard(); return objects.get(key); },
};
const current = { parserName: PARSER_NAME, parserVersion: PARSER_VERSION };
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const query = async (sql, values) => (await db.withClient((client) => client.query(sql, values))).rows;
let owner;
let other;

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
  return { session, materialRequestId };
}

// Each upload is a distinct file: the same content twice is refused (trailing newlines are ignored when read).
let uploads = 0;
const unique = (content) => (typeof content === "string" ? `${content}${"\n".repeat(++uploads)}` : content);
async function upload(who, content, { filename = "gas.csv", scan = "CLEAN" } = {}) {
  const bytes = Buffer.from(unique(content));
  const reserved = await db.reservePortalEvidence(who.session, { materialRequestId: who.materialRequestId, filename,
    mediaType: filename.endsWith(".csv") ? "text/csv; charset=utf-8" : "text/plain; charset=utf-8", byteLength: bytes.length, sha256: sha(bytes) });
  objects.set(reserved.objectKey, bytes);
  await db.setPortalEvidenceStatus(who.session, reserved.id, "STORED");
  if (scan) {
    const job = await db.claimEvidenceScanJob();
    assert.equal(job.evidenceId, reserved.id);
    await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status: scan });
  }
  return { id: reserved.id, objectKey: reserved.objectKey, bytes };
}

const asset = async (who, id) => (await db.portalWorkspace(who.session)).assets.find((item) => item.evidenceId === id);
const jobs = (id) => query("SELECT * FROM evidence_parse_jobs WHERE evidence_id = $1 ORDER BY created_at", [id]);
const derivatives = (id) => query("SELECT * FROM evidence_derivatives WHERE evidence_id = $1 ORDER BY created_at", [id]);

test.before(async () => {
  await admin(`CREATE DATABASE "${dbName}"`);
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
  process.env.LEADS_STORE = "postgres";
  await db.migrate();
  owner = await tenant("parse-a");
  other = await tenant("parse-b");
});

test.after(async () => {
  await db.closePool();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
});

test("only files that passed the scan reach the parser", async () => {
  const unscanned = await upload(owner, "a,b\n1,2\n", { scan: null });
  assert.equal(await processParseJob(db, store), null);
  assert.equal((await jobs(unscanned.id)).length, 0);
  const scan = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempt, status: "REJECTED" });
  assert.equal(await processParseJob(db, store), null);
  assert.equal((await jobs(unscanned.id)).length, 0);
});

test("a parsed file gets one immutable derivative and never a confirmed value", async () => {
  const file = await upload(owner, "月份,用量\n2026-01,100\n");
  assert.equal((await asset(owner, file.id)).parseStatus, null);
  assert.deepEqual(await processParseJob(db, store), { evidenceId: file.id, status: "SUCCEEDED", errorCode: null, accepted: true });
  assert.equal(await processParseJob(db, store), null, "re-running does not create a second job");
  const [derivative] = await derivatives(file.id);
  const body = objects.get(derivative.object_key);
  assert.ok(derivative.object_key.startsWith(`${file.objectKey}/derived/`));
  assert.equal(sha(body), derivative.sha256);
  assert.equal(derivative.source_sha256, sha(file.bytes));
  assert.deepEqual(JSON.parse(body).rows[1], { line: 2, cells: ["2026-01", "100"] });
  assert.deepEqual(objects.get(file.objectKey), file.bytes);
  await assert.rejects(query("UPDATE evidence_derivatives SET byte_length = 1 WHERE id = $1", [derivative.id]), /immutable/);
  await assert.rejects(query("DELETE FROM evidence_derivatives WHERE id = $1", [derivative.id]), /immutable/);
  const view = await asset(owner, file.id);
  assert.equal(view.parseStatus, "SUCCEEDED");
  assert.equal(view.classificationStatus, "PROPOSED");
  assert.equal("value" in view || "objectKey" in view, false);
  assert.equal((await db.portalWorkspace(other.session)).assets.length, 0);
});

test("unreadable content is visible as manual review without a derivative", async () => {
  const file = await upload(owner, "1,5;2,5\n3,5;4,5\n");
  assert.equal((await processParseJob(db, store)).status, "NEEDS_MANUAL_REVIEW");
  assert.deepEqual([(await asset(owner, file.id)).parseErrorCode, (await derivatives(file.id)).length], ["AMBIGUOUS_DELIMITER", 0]);
});

test("tampered originals fail and are not retried", async () => {
  const file = await upload(owner, "a,b\n1,2\n");
  objects.set(file.objectKey, Buffer.from("a,b\n9,9\n"));
  assert.equal((await processParseJob(db, store)).errorCode, "OBJECT_INTEGRITY_MISMATCH");
  assert.equal(await processParseJob(db, store), null);
  assert.equal((await derivatives(file.id)).length, 0);
});

test("storage outages retry with a delay and stop after five attempts", async () => {
  const file = await upload(owner, "a,b\n1,2\n");
  offline = true;
  try {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      assert.equal((await processParseJob(db, store)).errorCode, "STORAGE_UNAVAILABLE");
      const [job] = await jobs(file.id);
      assert.equal(job.status, attempt < 5 ? "QUEUED" : "FAILED");
      assert.equal(await processParseJob(db, store), null, "not claimable before its delay");
      await query("UPDATE evidence_parse_jobs SET not_before = now() WHERE evidence_id = $1", [file.id]);
    }
  } finally { offline = false; }
  assert.equal(await processParseJob(db, store), null);
});

test("an expired lease is reclaimed and the stale worker cannot write", async () => {
  const file = await upload(owner, "a,b\n1,2\n");
  await db.enqueueEvidenceParseJobs(current);
  const stale = await db.claimEvidenceParseJob(current);
  assert.equal(await db.claimEvidenceParseJob(current), null);
  await query("UPDATE evidence_parse_jobs SET lease_until = now() - interval '1 second' WHERE id = $1", [stale.id]);
  assert.equal((await processParseJob(db, store)).accepted, true);
  assert.equal(await db.finishEvidenceParseJob({ jobId: stale.id, attempt: stale.attempt, status: "NEEDS_MANUAL_REVIEW", errorCode: "LATE" }), false);
  assert.equal((await derivatives(file.id)).length, 1);
  assert.equal((await asset(owner, file.id)).parseStatus, "SUCCEEDED");
});

test("a worker that dies on its last attempt does not leave the job running", async () => {
  const file = await upload(owner, "a,b\n1,2\n");
  await db.enqueueEvidenceParseJobs(current);
  await db.claimEvidenceParseJob(current);
  await query("UPDATE evidence_parse_jobs SET attempts = 5, lease_until = now() - interval '1 second' WHERE evidence_id = $1", [file.id]);
  assert.equal(await db.claimEvidenceParseJob(current), null);
  assert.deepEqual((await jobs(file.id)).map((job) => [job.status, job.error_code]), [["FAILED", "ATTEMPTS_EXHAUSTED"]]);
});

test("a new parser version adds a derivative and keeps the old one", async () => {
  const file = await upload(owner, "a,b\n1,2\n");
  await processParseJob(db, store);
  const next = { name: PARSER_NAME, version: "99", parse: (input) => ({ ...parseEvidence(input), parser: { name: PARSER_NAME, version: "99" } }) };
  for (;;) { if (!await processParseJob(db, store, next)) break; }
  assert.deepEqual((await derivatives(file.id)).map((row) => row.parser_version), [PARSER_VERSION, "99"]);
});

test("workers running in parallel parse a file once", async () => {
  const file = await upload(other, "a,b\n1,2\n");
  const results = await Promise.all(Array.from({ length: 6 }, () => processParseJob(db, store)));
  assert.equal(results.filter((item) => item?.evidenceId === file.id).length, 1);
  assert.equal((await derivatives(file.id)).length, 1);
});

test("results must be consistent", async () => {
  for (const bad of [
    { status: "SUCCEEDED" }, { status: "FAILED" }, { status: "RUNNING" },
    { status: "FAILED", errorCode: "lower" }, { status: "NEEDS_MANUAL_REVIEW", errorCode: "X", derivative: {} },
  ]) await assert.rejects(db.finishEvidenceParseJob({ jobId: crypto.randomUUID(), attempt: 1, ...bad }), { code: "VALIDATION_FAILED" });
});
