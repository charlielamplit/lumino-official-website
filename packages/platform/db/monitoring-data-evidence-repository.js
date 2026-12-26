"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { scopeContent } = require("./scope-repository");
const { declaredPrecursors } = require("../product-variants");
const { businessBalances } = require("../monitoring-lineage");
const { assignment, assignedStaffProject } = require("./review-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const RECORD_TYPES = Object.freeze({
  RAW_RECEIPT: ["PURCHASE", "RECEIPT"],
  RAW_BALANCE: ["OPENING_STOCK", "ISSUE", "CLOSING_STOCK", "RETURN", "SCRAP", "RECONCILIATION"],
  FINISHED_MOVEMENT: ["FINISHED_OPENING_STOCK", "FINISHED_RECEIPT", "FINISHED_DISPATCH", "CUSTOMS_EXPORT", "FINISHED_CLOSING_STOCK", "FINISHED_STOCK", "RECONCILIATION"],
  OUTSOURCED_MOVEMENT: ["OUTSOURCE_SEND", "OUTSOURCE_RETURN", "OUTSOURCE_LOSS", "RECONCILIATION"],
  ELECTRICITY_FLOW: ["METER_READING", "ENERGY_INVOICE", "SELF_GENERATION", "GRID_EXPORT", "RECONCILIATION"],
});
const QUANTITY_TYPES = new Set(["RECEIPT", "OPENING_STOCK", "ISSUE", "CLOSING_STOCK", "RETURN", "SCRAP",
  "FINISHED_OPENING_STOCK", "FINISHED_RECEIPT", "FINISHED_DISPATCH", "CUSTOMS_EXPORT", "FINISHED_CLOSING_STOCK"]);
const MODEL_BUSINESS_TYPES = Object.freeze({
  RECEIPT: ["PRECURSOR_T", "RECEIVED_QUANTITY"],
  ISSUE: ["PRECURSOR_T", "ISSUED_QUANTITY"],
  FINISHED_RECEIPT: ["PRODUCTION_T", "QUALIFIED_OUTPUT"],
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

async function recordMonitoringBusinessValue(session, { projectId, linkId, subjectKey, batchRef, occurredOn,
  quantityT, sourceLocator, candidateId = null, recordKey = null, expectedValueId = null,
  correctionReason = null, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(linkId || "")) || (recordKey && !UUID.test(String(recordKey)))
    || (expectedValueId && !UUID.test(String(expectedValueId))) || (candidateId && !UUID.test(String(candidateId))))
    throw fail("VALIDATION_FAILED", 400, "原件关联或更正版本不正确");
  const subject = String(subjectKey || "").trim();
  const batch = String(batchRef || "").replace(/\s+/g, " ").trim();
  const date = String(occurredOn || "");
  const amount = String(quantityT ?? "").trim();
  const locator = String(sourceLocator || "").replace(/\s+/g, " ").trim();
  const reason = String(correctionReason || "").replace(/\s+/g, " ").trim();
  if (subject.length < 2 || subject.length > 500 || batch.length < 2 || batch.length > 120 || !validDate(date)
    || locator.length < 2 || locator.length > 200 || Boolean(recordKey) !== Boolean(expectedValueId)
    || !/^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/.test(amount)
    || (expectedValueId ? reason.length < 10 || reason.length > 500 : Boolean(reason)))
    throw fail("VALIDATION_FAILED", 400, "请核对对象、批次、发生日期、吨数；更正须说明原因");
  return withTransaction(async (client) => {
    const project = await access(client, session, projectId);
    const link = (await client.query(
      `SELECT link.id, link.plan_id, link.item_key, link.facility_record_id, link.asset_id, link.asset_version_id,
              link.record_type, link.period_start::text, link.period_end::text, link.evidence_sha256,
              plan.scope_sha256, plan.status, a.source_evidence_id AS evidence_id,
              e.sha256, e.status AS evidence_status, scan.status AS scan_status,
              gone.link_id AS void_id,
              EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = link.tenant_id
                AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') AS replaced,
              EXISTS (SELECT 1 FROM evidence_voids ev WHERE ev.tenant_id = link.tenant_id AND ev.evidence_id = e.id) AS evidence_voided,
              EXISTS (SELECT 1 FROM enterprise_asset_versions newer_version
                JOIN enterprise_asset_versions bound_version ON bound_version.id = link.asset_version_id
                WHERE newer_version.tenant_id = link.tenant_id AND newer_version.asset_id = link.asset_id
                  AND newer_version.revision > bound_version.revision) AS version_changed
       FROM monitoring_data_evidence link
       JOIN monitoring_plans plan ON plan.id = link.plan_id
       JOIN enterprise_assets a ON a.id = link.asset_id
       JOIN portal_evidence e ON e.id = a.source_evidence_id
       LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
       LEFT JOIN monitoring_data_evidence_voids gone ON gone.link_id = link.id
       WHERE link.id = $1 AND link.tenant_id = $2 AND link.project_id = $3 FOR UPDATE OF link`,
      [linkId, session.tenantId, projectId],
    )).rows[0];
    if (!link) throw fail("RESOURCE_NOT_FOUND", 404, "原件关联不存在");
    if (!QUANTITY_TYPES.has(link.record_type)) throw fail("VALIDATION_FAILED", 400, "此原件类别不能直接确认吨数");
    const latestPlan = (await client.query(
      "SELECT id FROM monitoring_plans WHERE tenant_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1",
      [session.tenantId, projectId],
    )).rows[0];
    const scope = await scopeContent(client, session.tenantId, projectId);
    if (link.status !== "SIGNED" || latestPlan?.id !== link.plan_id || link.scope_sha256 !== scope.sha256
      || link.void_id || link.replaced || link.evidence_voided || link.version_changed
      || link.evidence_status !== "STORED" || link.scan_status !== "CLEAN" || link.sha256 !== link.evidence_sha256)
      throw fail("CONFLICT", 409, "计划、范围或原件版本已变化，请重新关联现行原件");
    if (date < link.period_start || date > link.period_end || date.slice(0, 4) !== String(project.service_year))
      throw fail("VALIDATION_FAILED", 400, "发生日期须在原件覆盖期间及项目年度内");
    const facilityProducts = new Set(scope.content.links.filter((row) => row.facilityId === link.facility_record_id).map((row) => row.productId));
    if (link.record_type.startsWith("FINISHED_") || link.record_type === "CUSTOMS_EXPORT") {
      if (!facilityProducts.has(subject)) throw fail("VALIDATION_FAILED", 400, "请选择本设施的产品");
    } else {
      const productRows = scope.content.products.filter((row) => facilityProducts.has(row.id));
      if (!declaredPrecursors(productRows).some((row) => row.key === subject))
        throw fail("VALIDATION_FAILED", 400, "请选择本设施产品已登记的前体");
    }
    if (candidateId) {
      const expectedType = MODEL_BUSINESS_TYPES[link.record_type];
      if (!expectedType) throw fail("VALIDATION_FAILED", 400, "此记录类别暂无可采用的识别候选");
      const candidate = (await client.query(
        `SELECT c.id FROM extraction_candidates c
         JOIN extraction_jobs job ON job.id = c.job_id AND job.tenant_id = c.tenant_id
         JOIN evidence_derivatives derivative ON derivative.id = job.derivative_id AND derivative.tenant_id = c.tenant_id
         WHERE c.id = $1 AND c.tenant_id = $2 AND c.project_id = $3 AND c.evidence_id = $4
           AND c.facility_record_id = $5 AND c.origin = 'MODEL'
           AND c.status IN ('READY_FOR_REVIEW', 'APPLIED') AND c.data_item_code = $6 AND c.output_basis = $7
           AND c.unit = 't' AND c.value = $8::numeric AND c.period_start <= $9::date AND c.period_end >= $9::date
           AND c.source_locators->'quantity'->>'ref' = $10
           AND (CASE WHEN c.data_item_code = 'PRECURSOR_T' THEN c.precursor_key
                     ELSE c.product_record_id::text END IS NULL
                OR CASE WHEN c.data_item_code = 'PRECURSOR_T' THEN c.precursor_key
                        ELSE c.product_record_id::text END = $11)
           AND derivative.source_sha256 = $12 LIMIT 1`,
        [candidateId, session.tenantId, projectId, link.evidence_id, link.facility_record_id,
          expectedType[0], expectedType[1], amount, date, locator, subject, link.evidence_sha256],
      )).rows[0];
      if (!candidate) throw fail("REVISION_CONFLICT", 409, "识别候选与当前原件行不匹配，请重新核对原文");
    }
    const key = recordKey ? (recordKey === linkId ? "" : recordKey) : crypto.randomUUID();
    const previous = recordKey ? (await client.query(
      "SELECT id, revision, source_candidate_id FROM monitoring_business_values WHERE link_id = $1 AND record_key = $2 ORDER BY revision DESC LIMIT 1",
      [linkId, key],
    )).rows[0] : null;
    if ((previous?.id || null) !== expectedValueId) throw fail("REVISION_CONFLICT", 409, "业务数量已有更新，请刷新后再更正");
    if ((await client.query(
      `SELECT 1 FROM monitoring_business_values v WHERE v.link_id = $1 AND v.source_locator = $2
         AND v.record_key <> $3 LIMIT 1`,
      [linkId, locator, key],
    )).rowCount) throw fail("REVISION_CONFLICT", 409, "此原件行已记录，请更正已有记录或填写另一处原文位置");
    const row = (await client.query(
      `INSERT INTO monitoring_business_values (tenant_id, project_id, link_id, record_key, revision, subject_key, batch_ref,
         occurred_on, quantity_t, source_locator, source_candidate_id, correction_reason, confirmed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9::numeric,$10,$11,$12,$13) RETURNING id, revision`,
      [session.tenantId, projectId, linkId, key, (previous?.revision || 0) + 1, subject, batch, date, amount,
        locator, candidateId || previous?.source_candidate_id || null, expectedValueId ? reason : null, session.userId],
    )).rows[0];
    await audit(client, session, "portal.monitoring_plan.business_value.confirm", link.plan_id,
      { projectId, itemKey: link.item_key, linkId, recordKey: key || linkId, valueId: row.id, revision: row.revision,
        subjectKey: subject, batchRef: batch, occurredOn: date, quantityT: amount, sourceLocator: locator,
        candidateId: candidateId || previous?.source_candidate_id || null, correctionReason: reason || null, requestId });
    return { id: row.id, linkId, recordKey: key || linkId, revision: row.revision };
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
    const valueRows = (await client.query("SELECT to_regclass('monitoring_business_values') IS NOT NULL AS ready")).rows[0].ready
      ? (await client.query(
        `SELECT v.id, v.link_id, v.record_key, v.revision, v.subject_key, v.batch_ref, v.occurred_on::text,
                v.quantity_t::text, v.source_locator, v.source_candidate_id, v.correction_reason, v.confirmed_at,
                actor.name AS confirmed_by
         FROM monitoring_business_values v JOIN users actor ON actor.id = v.confirmed_by
         WHERE v.tenant_id = $1 AND v.project_id = ANY($2::uuid[]) ORDER BY v.link_id, v.record_key, v.revision DESC`,
        [session.tenantId, [...new Set(rows.map((row) => row.project_id))]],
      )).rows : [];
    const candidateRows = (await client.query(
      `SELECT DISTINCT ON (link.id, c.source_locators->'quantity'->>'ref', c.output_basis)
              link.id AS link_id, c.id, c.status, c.value::text, c.period_start::text, c.period_end::text,
              c.precursor_key, c.product_record_id, c.source_locators, c.flags, job.model, c.created_at
       FROM monitoring_data_evidence link
       JOIN enterprise_assets asset ON asset.id = link.asset_id AND asset.tenant_id = link.tenant_id
       JOIN extraction_candidates c ON c.tenant_id = link.tenant_id AND c.project_id = link.project_id
         AND c.evidence_id = asset.source_evidence_id AND c.facility_record_id = link.facility_record_id
         AND c.origin = 'MODEL' AND c.status IN ('READY_FOR_REVIEW', 'APPLIED') AND c.unit = 't'
         AND c.period_start <= link.period_end AND c.period_end >= link.period_start
         AND ((link.record_type = 'RECEIPT' AND c.data_item_code = 'PRECURSOR_T' AND c.output_basis = 'RECEIVED_QUANTITY')
           OR (link.record_type = 'ISSUE' AND c.data_item_code = 'PRECURSOR_T' AND c.output_basis = 'ISSUED_QUANTITY')
           OR (link.record_type = 'FINISHED_RECEIPT' AND c.data_item_code = 'PRODUCTION_T' AND c.output_basis = 'QUALIFIED_OUTPUT'))
       JOIN extraction_jobs job ON job.id = c.job_id AND job.tenant_id = c.tenant_id
       JOIN evidence_derivatives derivative ON derivative.id = job.derivative_id AND derivative.tenant_id = c.tenant_id
         AND derivative.source_sha256 = link.evidence_sha256
       WHERE link.tenant_id = $1 AND link.project_id = ANY($2::uuid[])
         AND c.source_locators->'quantity'->>'ref' IS NOT NULL
       ORDER BY link.id, c.source_locators->'quantity'->>'ref', c.output_basis, c.created_at DESC, c.id DESC`,
      [session.tenantId, [...new Set(rows.map((row) => row.project_id))]],
    )).rows;
    const valuesByLink = new Map();
    for (const value of valueRows) {
      const list = valuesByLink.get(value.link_id) || [];
      list.push({ id: value.id, recordKey: value.record_key || value.link_id, revision: value.revision,
        subjectKey: value.subject_key, batchRef: value.batch_ref, occurredOn: value.occurred_on,
        quantityT: value.quantity_t, sourceLocator: value.source_locator, correctionReason: value.correction_reason,
        confirmedAt: value.confirmed_at, confirmedBy: value.confirmed_by,
        sourceCandidateId: value.source_candidate_id });
      valuesByLink.set(value.link_id, list);
    }
    const candidatesByLink = new Map();
    for (const row of candidateRows) {
      const list = candidatesByLink.get(row.link_id) || [];
      list.push({ id: row.id, status: row.status, quantityT: row.value,
        periodStart: row.period_start, periodEnd: row.period_end,
        subjectKey: row.precursor_key || row.product_record_id || null,
        sourceLocator: row.source_locators?.quantity?.ref || "",
        quantityQuote: row.source_locators?.quantity?.quote || "",
        documentQuote: row.source_locators?.document?.quote || "",
        flags: row.flags, model: row.model, createdAt: row.created_at });
      candidatesByLink.set(row.link_id, list);
    }
    return rows.map((row) => ({ id: row.id, projectId: row.project_id, planId: row.plan_id, itemKey: row.item_key,
      facilityRecordId: row.facility_record_id, assetId: row.asset_id, assetVersionId: row.asset_version_id,
      evidenceSha256: row.evidence_sha256, recordType: row.record_type, periodStart: row.period_start,
      periodEnd: row.period_end, sourceLocator: row.source_locator, note: row.note,
      registeredAt: row.registered_at, registeredBy: row.registered_by, evidenceId: row.evidence_id,
      filename: row.filename, replaced: row.replaced, evidenceVoided: row.evidence_voided, versionChanged: row.version_changed,
      voidReason: row.void_reason, voidedAt: row.voided_at, voidedBy: row.voided_by,
      values: valuesByLink.get(row.id) || [], candidates: candidatesByLink.get(row.id) || [] }));
  }, options);
}

const hash = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function currentBusinessBalances(client, tenantId, projectId) {
  if (!(await client.query("SELECT to_regclass('monitoring_business_balance_decisions') IS NOT NULL AS ready")).rows[0].ready) return [];
  const plan = (await client.query(
    "SELECT id, scope_sha256, status FROM monitoring_plans WHERE tenant_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1",
    [tenantId, projectId],
  )).rows[0];
  if (!plan || plan.status !== "SIGNED" || plan.scope_sha256 !== (await scopeContent(client, tenantId, projectId)).sha256) return [];
  const rows = (await client.query(
    `SELECT link.id, link.facility_record_id, link.record_type, v.id AS value_id, v.subject_key,
            v.batch_ref, v.occurred_on::text, v.quantity_t::text
     FROM monitoring_data_evidence link
     JOIN enterprise_assets a ON a.id = link.asset_id AND a.tenant_id = link.tenant_id
     JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = link.tenant_id AND e.status = 'STORED'
       AND e.sha256 = link.evidence_sha256
     JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN' AND scan.status = 'CLEAN'
     JOIN LATERAL (SELECT DISTINCT ON (value.record_key) value.* FROM monitoring_business_values value
       WHERE value.link_id = link.id ORDER BY value.record_key, value.revision DESC) v ON true
     WHERE link.tenant_id = $1 AND link.project_id = $2 AND link.plan_id = $3
       AND NOT EXISTS (SELECT 1 FROM monitoring_data_evidence_voids gone WHERE gone.link_id = link.id)
       AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = link.tenant_id
         AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
       AND NOT EXISTS (SELECT 1 FROM evidence_voids gone WHERE gone.tenant_id = link.tenant_id AND gone.evidence_id = e.id)
       AND NOT EXISTS (SELECT 1 FROM enterprise_asset_versions newer
         JOIN enterprise_asset_versions bound ON bound.id = link.asset_version_id
         WHERE newer.tenant_id = link.tenant_id AND newer.asset_id = link.asset_id AND newer.revision > bound.revision)`,
    [tenantId, projectId, plan.id],
  )).rows;
  const links = rows.map((row) => ({ id: row.id, projectId, planId: plan.id, facilityRecordId: row.facility_record_id,
    recordType: row.record_type, values: [{ id: row.value_id, subjectKey: row.subject_key, batchRef: row.batch_ref,
      occurredOn: row.occurred_on, quantityT: row.quantity_t }] }));
  const balances = businessBalances(links, { projectId, planId: plan.id }).map((row) => ({ ...row, projectId, planId: plan.id,
    key: hash([row.facilityRecordId, row.kind, row.subjectKey, row.batchRef, row.month]),
    sourceHash: hash([row.status, row.differenceT, row.missing, Object.entries(row.events).sort(([a], [b]) => a.localeCompare(b))
      .map(([type, event]) => [type, event.quantityT, event.sources.map((source) => [source.valueId, source.linkId]).sort()])]) }));
  if (!balances.length) return [];
  const decisions = (await client.query(
    `SELECT d.id, d.balance_key, d.source_sha256, d.stage, d.note, d.explanation_id, d.created_at,
            actor.name AS actor_name FROM monitoring_business_balance_decisions d
     JOIN users actor ON actor.id = d.actor_user_id
     WHERE d.tenant_id = $1 AND d.project_id = $2 AND d.plan_id = $3
     ORDER BY d.created_at DESC, d.id DESC`,
    [tenantId, projectId, plan.id],
  )).rows;
  return balances.map((balance) => {
    const matching = decisions.filter((row) => row.balance_key === balance.key && row.source_sha256 === balance.sourceHash);
    const explanation = matching.find((row) => row.stage === "CUSTOMER_EXPLANATION");
    const decision = explanation ? matching.find((row) => row.explanation_id === explanation.id && row.stage !== "CUSTOMER_EXPLANATION") : null;
    const view = (row) => row ? { id: row.id, note: row.note, stage: row.stage, actor: row.actor_name, at: row.created_at } : null;
    return { ...balance, explanation: view(explanation), decision: view(decision) };
  });
}

async function portalMonitoringBusinessBalances(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return [];
  return withClient(async (client) => {
    if (!(await client.query("SELECT to_regclass('monitoring_business_balance_decisions') IS NOT NULL AS ready")).rows[0].ready) return [];
    const projects = (await client.query(
      `SELECT p.id FROM portal_annual_projects p
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
         AND m.roles && ARRAY['customer_admin', 'customer_owner']::text[]
       WHERE p.tenant_id = $1 AND p.status IN ('SETUP_DRAFT', 'ACTIVE')`,
      [session.tenantId, session.userId],
    )).rows;
    return (await Promise.all(projects.map((row) => currentBusinessBalances(client, session.tenantId, row.id)))).flat();
  }, options);
}

async function expertMonitoringBusinessBalances(staff, projectId, options = {}) {
  return withClient(async (client) => {
    const found = await assignedStaffProject(client, staff, projectId);
    return currentBusinessBalances(client, found.tenant_id, projectId);
  }, options);
}

async function explainMonitoringBusinessBalance(session, { projectId, balanceKey, sourceHash, note, requestId = null } = {}, options = {}) {
  const detail = String(note || "").replace(/\s+/g, " ").trim();
  if (!/^[0-9a-f]{64}$/.test(String(balanceKey)) || !/^[0-9a-f]{64}$/.test(String(sourceHash)) || detail.length < 10 || detail.length > 1000)
    throw fail("VALIDATION_FAILED", 400, "请选择当前对账项并说明差异或核对依据（10–1000 字）");
  return withTransaction(async (client) => {
    await access(client, session, projectId);
    const balance = (await currentBusinessBalances(client, session.tenantId, projectId)).find((row) => row.key === balanceKey);
    if (!balance || balance.sourceHash !== sourceHash) throw fail("REVISION_CONFLICT", 409, "来源数值已变化，请刷新对账项");
    const row = (await client.query(
      `INSERT INTO monitoring_business_balance_decisions (tenant_id, project_id, plan_id, balance_key,
         source_sha256, stage, note, actor_user_id) VALUES ($1,$2,$3,$4,$5,'CUSTOMER_EXPLANATION',$6,$7) RETURNING id`,
      [session.tenantId, projectId, balance.planId, balanceKey, sourceHash, detail, session.userId],
    )).rows[0];
    await audit(client, session, "portal.monitoring_plan.business_balance.explain", balance.planId,
      { projectId, balanceKey, sourceHash, explanationId: row.id, requestId });
    return { id: row.id, balanceKey, sourceHash };
  }, options);
}

async function reviewMonitoringBusinessBalance(staff, { projectId, balanceKey, sourceHash, explanationId,
  decision, note, requestId = null } = {}, options = {}) {
  const detail = String(note || "").replace(/\s+/g, " ").trim();
  if (!/^[0-9a-f]{64}$/.test(String(balanceKey)) || !/^[0-9a-f]{64}$/.test(String(sourceHash))
    || !UUID.test(String(explanationId || "")) || !["ACCEPT", "RETURN"].includes(decision)
    || detail.length < 10 || detail.length > 1000)
    throw fail("VALIDATION_FAILED", 400, "请选择当前解释并填写专家判断依据（10–1000 字）");
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    const project = (await client.query("SELECT sealed_at FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId])).rows[0];
    if (project?.sealed_at) throw fail("CONFLICT", 409, "年度已封存，请先开启更正版本");
    const balance = (await currentBusinessBalances(client, found.tenant_id, projectId)).find((row) => row.key === balanceKey);
    if (!balance || balance.sourceHash !== sourceHash || balance.explanation?.id !== explanationId)
      throw fail("REVISION_CONFLICT", 409, "解释或来源数值已变化，请刷新后再核定");
    if (decision === "ACCEPT" && balance.status === "INCOMPLETE")
      throw fail("VALIDATION_FAILED", 400, "记录未齐时只能退回补证，不能核定通过");
    if (balance.decision) throw fail("REVISION_CONFLICT", 409, "本版解释已有专家判断；客户可提交新解释");
    const stage = decision === "ACCEPT" ? "EXPERT_ACCEPT" : "EXPERT_RETURN";
    const row = (await client.query(
      `INSERT INTO monitoring_business_balance_decisions (tenant_id, project_id, plan_id, balance_key,
         source_sha256, stage, note, explanation_id, actor_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [found.tenant_id, projectId, balance.planId, balanceKey, sourceHash, stage, detail, explanationId, staff.userId],
    )).rows[0];
    await audit(client, { ...staff, tenantId: found.tenant_id }, "portal.monitoring_plan.business_balance.review", balance.planId,
      { projectId, balanceKey, sourceHash, explanationId, reviewId: row.id, decision, requestId });
    return { id: row.id, balanceKey, sourceHash, decision };
  }, options);
}

module.exports = { RECORD_TYPES, registerMonitoringDataEvidence, voidMonitoringDataEvidence,
  recordMonitoringBusinessValue, portalMonitoringDataEvidence, portalMonitoringBusinessBalances,
  expertMonitoringBusinessBalances, explainMonitoringBusinessBalance, reviewMonitoringBusinessBalance };
