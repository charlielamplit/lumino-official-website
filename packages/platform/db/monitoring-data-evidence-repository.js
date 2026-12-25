"use strict";

const { withClient, withTransaction } = require("./pool");
const { scopeContent } = require("./scope-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const RECORD_TYPES = Object.freeze({
  RAW_RECEIPT: ["PURCHASE", "RECEIPT"],
  RAW_BALANCE: ["OPENING_STOCK", "ISSUE", "CLOSING_STOCK", "RETURN", "SCRAP", "RECONCILIATION"],
  FINISHED_MOVEMENT: ["FINISHED_RECEIPT", "FINISHED_DISPATCH", "CUSTOMS_EXPORT", "FINISHED_STOCK", "RECONCILIATION"],
  OUTSOURCED_MOVEMENT: ["OUTSOURCE_SEND", "OUTSOURCE_RETURN", "OUTSOURCE_LOSS", "RECONCILIATION"],
  ELECTRICITY_FLOW: ["METER_READING", "ENERGY_INVOICE", "SELF_GENERATION", "GRID_EXPORT", "RECONCILIATION"],
});

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

async function access(client, session, projectId) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "项目标识不正确");
  const project = (await client.query(
    `SELECT p.service_year, p.sealed_at FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL
       AND m.roles && ARRAY['customer_admin', 'customer_owner']::text[]
     JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
     WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE') FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId],
  )).rows[0];
  if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能处理");
  if (project.sealed_at) throw fail("CONFLICT", 409, "年度已封存，请先开启更正版本");
  return project;
}

async function audit(client, session, action, planId, payload) {
  await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
     VALUES ($1,$2,$3,$4,'monitoring_plan',$5,$6::jsonb)`,
    [session.tenantId, session.userId, session.email || null, action, planId, JSON.stringify(payload)],
  );
}

async function registerMonitoringDataEvidence(session, { projectId, planId, itemKey, assetId, assetVersionId, recordType,
  periodStart, periodEnd, sourceLocator, note = null, requestId = null } = {}, options = {}) {
  if (![planId, assetId, assetVersionId].every((value) => UUID.test(String(value || ""))))
    throw fail("VALIDATION_FAILED", 400, "计划或原件标识不正确");
  const start = String(periodStart || "");
  const end = String(periodEnd || "");
  const locator = String(sourceLocator || "").replace(/\s+/g, " ").trim();
  const detail = String(note || "").replace(/\s+/g, " ").trim();
  if (!validDate(start) || !validDate(end) || end < start || locator.length < 2 || locator.length > 200 || detail.length > 500)
    throw fail("VALIDATION_FAILED", 400, "请填写有效的期间和原件位置（页码、工作表或单据号）");
  return withTransaction(async (client) => {
    const project = await access(client, session, projectId);
    if (start.slice(0, 4) !== String(project.service_year) || end.slice(0, 4) !== String(project.service_year))
      throw fail("VALIDATION_FAILED", 400, "记录期间须属于项目年度");
    const plan = (await client.query(
      `SELECT id, content, scope_sha256 FROM monitoring_plans
       WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND status = 'SIGNED'`,
      [planId, session.tenantId, projectId],
    )).rows[0];
    const latest = (await client.query(
      "SELECT id FROM monitoring_plans WHERE tenant_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1",
      [session.tenantId, projectId],
    )).rows[0];
    if (!plan || latest?.id !== plan.id || plan.scope_sha256 !== (await scopeContent(client, session.tenantId, projectId)).sha256)
      throw fail("CONFLICT", 409, "监测计划未签收或年度范围已变化，请刷新后再关联");
    const item = plan.content?.sections?.find((section) => section.id === "data")?.items?.find((row) => row.key === itemKey);
    if (!item?.facilityId || !RECORD_TYPES[item.dataItemCode]?.includes(recordType))
      throw fail("VALIDATION_FAILED", 400, "请选择此计划项对应的原件类别");
    const asset = (await client.query(
      `SELECT a.id, e.id AS evidence_id, e.sha256 FROM enterprise_assets a
       JOIN enterprise_asset_versions v ON v.asset_id = a.id AND v.tenant_id = a.tenant_id AND v.id = $4
       JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = a.tenant_id AND e.status = 'STORED'
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN' AND scan.status = 'CLEAN'
       WHERE a.id = $1 AND a.tenant_id = $2 AND a.project_id = $3 AND a.facility_record_id = $5
         AND v.revision = (SELECT max(revision) FROM enterprise_asset_versions WHERE asset_id = a.id)
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = a.tenant_id
           AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
         AND NOT EXISTS (SELECT 1 FROM evidence_voids gone WHERE gone.tenant_id = a.tenant_id AND gone.evidence_id = e.id)`,
      [assetId, session.tenantId, projectId, assetVersionId, item.facilityId],
    )).rows[0];
    if (!asset) throw fail("RESOURCE_NOT_FOUND", 404, "原件不属于该设施，或安全检查、版本状态已变化");
    const row = (await client.query(
      `INSERT INTO monitoring_data_evidence (tenant_id, project_id, plan_id, item_key, facility_record_id,
         asset_id, asset_version_id, evidence_sha256, record_type, period_start, period_end,
         source_locator, note, registered_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,$12,$13,$14)
       ON CONFLICT (plan_id, item_key, asset_version_id, record_type, source_locator) DO NOTHING RETURNING id`,
      [session.tenantId, projectId, planId, itemKey, item.facilityId, assetId, assetVersionId, asset.sha256,
        recordType, start, end, locator, detail || null, session.userId],
    )).rows[0];
    if (!row) throw fail("REVISION_CONFLICT", 409, "此原件位置已关联该计划项；更正时请上传新版本或撤销旧关联");
    await audit(client, session, "portal.monitoring_plan.data.evidence", planId,
      { projectId, itemKey, linkId: row.id, evidenceId: asset.evidence_id, assetVersionId, recordType, requestId });
    return { id: row.id, planId, itemKey, evidenceId: asset.evidence_id, assetVersionId };
  }, options);
}

async function voidMonitoringDataEvidence(session, { projectId, linkId, reason, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(linkId || ""))) throw fail("VALIDATION_FAILED", 400, "关联标识不正确");
  const detail = String(reason || "").replace(/\s+/g, " ").trim();
  if (detail.length < 10 || detail.length > 500) throw fail("VALIDATION_FAILED", 400, "请说明撤销关联的原因（至少 10 字）");
  return withTransaction(async (client) => {
    await access(client, session, projectId);
    const link = (await client.query(
      `SELECT id, plan_id, item_key FROM monitoring_data_evidence
       WHERE id = $1 AND tenant_id = $2 AND project_id = $3 FOR UPDATE`,
      [linkId, session.tenantId, projectId],
    )).rows[0];
    if (!link) throw fail("RESOURCE_NOT_FOUND", 404, "关联不存在");
    const row = (await client.query(
      `INSERT INTO monitoring_data_evidence_voids (link_id, tenant_id, project_id, reason, voided_by)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (link_id) DO NOTHING RETURNING link_id`,
      [linkId, session.tenantId, projectId, detail, session.userId],
    )).rows[0];
    if (!row) throw fail("REVISION_CONFLICT", 409, "关联已撤销");
    await audit(client, session, "portal.monitoring_plan.data.evidence.void", link.plan_id,
      { projectId, itemKey: link.item_key, linkId, reason: detail, requestId });
    return { id: linkId, voided: true };
  }, options);
}

async function portalMonitoringDataEvidence(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return [];
  return withClient(async (client) => {
    if (!(await client.query("SELECT to_regclass('monitoring_data_evidence') IS NOT NULL AS ready")).rows[0].ready) return [];
    const rows = (await client.query(
      `SELECT link.id, link.project_id, link.plan_id, link.item_key, link.facility_record_id,
              link.asset_id, link.asset_version_id, link.evidence_sha256, link.record_type,
              link.period_start::text, link.period_end::text, link.source_locator, link.note,
              link.registered_at, actor.name AS registered_by, e.id AS evidence_id, e.filename,
              gone.reason AS void_reason, gone.voided_at, voider.name AS voided_by,
              EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = link.tenant_id
                AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') AS replaced,
              EXISTS (SELECT 1 FROM evidence_voids ev WHERE ev.tenant_id = link.tenant_id AND ev.evidence_id = e.id) AS evidence_voided,
              EXISTS (SELECT 1 FROM enterprise_asset_versions newer_version
                JOIN enterprise_asset_versions bound_version ON bound_version.id = link.asset_version_id
                WHERE newer_version.tenant_id = link.tenant_id AND newer_version.asset_id = link.asset_id
                  AND newer_version.revision > bound_version.revision) AS version_changed
       FROM monitoring_data_evidence link
       JOIN tenant_memberships member ON member.tenant_id = link.tenant_id AND member.user_id = $2 AND member.is_active AND member.archived_at IS NULL
         AND member.roles && ARRAY['customer_admin', 'customer_owner']::text[]
       JOIN users viewer ON viewer.id = member.user_id AND viewer.is_active AND viewer.archived_at IS NULL
       JOIN enterprise_assets a ON a.id = link.asset_id AND a.tenant_id = link.tenant_id
       JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = link.tenant_id
       JOIN users actor ON actor.id = link.registered_by
       LEFT JOIN monitoring_data_evidence_voids gone ON gone.link_id = link.id
       LEFT JOIN users voider ON voider.id = gone.voided_by
       WHERE link.tenant_id = $1 ORDER BY link.registered_at DESC, link.id DESC`,
      [session.tenantId, session.userId],
    )).rows;
    return rows.map((row) => ({ id: row.id, projectId: row.project_id, planId: row.plan_id, itemKey: row.item_key,
      facilityRecordId: row.facility_record_id, assetId: row.asset_id, assetVersionId: row.asset_version_id,
      evidenceSha256: row.evidence_sha256, recordType: row.record_type, periodStart: row.period_start,
      periodEnd: row.period_end, sourceLocator: row.source_locator, note: row.note,
      registeredAt: row.registered_at, registeredBy: row.registered_by, evidenceId: row.evidence_id,
      filename: row.filename, replaced: row.replaced, evidenceVoided: row.evidence_voided, versionChanged: row.version_changed,
      voidReason: row.void_reason, voidedAt: row.voided_at, voidedBy: row.voided_by }));
  }, options);
}

module.exports = { RECORD_TYPES, registerMonitoringDataEvidence, voidMonitoringDataEvidence, portalMonitoringDataEvidence };
