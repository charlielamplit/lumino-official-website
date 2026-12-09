const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const db = require("../db/index.js");
const suffix = crypto.randomBytes(4).toString("hex");
const password = `Evidence-${suffix}-2026!`;
let handler;
let retryHandler;
let ownerToken;
let otherToken;
let materialId;
const objects = new Map();
const store = {
  put: async (key, bytes) => { objects.set(key, Buffer.from(bytes)); },
  get: async (key) => objects.get(key),
};

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    end(body) { this.body = body; return this; },
  };
}

async function call(method, token, body, query) {
  const result = response();
  await handler({ method, headers: token ? { authorization: `Bearer ${token}` } : {}, body, query }, result);
  return result;
}

async function callRetry(token, evidenceId, action = "retry-scan") {
  const result = response();
  const keys = ["PORTAL_EVIDENCE_UPLOAD_ENABLED", "PORTAL_EVIDENCE_SCAN_ENABLED", "COS_BUCKET", "COS_REGION", "COS_SECRET_ID", "COS_SECRET_KEY"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, { PORTAL_EVIDENCE_UPLOAD_ENABLED: "1", PORTAL_EVIDENCE_SCAN_ENABLED: "1",
    COS_BUCKET: "test-private-bucket", COS_REGION: "ap-shanghai", COS_SECRET_ID: "test-id", COS_SECRET_KEY: "test-key" });
  try {
    await retryHandler({ method: "PATCH", headers: token ? { authorization: `Bearer ${token}` } : {},
      body: { action, evidenceId } }, result);
  } finally {
    for (const key of keys) if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
  }
  return result;
}

// Claim this fixture's job so other test files can use the shared scan queue concurrently.
async function claimOwnScan(evidenceId) {
  const row = (await db.withClient((client) => client.query(
    `UPDATE evidence_processing_jobs
     SET status = 'RUNNING', attempts = attempts + 1,
         lease_until = now() + interval '10 minutes', updated_at = now(), error_code = NULL
     WHERE evidence_id = $1 AND stage = 'SCAN'
       AND (status = 'QUEUED' OR (status = 'RUNNING' AND lease_until < now()))
     RETURNING id, evidence_id, attempts, source_sha256`, [evidenceId],
  ))).rows[0];
  return row && { id: row.id, evidenceId: row.evidence_id, attempt: row.attempts, sha256: row.source_sha256 };
}

test.before(async () => {
  process.env.PORTAL_AUTH_ENABLED = "1";
  await db.migrate();
  const owner = await db.provisionPortalAccount({ email: `evidence-${suffix}@example.com`, password,
    name: "资料负责人", tenantSlug: `evidence-${suffix}`, tenantName: "资料测试企业" });
  const other = await db.provisionPortalAccount({ email: `evidence-other-${suffix}@example.com`, password,
    name: "其他负责人", tenantSlug: `evidence-other-${suffix}`, tenantName: "其他测试企业" });
  ownerToken = (await db.authenticatePortal({ email: owner.user.email, password })).token;
  otherToken = (await db.authenticatePortal({ email: other.user.email, password })).token;
  const session = await db.resolvePortalSession(ownerToken);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: owner.tenant.name });
  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120" } });
  const facility = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility", record: { name: "一厂", location: "上海" } });
  await db.createPortalProjectRecord(session, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id } });
  materialId = (await db.createPortalMaterialRequest(session, { projectId: project.id, facilityId: facility.id, quarter: 1 })).record.id;
  const module = await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-evidence.js")).href);
  handler = module.createPortalEvidenceHandler(() => store, () => true);
  retryHandler = module.default;
});

test.after(async () => { await db.closePool(); });

test("private evidence is versioned, integrity checked, and tenant scoped", async () => {
  const bytes = Buffer.from("date,gas_nm3\n2026-01-01,100\n", "utf8");
  const payload = { materialRequestId: materialId, filename: "gas.csv", base64: bytes.toString("base64"),
    declaredDocumentType: "ENERGY_INVOICE", tenantId: "forged", facilityId: "forged" };
  const unauthorized = await call("POST", null, payload);
  assert.equal(unauthorized.statusCode, 401);
  const crossTenant = await call("POST", otherToken, payload);
  assert.equal(crossTenant.statusCode, 404);
  // A text file with nothing but blanks is refused.
  assert.equal((await call("POST", ownerToken, { ...payload, filename: "blank.txt", base64: Buffer.from("  \n\n", "utf8").toString("base64") })).statusCode, 400);
  const first = await call("POST", ownerToken, payload);
  assert.equal(first.statusCode, 201);
  const firstRecord = JSON.parse(first.body).data.evidence;
  assert.equal(firstRecord.version, 1);
  assert.equal(firstRecord.materialRequestId, materialId);
  assert.equal(firstRecord.sha256, crypto.createHash("sha256").update(bytes).digest("hex"));
  assert.ok(firstRecord.assetId);
  assert.ok(firstRecord.assetVersionId);
  assert.equal(firstRecord.declaredDocumentType, "ENERGY_INVOICE");
  assert.equal(firstRecord.supersedesEvidenceId, null);
  assert.equal(firstRecord.scanStatus, "QUEUED");
  assert.equal((await call("GET", ownerToken, null, { evidenceId: firstRecord.id })).statusCode, 404);
  const firstScan = await claimOwnScan(firstRecord.id);
  assert.equal(firstScan.evidenceId, firstRecord.id);
  assert.equal(firstScan.sha256, firstRecord.sha256);
  assert.equal(await db.finishEvidenceScanJob({ jobId: firstScan.id, attempt: firstScan.attempt, status: "CLEAN" }), true);
  assert.equal(await db.finishEvidenceScanJob({ jobId: firstScan.id, attempt: firstScan.attempt, status: "REJECTED" }), false);
  const ownerSession = await db.resolvePortalSession(ownerToken);
  await assert.rejects(() => db.setPortalEvidenceStatus(ownerSession, firstRecord.id, "STORED"), { code: "RESOURCE_NOT_FOUND" });
  assert.equal((await db.withClient((client) => client.query(
    "SELECT count(*)::int AS count FROM enterprise_assets WHERE source_evidence_id = $1", [firstRecord.id],
  ))).rows[0].count, 1);
  assert.equal("objectKey" in firstRecord, false);
  // The same content again is refused; a different file becomes version 2.
  assert.equal((await call("POST", ownerToken, payload)).statusCode, 409);
  const second = await call("POST", ownerToken, { ...payload, base64: Buffer.from("date,gas_nm3\n2026-02-01,200\n", "utf8").toString("base64") });
  const secondRecord = JSON.parse(second.body).data.evidence;
  assert.equal(secondRecord.version, 2);
  assert.notEqual(secondRecord.assetId, firstRecord.assetId);
  assert.equal(objects.size, 2);
  const secondScan = await claimOwnScan(secondRecord.id);
  assert.equal(secondScan.evidenceId, secondRecord.id);
  assert.equal(await db.finishEvidenceScanJob({ jobId: secondScan.id, attempt: secondScan.attempt, status: "REJECTED" }), true);
  assert.equal((await call("GET", ownerToken, null, { evidenceId: secondRecord.id })).statusCode, 404);
  const correction = await call("POST", ownerToken, { ...payload, filename: "gas-corrected.csv", supersedesEvidenceId: firstRecord.id });
  assert.equal(correction.statusCode, 201);
  const correctionRecord = JSON.parse(correction.body).data.evidence;
  assert.equal(correctionRecord.supersedesEvidenceId, firstRecord.id);
  const correctionScan = await claimOwnScan(correctionRecord.id);
  assert.equal(correctionScan.evidenceId, correctionRecord.id);
  assert.equal(await db.finishEvidenceScanJob({ jobId: correctionScan.id, attempt: correctionScan.attempt, status: "FAILED", errorCode: "SCAN_FAILED" }), true);
  assert.equal((await callRetry(ownerToken, null, "unknown")).statusCode, 400);
  assert.equal((await callRetry(null, correctionRecord.id)).statusCode, 401);
  assert.equal((await callRetry(otherToken, correctionRecord.id)).statusCode, 404);
  assert.equal(JSON.parse((await callRetry(ownerToken, correctionRecord.id)).body).data.scanStatus, "QUEUED");
  const retryScan = await claimOwnScan(correctionRecord.id);
  assert.equal(retryScan.evidenceId, correctionRecord.id);
  assert.equal(retryScan.attempt, 2);
  assert.equal(await db.finishEvidenceScanJob({ jobId: retryScan.id, attempt: retryScan.attempt, status: "CLEAN" }), true);
  assert.equal((await call("POST", ownerToken, { ...payload, supersedesEvidenceId: firstRecord.id })).statusCode, 409);
  const own = await call("GET", ownerToken, null, { evidenceId: firstRecord.id });
  assert.equal(own.statusCode, 200);
  assert.deepEqual(own.body, bytes);
  assert.match(own.headers["content-disposition"], /^attachment;/);
  assert.equal((await call("GET", otherToken, null, { evidenceId: firstRecord.id })).statusCode, 404);
  const workspace = await db.portalWorkspace(await db.resolvePortalSession(ownerToken));
  assert.equal(workspace.evidence.length, 3);
  assert.equal(workspace.assets.length, 3);
  assert.equal(workspace.assets.filter((item) => item.classificationStatus === "PROPOSED").length, 3);
  assert.equal(workspace.assets[0].classCode, "energy.natural_gas.usage");
  assert.equal(workspace.assets[0].facilityName, "一厂");
  assert.equal(workspace.assets[0].requestedPeriod, "2026-Q1");
  assert.equal(workspace.assets[0].declaredDocumentType, "ENERGY_INVOICE");
  assert.equal(workspace.assets.find((item) => item.evidenceId === firstRecord.id).scanStatus, "CLEAN");
  assert.equal(workspace.assets.find((item) => item.evidenceId === secondRecord.id).scanStatus, "REJECTED");
  assert.equal(workspace.assets.some((item) => "value" in item || "objectKey" in item), false);
  await assert.rejects(() => db.withClient((client) => client.query(
    "UPDATE enterprise_asset_versions SET declared_document_type = 'OTHER' WHERE id = $1", [firstRecord.assetVersionId],
  )), /enterprise asset versions are immutable/);
  assert.equal(workspace.evidence.some((item) => "objectKey" in item), false);
  assert.deepEqual((await db.portalWorkspace(await db.resolvePortalSession(otherToken))).evidence, []);
  assert.deepEqual((await db.portalWorkspace(await db.resolvePortalSession(otherToken))).assets, []);
  const workspaceHandler = (await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-workspace.js")).href)).default;
  const closedWorkspace = response();
  await workspaceHandler({ method: "GET", headers: { authorization: `Bearer ${ownerToken}` } }, closedWorkspace);
  assert.equal(JSON.parse(closedWorkspace.body).data.capabilities.evidenceUpload, false);
  assert.deepEqual(JSON.parse(closedWorkspace.body).data.evidence, []);
  assert.equal(JSON.parse(closedWorkspace.body).data.assets.length, 3);
  const objectKey = (await db.withClient((client) => client.query("SELECT object_key FROM portal_evidence WHERE id = $1", [firstRecord.id]))).rows[0].object_key;
  objects.set(objectKey, Buffer.from("tampered"));
  assert.equal((await call("GET", ownerToken, null, { evidenceId: firstRecord.id })).statusCode, 503);
});

test("invalid files never reserve evidence and COS failure does not publish it", async () => {
  const initialCount = (await db.withClient((client) => client.query("SELECT count(*)::int AS count FROM portal_evidence WHERE material_request_id = $1", [materialId]))).rows[0].count;
  for (const bad of [
    { filename: "bad.pdf", base64: Buffer.from("hello").toString("base64") },
    { filename: "bad.csv", base64: Buffer.from([0xff]).toString("base64") },
    { filename: "bad.csv", base64: "%%%" },
  ]) assert.equal((await call("POST", ownerToken, { materialRequestId: materialId, ...bad })).statusCode, 400);
  assert.equal((await call("POST", ownerToken, { materialRequestId: materialId, filename: "bad.txt", base64: Buffer.from("ok").toString("base64"), declaredDocumentType: "CONFIRMED" })).statusCode, 400);
  assert.equal((await db.withClient((client) => client.query("SELECT count(*)::int AS count FROM portal_evidence WHERE material_request_id = $1", [materialId]))).rows[0].count, initialCount);
  const previousPut = store.put;
  store.put = async () => { throw Object.assign(new Error("storage offline"), { code: "Unavailable" }); };
  try {
    assert.equal((await call("POST", ownerToken, { materialRequestId: materialId, filename: "new.txt", base64: Buffer.from("100").toString("base64") })).statusCode, 503);
  } finally { store.put = previousPut; }
  const failed = (await db.withClient((client) => client.query("SELECT id, status FROM portal_evidence WHERE material_request_id = $1 ORDER BY version DESC LIMIT 1", [materialId]))).rows[0];
  assert.equal(failed.status, "FAILED");
  assert.equal((await call("GET", ownerToken, null, { evidenceId: failed.id })).statusCode, 404);
  assert.equal((await db.withClient((client) => client.query("SELECT count(*)::int AS count FROM enterprise_assets WHERE source_evidence_id = $1", [failed.id]))).rows[0].count, 0);
});

test("an object integrity failure cannot be retried as if the original were safe", async () => {
  const payload = { materialRequestId: materialId, filename: "integrity.txt", base64: Buffer.from("100").toString("base64") };
  const upload = await call("POST", ownerToken, payload);
  assert.equal(upload.statusCode, 201);
  const evidenceId = JSON.parse(upload.body).data.evidence.id;
  const job = await claimOwnScan(evidenceId);
  assert.equal(job.evidenceId, evidenceId);
  assert.equal(await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt,
    status: "FAILED", errorCode: "OBJECT_INTEGRITY_MISMATCH" }), true);
  const session = await db.resolvePortalSession(ownerToken);
  await assert.rejects(() => db.requeueEvidenceScanJob(session, evidenceId), { code: "RESOURCE_NOT_FOUND" });
  const workspace = await db.portalWorkspace(session);
  assert.equal(workspace.assets.find((item) => item.evidenceId === evidenceId).scanErrorCode, "OBJECT_INTEGRITY_MISMATCH");
  assert.equal((await call("GET", ownerToken, null, { evidenceId })).statusCode, 404);
});

test("an expired scan lease is reclaimed without accepting the stale worker result", async () => {
  const upload = await call("POST", ownerToken, { materialRequestId: materialId, filename: "lease.txt",
    base64: Buffer.from("lease").toString("base64") });
  assert.equal(upload.statusCode, 201);
  const evidenceId = JSON.parse(upload.body).data.evidence.id;
  const first = await claimOwnScan(evidenceId);
  assert.equal(first.evidenceId, evidenceId);
  await db.withClient((client) => client.query(
    "UPDATE evidence_processing_jobs SET lease_until = now() - interval '1 second' WHERE id = $1", [first.id],
  ));
  const second = await claimOwnScan(evidenceId);
  assert.equal(second.id, first.id);
  assert.equal(second.attempt, first.attempt + 1);
  assert.equal(await db.finishEvidenceScanJob({ jobId: first.id, attempt: first.attempt, status: "CLEAN" }), false);
  assert.equal((await call("GET", ownerToken, null, { evidenceId })).statusCode, 404);
  assert.equal(await db.finishEvidenceScanJob({ jobId: second.id, attempt: second.attempt, status: "CLEAN" }), true);
  assert.equal((await call("GET", ownerToken, null, { evidenceId })).statusCode, 200);
});

test("uploads accept real document formats and refuse disguised files", async () => {
  const post = (filename, bytes) => call("POST", ownerToken, { materialRequestId: materialId, filename, base64: Buffer.from(bytes).toString("base64") });
  const pdf = Buffer.from("%PDF-1.7 body");
  const stored = await post("发票.pdf", pdf);
  assert.equal(stored.statusCode, 201);
  const { id } = JSON.parse(stored.body).data.evidence;
  const job = await claimOwnScan(id);
  assert.equal(await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status: "CLEAN" }), true);
  const file = await call("GET", ownerToken, null, { evidenceId: id });
  assert.equal(file.statusCode, 200);
  const before = objects.size;
  for (const [name, bytes] of [["a.html", "<script>"], ["a.svg", "<svg/>"], ["a.pdf", "<html>"], ["a.png", "GIF8"], ["a.xlsx", "PK"], ["a.xlsm", pdf], ["../a.pdf", pdf], ["a.pdf", Buffer.concat([pdf, Buffer.alloc(3145728)])]]) {
    assert.equal((await post(name, bytes)).statusCode, 400, name);
  }
  assert.equal(objects.size, before);
});
