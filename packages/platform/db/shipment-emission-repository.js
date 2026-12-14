"use strict";

const { withClient, withTransaction } = require("./pool");
const { portalCbam } = require("./service-binding-repository");
const { listShipmentProduction } = require("./shipment-production-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

async function candidateFor(client, actor, shipment, production, states, today) {
  if (!production?.reporting?.current) return { reason: "请先确认有效的生产设施、生产日期与批次原件" };
  // The production year need not be over (#315): before it ends, the intensity rests on approved data
  // from 1 January to a date and is provisional; the full-year figure later replaces it in a new pack version.
  const source = (await client.query(
    `SELECT year.id AS project_id, product.record_id AS product_id, facility.record_id AS facility_id,
            pr.payload->>'name' AS product_name, fr.payload->>'name' AS facility_name,
            pr.payload->>'cnCode' AS cn_code
     FROM portal_annual_projects year
     JOIN project_master_links shipment_product ON shipment_product.record_id = $2 AND shipment_product.tenant_id = $1
     JOIN project_master_links shipment_facility ON shipment_facility.record_id = $3 AND shipment_facility.tenant_id = $1
     JOIN project_master_links product ON product.tenant_id = $1 AND product.project_id = year.id
       AND product.master_id = shipment_product.master_id
     JOIN project_master_links facility ON facility.tenant_id = $1 AND facility.project_id = year.id
       AND facility.master_id = shipment_facility.master_id
     JOIN portal_project_records pr ON pr.id = product.record_id AND pr.kind = 'product'
     JOIN portal_project_records fr ON fr.id = facility.record_id AND fr.kind = 'facility'
     WHERE year.tenant_id = $1 AND year.service_year = $4
       AND pr.payload->>'cnCode' = $5
       AND EXISTS (SELECT 1 FROM portal_project_records link WHERE link.tenant_id = $1
         AND link.project_id = year.id AND link.kind = 'production_link'
         AND link.payload->>'productId' = product.record_id::text
         AND link.payload->>'facilityId' = facility.record_id::text)`,
    [actor.tenantId, shipment.product_record_id, production.facilityId,
      production.reporting.reportingYear, shipment.cn_code],
  )).rows[0];
  if (!source) return { reason: `未找到 ${production.reporting.reportingYear} 年同一企业主档的产品与设施测算范围` };
  const state = states.find((item) => item.projectId === source.project_id);
  if (!state?.snapshots?.[0]?.current || !state.review?.current || state.review.decision !== "APPROVED"
    || state.approvalReturn?.current || !state.estimate?.id) {
    return { reason: `${production.reporting.reportingYear} 年测算尚未由专家批准，或来源已变化` };
  }
  const product = state.estimate.products.find((item) => item.productRecordId === source.product_id
    && item.facilityRecordId === source.facility_id && item.cnCode === shipment.cn_code);
  if (!product || product.issues?.length || !Number.isFinite(product.see) || product.see < 0) {
    return { reason: "该产品与设施没有可核算的专家批准强度" };
  }
  const final = product.fullYear;
  if (!final && !product.outputThrough) {
    return { reason: "该产品与设施的产量数据还没有从 1 月 1 日起连续覆盖；补齐后重新锁定快照、测算并经专家复核，才能按截至当时的数据给出暂定强度" };
  }
  return { sourceProjectId: source.project_id, sourceProductId: source.product_id,
    sourceFacilityId: source.facility_id, product: source.product_name, facility: source.facility_name,
    reportingYear: production.reporting.reportingYear, snapshotId: state.snapshots[0].id,
    snapshotRevision: state.snapshots[0].revision, estimateId: state.estimate.id,
    estimateSha256: state.estimate.sha256, reviewId: state.review.id, reviewer: state.review.reviewer,
    see: product.see, unit: "tCO2e/t", provisionalThrough: final ? null : product.outputThrough };
}

const isCurrent = (link, candidate, production, quantityT) => Boolean(link && candidate && !candidate.reason
  && production?.reporting?.current && link.reporting_period_id === production.reporting.id
  && link.source_project_id === candidate.sourceProjectId && link.source_product_record_id === candidate.sourceProductId
  && link.source_facility_record_id === candidate.sourceFacilityId && link.source_snapshot_id === candidate.snapshotId
  && link.source_estimate_id === candidate.estimateId && link.source_estimate_sha256 === candidate.estimateSha256
  && link.source_review_id === candidate.reviewId && Number(link.source_see) === candidate.see
  && (link.provisional_through_text || null) === (candidate.provisionalThrough || null)
  && Number(link.quantity_t) === Number(quantityT));

async function listShipmentEmissions(actor, options = {}) {
  if (!actor?.userId || !actor.tenantId || actor.isDemo) return [];
  const read = async (client) => {
    const production = await listShipmentProduction(actor, { client });
    if (!production.length) return [];
    const shipments = (await client.query(
      `SELECT s.id, s.product_record_id, r.payload->>'cnCode' AS cn_code, s.quantity_t::text AS quantity_t
       FROM cbam_export_shipments s JOIN portal_project_records r ON r.id = s.product_record_id
       WHERE s.tenant_id = $1 AND s.voided_at IS NULL`, [actor.tenantId],
    )).rows;
    const latest = (await client.query(
      `SELECT DISTINCT ON (a.shipment_id) a.*, a.provisional_through::text AS provisional_through_text,
              p.service_year AS reporting_year, u.name AS confirmed_by_name
       FROM cbam_shipment_emission_applicability a
       JOIN portal_annual_projects p ON p.id = a.source_project_id AND p.tenant_id = a.tenant_id
       JOIN users u ON u.id = a.confirmed_by
       WHERE a.tenant_id = $1 ORDER BY a.shipment_id, a.revision DESC`, [actor.tenantId],
    )).rows;
    const byShipment = new Map(shipments.map((item) => [item.id, item]));
    const byLink = new Map(latest.map((item) => [item.shipment_id, item]));
    const today = options.asOf || (await client.query("SELECT current_date::text AS today")).rows[0].today;
    const states = production.some((item) => item.reporting?.current) ? await portalCbam(actor, { client }) : [];
    const result = [];
    for (const assigned of production) {
      const shipment = byShipment.get(assigned.shipmentId);
      if (!shipment) continue;
      const candidate = await candidateFor(client, actor, shipment, assigned, states, today);
      const link = byLink.get(assigned.shipmentId);
      result.push({ shipmentId: assigned.shipmentId, projectId: assigned.projectId, candidate,
        decision: link ? { id: link.id, revision: link.revision, reportingPeriodId: link.reporting_period_id,
          sourceProjectId: link.source_project_id, reportingYear: Number(link.reporting_year),
          snapshotId: link.source_snapshot_id, estimateSha256: link.source_estimate_sha256,
          reviewId: link.source_review_id, see: Number(link.source_see), quantityT: link.quantity_t,
          embeddedTco2e: link.embedded_tco2e, note: link.applicability_note,
          provisionalThrough: link.provisional_through_text || null,
          confirmedBy: link.confirmed_by_name || null,
          current: isCurrent(link, candidate, assigned, shipment.quantity_t) } : null });
    }
    return result;
  };
  return options.client ? read(options.client) : withClient(read, options);
}

async function confirmShipmentEmission(actor, { shipmentId, applicabilityNote, expectedRevision, requestId = null } = {}, options = {}) {
  if (!actor?.userId || !actor.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const note = String(applicabilityNote ?? "").replace(/\s+/g, " ").trim();
  if (!UUID.test(String(shipmentId || "")) || !Number.isInteger(expectedRevision) || expectedRevision < 0
    || note.length < 20 || note.length > 1000) throw fail("VALIDATION_FAILED", 400, "请写明年度平均强度适用于这笔生产批次的依据（20–1000 字）");
  return withTransaction(async (client) => {
    const shipment = (await client.query(
      `SELECT s.project_id, s.product_record_id, r.payload->>'cnCode' AS cn_code,
              s.quantity_t::text AS quantity_t
       FROM cbam_export_shipments s JOIN portal_project_records r ON r.id = s.product_record_id
       JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = $3
         AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE s.id = $1 AND s.tenant_id = $2 AND s.voided_at IS NULL FOR UPDATE OF s`,
      [shipmentId, actor.tenantId, actor.userId, EDIT_ROLES],
    )).rows[0];
    if (!shipment) throw fail("RESOURCE_NOT_FOUND", 404, "发运不存在或当前账号不能确认排放强度适用性");
    const production = (await listShipmentProduction(actor, { client })).find((item) => item.shipmentId === shipmentId);
    if (!production?.reporting?.current) throw fail("VALIDATION_FAILED", 400, "请先确认有效的生产年度和原件");
    const annual = (await client.query(
      `SELECT id FROM portal_annual_projects WHERE tenant_id = $1 AND service_year = $2 FOR UPDATE`,
      [actor.tenantId, production.reporting.reportingYear],
    )).rows[0];
    if (!annual) throw fail("VALIDATION_FAILED", 400, "请先建立该生产年度的项目及年度测算");
    const today = options.asOf || (await client.query("SELECT current_date::text AS today")).rows[0].today;
    const candidate = await candidateFor(client, actor, shipment, production, await portalCbam(actor, { client }), today);
    if (candidate.reason) throw fail("VALIDATION_FAILED", 400, candidate.reason);
    const last = (await client.query(
      `SELECT *, provisional_through::text AS provisional_through_text FROM cbam_shipment_emission_applicability
       WHERE tenant_id = $1 AND shipment_id = $2 ORDER BY revision DESC LIMIT 1`, [actor.tenantId, shipmentId],
    )).rows[0];
    if ((last?.revision || 0) !== expectedRevision) throw fail("REVISION_CONFLICT", 409, "排放强度适用性已更新，请刷新后重试");
    if (last && isCurrent(last, candidate, production, shipment.quantity_t) && last.applicability_note === note) {
      return { id: last.id, revision: last.revision, created: false };
    }
    const row = (await client.query(
      `INSERT INTO cbam_shipment_emission_applicability
       (tenant_id, project_id, shipment_id, reporting_period_id, source_project_id,
        source_product_record_id, source_facility_record_id, source_snapshot_id,
        source_estimate_id, source_estimate_sha256, source_review_id, source_see,
        quantity_t, applicability_note, revision, confirmed_by, provisional_through)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING id, embedded_tco2e::text AS embedded_tco2e`,
      [actor.tenantId, shipment.project_id, shipmentId, production.reporting.id,
        candidate.sourceProjectId, candidate.sourceProductId, candidate.sourceFacilityId,
        candidate.snapshotId, candidate.estimateId, candidate.estimateSha256, candidate.reviewId,
        String(candidate.see), shipment.quantity_t, note, expectedRevision + 1, actor.userId,
        candidate.provisionalThrough || null],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.cbam.shipment.emission.confirm','cbam_shipment_emission_applicability',$4,$5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id,
        JSON.stringify({ shipmentId, sourceProjectId: candidate.sourceProjectId, snapshotId: candidate.snapshotId,
          estimateSha256: candidate.estimateSha256, reviewId: candidate.reviewId,
          reportingPeriodId: production.reporting.id, revision: expectedRevision + 1,
          provisionalThrough: candidate.provisionalThrough || null, requestId })],
    );
    return { id: row.id, revision: expectedRevision + 1, see: candidate.see, provisionalThrough: candidate.provisionalThrough || null,
      embeddedTco2e: row.embedded_tco2e, created: true };
  }, options);
}

module.exports = { listShipmentEmissions, confirmShipmentEmission };
