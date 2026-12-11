"use strict";

const { withTransaction } = require("./pool");
const { normalizeDocumentRef, sameHs6, needsCnMapping } = require("../shipment-match.js");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const scaled = (value) => {
  const [whole, decimal = ""] = value.split(".");
  return BigInt(whole) * 1000n + BigInt(decimal.padEnd(3, "0") || "0");
};

async function reviewShipmentEvidence(session, { shipmentId, evidenceId, sourceLocator, observedRef, observedCnCode,
  observedQuantity, observedUnit, confirmCnMapping = false, candidateId = null, expectedRevision = null, requestId = null } = {}, options = {}) {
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
    const mappingRequired = needsCnMapping(cnCode, shipment.cn_code);
    // The API carries the reason as a field error, so a page or an Agent acting for someone can tell why.
    if (mappingRequired && confirmCnMapping !== true)
      throw Object.assign(fail("CN_MAPPING_CONFIRMATION_REQUIRED", 400, `中国商品编码 ${cnCode} 与欧盟 CN ${shipment.cn_code} 的第 7–8 位不同，请核对产品归类并具名确认对应关系`),
        { fieldErrors: [{ field: "confirmCnMapping", code: "CN_MAPPING_CONFIRMATION_REQUIRED", messageKey: "portal.shipment.cnMappingConfirmationRequired" }] });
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
    let candidate = null;
    if (candidateId) {
      if (!UUID.test(String(candidateId)) || !Number.isInteger(Number(expectedRevision)) || Number(expectedRevision) < 1)
        throw fail("VALIDATION_FAILED", 400, "候选值版本不正确");
      candidate = (await client.query(
        `SELECT c.id, c.proposal, c.source_locators, c.flags, c.status, c.revision,
                d.id AS derivative_id, d.source_sha256
         FROM cbam_shipment_source_candidates c
         JOIN extraction_jobs j ON j.id = c.job_id AND j.tenant_id = c.tenant_id
         JOIN evidence_derivatives d ON d.id = j.derivative_id AND d.tenant_id = c.tenant_id
         WHERE c.id = $1 AND c.tenant_id = $2 AND c.project_id = $3 AND c.evidence_id = $4
         FOR UPDATE OF c`, [candidateId, session.tenantId, shipment.project_id, evidenceId],
      )).rows[0];
      if (!candidate) throw fail("RESOURCE_NOT_FOUND", 404, "候选值不存在");
      if (candidate.status !== "READY_FOR_REVIEW" || candidate.revision !== Number(expectedRevision)
        || candidate.source_sha256 !== evidence.sha256 || candidate.flags.includes("NOT_EU_DESTINATION")
        || (await client.query(`SELECT 1 FROM evidence_derivatives later JOIN evidence_derivatives current
             ON current.id = $3 AND current.tenant_id = later.tenant_id AND current.evidence_id = later.evidence_id
             WHERE later.tenant_id = $1 AND later.evidence_id = $2
               AND (later.created_at, later.id) > (current.created_at, current.id) LIMIT 1`,
        [session.tenantId, evidenceId, candidate.derivative_id])).rowCount) {
        throw fail("CANDIDATE_STALE", 409, "候选值已失效或目的国不适用，请重新核对原件");
      }
      const proposed = candidate.proposal;
      if ((proposed.suggestedShipmentId && proposed.suggestedShipmentId !== shipmentId)
        || proposed.observedRef !== reference || proposed.observedCnCode !== cnCode
        || scaled(proposed.observedQuantity) !== scaled(quantity) || proposed.observedUnit !== observedUnit
        || proposed.sourceLocator !== locator) {
        throw fail("CANDIDATE_CHANGED", 409, "候选值已修改，请使用手工核对记录");
      }
    }
    const matched = normalizeDocumentRef(reference) === normalizeDocumentRef(shipment.source_ref)
      && sameHs6(cnCode, shipment.cn_code)
      && (observedUnit === "T" ? scaled(quantity) === scaled(shipment.quantity_t)
        : scaled(quantity) === scaled(shipment.quantity_t) * 1000n);
    // A correspondence is recorded as confirmed only on a review where everything else agrees.
    const confirmed = mappingRequired && matched;
    const last = (await client.query(
      `SELECT id, evidence_id, evidence_sha256, source_locator, observed_ref, observed_cn_code,
              observed_quantity::text, observed_unit, product_cn_code_at_review, cn_mapping_confirmed, matched
       FROM cbam_shipment_evidence_reviews WHERE tenant_id = $1 AND shipment_id = $2
       ORDER BY reviewed_at DESC, id DESC LIMIT 1`, [session.tenantId, shipmentId],
    )).rows[0];
    if (!candidate && last && last.evidence_id === evidenceId && last.evidence_sha256 === evidence.sha256
      && last.source_locator === locator && last.observed_ref === reference && last.observed_cn_code === cnCode
      && scaled(last.observed_quantity) === scaled(quantity) && last.observed_unit === observedUnit
      && last.product_cn_code_at_review === shipment.cn_code
      && last.cn_mapping_confirmed === confirmed && last.matched === matched) {
      return { id: last.id, matched, cnMappingConfirmed: confirmed, unchanged: true };
    }
    const review = (await client.query(
      `INSERT INTO cbam_shipment_evidence_reviews
         (tenant_id, project_id, shipment_id, evidence_id, evidence_sha256, source_locator, observed_ref,
          observed_cn_code, observed_quantity, observed_unit, product_cn_code_at_review, cn_mapping_confirmed,
          matched, reviewed_by, source_locators)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric, $10, $11, $12, $13, $14, $15::jsonb) RETURNING id`,
      [session.tenantId, shipment.project_id, shipmentId, evidenceId, evidence.sha256, locator, reference,
        cnCode, quantity, observedUnit, shipment.cn_code, confirmed, matched, session.userId,
        candidate ? JSON.stringify(candidate.source_locators) : null],
    )).rows[0];
    if (candidate) await client.query(
      `UPDATE cbam_shipment_source_candidates SET status = 'APPLIED', revision = revision + 1,
         decided_by = $2, decided_at = now(), applied_review_id = $3 WHERE id = $1`,
      [candidate.id, session.userId, review.id],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.shipment.evidence_review', 'cbam_export_shipment', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, shipmentId,
        JSON.stringify({ projectId: shipment.project_id, reviewId: review.id, evidenceId, evidenceSha256: evidence.sha256,
          sourceLocator: locator, observedRef: reference, observedCnCode: cnCode, observedQuantity: quantity, observedUnit,
          matched, cnMappingConfirmed: confirmed, mappingRequired, productCnCode: shipment.cn_code,
          candidateId: candidate?.id || null, requestId })],
    );
    return { id: review.id, matched, cnMappingConfirmed: confirmed };
  }, options);
}

async function rejectShipmentSourceCandidate(session, { candidateId, expectedRevision, reason, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(candidateId || "")) || !Number.isInteger(Number(expectedRevision)) || Number(expectedRevision) < 1
    || clean(reason).length < 2 || clean(reason).length > 500) throw fail("VALIDATION_FAILED", 400, "请填写拒绝原因");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `SELECT c.id, c.project_id, c.evidence_id, c.status, c.revision
       FROM cbam_shipment_source_candidates c
       JOIN tenants t ON t.id = c.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = c.tenant_id AND m.user_id = $3 AND m.is_active
         AND m.archived_at IS NULL AND m.roles && $4::text[]
       WHERE c.id = $1 AND c.tenant_id = $2 FOR UPDATE OF c`,
      [candidateId, session.tenantId, session.userId, EDIT_ROLES],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "候选值不存在或当前账号不能处理");
    if (row.status !== "READY_FOR_REVIEW" || row.revision !== Number(expectedRevision))
      throw fail("CANDIDATE_STALE", 409, "候选值已被处理，请刷新页面");
    await client.query(`UPDATE cbam_shipment_source_candidates SET status = 'REJECTED', revision = revision + 1,
      decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [candidateId, session.userId, clean(reason)]);
    await client.query(`INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
      VALUES ($1, $2, $3, 'portal.cbam.shipment.source_reject', 'cbam_shipment_source_candidate', $4, $5::jsonb)`,
    [session.tenantId, session.userId, session.email || null, candidateId,
      JSON.stringify({ projectId: row.project_id, evidenceId: row.evidence_id, reason: clean(reason), requestId })]);
    return { id: candidateId, status: "REJECTED" };
  }, options);
}

module.exports = { reviewShipmentEvidence, rejectShipmentSourceCandidate };
