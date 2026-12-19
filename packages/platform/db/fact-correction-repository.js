"use strict";

const { withTransaction } = require("./pool");
const { enterManualUsage, decideExtractionCandidate } = require("./extraction-repository");
const { bindCbamUsage } = require("./service-binding-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

async function currentFact(client, session, projectId, factId, versionId) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (![projectId, factId, versionId].every((id) => UUID.test(String(id || "")))) throw fail("VALIDATION_FAILED", 400, "数值标识不正确");
  const project = (await client.query(
    `SELECT p.id, p.sealed_at, m.roles FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL
     JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
     WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE') FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId],
  )).rows[0];
  if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "年度项目不存在");
  if (!project.roles.some((role) => ["customer_admin", "customer_owner"].includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "当前角色不能更正已确认数据");
  if (project.sealed_at) throw fail("P2370", 409, "年度已封存，请先开启更正版本");
  const fact = (await client.query(
    `SELECT f.id, f.facility_record_id, f.product_record_id, f.data_item_code, f.output_basis, f.precursor, f.document_ref, f.step_key,
            v.id AS version_id, v.revision, v.evidence_id, v.raw_value, v.raw_unit, v.period_start::text AS period_start,
            v.period_end::text AS period_end, v.source_locators, v.volume_reference, v.verifier, v.verification_ref,
            v.verification_evidence_id, b.id AS binding_id
     FROM activity_facts f JOIN LATERAL (SELECT * FROM activity_fact_versions WHERE fact_id = f.id ORDER BY revision DESC LIMIT 1) v ON true
     JOIN portal_project_records facility ON facility.id = f.facility_record_id AND facility.tenant_id = f.tenant_id AND facility.project_id = $3
     LEFT JOIN service_asset_bindings b ON b.fact_id = f.id AND b.project_id = $3 AND b.service_id = 'CBAM' AND b.status = 'ACTIVE'
     WHERE f.id = $1 AND f.tenant_id = $2 AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)
     FOR UPDATE OF f`, [factId, session.tenantId, projectId],
  )).rows[0];
  if (!fact) throw fail("RESOURCE_NOT_FOUND", 404, "该年度没有这条有效数值");
  if (fact.version_id !== String(versionId).toLowerCase()) throw fail("REVISION_CONFLICT", 409, "该数值已有新版本，请刷新后重试");
  return fact;
}

const cleanReason = (reason) => {
  const text = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 500) throw fail("VALIDATION_FAILED", 400, "请填写 2–500 字的更正或作废原因");
  return text;
};

async function correctConfirmedFact(session, { projectId, factId, versionId, value, unit, periodStart, periodEnd, reason, requestId = null } = {}, options = {}) {
  const why = cleanReason(reason);
  return withTransaction(async (client) => {
    const previous = await currentFact(client, session, projectId, factId, versionId);
    if (String(value).replace(/,/g, "") === String(previous.raw_value).replace(/,/g, "")
      && unit === previous.raw_unit && periodStart === previous.period_start && periodEnd === previous.period_end)
      throw fail("VALIDATION_FAILED", 400, "数值、单位和期间均未变化，请核对后再保存更正");
    const entered = await enterManualUsage(session, {
      evidenceId: previous.evidence_id, expectedProjectId: projectId, value, unit, periodStart, periodEnd,
      sourceNote: `对照原件更正：${why}`.slice(0, 300), facilityId: previous.facility_record_id,
      productRecordId: previous.product_record_id,
      outputBasis: previous.output_basis, precursor: previous.precursor, documentRef: previous.document_ref,
      outsourcedStep: previous.step_key ? { step: JSON.parse(previous.step_key)[0], contractor: JSON.parse(previous.step_key)[1] } : null,
      allocation: previous.source_locators?.allocation || null, requestId,
    }, { client });
    const confirmed = await decideExtractionCandidate(session, {
      candidateId: entered.candidateId, expectedRevision: entered.revision, decision: "confirm", replacesFactId: factId,
      note: why, volumeReference: previous.volume_reference,
      verification: previous.verifier ? { verifier: previous.verifier, reportNo: previous.verification_ref, evidenceId: previous.verification_evidence_id } : null,
      expectedProjectId: projectId, expectedEvidenceId: previous.evidence_id, requestId,
    }, { client });
    if (previous.binding_id) await bindCbamUsage(session, {
      projectId, factId, factVersionId: confirmed.fact.versionId, replacesBindingId: previous.binding_id, requestId,
    }, { client });
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.fact.correct', 'activity_fact', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, factId, JSON.stringify({ projectId, previousVersionId: versionId,
        versionId: confirmed.fact.versionId, reason: why, requestId })],
    );
    return { factId, previousVersionId: versionId, versionId: confirmed.fact.versionId, revision: confirmed.fact.revision,
      bound: Boolean(previous.binding_id), correctedBy: session.name || session.email, reason: why };
  }, options);
}

async function voidConfirmedFact(session, { projectId, factId, versionId, reason, requestId = null } = {}, options = {}) {
  const why = cleanReason(reason);
  return withTransaction(async (client) => {
    const previous = await currentFact(client, session, projectId, factId, versionId);
    await client.query(
      `INSERT INTO activity_fact_voids (tenant_id, project_id, fact_id, version_id, reason, voided_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [session.tenantId, projectId, factId, versionId, why, session.userId],
    );
    if (previous.binding_id) await client.query(
      `UPDATE service_asset_bindings SET status = 'WITHDRAWN', withdrawn_by = $2, withdrawn_at = now() WHERE id = $1 AND status = 'ACTIVE'`,
      [previous.binding_id, session.userId],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.fact.void', 'activity_fact', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, factId, JSON.stringify({ projectId, versionId, bindingId: previous.binding_id, reason: why, requestId })],
    );
    return { factId, versionId, status: "VOIDED", voidedBy: session.name || session.email, reason: why };
  }, options);
}

module.exports = { correctConfirmedFact, voidConfirmedFact };
