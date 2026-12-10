"use strict";

const { withClient, withTransaction } = require("./pool");

const MAX_ATTEMPTS = 3;
const version = (identity) => `${identity.extractorVersion}-shipment`;
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const CURRENT = `e.status = 'STORED' AND e.sha256 = d.source_sha256 AND e.declared_document_type = 'CUSTOMS_EXPORT'
  AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
  AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = e.tenant_id
    AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
  AND NOT EXISTS (SELECT 1 FROM evidence_derivatives later WHERE later.tenant_id = d.tenant_id
    AND later.evidence_id = d.evidence_id AND (later.created_at, later.id) > (d.created_at, d.id))`;
const JOIN = `FROM evidence_derivatives d
  JOIN portal_evidence e ON e.id = d.evidence_id AND e.tenant_id = d.tenant_id
  JOIN tenants t ON t.id = e.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
  JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id AND scan.stage = 'SCAN'`;

// Files uploaded before shipment reading existed are read only when the enterprise asks.
const AUTO_OR_REQUESTED = `(e.created_at >= COALESCE((SELECT applied_at FROM schema_migrations
    WHERE id = '045_cbam_shipment_source_candidates'), '-infinity'::timestamptz)
  OR EXISTS (SELECT 1 FROM shipment_source_read_requests q WHERE q.tenant_id = e.tenant_id AND q.evidence_id = e.id))`;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function enqueueShipmentSourceJobs(identity, options = {}) {
  return withClient(async (client) => (await client.query(
    `INSERT INTO extraction_jobs (tenant_id, evidence_id, derivative_id, extractor_version, provider, model)
     SELECT d.tenant_id, e.id, d.id, $1, $2, $3 ${JOIN}
     WHERE (t.slug = ANY($4::text[]) OR t.agent_enabled) AND ${CURRENT} AND ${AUTO_OR_REQUESTED}
     ON CONFLICT (derivative_id, extractor_version, provider, model) DO NOTHING`,
    [version(identity), identity.provider, identity.model, identity.tenantSlugs],
  )).rowCount, options);
}

async function claimShipmentSourceJob(identity, options = {}) {
  return withTransaction(async (client) => {
    await client.query(
      `WITH expired AS (SELECT id, attempts FROM extraction_jobs
         WHERE extractor_version = $1 AND status = 'RUNNING' AND lease_until < now() FOR UPDATE SKIP LOCKED),
       closed AS (UPDATE extraction_executions x SET status = 'FAILED', error_code = 'LEASE_EXPIRED', finished_at = now()
         FROM expired WHERE x.job_id = expired.id AND x.status = 'RUNNING')
       UPDATE extraction_jobs j SET status = CASE WHEN expired.attempts >= $2 THEN 'FAILED' ELSE 'QUEUED' END,
         error_code = CASE WHEN expired.attempts >= $2 THEN 'ATTEMPTS_EXHAUSTED' END,
         finished_at = CASE WHEN expired.attempts >= $2 THEN now() END,
         lease_until = NULL, updated_at = now() FROM expired WHERE j.id = expired.id`,
      [version(identity), MAX_ATTEMPTS],
    );
    const job = (await client.query(
      `SELECT j.id, j.tenant_id, j.evidence_id, e.project_id, d.object_key, d.sha256 AS derivative_sha256
       FROM extraction_jobs j JOIN evidence_derivatives d ON d.id = j.derivative_id AND d.tenant_id = j.tenant_id
       JOIN portal_evidence e ON e.id = j.evidence_id AND e.tenant_id = j.tenant_id
       JOIN tenants t ON t.id = e.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id AND scan.stage = 'SCAN'
       WHERE j.extractor_version = $1 AND j.provider = $2 AND j.model = $3
         AND (t.slug = ANY($4::text[]) OR t.agent_enabled) AND j.status = 'QUEUED' AND j.not_before <= now()
         AND ${CURRENT} ORDER BY j.created_at, j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
      [version(identity), identity.provider, identity.model, identity.tenantSlugs],
    )).rows[0];
    if (!job) return null;
    const shipments = (await client.query(
      `SELECT s.id, s.source_ref, s.quantity_t::text, s.voided_at, r.payload->>'cnCode' AS cn_code
       FROM cbam_export_shipments s JOIN portal_project_records r ON r.id = s.product_record_id AND r.tenant_id = s.tenant_id
       WHERE s.tenant_id = $1 AND s.project_id = $2`, [job.tenant_id, job.project_id],
    )).rows.map((row) => ({ id: row.id, sourceRef: row.source_ref, quantityT: row.quantity_t,
      cnCode: row.cn_code, voidedAt: row.voided_at }));
    const attempt = (await client.query(
      `UPDATE extraction_jobs SET status = 'RUNNING', attempts = attempts + 1,
         lease_until = now() + interval '5 minutes', error_code = NULL, updated_at = now()
       WHERE id = $1 RETURNING attempts`, [job.id],
    )).rows[0].attempts;
    await client.query("INSERT INTO extraction_executions (job_id, attempt) VALUES ($1, $2)", [job.id, attempt]);
    return { id: job.id, evidenceId: job.evidence_id, tenantId: job.tenant_id, projectId: job.project_id,
      objectKey: job.object_key, derivativeSha256: job.derivative_sha256, attempt, shipments };
  }, options);
}

async function finishShipmentSourceJob({ jobId, attempt, status, errorCode = null, retryable = false, candidates = [], usage = null }, options = {}) {
  if (!["SUCCEEDED", "NEEDS_MANUAL_REVIEW", "FAILED"].includes(status)
    || (status === "SUCCEEDED") !== Boolean(candidates.length)
    || (errorCode !== null && !/^[A-Z0-9_]{1,64}$/.test(errorCode))) throw fail("VALIDATION_FAILED", 400, "发运定位结果不正确");
  const next = status === "FAILED" && retryable && attempt < MAX_ATTEMPTS ? "QUEUED" : status;
  return withTransaction(async (client) => {
    const job = (await client.query(
      `UPDATE extraction_jobs SET status = $3, error_code = $4, lease_until = NULL, updated_at = now(),
         finished_at = CASE WHEN $3 = 'QUEUED' THEN NULL ELSE now() END,
         not_before = CASE WHEN $3 = 'QUEUED' THEN now() + interval '1 minute' * attempts ELSE not_before END
       WHERE id = $1 AND attempts = $2 AND status = 'RUNNING' AND lease_until >= now()
       RETURNING tenant_id, evidence_id, provider, model, extractor_version`,
      [jobId, attempt, next, errorCode],
    )).rows[0];
    if (!job) return false;
    const execution = (await client.query(
      `UPDATE extraction_executions SET status = $3, error_code = $4, usage = $5::jsonb, finished_at = now()
       WHERE job_id = $1 AND attempt = $2 AND status = 'RUNNING' RETURNING id`,
      [jobId, attempt, status === "FAILED" ? "FAILED" : "SUCCEEDED", errorCode, usage ? JSON.stringify(usage) : null],
    )).rows[0];
    if (status === "SUCCEEDED") {
      await client.query(
        `UPDATE cbam_shipment_source_candidates SET status = 'SUPERSEDED', revision = revision + 1
         WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW'`, [job.tenant_id, job.evidence_id],
      );
      for (const [index, item] of candidates.entries()) await client.query(
        `INSERT INTO cbam_shipment_source_candidates
           (tenant_id, project_id, evidence_id, job_id, execution_id, ordinal, proposal, source_locators, flags)
         SELECT e.tenant_id, e.project_id, e.id, $2, $3, $4, $5::jsonb, $6::jsonb, $7::text[]
         FROM portal_evidence e WHERE e.id = $1 AND e.tenant_id = $8`,
        [job.evidence_id, jobId, execution.id, index + 1, JSON.stringify(item.proposal),
          JSON.stringify(item.sourceLocators), item.flags, job.tenant_id],
      );
    }
    await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
       VALUES ($1, 'portal.cbam.shipment.source_extract', 'portal_evidence', $2, $3::jsonb)`,
      [job.tenant_id, job.evidence_id, JSON.stringify({ status: next, errorCode, attempt,
        executionId: execution.id, provider: job.provider, model: job.model, candidates: candidates.length })],
    );
    return true;
  }, options);
}

// The enterprise asks the Agent to read shipments from an older customs original.
async function requestShipmentSourceRead(session, { evidenceId, agentOn = false, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!session.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "由企业管理员或项目协调人发起");
  if (!agentOn) throw fail("DEPENDENCY_UNAVAILABLE", 503, "该企业未开启 Agent 读资料");
  if (!UUID.test(String(evidenceId || ""))) throw fail("VALIDATION_FAILED", 400, "资料标识不正确");
  return withTransaction(async (client) => {
    const evidence = (await client.query(
      `SELECT e.id, e.project_id FROM portal_evidence e
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id AND scan.stage = 'SCAN'
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED' AND e.declared_document_type = 'CUSTOMS_EXPORT'
         AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = e.tenant_id
           AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')`, [evidenceId, session.tenantId],
    )).rows[0];
    if (!evidence) throw fail("RESOURCE_NOT_FOUND", 404, "报关单原件不存在或不是当前版本");
    const inserted = (await client.query(
      `INSERT INTO shipment_source_read_requests (tenant_id, evidence_id, requested_by) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, evidence_id) DO NOTHING RETURNING id`, [session.tenantId, evidenceId, session.userId],
    )).rows[0];
    if (inserted) await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.shipment.source_read_request', 'portal_evidence', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, evidenceId,
        JSON.stringify({ projectId: evidence.project_id, requestId })],
    );
    return { evidenceId, requested: true, alreadyRequested: !inserted };
  }, options);
}

module.exports = { requestShipmentSourceRead, enqueueShipmentSourceJobs, claimShipmentSourceJob, finishShipmentSourceJob };
