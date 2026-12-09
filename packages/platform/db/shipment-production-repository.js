"use strict";

const { withClient, withTransaction } = require("./pool");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const VIEW_ROLES = ["customer_admin", "customer_owner", "customer_approver"];
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

async function assignShipmentReportingPeriod(actor, { shipmentId, productionOn, evidenceId, sourceLocator,
  sourceQuote, batchRef, traceabilityNote, expectedRevision, requestId = null } = {}, options = {}) {
  if (!actor?.userId || !actor.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const date = String(productionOn || "");
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  const locator = clean(sourceLocator);
  const quote = clean(sourceQuote);
  const batch = clean(batchRef);
  const link = clean(traceabilityNote);
  if (!UUID.test(String(shipmentId || "")) || !UUID.test(String(evidenceId || ""))
    || !Number.isInteger(expectedRevision) || expectedRevision < 0
    || !parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || date < "2026-01-01"
    || locator.length < 2 || locator.length > 120 || quote.length < 4 || quote.length > 500
    || batch.length < 2 || batch.length > 120 || link.length < 10 || link.length > 500) {
    throw fail("VALIDATION_FAILED", 400, "请填写生产日期、原件位置和批次关联依据，并刷新当前版本");
  }
  return withTransaction(async (client) => {
    const shipment = (await client.query(
      `SELECT s.project_id, s.shipped_on::text AS shipped_on, product.payload->>'cnCode' AS cn_code
       FROM cbam_export_shipments s JOIN portal_project_records product
         ON product.id = s.product_record_id AND product.tenant_id = s.tenant_id AND product.project_id = s.project_id
       JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = $3
         AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE s.id = $1 AND s.tenant_id = $2 AND s.voided_at IS NULL FOR UPDATE OF s`,
      [shipmentId, actor.tenantId, actor.userId, EDIT_ROLES],
    )).rows[0];
    if (!shipment) throw fail("RESOURCE_NOT_FOUND", 404, "发运不存在或当前账号不能确认生产期间");
    if (date > shipment.shipped_on) throw fail("VALIDATION_FAILED", 400, "生产日期不能晚于发运日期");
    const facility = (await client.query(
      `SELECT a.id, EXISTS (SELECT 1 FROM portal_project_records l WHERE l.tenant_id = a.tenant_id
           AND l.project_id = a.project_id AND l.kind = 'production_link'
           AND l.payload->>'productId' = s.product_record_id::text
           AND l.payload->>'facilityId' = a.facility_record_id::text) AS linked
       FROM cbam_shipment_production_assignments a JOIN cbam_export_shipments s ON s.id = a.shipment_id
       WHERE a.tenant_id = $1 AND a.project_id = $2 AND a.shipment_id = $3
       ORDER BY a.revision DESC LIMIT 1`, [actor.tenantId, shipment.project_id, shipmentId],
    )).rows[0];
    if (!facility?.linked) throw fail("VALIDATION_FAILED", 400, "请先确认这笔发运的当前生产设施");
    const evidence = (await client.query(
      `SELECT e.sha256 FROM portal_evidence e JOIN LATERAL
         (SELECT status, source_sha256 FROM evidence_processing_jobs
          WHERE evidence_id = e.id AND tenant_id = e.tenant_id AND stage = 'SCAN'
          ORDER BY created_at DESC, id DESC LIMIT 1) scan
         ON scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED'
         AND e.declared_document_type = 'PRODUCTION_RECORD'
         AND NOT EXISTS (SELECT 1 FROM portal_evidence replacement WHERE replacement.tenant_id = e.tenant_id
           AND replacement.supersedes_evidence_id = e.id AND replacement.status = 'STORED') FOR UPDATE OF e`,
      [evidenceId, actor.tenantId],
    )).rows[0];
    if (!evidence) throw fail("RESOURCE_NOT_FOUND", 404, "请选择本企业已通过安全检查、尚未被替换的生产记录原件");
    const last = (await client.query(
      `SELECT id, revision, production_assignment_id, production_on::text AS production_on,
              source_evidence_id, source_sha256, source_locator, source_quote, batch_ref, traceability_note, product_cn_code
       FROM cbam_shipment_reporting_periods WHERE tenant_id = $1 AND project_id = $2 AND shipment_id = $3
       ORDER BY revision DESC LIMIT 1`, [actor.tenantId, shipment.project_id, shipmentId],
    )).rows[0];
    if ((last?.revision || 0) !== expectedRevision) throw fail("REVISION_CONFLICT", 409, "生产期间归属已被修改，请刷新后重试");
    if (last && last.production_assignment_id === facility.id && last.production_on === date
      && last.source_evidence_id === evidenceId && last.source_sha256 === evidence.sha256
      && last.source_locator === locator && last.source_quote === quote && last.batch_ref === batch
      && last.traceability_note === link && last.product_cn_code === shipment.cn_code)
      return { id: last.id, revision: last.revision, reportingYear: Number(date.slice(0, 4)), created: false };
    const row = (await client.query(
      `INSERT INTO cbam_shipment_reporting_periods (tenant_id, project_id, shipment_id, production_assignment_id,
         production_on, source_evidence_id, source_sha256, source_locator, source_quote, batch_ref,
         traceability_note, product_cn_code, revision, decided_by)
       VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [actor.tenantId, shipment.project_id, shipmentId, facility.id, date, evidenceId, evidence.sha256,
        locator, quote, batch, link, shipment.cn_code, expectedRevision + 1, actor.userId],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.cbam.shipment.reporting_period.assign','cbam_shipment_reporting_period',$4,$5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id,
        JSON.stringify({ projectId: shipment.project_id, shipmentId, productionOn: date, evidenceId,
          evidenceSha256: evidence.sha256, facilityAssignmentId: facility.id, revision: expectedRevision + 1, requestId })],
    );
    return { id: row.id, revision: expectedRevision + 1, reportingYear: Number(date.slice(0, 4)), created: true };
  }, options);
}

async function assignShipmentProduction(actor, { shipmentId, facilityId, expectedRevision, requestId = null } = {}, options = {}) {
  if (!actor?.userId || !actor.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (![shipmentId, facilityId].every((id) => UUID.test(String(id || "")))
    || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw fail("VALIDATION_FAILED", 400, "请选择发运及生产设施，并刷新当前版本");
  }
  return withTransaction(async (client) => {
    const shipment = (await client.query(
      `SELECT s.project_id, s.product_record_id
       FROM cbam_export_shipments s
       JOIN portal_annual_projects p ON p.id = s.project_id AND p.tenant_id = s.tenant_id
       JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = $3
         AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE s.id = $1 AND s.tenant_id = $2 AND s.voided_at IS NULL FOR UPDATE OF s`,
      [shipmentId, actor.tenantId, actor.userId, EDIT_ROLES],
    )).rows[0];
    if (!shipment) throw fail("RESOURCE_NOT_FOUND", 404, "发运不存在或当前账号不能确认生产设施");
    const linked = (await client.query(
      `SELECT f.payload->>'name' AS facility_name
       FROM portal_project_records f JOIN portal_project_records l
         ON l.tenant_id = f.tenant_id AND l.project_id = f.project_id AND l.kind = 'production_link'
         AND l.payload->>'facilityId' = f.id::text AND l.payload->>'productId' = $4
       WHERE f.id = $1 AND f.tenant_id = $2 AND f.project_id = $3 AND f.kind = 'facility'`,
      [facilityId, actor.tenantId, shipment.project_id, shipment.product_record_id],
    )).rows[0];
    if (!linked) throw fail("VALIDATION_FAILED", 400, "该生产设施未关联这笔发运的产品");
    const last = (await client.query(
      `SELECT id, revision, facility_record_id FROM cbam_shipment_production_assignments
       WHERE tenant_id = $1 AND project_id = $2 AND shipment_id = $3 ORDER BY revision DESC LIMIT 1`,
      [actor.tenantId, shipment.project_id, shipmentId],
    )).rows[0];
    if ((last?.revision || 0) !== expectedRevision) throw fail("REVISION_CONFLICT", 409, "生产设施归属已被修改，请刷新后重试");
    if (last?.facility_record_id === facilityId) return { id: last.id, revision: last.revision, created: false };
    const revision = expectedRevision + 1;
    const row = (await client.query(
      `INSERT INTO cbam_shipment_production_assignments
       (tenant_id, project_id, shipment_id, facility_record_id, revision, assigned_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [actor.tenantId, shipment.project_id, shipmentId, facilityId, revision, actor.userId],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.shipment.production.assign', 'cbam_shipment_production_assignment', $4, $5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id,
        JSON.stringify({ projectId: shipment.project_id, shipmentId, facilityId, revision, requestId })],
    );
    return { id: row.id, revision, created: true };
  }, options);
}

async function listShipmentProduction(actor, options = {}) {
  if (!actor?.userId || !actor.tenantId || actor.isDemo) return [];
  const read = async (client) => (await client.query(
    `SELECT s.id AS shipment_id, s.project_id, a.id, a.facility_record_id,
            a.revision, a.assigned_at, u.name AS assigned_by,
            f.payload->>'name' AS facility_name,
            period.id AS period_id, period.revision AS period_revision,
            period.production_on::text AS production_on, period.source_evidence_id,
            period.source_sha256, period.source_locator, period.source_quote, period.batch_ref,
            period.traceability_note, period.product_cn_code,
            period.production_assignment_id AS period_assignment_id,
            source.filename AS source_filename, source.sha256 AS current_source_sha256,
            source.status AS source_status, source.declared_document_type AS source_type,
            scan.status AS scan_status, scan.source_sha256 AS scan_sha256,
            EXISTS (SELECT 1 FROM portal_evidence replacement WHERE replacement.tenant_id = s.tenant_id
              AND replacement.supersedes_evidence_id = period.source_evidence_id AND replacement.status = 'STORED') AS source_replaced,
            product.payload->>'cnCode' AS current_cn_code, decider.name AS decided_by,
            EXISTS (SELECT 1 FROM portal_project_records l
              WHERE l.tenant_id = s.tenant_id AND l.project_id = s.project_id AND l.kind = 'production_link'
                AND l.payload->>'productId' = s.product_record_id::text
                AND l.payload->>'facilityId' = a.facility_record_id::text) AS linked
     FROM cbam_export_shipments s
     JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = $2
       AND m.is_active AND m.archived_at IS NULL AND m.roles && $3::text[]
     LEFT JOIN LATERAL (SELECT * FROM cbam_shipment_production_assignments
       WHERE tenant_id = s.tenant_id AND project_id = s.project_id AND shipment_id = s.id
       ORDER BY revision DESC LIMIT 1) a ON true
     LEFT JOIN portal_project_records f ON f.id = a.facility_record_id AND f.tenant_id = s.tenant_id AND f.project_id = s.project_id
     LEFT JOIN portal_project_records product ON product.id = s.product_record_id AND product.tenant_id = s.tenant_id
     LEFT JOIN LATERAL (SELECT * FROM cbam_shipment_reporting_periods WHERE tenant_id = s.tenant_id
       AND project_id = s.project_id AND shipment_id = s.id ORDER BY revision DESC LIMIT 1) period ON true
     LEFT JOIN portal_evidence source ON source.id = period.source_evidence_id AND source.tenant_id = s.tenant_id
     LEFT JOIN LATERAL (SELECT status, source_sha256 FROM evidence_processing_jobs WHERE evidence_id = source.id
       AND stage = 'SCAN' ORDER BY created_at DESC, id DESC LIMIT 1) scan ON true
     LEFT JOIN users u ON u.id = a.assigned_by
     LEFT JOIN users decider ON decider.id = period.decided_by
     WHERE s.tenant_id = $1 AND s.voided_at IS NULL ORDER BY s.shipped_on, s.id`,
    [actor.tenantId, actor.userId, VIEW_ROLES],
  )).rows.map((row) => ({ shipmentId: row.shipment_id, projectId: row.project_id,
    id: row.id || null, facilityId: row.facility_record_id || null, facility: row.facility_name || null,
    revision: row.revision || 0, assignedAt: row.assigned_at || null, assignedBy: row.assigned_by || null,
    current: Boolean(row.id && row.linked),
    reporting: row.period_id ? { id: row.period_id, revision: row.period_revision,
      productionOn: row.production_on, reportingYear: Number(row.production_on.slice(0, 4)),
      evidenceId: row.source_evidence_id, filename: row.source_filename, sourceSha256: row.source_sha256,
      sourceLocator: row.source_locator, sourceQuote: row.source_quote, batchRef: row.batch_ref,
      traceabilityNote: row.traceability_note, decidedBy: row.decided_by,
      current: Boolean(row.id && row.linked && row.period_assignment_id === row.id
        && row.product_cn_code === row.current_cn_code && row.source_status === "STORED"
        && row.source_type === "PRODUCTION_RECORD" && row.current_source_sha256 === row.source_sha256
        && row.scan_status === "CLEAN" && row.scan_sha256 === row.source_sha256 && !row.source_replaced) } : null }));
  return options.client ? read(options.client) : withClient(read, options);
}

module.exports = { assignShipmentProduction, assignShipmentReportingPeriod, listShipmentProduction };
