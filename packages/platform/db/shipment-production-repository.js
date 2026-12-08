"use strict";

const { withClient, withTransaction } = require("./pool");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const VIEW_ROLES = ["customer_admin", "customer_owner", "customer_approver"];
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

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
  return withClient(async (client) => (await client.query(
    `SELECT s.id AS shipment_id, s.project_id, a.id, a.facility_record_id,
            a.revision, a.assigned_at, u.name AS assigned_by,
            f.payload->>'name' AS facility_name,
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
     LEFT JOIN users u ON u.id = a.assigned_by
     WHERE s.tenant_id = $1 AND s.voided_at IS NULL ORDER BY s.shipped_on, s.id`,
    [actor.tenantId, actor.userId, VIEW_ROLES],
  )).rows.map((row) => ({ shipmentId: row.shipment_id, projectId: row.project_id,
    id: row.id || null, facilityId: row.facility_record_id || null, facility: row.facility_name || null,
    revision: row.revision || 0, assignedAt: row.assigned_at || null, assignedBy: row.assigned_by || null,
    current: Boolean(row.id && row.linked) })), options);
}

module.exports = { assignShipmentProduction, listShipmentProduction };
