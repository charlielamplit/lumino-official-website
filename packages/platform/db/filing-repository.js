"use strict";

const { withClient, withTransaction } = require("./pool");
const { materialRequestWith, yearRequestWith } = require("./portal-repository");
const { dataItem, FILING_TARGETS, filingDocumentTypes } = require("../data-items.js");

const EDIT_ROLES = ["customer_admin", "customer_owner"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

async function listFilingCandidates(session, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => {
    if (!(await client.query("SELECT to_regclass('filing_candidates') IS NOT NULL AS ready")).rows[0].ready) return [];
    return (await client.query(
      `SELECT c.id, c.project_id, c.evidence_id, c.ordinal, c.proposal, c.source_locators, c.flags, c.revision
       FROM filing_candidates c
       JOIN tenant_memberships m ON m.tenant_id = c.tenant_id AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
       WHERE c.tenant_id = $1 AND c.status = 'READY_FOR_REVIEW' ORDER BY c.created_at DESC, c.ordinal`,
      [session.tenantId, session.userId],
    )).rows.map((row) => ({ id: row.id, projectId: row.project_id, evidenceId: row.evidence_id, ordinal: row.ordinal, proposal: row.proposal,
      sourceLocators: row.source_locators, flags: row.flags, revision: row.revision }));
  }, options);
}

// A named editor files an unfiled document into a material plan, creating the plan if
// needed. The file keeps its identity and history; its classification gains a confirmed
// revision, and from then on it is read like any document of that plan.
// span "YEAR": the document covers several quarters (and, with facilityId "ALL", several
// facilities); its values are placed by their own facility and period when read.
async function fileEvidence(session, { evidenceId, candidateId = null, dataItemCode, documentType, facilityId, quarter, span = "QUARTER", requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(evidenceId || "")) || (candidateId !== null && !UUID.test(String(candidateId)))) throw fail("VALIDATION_FAILED", 400, "资料标识不正确");
  if (!FILING_TARGETS.includes(dataItemCode) || !filingDocumentTypes(dataItemCode).includes(documentType)) throw fail("VALIDATION_FAILED", 400, "请选择有效的资料类型");
  const year = span === "YEAR";
  if (!["QUARTER", "YEAR"].includes(span) || !(UUID.test(String(facilityId || "")) || (year && facilityId === "ALL"))) throw fail("VALIDATION_FAILED", 400, "请选择生产设施");
  // Supporting records are collected per facility in the signed annual task.
  // A document spanning several months still belongs to that one task.
  if (dataItem(dataItemCode).supporting && facilityId === "ALL") throw fail("VALIDATION_FAILED", 400, "请将辅助资料按生产设施分别归类");
  const periodQuarter = dataItem(dataItemCode).annual || year ? 1 : Number(quarter);
  if (!Number.isInteger(periodQuarter) || periodQuarter < 1 || periodQuarter > 4) throw fail("VALIDATION_FAILED", 400, "请选择 Q1 至 Q4");
  return withTransaction(async (client) => {
    const evidence = (await client.query(
      `SELECT e.id, e.project_id, a.id AS asset_id FROM portal_evidence e
       JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id AND r.payload->>'dataItemCode' = 'UNFILED_DOCUMENTS'
       JOIN enterprise_assets a ON a.source_evidence_id = e.id AND a.tenant_id = e.tenant_id
       JOIN tenant_memberships m ON m.tenant_id = e.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED' FOR UPDATE OF e`,
      [evidenceId, session.tenantId, session.userId, EDIT_ROLES],
    )).rows[0];
    if (!evidence) throw fail("RESOURCE_NOT_FOUND", 404, "待归类资料不存在或当前账号不能归类");
    if (candidateId && !(await client.query(
      "SELECT 1 FROM filing_candidates WHERE id = $1 AND tenant_id = $2 AND evidence_id = $3 AND status = 'READY_FOR_REVIEW'", [candidateId, session.tenantId, evidenceId],
    )).rowCount) throw fail("CONFLICT", 409, "归类建议已更新，请刷新");
    // Also checks role, project, facility and, for usage items, the production link.
    const { record: plan } = year && !dataItem(dataItemCode).supporting
      ? await yearRequestWith(client, session, { projectId: evidence.project_id, facilityId: facilityId === "ALL" ? null : facilityId, dataItemCode, requestId })
      : await materialRequestWith(client, session, { projectId: evidence.project_id, facilityId, quarter: periodQuarter, dataItemCode, requestId });
    const version = (await client.query(
      "SELECT coalesce(max(version), 0) + 1 AS next FROM portal_evidence WHERE material_request_id = $1", [plan.id],
    )).rows[0].next;
    await client.query(
      "UPDATE portal_evidence SET material_request_id = $2, version = $3, declared_document_type = $4 WHERE id = $1",
      [evidenceId, plan.id, version, documentType],
    );
    await client.query(
      "UPDATE enterprise_assets SET material_request_id = $2, facility_record_id = $3, requested_period = $4 WHERE id = $1",
      [evidence.asset_id, plan.id, dataItem(dataItemCode).projectLevel || facilityId === "ALL" ? null : facilityId, plan.period],
    );
    await client.query(
      `INSERT INTO enterprise_asset_versions (tenant_id, asset_id, revision, parent_version_id, class_code, classification_status, classification_source, declared_document_type, created_by)
       SELECT $1, $2, v.revision + 1, v.id, taxonomy.class_code, 'CONFIRMED', 'FILING', $4, $5
       FROM enterprise_asset_versions v, enterprise_asset_taxonomy taxonomy
       WHERE v.asset_id = $2 AND taxonomy.data_item_code = $3 ORDER BY v.revision DESC LIMIT 1`,
      [session.tenantId, evidence.asset_id, dataItemCode, documentType, session.userId],
    );
    await client.query(
      `UPDATE filing_candidates SET status = CASE WHEN id = $3 THEN 'ACCEPTED' ELSE 'SUPERSEDED' END, revision = revision + 1
       WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW'`,
      [session.tenantId, evidenceId, candidateId],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.evidence.file', 'portal_evidence', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, evidenceId, JSON.stringify({ materialRequestId: plan.id, dataItemCode, documentType, facilityId,
        period: plan.period, fromCandidate: candidateId, requestId })],
    );
    return { evidenceId, materialRequestId: plan.id, period: plan.period };
  }, options);
}

module.exports = { listFilingCandidates, fileEvidence };
