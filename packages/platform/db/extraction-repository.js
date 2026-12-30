"use strict";

const { withClient, withTransaction } = require("./pool");
const { DATA_ITEMS, USAGE_ITEMS, dataItem, allowedBases } = require("../data-items.js");
const { namesCompany, normalizePrecursorChoice, declaredPrecursors } = require("../product-variants.js");
const { normalizeAllocation, stepKey, stepStatus } = require("../outsourced-steps.js");
const { normalizeDocumentRef } = require("../precursor-extraction.js");
const { parseNumber, requestedRange, isoDate } = require("../energy-extraction.js");
const { isScopedContributor } = require("./portal-repository");

const MAX_ATTEMPTS = 3;
const CONFIRM_ROLES = ["customer_admin", "customer_owner"];
const REJECT_ROLES = [...CONFIRM_ROLES, "customer_contrib"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
// Only the latest derivative of a clean, stored and not-superseded original.
const ELIGIBLE = `
  JOIN portal_evidence e ON e.id = d.evidence_id AND e.tenant_id = d.tenant_id
    AND e.status = 'STORED' AND e.sha256 = d.source_sha256
  JOIN tenants t ON t.id = e.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
  -- A sealed year takes no new work: its tables refuse writes (P2370), and one such row
  -- would fail the whole batch for every enterprise.
  JOIN portal_annual_projects ep ON ep.id = e.project_id AND ep.tenant_id = e.tenant_id AND ep.sealed_at IS NULL
  JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
    AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
  JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id
    AND r.kind = 'material_request' AND r.payload->>'dataItemCode' = ANY(ARRAY['${Object.keys(DATA_ITEMS).filter((code) => DATA_ITEMS[code].extract).join("','")}'])`;
const CURRENT = `
  NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
  AND NOT EXISTS (SELECT 1 FROM evidence_derivatives later WHERE later.evidence_id = d.evidence_id
    AND (later.created_at, later.id) > (d.created_at, d.id))`;

// Proposing where an unfiled document belongs is a job of its own, so that the same
// derivative can be read for quantities once it is filed.
const JOB_VERSION = `CASE WHEN r.payload->>'dataItemCode' = 'UNFILED_DOCUMENTS' THEN $1 || '-filing' ELSE $1 END`;

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

async function facilityScope(client, tenantId, projectId, facilityId) {
  const products = (await client.query(
    `SELECT DISTINCT p.id, p.payload FROM portal_project_records k
     JOIN portal_project_records p ON p.id::text = k.payload->>'productId' AND p.tenant_id = k.tenant_id AND p.project_id = k.project_id AND p.kind = 'product'
     WHERE k.tenant_id = $1 AND k.project_id = $2 AND k.kind = 'production_link' AND k.payload->>'facilityId' = $3::text`,
    [tenantId, projectId, facilityId],
  )).rows.map((row) => ({ id: row.id, name: row.payload.name, variant: row.payload.variant || "", precursors: row.payload.precursors || [] }));
  return { products, declared: declaredPrecursors(products) };
}

// A counted step declared on this product at this facility.
async function countedStep(client, tenantId, projectId, facilityId, productId, key) {
  const link = (await client.query(
    `SELECT payload->'outsourced' AS steps FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'production_link'
       AND payload->>'facilityId' = $3::text AND payload->>'productId' = $4::text`,
    [tenantId, projectId, facilityId, productId],
  )).rows[0];
  return (link?.steps || []).find((row) => stepKey(row) === key && stepStatus(row) === "COUNTED") || null;
}

// A checked file of the same request that has not been replaced.
async function currentEvidence(client, tenantId, requestId, evidenceId, documentType) {
  if (!UUID.test(String(evidenceId || ""))) return null;
  return (await client.query(
    `SELECT e.id, e.sha256 FROM portal_evidence e
     JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
     WHERE e.id = $1 AND e.tenant_id = $2 AND e.material_request_id = $3 AND e.status = 'STORED' AND e.declared_document_type = $4
       AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') FOR UPDATE OF e`,
    [evidenceId, tenantId, requestId, documentType],
  )).rows[0] || null;
}

async function enqueueExtractionJobs({ extractorVersion, provider, model, tenantSlugs }, options = {}) {
  return withClient(async (client) => (await client.query(
    `INSERT INTO extraction_jobs (tenant_id, evidence_id, derivative_id, extractor_version, provider, model)
     SELECT d.tenant_id, d.evidence_id, d.id, ${JOB_VERSION}, $2, $3 FROM evidence_derivatives d ${ELIGIBLE}
     WHERE (t.slug = ANY($4::text[]) OR t.agent_enabled) AND ${CURRENT}
       AND NOT EXISTS (SELECT 1 FROM extraction_candidates c WHERE c.evidence_id = e.id AND c.status = 'APPLIED')
       AND NOT EXISTS (SELECT 1 FROM scope_candidates c WHERE c.evidence_id = e.id AND c.status IN ('ACCEPTED', 'REJECTED'))
     ON CONFLICT (derivative_id, extractor_version, provider, model) DO NOTHING`,
    [extractorVersion, provider, model, tenantSlugs],
  )).rowCount, options);
}

async function claimExtractionJob({ extractorVersion, provider, model, tenantSlugs }, options = {}) {
  return withTransaction(async (client) => {
    await client.query(
      `WITH expired AS (
         SELECT id, attempts FROM extraction_jobs WHERE status = 'RUNNING' AND lease_until < now() FOR UPDATE SKIP LOCKED
       ), closed AS (
         UPDATE extraction_executions x SET status = 'FAILED', error_code = 'LEASE_EXPIRED', finished_at = now()
         FROM expired WHERE x.job_id = expired.id AND x.status = 'RUNNING'
       )
       UPDATE extraction_jobs j SET
         status = CASE WHEN expired.attempts >= $1 THEN 'FAILED' ELSE 'QUEUED' END,
         error_code = CASE WHEN expired.attempts >= $1 THEN 'ATTEMPTS_EXHAUSTED' END,
         finished_at = CASE WHEN expired.attempts >= $1 THEN now() END,
         lease_until = NULL, updated_at = now()
       FROM expired WHERE j.id = expired.id`,
      [MAX_ATTEMPTS],
    );
    // The tenant list is re-checked here so that removing a tenant stops queued work.
    const job = (await client.query(
      `SELECT j.id, j.tenant_id, j.evidence_id, d.object_key, d.sha256 AS derivative_sha256,
              r.payload->>'period' AS requested_period, r.payload->>'facilityId' AS facility_id, e.project_id,
              r.payload->>'dataItemCode' AS item, e.declared_document_type AS document_type, r.payload->>'span' AS span
       FROM extraction_jobs j
       JOIN evidence_derivatives d ON d.id = j.derivative_id AND d.tenant_id = j.tenant_id ${ELIGIBLE}
       WHERE j.extractor_version = ${JOB_VERSION} AND j.provider = $2 AND j.model = $3 AND (t.slug = ANY($4::text[]) OR t.agent_enabled)
         AND j.status = 'QUEUED' AND j.not_before <= now() AND ${CURRENT}
       ORDER BY j.created_at, j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
      [extractorVersion, provider, model, tenantSlugs],
    )).rows[0];
    if (!job) return null;
    const facilities = (await client.query(
      `SELECT id, payload->>'name' AS name, payload->>'location' AS location FROM portal_project_records
       WHERE tenant_id = $1 AND project_id = $2 AND kind = 'facility'`,
      [job.tenant_id, job.project_id],
    )).rows;
    // Precursors and production are matched against the products made at this facility.
    const scope = job.span !== "YEAR" && (dataItem(job.item).perPrecursor || job.item === "PRODUCTION_T") ? await facilityScope(client, job.tenant_id, job.project_id, job.facility_id) : null;
    // A year document is read sheet by sheet against every facility and what it makes.
    const facilityScopes = job.span === "YEAR" ? await Promise.all(facilities.map(async (item) => ({ id: item.id, name: item.name, ...(await facilityScope(client, job.tenant_id, job.project_id, item.id)) }))) : null;
    // Scope documents are matched against every product of the project.
    const projectProducts = dataItem(job.item).scope ? (await client.query(
      `SELECT id, payload FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'product'`, [job.tenant_id, job.project_id],
    )).rows.map((row) => ({ id: row.id, name: row.payload.name, variant: row.payload.variant || "", cnCode: row.payload.cnCode })) : null;
    const { attempts } = (await client.query(
      `UPDATE extraction_jobs SET status = 'RUNNING', attempts = attempts + 1,
         lease_until = now() + interval '5 minutes', error_code = NULL, updated_at = now()
       WHERE id = $1 RETURNING attempts`, [job.id],
    )).rows[0];
    await client.query("INSERT INTO extraction_executions (job_id, attempt) VALUES ($1, $2)", [job.id, attempts]);
    return { id: job.id, evidenceId: job.evidence_id, attempt: attempts, objectKey: job.object_key,
      derivativeSha256: job.derivative_sha256, requestedPeriod: job.requested_period,
      dataItemCode: job.item, documentType: job.document_type, ...(scope || {}), ...(projectProducts ? { projectProducts } : {}),
      ...(dataItem(job.item).inbox ? { projectFacilities: facilities.map(({ id, name, location }) => ({ id, name, location })) } : {}),
      ...(facilityScopes ? { span: "YEAR", facilityId: job.facility_id, facilityScopes } : {}),
      facilityName: facilities.find((item) => item.id === job.facility_id)?.name || "",
      otherFacilityNames: facilities.filter((item) => item.id !== job.facility_id).map((item) => item.name) };
  }, options);
}

async function finishExtractionJob({ jobId, attempt, status, errorCode = null, retryable = false, candidates = [], usage = null }, options = {}) {
  // A year document may succeed for some sheets and say why others were not read (PARTIAL_…).
  if (!["SUCCEEDED", "NEEDS_MANUAL_REVIEW", "FAILED"].includes(status)
    || (status === "SUCCEEDED") !== (candidates.length > 0) || (status === "SUCCEEDED") === Boolean(errorCode && !String(errorCode).startsWith("PARTIAL_"))
    || (errorCode !== null && !/^[A-Z0-9_]{1,64}$/.test(errorCode))) throw fail("VALIDATION_FAILED", 400, "提取结果不正确");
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
    if (status === "SUCCEEDED" && candidates[0].filing) {
      await client.query(
        `UPDATE filing_candidates SET status = 'SUPERSEDED', revision = revision + 1
         WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW'`,
        [job.tenant_id, job.evidence_id],
      );
      for (const [index, item] of candidates.entries()) {
        const inserted = await client.query(
          `INSERT INTO filing_candidates (tenant_id, project_id, evidence_id, job_id, execution_id, ordinal, proposal, source_locators, flags)
           SELECT e.tenant_id, e.project_id, e.id, $2, $3, $4, $5::jsonb, $6::jsonb, $7::text[] FROM portal_evidence e WHERE e.id = $1 AND e.tenant_id = $8`,
          [job.evidence_id, jobId, execution.id, index + 1, JSON.stringify(item.proposal), JSON.stringify(item.sourceLocators), item.flags || [], job.tenant_id],
        );
        if (inserted.rowCount !== 1) throw fail("DEPENDENCY_UNAVAILABLE", 503, "候选无法登记");
      }
    } else if (status === "SUCCEEDED" && candidates[0].kind) {
      await client.query(
        `UPDATE scope_candidates SET status = 'SUPERSEDED', revision = revision + 1
         WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW'`,
        [job.tenant_id, job.evidence_id],
      );
      for (const [index, item] of candidates.entries()) {
        const inserted = await client.query(
          `INSERT INTO scope_candidates (tenant_id, project_id, evidence_id, job_id, execution_id, ordinal, kind, proposal, source_locators, flags)
           SELECT e.tenant_id, e.project_id, e.id, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::text[] FROM portal_evidence e WHERE e.id = $1 AND e.tenant_id = $9`,
          [job.evidence_id, jobId, execution.id, index + 1, item.kind, JSON.stringify(item.proposal), JSON.stringify(item.sourceLocators), item.flags || [], job.tenant_id],
        );
        if (inserted.rowCount !== 1) throw fail("DEPENDENCY_UNAVAILABLE", 503, "候选无法登记");
      }
    } else if (status === "SUCCEEDED") {
      await client.query(
        `UPDATE extraction_candidates SET status = 'SUPERSEDED', revision = revision + 1
         WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW' AND origin = 'MODEL'`,
        [job.tenant_id, job.evidence_id],
      );
      for (const [index, item] of candidates.entries()) {
        const inserted = await client.query(
          `INSERT INTO extraction_candidates (tenant_id, evidence_id, job_id, execution_id, ordinal, project_id,
             material_request_id, facility_record_id, data_item_code, raw_value, raw_unit, value, unit,
             period_start, period_end, source_locators, flags, output_basis, document_ref, product_record_id, precursor, precursor_key)
           SELECT e.tenant_id, e.id, $2, $3, $4, e.project_id, r.id, coalesce($19::uuid, (r.payload->>'facilityId')::uuid),
                  r.payload->>'dataItemCode', $5, $6, $7::numeric, $8, $9::date, $10::date, $11::jsonb, $12::text[], $14, $15, $16::uuid, $17::jsonb, $18
           FROM portal_evidence e JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id
           WHERE e.id = $1 AND e.tenant_id = $13`,
          [job.evidence_id, jobId, execution.id, index + 1, item.rawValue, item.rawUnit, item.value, item.unit,
            item.periodStart, item.periodEnd, JSON.stringify(item.sourceLocators), item.flags || [], job.tenant_id, item.outputBasis || null, item.documentRef || null,
            item.productRecordId || null, item.precursor ? JSON.stringify(item.precursor) : null, item.precursorKey || null, item.facilityRecordId || null],
        );
        if (inserted.rowCount !== 1) throw fail("DEPENDENCY_UNAVAILABLE", 503, "候选无法登记");
      }
    }
    await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
       VALUES ($1, 'portal.evidence.extract', 'portal_evidence', $2, $3::jsonb)`,
      [job.tenant_id, job.evidence_id, JSON.stringify({ status: next, errorCode, attempt, executionId: execution.id,
        provider: job.provider, model: job.model, extractorVersion: job.extractor_version, candidates: candidates.length })],
    );
    return true;
  }, options);
}

const OVERLAPS = `
  SELECT f.id, v.id AS version_id, v.revision FROM activity_facts f
  JOIN LATERAL (SELECT id, revision, period_start, period_end FROM activity_fact_versions
                WHERE fact_id = f.id ORDER BY revision DESC LIMIT 1) v ON true
  WHERE f.tenant_id = $1 AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)
    AND f.facility_record_id = $2 AND f.data_item_code = $3 AND f.product_record_id IS NOT DISTINCT FROM $6::uuid
    AND f.output_basis IS NOT DISTINCT FROM $7::text
    AND f.precursor_key IS NOT DISTINCT FROM $8::text AND f.step_key IS NOT DISTINCT FROM $10::text
    -- A document is the same document whatever date was read from it.
    AND (($9::text IS NOT NULL AND f.document_ref = $9) OR ($9::text IS NULL AND v.period_start <= $5::date AND v.period_end >= $4::date))`;

async function decideExtractionCandidate(session, { candidateId, expectedRevision, decision, note = null, replacesFactId = null, precursor = null, productRecordId = null, verification = null, volumeReference = null, edit = null, expectedEvidenceId = null, expectedProjectId = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (edit !== null && (decision !== "confirm" || typeof edit !== "object")) throw fail("VALIDATION_FAILED", 400, "只有确认时可以修改数值");
  const text = note === null || note === undefined ? null : String(note).trim().slice(0, 500) || null;
  if (!UUID.test(String(candidateId || "")) || (expectedEvidenceId !== null && !UUID.test(String(expectedEvidenceId)))
    || (expectedProjectId !== null && !UUID.test(String(expectedProjectId)))
    || !Number.isInteger(expectedRevision) || !["confirm", "reject"].includes(decision)
    || ((precursor !== null || productRecordId !== null || verification !== null || volumeReference !== null) && decision !== "confirm") || (productRecordId !== null && !UUID.test(String(productRecordId)))
    || (replacesFactId !== null && (decision !== "confirm" || !UUID.test(String(replacesFactId))))
    // A rejected value says why, for whoever enters it again.
    || (decision === "reject" && (!text || text.length < 2))) throw fail("VALIDATION_FAILED", 400, "候选操作不正确");
  return withTransaction(async (client) => {
    const member = (await client.query(
      `SELECT m.roles FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.user_id = $2 AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL FOR SHARE OF m`,
      [session.tenantId, session.userId],
    )).rows[0];
    const candidate = member && (await client.query(
      `SELECT c.*, l.master_id, l.version_id AS master_version_id, pl.master_id AS product_master_id, pl.version_id AS product_master_version_id, c.period_start::text AS start_text, c.period_end::text AS end_text, e.sha256 AS evidence_sha256,
              (e.status = 'STORED' AND (c.origin = 'MANUAL' OR e.sha256 = d.source_sha256) AND scan.id IS NOT NULL
               AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
               AND (c.product_record_id IS NULL OR EXISTS (SELECT 1 FROM portal_project_records k WHERE k.tenant_id = c.tenant_id AND k.project_id = c.project_id
                 AND k.kind = 'production_link' AND k.payload->>'facilityId' = c.facility_record_id::text AND k.payload->>'productId' = c.product_record_id::text))
               AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')) AS current
       FROM extraction_candidates c
       LEFT JOIN project_master_links l ON l.record_id = c.facility_record_id AND l.tenant_id = c.tenant_id
       LEFT JOIN project_master_links pl ON pl.record_id = c.product_record_id AND pl.tenant_id = c.tenant_id
       LEFT JOIN extraction_jobs j ON j.id = c.job_id LEFT JOIN evidence_derivatives d ON d.id = j.derivative_id
       JOIN portal_evidence e ON e.id = c.evidence_id AND e.tenant_id = c.tenant_id
       JOIN portal_annual_projects p ON p.id = c.project_id AND p.tenant_id = c.tenant_id
       LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
         AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       WHERE c.id = $1 AND c.tenant_id = $2 FOR UPDATE OF c, e`,
      [candidateId, session.tenantId],
    )).rows[0];
    if (!candidate) throw fail("RESOURCE_NOT_FOUND", 404, "候选不存在");
    if ((expectedEvidenceId && candidate.evidence_id !== String(expectedEvidenceId).toLowerCase())
      || (expectedProjectId && candidate.project_id !== String(expectedProjectId).toLowerCase())) {
      throw fail("RESOURCE_NOT_FOUND", 404, "候选不属于这份资料或年度项目");
    }
    const allowed = decision === "confirm" ? CONFIRM_ROLES : REJECT_ROLES;
    if (!member.roles.some((role) => allowed.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "当前角色不能执行该操作");
    if (member.roles.includes("customer_contrib") && !member.roles.some((role) => CONFIRM_ROLES.includes(role))) {
      const assigned = (await client.query(
        `SELECT 1 FROM portal_project_records r WHERE r.id = $1 AND r.tenant_id = $2
           AND r.payload->>'assigneeUserId' = $3::text
           AND r.payload->>'facilityId' = $4::text`,
        [candidate.material_request_id, session.tenantId, session.userId, candidate.facility_record_id],
      )).rowCount;
      if (!assigned) throw fail("RESOURCE_NOT_FOUND", 404, "候选不属于分配给你的设施和材料");
    }
    if (candidate.status !== "READY_FOR_REVIEW" || candidate.revision !== expectedRevision) throw fail("REVISION_CONFLICT", 409, "候选已变化");
    let fact = null;
    let verified = null;
    if (decision === "confirm") {
      const item = dataItem(candidate.data_item_code);
      if (volumeReference !== null && (!item.gasVolume || !["C0", "C20"].includes(volumeReference))) throw fail("VALIDATION_FAILED", 400, "计量温度不正确");
      if (item.perPrecursor) {
        const chosen = precursor === null ? null : normalizePrecursorChoice(precursor);
        // A proposed match may be changed by the confirmer; a transcription says what it says.
        if (candidate.origin === "MANUAL" && ((chosen && chosen.key !== candidate.precursor_key) || (productRecordId && String(productRecordId).toLowerCase() !== candidate.product_record_id))) {
          throw fail("VALIDATION_FAILED", 400, "补录的数据请退回后重新填写");
        }
        candidate.precursor_key = chosen?.key || candidate.precursor_key;
        candidate.product_record_id = productRecordId ? String(productRecordId).toLowerCase() : candidate.product_record_id;
        const needsProduct = item.perProduct(candidate.output_basis);
        if (!candidate.precursor_key || needsProduct !== Boolean(candidate.product_record_id)) throw fail("VALIDATION_FAILED", 400, needsProduct ? "请选择领用的产品和前体" : "请选择对应的前体");
        const scope = await facilityScope(client, session.tenantId, candidate.project_id, candidate.facility_record_id);
        if (item.verified && JSON.parse(candidate.precursor_key)[1] !== "PURCHASED") throw fail("VALIDATION_FAILED", 400, "自产前体没有供应商声明");
        const match = scope.declared.find((entry) => entry.key === candidate.precursor_key && (!needsProduct || entry.productRecordId === candidate.product_record_id));
        if (!match) throw fail("VALIDATION_FAILED", 400, "该前体未列在此设施生产的产品中");
        candidate.precursor = match.precursor;
        // The document outranks the choice: a different supplier (a trader, say) needs a stated reason.
        const quoted = candidate.source_locators?.supplier?.quote;
        if (quoted && !namesCompany(match.precursor, quoted) && (text || "").length < 2) {
          throw fail("VALIDATION_FAILED", 400, "原文供应商与所选前体不一致，请说明原因");
        }
        const link = needsProduct ? (await client.query("SELECT master_id, version_id FROM project_master_links WHERE record_id = $1 AND tenant_id = $2", [candidate.product_record_id, session.tenantId])).rows[0] : null;
        candidate.product_master_id = link?.master_id || null;
        candidate.product_master_version_id = link?.version_id || null;
      } else if (precursor !== null) throw fail("VALIDATION_FAILED", 400, "该数据没有前体");
      else if (productRecordId !== null || (candidate.flags || []).includes("PRODUCT_UNRESOLVED")) {
        // A production figure whose product name did not match: the confirmer names the product.
        if (!(candidate.flags || []).includes("PRODUCT_UNRESOLVED") || candidate.product_record_id) throw fail("VALIDATION_FAILED", 400, "该数据的产品已确定");
        if (!productRecordId) throw fail("VALIDATION_FAILED", 400, "请选择这条产量对应的产品");
        const chosen = String(productRecordId).toLowerCase();
        const made = (await client.query(
          `SELECT 1 FROM portal_project_records k WHERE k.tenant_id = $1 AND k.project_id = $2 AND k.kind = 'production_link'
             AND k.payload->>'facilityId' = $3::text AND k.payload->>'productId' = $4::text`,
          [session.tenantId, candidate.project_id, candidate.facility_record_id, chosen])).rowCount;
        if (!made) throw fail("VALIDATION_FAILED", 400, "该产品不在此设施生产");
        const link = (await client.query("SELECT master_id, version_id FROM project_master_links WHERE record_id = $1 AND tenant_id = $2", [chosen, session.tenantId])).rows[0];
        Object.assign(candidate, { product_record_id: chosen, product_master_id: link?.master_id || null, product_master_version_id: link?.version_id || null });
      }
      if (item.perStep) {
        if (!await countedStep(client, session.tenantId, candidate.project_id, candidate.facility_record_id, candidate.product_record_id, candidate.step_key)) throw fail("VALIDATION_FAILED", 400, "该外协工序已不在产品的外协声明中");
        const support = candidate.source_locators?.allocation?.evidenceId;
        if (candidate.output_basis === "SHARE_ALLOCATED" && !await currentEvidence(client, session.tenantId, candidate.material_request_id, support, "ENERGY_INVOICE")) throw fail("REVISION_CONFLICT", 409, "用能原始记录已被更正或不可用");
      }
      if (!candidate.current) throw fail("REVISION_CONFLICT", 409, "原文件已被更正或不可用");
      if ((candidate.flags || []).includes("UNIT_UNCONFIRMED") && edit === null) throw fail("VALIDATION_FAILED", 400, "原文单位不是标准立方米，请在“修改数值”中对照原件选择单位后确认");
      // The confirmer may correct the value, unit or period against the original before
      // confirming (2026-12-15). The candidate keeps what was read or entered; the fact
      // records the corrected value and, beside it, what it was and who changed it.
      let edited = null;
      if (edit !== null) {
        if (candidate.source_locators?.allocation) throw fail("VALIDATION_FAILED", 400, "按比例分摊的数据请退回后重新录入");
        const day = (value) => { const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? "")); return match && isoDate(match[1], match[2], match[3]); };
        let raw = null;
        try { raw = parseNumber(String(edit.value ?? "")); } catch { raw = null; }
        const unit = String(edit.unit ?? "");
        const factor = Object.hasOwn(item.units, unit) ? item.units[unit] : null;
        const start = day(edit.periodStart);
        const end = day(edit.periodEnd);
        if (!raw || !factor || !start || !end || start > end) throw fail("VALIDATION_FAILED", 400, "请填写有效的数值、单位和期间");
        if (item.max && Number(raw) * Number(factor) > item.max) throw fail("VALIDATION_FAILED", 400, "数值超出合理范围，请核对单位");
        const period = (await client.query("SELECT payload->>'period' AS period FROM portal_project_records WHERE id = $1 AND tenant_id = $2", [candidate.material_request_id, session.tenantId])).rows[0]?.period;
        const range = period ? requestedRange(period, item.yearsBack || 0) : null;
        if (range && (start < range.start || end > range.end)) throw fail("VALIDATION_FAILED", 400, "期间须在该资料的收资期间内");
        const before = { rawValue: candidate.raw_value, rawUnit: candidate.raw_unit, value: String(candidate.value), periodStart: candidate.start_text, periodEnd: candidate.end_text };
        const value = String(Number((Number(raw) * Number(factor)).toFixed(6)));
        if (before.rawValue !== String(edit.value).trim() || before.rawUnit !== unit || before.periodStart !== start || before.periodEnd !== end) {
          edited = { by: session.name || session.email, at: new Date().toISOString(), before };
          Object.assign(candidate, { raw_value: String(edit.value).trim(), raw_unit: unit, value, start_text: start, end_text: end });
          candidate.source_locators = { ...(candidate.source_locators || {}), edited };
        }
      }
      if (verification !== null) {
        const verifier = String(verification.verifier ?? "").replace(/\s+/g, " ").trim();
        const reference = normalizeDocumentRef(verification.reportNo);
        if (!item.verified || verifier.length < 2 || verifier.length > 120 || !reference || !UUID.test(String(verification.evidenceId || ""))) throw fail("VALIDATION_FAILED", 400, "请填写核查机构、报告编号并选择核查报告");
        // The report is a file of its own: uploaded for the same request, checked and not replaced.
        const report = await currentEvidence(client, session.tenantId, candidate.material_request_id, verification.evidenceId, "VERIFICATION_REPORT");
        if (!report) throw fail("VALIDATION_FAILED", 400, "核查报告不存在、未通过安全检查或已被更正");
        verified = { verifier, reference, evidenceId: report.id, sha256: report.sha256 };
      }
      // Two users confirming overlapping periods must not both succeed.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [`activity-fact|${session.tenantId}|${candidate.facility_record_id}|${candidate.data_item_code}|${candidate.product_record_id || ""}|${candidate.output_basis || ""}|${candidate.precursor_key || ""}|${candidate.step_key || ""}`]);
      const overlaps = (await client.query(OVERLAPS, [session.tenantId, candidate.facility_record_id, candidate.data_item_code,
        candidate.start_text, candidate.end_text, candidate.product_record_id, candidate.output_basis, candidate.precursor_key, candidate.document_ref, candidate.step_key])).rows;
      const replaced = replacesFactId ? (await client.query(
        `SELECT f.id, v.id AS version_id, v.revision FROM activity_facts f
         JOIN LATERAL (SELECT id, revision FROM activity_fact_versions WHERE fact_id = f.id ORDER BY revision DESC LIMIT 1) v ON true
         WHERE f.id = $1 AND f.tenant_id = $2 AND f.facility_record_id = $3 AND f.data_item_code = $4
           AND f.product_record_id IS NOT DISTINCT FROM $5::uuid AND f.output_basis IS NOT DISTINCT FROM $6::text
           AND f.precursor_key IS NOT DISTINCT FROM $7::text AND f.document_ref IS NOT DISTINCT FROM $8::text
           AND f.step_key IS NOT DISTINCT FROM $9::text
           AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)`,
        [replacesFactId, session.tenantId, candidate.facility_record_id, candidate.data_item_code,
          candidate.product_record_id, candidate.output_basis, candidate.precursor_key, candidate.document_ref, candidate.step_key],
      )).rows[0] : null;
      if (overlaps.some((row) => row.id !== replaced?.id) || (replacesFactId && !replaced)) throw fail("REVISION_CONFLICT", 409, "该期间已有确认的用量");
      const factId = replaced?.id || (await client.query(
        "INSERT INTO activity_facts (tenant_id, facility_record_id, data_item_code, facility_master_id, product_record_id, product_master_id, output_basis, precursor, precursor_key, document_ref, step_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11) RETURNING id",
        [session.tenantId, candidate.facility_record_id, candidate.data_item_code, candidate.master_id, candidate.product_record_id, candidate.product_master_id, candidate.output_basis,
          candidate.precursor ? JSON.stringify(candidate.precursor) : null, candidate.precursor_key, candidate.document_ref, candidate.step_key],
      )).rows[0].id;
      const version = (await client.query(
        `INSERT INTO activity_fact_versions (tenant_id, fact_id, revision, parent_version_id, candidate_id, evidence_id,
           evidence_sha256, raw_value, raw_unit, value, unit, period_start, period_end, source_locators, confirmed_by, note, facility_master_version_id, product_master_version_id,
           verifier, verification_ref, verification_evidence_id, verification_evidence_sha256, volume_reference)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17, $18, $19, $20, $21, $22, $23) RETURNING id, revision`,
        [session.tenantId, factId, (replaced?.revision || 0) + 1, replaced?.version_id || null, candidate.id, candidate.evidence_id,
          candidate.evidence_sha256, candidate.raw_value, candidate.raw_unit, candidate.value, candidate.unit,
          candidate.start_text, candidate.end_text, JSON.stringify(candidate.source_locators), session.userId, text, candidate.master_version_id, candidate.product_master_version_id,
          verified?.verifier || null, verified?.reference || null, verified?.evidenceId || null, verified?.sha256 || null, volumeReference],
      )).rows[0];
      fact = { id: factId, versionId: version.id, revision: version.revision };
    }
    const status = decision === "confirm" ? "APPLIED" : "REJECTED";
    await client.query(
      `UPDATE extraction_candidates SET status = $2, revision = revision + 1, decided_by = $3, decided_at = now(), decision_note = $4,
         product_record_id = $5, precursor = $6::jsonb, precursor_key = $7 WHERE id = $1`,
      [candidate.id, status, session.userId, text, candidate.product_record_id, candidate.precursor ? JSON.stringify(candidate.precursor) : null, candidate.precursor_key],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, 'extraction_candidate', $5, $6::jsonb)`,
      [session.tenantId, session.userId, session.email, `portal.candidate.${decision}`, candidate.id,
        JSON.stringify({ requestId, fact, replacesFactId, evidenceId: candidate.evidence_id, ...(candidate.source_locators?.edited ? { edited: candidate.source_locators.edited } : {}), ...(candidate.precursor ? { precursor: candidate.precursor, productRecordId: candidate.product_record_id } : {}), ...(verified ? { verification: verified } : {}) })],
    );
    return { candidateId: candidate.id, status, fact };
  }, options);
}

async function enterManualUsage(session, { evidenceId, value, unit, periodStart, periodEnd, sourceNote, productRecordId = null, outputBasis = null, precursor = null, documentRef = null, outsourcedStep = null, allocation = null, facilityId = null, documentType = null, expectedProjectId = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const note = String(sourceNote ?? "").replace(/\s+/g, " ").trim();
  const day = (text) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? ""));
    return match && isoDate(match[1], match[2], match[3]);
  };
  const start = day(periodStart);
  const end = day(periodEnd);
  let raw = null;
  try { raw = parseNumber(String(value ?? "")); } catch { raw = null; }
  if (!UUID.test(String(evidenceId || "")) || (expectedProjectId !== null && !UUID.test(String(expectedProjectId)))
    || !raw || (productRecordId !== null && !UUID.test(String(productRecordId))) || !start || !end || start > end || note.length < 2 || note.length > 300) {
    throw fail("VALIDATION_FAILED", 400, "请填写有效的用量、单位、期间和原文位置");
  }
  return withTransaction(async (client) => {
    const evidence = (await client.query(
      `SELECT e.id, e.project_id, r.id AS request_id, r.payload->>'facilityId' AS facility_id,
              r.payload->>'period' AS period, r.payload->>'dataItemCode' AS item, e.declared_document_type AS document_type, m.roles
       FROM portal_evidence e
       JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id
         AND r.kind = 'material_request' AND r.payload->>'dataItemCode' = ANY($4::text[])
       JOIN portal_annual_projects p ON p.id = e.project_id AND p.tenant_id = e.tenant_id AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
         AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       JOIN tenants t ON t.id = e.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = e.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED'
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
       FOR UPDATE OF e FOR SHARE OF m`,
      [evidenceId, session.tenantId, session.userId, USAGE_ITEMS],
    )).rows[0];
    if (!evidence) throw fail("RESOURCE_NOT_FOUND", 404, "资料不存在、未通过安全检查或已被更正");
    if (expectedProjectId && evidence.project_id !== String(expectedProjectId).toLowerCase()) throw fail("RESOURCE_NOT_FOUND", 404, "资料不属于这个年度项目");
    if (evidence.roles.includes("customer_contrib") && !evidence.roles.some((role) => CONFIRM_ROLES.includes(role))) {
      const assigned = (await client.query(
        `SELECT 1 FROM portal_project_records r WHERE r.id = $1 AND r.tenant_id = $2
           AND r.payload->>'assigneeUserId' = $3::text
           AND r.payload->>'facilityId' = $4::text`,
        [evidence.request_id, session.tenantId, session.userId, evidence.facility_id],
      )).rowCount;
      if (!assigned) throw fail("RESOURCE_NOT_FOUND", 404, "资料不属于分配给你的设施和材料");
    }
    // A document filed for several facilities: the person entering a value says whose it is.
    if (!evidence.facility_id) {
      if (!UUID.test(String(facilityId || ""))) throw fail("VALIDATION_FAILED", 400, "请选择这个数值所属的设施");
      const linked = (await client.query(
        `SELECT 1 FROM portal_project_records f WHERE f.id = $1 AND f.tenant_id = $2 AND f.project_id = $3 AND f.kind = 'facility'
           AND EXISTS (SELECT 1 FROM portal_project_records l WHERE l.tenant_id = f.tenant_id AND l.project_id = f.project_id AND l.kind = 'production_link' AND l.payload->>'facilityId' = f.id::text)`,
        [String(facilityId).toLowerCase(), session.tenantId, evidence.project_id],
      )).rowCount;
      if (!linked) throw fail("VALIDATION_FAILED", 400, "该设施不在本项目或没有生产关系");
      evidence.facility_id = String(facilityId).toLowerCase();
    } else if (facilityId !== null && String(facilityId).toLowerCase() !== evidence.facility_id) throw fail("VALIDATION_FAILED", 400, "资料已归入其他设施");
    if (!evidence.roles.some((role) => REJECT_ROLES.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "当前角色不能录入用量");
    const item = dataItem(evidence.item);
    const factor = Object.hasOwn(item.units, String(unit)) ? item.units[unit] : null;
    if (!factor || item.perProduct(outputBasis) !== (productRecordId !== null)) throw fail("VALIDATION_FAILED", 400, "单位或产品与资料类型不符");
    // A file uploaded as "not sure" gets its kind when its values are entered, once, from
    // the kinds its plan accepts; the declaration is recorded like any other.
    if (documentType !== null && documentType !== undefined) {
      if (evidence.document_type !== "UNCLASSIFIED" || !item.evidence || !allowedBases(evidence.item, documentType).length) throw fail("VALIDATION_FAILED", 400, "资料种类不正确");
      await client.query("UPDATE portal_evidence SET declared_document_type = $3 WHERE id = $1 AND tenant_id = $2", [evidence.id, session.tenantId, documentType]);
      await client.query(
        `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
         VALUES ($1, $2, $3, 'portal.evidence.declare_type', 'portal_evidence', $4, $5::jsonb)`,
        [session.tenantId, session.userId, session.email || null, evidence.id, JSON.stringify({ documentType, requestId })],
      );
      evidence.document_type = documentType;
    }
    if (item.evidence) {
      const allowed = allowedBases(evidence.item, evidence.document_type);
      if (!allowed.length) throw fail("VALIDATION_FAILED", 400, item.evidenceError);
      if (!allowed.includes(outputBasis)) throw fail("VALIDATION_FAILED", 400, "口径与单据种类不符");
    } else if (outputBasis !== null) throw fail("VALIDATION_FAILED", 400, "该资料没有口径");
    const docRef = item.perPrecursor ? normalizeDocumentRef(documentRef) : null;
    let match = null;
    if (item.perPrecursor) {
      const chosen = normalizePrecursorChoice(precursor);
      if (!docRef) throw fail("VALIDATION_FAILED", 400, "请填写单据号");
      const scope = await facilityScope(client, session.tenantId, evidence.project_id, evidence.facility_id);
      if (item.verified && chosen.precursor.sourcing !== "PURCHASED") throw fail("VALIDATION_FAILED", 400, "自产前体没有供应商声明");
      match = scope.declared.find((entry) => entry.key === chosen.key && (!productRecordId || entry.productRecordId === String(productRecordId).toLowerCase()));
      if (!match) throw fail("VALIDATION_FAILED", 400, "该前体未列在此设施生产的产品中");
    } else if (precursor !== null || documentRef !== null) throw fail("VALIDATION_FAILED", 400, "该资料没有前体或单据号");
    if (productRecordId !== null) {
      const link = await client.query(
        `SELECT 1 FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'production_link'
           AND payload->>'facilityId' = $3 AND payload->>'productId' = $4 LIMIT 1`,
        [session.tenantId, evidence.project_id, evidence.facility_id, String(productRecordId).toLowerCase()],
      );
      if (!link.rowCount) throw fail("VALIDATION_FAILED", 400, "该产品不在此设施生产");
    }
    let step = null;
    let share = null;
    if (item.perStep) {
      const row = { step: String(outsourcedStep?.step ?? ""), contractor: String(outsourcedStep?.contractor ?? "") };
      step = stepKey(row);
      if (!await countedStep(client, session.tenantId, evidence.project_id, evidence.facility_id, String(productRecordId).toLowerCase(), step)) throw fail("VALIDATION_FAILED", 400, "请先在产品的外协声明中列出该天然气工序");
      if (outputBasis === "SHARE_ALLOCATED") {
        const support = await currentEvidence(client, session.tenantId, evidence.request_id, allocation?.evidenceId, "ENERGY_INVOICE");
        if (!support) throw fail("VALIDATION_FAILED", 400, "按比例分摊须附外协厂的用能原始记录或账单");
        share = { ...normalizeAllocation(allocation, parseNumber), evidenceId: support.id, sha256: support.sha256 };
      } else if (allocation !== null) throw fail("VALIDATION_FAILED", 400, "按批次计量不需要分摊");
    } else if (outsourcedStep !== null || allocation !== null) throw fail("VALIDATION_FAILED", 400, "该资料没有外协工序");
    if (item.max && Number(raw) * Number(factor) > item.max) throw fail("VALIDATION_FAILED", 400, "数值超出合理范围，请核对单位");
    const range = requestedRange(evidence.period, item.yearsBack || 0);
    if (start < range.start || end > range.end) throw fail("VALIDATION_FAILED", 400, "期间须在该资料的收资期间内");
    const candidate = (await client.query(
      `INSERT INTO extraction_candidates (tenant_id, evidence_id, origin, entered_by, ordinal, project_id, material_request_id,
         facility_record_id, data_item_code, raw_value, raw_unit, value, unit, period_start, period_end, source_locators, product_record_id, output_basis, precursor, precursor_key, document_ref, step_key)
       VALUES ($1, $2, 'MANUAL', $3, 1, $4, $5, $6, $7, $8, $9, CASE WHEN $22::numeric IS NULL THEN $10::numeric * $11::numeric ELSE round($10::numeric * $11::numeric * $22::numeric / $23::numeric, 6) END, $15, $12::date, $13::date, $14::jsonb, $16, $17, $18::jsonb, $19, $20, $21)
       ON CONFLICT DO NOTHING RETURNING id, revision`,
      [session.tenantId, evidence.id, session.userId, evidence.project_id, evidence.request_id, evidence.facility_id, evidence.item,
        String(value).trim(), unit, raw, factor, start, end, JSON.stringify({ manual: { note }, ...(share ? { allocation: share } : {}) }), item.unit, productRecordId, outputBasis,
        match ? JSON.stringify(match.precursor) : null, match?.key || null, docRef, step, share?.ownBase || null, share?.totalBase || null],
    )).rows[0];
    if (!candidate) throw fail("REVISION_CONFLICT", 409, "相同的用量已在等待确认");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.candidate.enter', 'extraction_candidate', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, candidate.id, JSON.stringify({ requestId, evidenceId: evidence.id })],
    );
    return { candidateId: candidate.id, revision: candidate.revision, status: "READY_FOR_REVIEW" };
  }, options);
}

async function portalUsage(session, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (session.isDemo) return { candidates: [], facts: [], extractions: [], returned: [] };
  return withClient(async (client) => {
    if (!(await client.query("SELECT to_regclass('activity_fact_versions') IS NOT NULL AS ready")).rows[0].ready) return { candidates: [], facts: [], extractions: [], returned: [] };
    const candidates = (await client.query(
      `SELECT c.id, c.evidence_id, c.project_id, c.facility_record_id, c.data_item_code, c.raw_value, c.raw_unit,
              c.value::text AS value, c.unit, c.period_start::text AS period_start, c.period_end::text AS period_end,
              c.source_locators, c.flags, c.revision, c.origin, entrant.name AS entered_by, e.filename, facility.payload->>'name' AS facility_name,
              c.product_record_id, c.output_basis, c.precursor, c.document_ref, c.step_key, product.payload->>'name' AS product_name, product.payload->>'cnCode' AS product_cn, product.payload->>'variant' AS product_variant,
              EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') AS outdated,
              ARRAY(SELECT f.id FROM activity_facts f JOIN LATERAL (SELECT period_start, period_end FROM activity_fact_versions
                      WHERE fact_id = f.id ORDER BY revision DESC LIMIT 1) v ON true
                    WHERE f.tenant_id = c.tenant_id AND f.facility_record_id = c.facility_record_id AND f.data_item_code = c.data_item_code AND f.product_record_id IS NOT DISTINCT FROM c.product_record_id AND f.output_basis IS NOT DISTINCT FROM c.output_basis AND f.precursor_key IS NOT DISTINCT FROM c.precursor_key AND f.step_key IS NOT DISTINCT FROM c.step_key
                      AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)
                      AND ((c.document_ref IS NOT NULL AND f.document_ref = c.document_ref) OR (c.document_ref IS NULL AND v.period_start <= c.period_end AND v.period_end >= c.period_start)))::text[] AS conflicts
       FROM extraction_candidates c
       JOIN portal_evidence e ON e.id = c.evidence_id AND e.tenant_id = c.tenant_id
       JOIN portal_project_records facility ON facility.id = c.facility_record_id AND facility.tenant_id = c.tenant_id
       LEFT JOIN portal_project_records product ON product.id = c.product_record_id AND product.tenant_id = c.tenant_id
       LEFT JOIN users entrant ON entrant.id = c.entered_by
       WHERE c.tenant_id = $1 AND c.status = 'READY_FOR_REVIEW' ORDER BY c.period_start, c.created_at, c.id`,
      [session.tenantId],
    )).rows;
    const facts = (await client.query(
      `SELECT DISTINCT ON (f.id) f.id, f.facility_record_id, f.facility_master_id, f.data_item_code, v.id AS version_id, v.candidate_id AS source_candidate_id, v.revision, v.evidence_id, v.raw_value, v.raw_unit,
              v.value::text AS value, v.unit, v.period_start::text AS period_start, v.period_end::text AS period_end,
              v.source_locators, v.note AS correction_reason, v.confirmed_at, u.name AS confirmed_by, c.origin, entrant.name AS entered_by, e.filename,
              coalesce(pinned.payload, facility.payload)->>'name' AS facility_name, f.product_record_id, f.output_basis, f.precursor, f.document_ref, f.step_key, v.volume_reference, v.verifier, v.verification_ref, v.verification_evidence_id,
              EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = v.verification_evidence_id AND newer.status = 'STORED') AS verification_outdated, coalesce(made.payload, product.payload)->>'variant' AS product_variant,
              coalesce(made.payload, product.payload)->>'name' AS product_name, coalesce(made.payload, product.payload)->>'cnCode' AS product_cn
       FROM activity_facts f JOIN activity_fact_versions v ON v.fact_id = f.id AND v.tenant_id = f.tenant_id
       JOIN extraction_candidates c ON c.id = v.candidate_id AND c.tenant_id = v.tenant_id LEFT JOIN users entrant ON entrant.id = c.entered_by
       JOIN users u ON u.id = v.confirmed_by JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
       JOIN portal_project_records facility ON facility.id = f.facility_record_id AND facility.tenant_id = f.tenant_id
       LEFT JOIN portal_project_records product ON product.id = f.product_record_id AND product.tenant_id = f.tenant_id
       LEFT JOIN enterprise_master_versions made ON made.id = v.product_master_version_id AND made.tenant_id = v.tenant_id
       LEFT JOIN enterprise_master_versions pinned ON pinned.id = v.facility_master_version_id AND pinned.tenant_id = v.tenant_id
       WHERE f.tenant_id = $1 AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)
       ORDER BY f.id, v.revision DESC`,
      [session.tenantId],
    )).rows;
    const voidedFacts = (await client.query(
      `SELECT gone.fact_id, gone.project_id, gone.version_id, gone.reason, gone.voided_at,
              f.facility_record_id, f.product_record_id, f.output_basis, f.step_key, v.evidence_id,
              actor.name AS voided_by, v.raw_value, v.raw_unit, v.period_start::text AS period_start,
              v.period_end::text AS period_end, f.data_item_code, e.filename
       FROM activity_fact_voids gone JOIN activity_facts f ON f.id = gone.fact_id AND f.tenant_id = gone.tenant_id
       JOIN activity_fact_versions v ON v.id = gone.version_id AND v.tenant_id = gone.tenant_id
       JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = gone.tenant_id
       JOIN users actor ON actor.id = gone.voided_by WHERE gone.tenant_id = $1 ORDER BY gone.voided_at DESC`,
      [session.tenantId],
    )).rows;
    const factVersions = (await client.query(
      `SELECT v.fact_id, f.facility_record_id, v.id AS version_id, v.revision, v.evidence_id, v.raw_value, v.raw_unit,
              v.period_start::text AS period_start, v.period_end::text AS period_end, v.note,
              v.confirmed_at, actor.name AS confirmed_by, c.origin, entrant.name AS entered_by, e.filename
       FROM activity_fact_versions v JOIN activity_facts f ON f.id = v.fact_id AND f.tenant_id = v.tenant_id
       JOIN extraction_candidates c ON c.id = v.candidate_id AND c.tenant_id = v.tenant_id
       LEFT JOIN users entrant ON entrant.id = c.entered_by
       JOIN users actor ON actor.id = v.confirmed_by
       JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
       WHERE v.tenant_id = $1 ORDER BY v.fact_id, v.revision`, [session.tenantId],
    )).rows;
    // Values a person returned, with why, until something newer comes from the same file.
    // A manual value goes back to its entrant; an Agent read goes back to the file's assignee.
    const returned = (await client.query(
      `SELECT DISTINCT ON (c.evidence_id) c.id, c.evidence_id, c.project_id, c.raw_value, c.raw_unit, c.period_start::text AS period_start, c.period_end::text AS period_end,
              c.decision_note, c.decided_at, c.origin, decider.name AS decided_by, entrant.name AS entered_by, c.entered_by = $2 AS entered_by_self, e.filename
       FROM extraction_candidates c
       JOIN portal_evidence e ON e.id = c.evidence_id AND e.tenant_id = c.tenant_id AND e.status = 'STORED'
       JOIN users decider ON decider.id = c.decided_by LEFT JOIN users entrant ON entrant.id = c.entered_by
       WHERE c.tenant_id = $1 AND c.status = 'REJECTED' AND c.decision_note IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
         AND NOT EXISTS (SELECT 1 FROM extraction_candidates later WHERE later.evidence_id = c.evidence_id AND later.tenant_id = c.tenant_id
           AND later.created_at > c.decided_at AND later.status IN ('READY_FOR_REVIEW', 'APPLIED'))
       ORDER BY c.evidence_id, c.decided_at DESC`, [session.tenantId, session.userId],
    )).rows;
    // Right after a file is filed, its latest job is still the one that proposed the filing;
    // the job that reads its values is queued by the worker moments later. Until then (at most
    // ten minutes) the file counts as being read, not as unreadable.
    const extractions = (await client.query(
      `SELECT DISTINCT ON (j.evidence_id) j.evidence_id, j.status, j.error_code,
         (e.material_request_id IS NOT NULL AND j.finished_at > now() - interval '10 minutes'
           AND EXISTS (SELECT 1 FROM filing_candidates f WHERE f.job_id = j.id)) AS awaiting_values
       FROM extraction_jobs j JOIN portal_evidence e ON e.id = j.evidence_id AND e.tenant_id = j.tenant_id
       WHERE j.tenant_id = $1 AND j.extractor_version NOT LIKE '%-shipment'
       ORDER BY j.evidence_id, j.created_at DESC, j.id DESC`, [session.tenantId],
    )).rows;
    const common = (row) => ({ id: row.id, evidenceId: row.evidence_id, facilityRecordId: row.facility_record_id, facilityName: row.facility_name,
      dataItemCode: row.data_item_code, rawValue: row.raw_value, rawUnit: row.raw_unit, value: row.value, unit: row.unit,
      periodStart: row.period_start, periodEnd: row.period_end, sourceLocators: row.source_locators, filename: row.filename, revision: row.revision,
      origin: row.origin, enteredBy: row.entered_by, productRecordId: row.product_record_id, productName: row.product_name, productCn: row.product_cn,
      productVariant: row.product_variant, outputBasis: row.output_basis, precursor: row.precursor || null, documentRef: row.document_ref || null,
      outsourcedStep: row.step_key ? { step: JSON.parse(row.step_key)[0], contractor: JSON.parse(row.step_key)[1] } : null });
    const assigned = isScopedContributor(session) ? (await client.query(
      `SELECT e.id, (r.payload->>'facilityId')::uuid AS facility_id FROM portal_evidence e
       JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id
       WHERE e.tenant_id = $1 AND r.payload->>'assigneeUserId' = $2::text`,
      [session.tenantId, session.userId],
    )).rows : null;
    const visible = assigned && new Map(assigned.map((row) => [row.id, row.facility_id]));
    const inScope = (row) => !visible || visible.has(row.evidence_id)
      && (!row.facility_record_id || row.facility_record_id === visible.get(row.evidence_id));
    return {
      candidates: candidates.filter(inScope).map((row) => ({ ...common(row), projectId: row.project_id, flags: row.flags, outdated: row.outdated,
        conflictingFactIds: visible ? [] : row.conflicts })),
      facts: facts.filter(inScope).map((row) => ({ ...common(row), facilityMasterId: row.facility_master_id, versionId: row.version_id,
        sourceCandidateId: row.source_candidate_id, volumeReference: row.volume_reference, correctionReason: row.correction_reason,
        verification: row.verifier ? { verifier: row.verifier, reportNo: row.verification_ref, evidenceId: row.verification_evidence_id, outdated: row.verification_outdated } : null, confirmedBy: row.confirmed_by, confirmedAt: row.confirmed_at })),
      voidedFacts: visible ? [] : voidedFacts.map((row) => ({ factId: row.fact_id, projectId: row.project_id, versionId: row.version_id,
        facilityRecordId: row.facility_record_id, productRecordId: row.product_record_id, outputBasis: row.output_basis, evidenceId: row.evidence_id,
        outsourcedStep: row.step_key ? { step: JSON.parse(row.step_key)[0], contractor: JSON.parse(row.step_key)[1] } : null,
        reason: row.reason, voidedAt: row.voided_at, voidedBy: row.voided_by, rawValue: row.raw_value,
        rawUnit: row.raw_unit, periodStart: row.period_start, periodEnd: row.period_end, dataItemCode: row.data_item_code, filename: row.filename })),
      factVersions: factVersions.filter(inScope).map((row) => ({ factId: row.fact_id, versionId: row.version_id,
        revision: row.revision, evidenceId: row.evidence_id, rawValue: row.raw_value, rawUnit: row.raw_unit,
        periodStart: row.period_start, periodEnd: row.period_end, note: row.note, confirmedAt: row.confirmed_at,
        confirmedBy: row.confirmed_by, origin: row.origin, enteredBy: row.entered_by, filename: row.filename })),
      extractions: extractions.filter(inScope).map((row) => ({ evidenceId: row.evidence_id, status: row.awaiting_values ? "QUEUED" : row.status, errorCode: row.awaiting_values ? null : row.error_code })),
      returned: returned.filter(inScope).filter((row) => !visible || row.origin !== "MANUAL" || row.entered_by_self)
        .map((row) => ({ candidateId: row.id, evidenceId: row.evidence_id, projectId: row.project_id, filename: row.filename, rawValue: row.raw_value, rawUnit: row.raw_unit,
        periodStart: row.period_start, periodEnd: row.period_end, note: row.decision_note, decidedBy: row.decided_by, decidedAt: row.decided_at,
        origin: row.origin, enteredBy: row.entered_by, enteredBySelf: Boolean(row.entered_by_self) })),
    };
  }, options);
}

module.exports = { enqueueExtractionJobs, claimExtractionJob, finishExtractionJob, decideExtractionCandidate, enterManualUsage, portalUsage };
