"use strict";

const { withTransaction } = require("./pool");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const scaled = (value) => {
  const [whole, decimal = ""] = value.split(".");
  return BigInt(whole) * 1000n + BigInt(decimal.padEnd(3, "0") || "0");
};

async function reviewShipmentEvidence(session, { shipmentId, evidenceId, sourceLocator, observedRef, observedCnCode,
  observedQuantity, observedUnit, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const locator = clean(sourceLocator);
  const reference = clean(observedRef);
  const cnCode = clean(observedCnCode);
  const quantity = clean(observedQuantity);
  if (!UUID.test(String(shipmentId || "")) || !UUID.test(String(evidenceId || ""))
    || locator.length < 2 || locator.length > 120 || reference.length < 2 || reference.length > 200
    || !/^\d{8}(?:\d{2})?$/.test(cnCode) || !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,3})?$/.test(quantity)
    || scaled(quantity) <= 0n || !["T", "KG"].includes(observedUnit)) {
    throw fail("VALIDATION_FAILED", 400, "请填写原件位置、单据编号、CN 码和数量（吨或千克）");
  }
  return withTransaction(async (client) => {
    const shipment = (await client.query(
      `SELECT s.id, s.tenant_id, s.project_id, s.quantity_t::text, s.source_ref, r.payload->>'cnCode' AS cn_code
       FROM cbam_export_shipments s
       JOIN portal_annual_projects p ON p.id = s.project_id AND p.tenant_id = s.tenant_id AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
       JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       JOIN portal_project_records r ON r.tenant_id = s.tenant_id AND r.project_id = s.project_id AND r.id = s.product_record_id AND r.kind = 'product'
       WHERE s.id = $1 AND s.tenant_id = $2 AND s.voided_at IS NULL FOR UPDATE OF s`,
      [shipmentId, session.tenantId, session.userId, EDIT_ROLES],
    )).rows[0];
    if (!shipment) throw fail("RESOURCE_NOT_FOUND", 404, "发运记录不存在或当前账号不能核对");
    const evidence = (await client.query(
      `SELECT e.id, e.sha256 FROM portal_evidence e
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
         AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.project_id = $3 AND e.status = 'STORED'
         AND e.declared_document_type = 'CUSTOMS_EXPORT'
         AND NOT EXISTS (SELECT 1 FROM portal_evidence replacement
                         WHERE replacement.tenant_id = e.tenant_id AND replacement.supersedes_evidence_id = e.id AND replacement.status = 'STORED')
       FOR UPDATE OF e`,
      [evidenceId, session.tenantId, shipment.project_id],
    )).rows[0];
    if (!evidence) throw fail("RESOURCE_NOT_FOUND", 404, "请选择本项目已通过安全检查、尚未被替换的报关单原件");
    const matched = reference.toLocaleLowerCase() === clean(shipment.source_ref).toLocaleLowerCase()
      && cnCode === shipment.cn_code
      && (observedUnit === "T" ? scaled(quantity) === scaled(shipment.quantity_t)
        : scaled(quantity) === scaled(shipment.quantity_t) * 1000n);
    const last = (await client.query(
      `SELECT id, evidence_id, evidence_sha256, source_locator, observed_ref, observed_cn_code,
              observed_quantity::text, observed_unit, product_cn_code_at_review, matched
       FROM cbam_shipment_evidence_reviews WHERE tenant_id = $1 AND shipment_id = $2
       ORDER BY reviewed_at DESC, id DESC LIMIT 1`, [session.tenantId, shipmentId],
    )).rows[0];
    if (last && last.evidence_id === evidenceId && last.evidence_sha256 === evidence.sha256
      && last.source_locator === locator && last.observed_ref === reference && last.observed_cn_code === cnCode
      && scaled(last.observed_quantity) === scaled(quantity) && last.observed_unit === observedUnit
      && last.product_cn_code_at_review === shipment.cn_code && last.matched === matched) {
      return { id: last.id, matched, unchanged: true };
    }
    const review = (await client.query(
      `INSERT INTO cbam_shipment_evidence_reviews
         (tenant_id, project_id, shipment_id, evidence_id, evidence_sha256, source_locator, observed_ref,
          observed_cn_code, observed_quantity, observed_unit, product_cn_code_at_review, matched, reviewed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric, $10, $11, $12, $13) RETURNING id`,
      [session.tenantId, shipment.project_id, shipmentId, evidenceId, evidence.sha256, locator, reference,
        cnCode, quantity, observedUnit, shipment.cn_code, matched, session.userId],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.shipment.evidence_review', 'cbam_export_shipment', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, shipmentId,
        JSON.stringify({ projectId: shipment.project_id, reviewId: review.id, evidenceId, evidenceSha256: evidence.sha256,
          sourceLocator: locator, observedRef: reference, observedCnCode: cnCode, observedQuantity: quantity, observedUnit,
          matched, requestId })],
    );
    return { id: review.id, matched };
  }, options);
}

module.exports = { reviewShipmentEvidence };
