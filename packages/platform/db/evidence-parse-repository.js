"use strict";

const { withClient, withTransaction } = require("./pool");

const MAX_ATTEMPTS = 5;

function invalid(message) {
  return Object.assign(new Error(message), { code: "VALIDATION_FAILED", httpStatus: 400 });
}

// Covers new uploads, files scanned before this table existed, and parser
// upgrades with one idempotent statement.
async function enqueueEvidenceParseJobs({ parserName, parserVersion }, options = {}) {
  return withClient(async (client) => (await client.query(
    `INSERT INTO evidence_parse_jobs (tenant_id, evidence_id, source_sha256, parser_name, parser_version)
     SELECT e.tenant_id, e.id, e.sha256, $1, $2
     FROM portal_evidence e
     JOIN tenants t ON t.id = e.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
       AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
     WHERE e.status = 'STORED'
       AND NOT EXISTS (SELECT 1 FROM evidence_parse_jobs j WHERE j.evidence_id = e.id
         AND j.source_sha256 = e.sha256 AND j.parser_name = $1 AND j.parser_version = $2)
     ON CONFLICT (evidence_id, source_sha256, parser_name, parser_version) DO NOTHING`,
    [parserName, parserVersion],
  )).rowCount, options);
}

async function claimEvidenceParseJob({ parserName, parserVersion }, options = {}) {
  return withTransaction(async (client) => {
    // A worker that died on its last attempt must not leave the job RUNNING forever.
    await client.query(
      `UPDATE evidence_parse_jobs SET status = 'FAILED', error_code = 'ATTEMPTS_EXHAUSTED',
         lease_until = NULL, finished_at = now(), updated_at = now()
       WHERE parser_name = $1 AND parser_version = $2 AND status = 'RUNNING'
         AND lease_until < now() AND attempts >= $3`,
      [parserName, parserVersion, MAX_ATTEMPTS],
    );
    const job = (await client.query(
      `SELECT j.id, j.tenant_id, j.evidence_id, j.source_sha256, e.object_key, e.byte_length, e.media_type, t.slug AS tenant_slug, t.agent_enabled
       FROM evidence_parse_jobs j
       JOIN portal_evidence e ON e.id = j.evidence_id AND e.tenant_id = j.tenant_id
       JOIN tenants t ON t.id = j.tenant_id
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
         AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       WHERE j.parser_name = $1 AND j.parser_version = $2
         AND e.status = 'STORED' AND j.source_sha256 = e.sha256
         AND ((j.status = 'QUEUED' AND j.not_before <= now())
           OR (j.status = 'RUNNING' AND j.lease_until < now()))
       ORDER BY j.created_at, j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
      [parserName, parserVersion],
    )).rows[0];
    if (!job) return null;
    const { attempts } = (await client.query(
      `UPDATE evidence_parse_jobs SET status = 'RUNNING', attempts = attempts + 1,
         lease_until = now() + interval '10 minutes', error_code = NULL, updated_at = now()
       WHERE id = $1 RETURNING attempts`,
      [job.id],
    )).rows[0];
    return { id: job.id, tenantId: job.tenant_id, evidenceId: job.evidence_id, attempt: attempts,
      objectKey: job.object_key, byteLength: job.byte_length, mediaType: job.media_type, sha256: job.source_sha256,
      // Reading a scan sends it to the OCR engine: only where the enterprise turned its Agent on.
      tenantSlug: job.tenant_slug, agentEnabled: Boolean(job.agent_enabled) };
  }, options);
}

async function finishEvidenceParseJob({ jobId, attempt, status, errorCode = null, derivative = null, retryable = false }, options = {}) {
  if (!["SUCCEEDED", "NEEDS_MANUAL_REVIEW", "FAILED"].includes(status) || !Number.isInteger(attempt) || attempt < 1
    || (status === "SUCCEEDED") !== Boolean(derivative)
    || (status === "SUCCEEDED") === Boolean(errorCode)
    || (errorCode !== null && !/^[A-Z0-9_]{1,64}$/.test(errorCode))) throw invalid("解析结果不正确");
  const next = status === "FAILED" && retryable && attempt < MAX_ATTEMPTS ? "QUEUED" : status;
  return withTransaction(async (client) => {
    const row = (await client.query(
      `UPDATE evidence_parse_jobs
       SET status = $3, error_code = $4, lease_until = NULL, updated_at = now(),
           finished_at = CASE WHEN $3 = 'QUEUED' THEN NULL ELSE now() END,
           not_before = CASE WHEN $3 = 'QUEUED' THEN now() + interval '1 minute' * attempts ELSE not_before END
       WHERE id = $1 AND attempts = $2 AND status = 'RUNNING' AND lease_until >= now()
       RETURNING tenant_id, evidence_id, parser_name, parser_version, source_sha256`,
      [jobId, attempt, next, errorCode],
    )).rows[0];
    if (!row) return false;
    if (derivative) {
      await client.query(
        `INSERT INTO evidence_derivatives (tenant_id, evidence_id, job_id, parser_name, parser_version,
           source_sha256, object_key, sha256, byte_length, stats)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
        [row.tenant_id, row.evidence_id, jobId, row.parser_name, row.parser_version, row.source_sha256,
          derivative.objectKey, derivative.sha256, derivative.byteLength, JSON.stringify(derivative.stats)],
      );
    }
    await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
       VALUES ($1, 'portal.evidence.parse', 'portal_evidence', $2, $3::jsonb)`,
      [row.tenant_id, row.evidence_id, JSON.stringify({ status: next, errorCode, attempt,
        parser: `${row.parser_name}@${row.parser_version}`, derivativeSha256: derivative?.sha256 || null })],
    );
    return true;
  }, options);
}

module.exports = { enqueueEvidenceParseJobs, claimEvidenceParseJob, finishEvidenceParseJob };
