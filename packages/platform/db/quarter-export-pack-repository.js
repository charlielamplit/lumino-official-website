"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { writeXlsx } = require("../xlsx-writer.js");
const { listShipmentEmissions } = require("./shipment-emission-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const VIEW_ROLES = [...EDIT_ROLES, "customer_approver"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

function assertActor(actor, value) {
  if (!actor?.userId || !actor.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(value || ""))) throw fail("VALIDATION_FAILED", 400, "项目或资料包标识不正确");
}

async function member(client, actor, projectId, roles) {
  const row = (await client.query(
    `SELECT p.service_year, t.name AS tenant_name, u.name AS actor_name
     FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
     JOIN users u ON u.id = m.user_id
     WHERE p.id = $1 AND p.tenant_id = $2`,
    [projectId, actor.tenantId, actor.userId, roles],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能处理资料包");
  return row;
}

async function slotFor(client, actor, { projectId, importerId, quarter }, lock = false) {
  assertActor(actor, projectId);
  if (!UUID.test(String(importerId || "")) || ![1, 2, 3, 4].includes(Number(quarter))) {
    throw fail("VALIDATION_FAILED", 400, "请选择进口商和季度");
  }
  const row = (await client.query(
    `SELECT p.id, p.quarter, i.name AS importer
     FROM cbam_quarter_packages p JOIN cbam_importers i ON i.tenant_id = p.tenant_id AND i.project_id = p.project_id AND i.id = p.importer_id
     WHERE p.tenant_id = $1 AND p.project_id = $2 AND p.importer_id = $3 AND p.quarter = $4
     ${lock ? "FOR UPDATE OF p" : ""}`,
    [actor.tenantId, projectId, importerId, Number(quarter)],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "该进口商的季度计划不存在");
  return row;
}

const milli = (value) => {
  const [, whole, fraction = ""] = /^(\d+)(?:\.(\d{1,3}))?$/.exec(String(value)) || [];
  if (whole === undefined) throw fail("DATA_INVALID", 500, "发运吨数格式不正确");
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0"));
};
const tonnes = (value) => `${value / 1000n}.${String(value % 1000n).padStart(3, "0")}`;
const micro = (value) => {
  const [, whole, fraction = ""] = /^(\d+)(?:\.(\d{1,6}))?$/.exec(String(value)) || [];
  if (whole === undefined) throw fail("DATA_INVALID", 500, "嵌入排放格式不正确");
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"));
};
const emissionTonnes = (value) => `${value / 1000000n}.${String(value % 1000000n).padStart(6, "0")}`;

async function sourceContent(client, actor, projectId, importerId, slot, year, tenantName, emissionRows) {
  const rows = (await client.query(
    `SELECT s.id, s.shipped_on::text AS shipped_on, s.quantity_t::text AS quantity_t, s.source_ref,
            r.payload->>'name' AS product_name, r.payload->>'cnCode' AS cn_code,
            v.id AS review_id, v.evidence_sha256, v.source_locator, v.source_locators, v.matched,
            v.product_cn_code_at_review, u.name AS reviewer_name, e.id AS evidence_id, e.filename,
            e.sha256 AS current_sha256, e.status AS evidence_status, e.declared_document_type,
            scan.status AS scan_status, scan.source_sha256 AS scan_sha256,
            a.id AS production_assignment_id, a.facility_record_id, a.revision AS production_revision,
            f.payload->>'name' AS facility_name, au.name AS production_assigned_by,
            period.id AS reporting_decision_id, period.revision AS reporting_revision,
            period.production_on::text AS production_on, period.source_evidence_id AS production_evidence_id,
            period.source_sha256 AS production_evidence_sha256, period.source_locator AS production_source_locator,
            period.source_quote AS production_source_quote, period.batch_ref AS production_batch_ref,
            period.traceability_note AS production_traceability_note,
            period.production_assignment_id AS reporting_assignment_id,
            period.product_cn_code AS reporting_cn_code, pu.name AS reporting_decided_by,
            pe.filename AS production_evidence_filename, pe.sha256 AS production_current_sha256,
            pe.status AS production_evidence_status, pe.declared_document_type AS production_evidence_type,
            ps.status AS production_scan_status, ps.source_sha256 AS production_scan_sha256,
            EXISTS (SELECT 1 FROM portal_evidence replacement WHERE replacement.tenant_id = s.tenant_id
              AND replacement.supersedes_evidence_id = period.source_evidence_id AND replacement.status = 'STORED') AS production_replaced,
            EXISTS (SELECT 1 FROM portal_project_records pl WHERE pl.tenant_id = s.tenant_id
              AND pl.project_id = s.project_id AND pl.kind = 'production_link'
              AND pl.payload->>'productId' = s.product_record_id::text
              AND pl.payload->>'facilityId' = a.facility_record_id::text) AS production_linked,
            EXISTS (SELECT 1 FROM portal_evidence replacement WHERE replacement.tenant_id = s.tenant_id
              AND replacement.supersedes_evidence_id = e.id AND replacement.status = 'STORED') AS replaced
     FROM cbam_export_shipments s
     JOIN portal_project_records r ON r.id = s.product_record_id AND r.tenant_id = s.tenant_id AND r.project_id = s.project_id
     LEFT JOIN LATERAL (SELECT * FROM cbam_shipment_evidence_reviews v
       WHERE v.tenant_id = s.tenant_id AND v.project_id = s.project_id AND v.shipment_id = s.id
       ORDER BY v.reviewed_at DESC, v.id DESC LIMIT 1) v ON true
     LEFT JOIN users u ON u.id = v.reviewed_by
     LEFT JOIN LATERAL (SELECT * FROM cbam_shipment_production_assignments a
       WHERE a.tenant_id = s.tenant_id AND a.project_id = s.project_id AND a.shipment_id = s.id
       ORDER BY a.revision DESC LIMIT 1) a ON true
     LEFT JOIN portal_project_records f ON f.id = a.facility_record_id AND f.tenant_id = s.tenant_id AND f.project_id = s.project_id
     LEFT JOIN users au ON au.id = a.assigned_by
     LEFT JOIN LATERAL (SELECT * FROM cbam_shipment_reporting_periods
       WHERE tenant_id = s.tenant_id AND project_id = s.project_id AND shipment_id = s.id
       ORDER BY revision DESC LIMIT 1) period ON true
     LEFT JOIN users pu ON pu.id = period.decided_by
     LEFT JOIN portal_evidence pe ON pe.id = period.source_evidence_id AND pe.tenant_id = s.tenant_id
     LEFT JOIN LATERAL (SELECT status, source_sha256 FROM evidence_processing_jobs
       WHERE evidence_id = pe.id AND stage = 'SCAN' ORDER BY created_at DESC, id DESC LIMIT 1) ps ON true
     LEFT JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
     LEFT JOIN LATERAL (SELECT status, source_sha256 FROM evidence_processing_jobs
       WHERE evidence_id = e.id AND stage = 'SCAN' ORDER BY created_at DESC, id DESC LIMIT 1) scan ON true
     WHERE s.tenant_id = $1 AND s.project_id = $2 AND s.importer_id = $3 AND s.voided_at IS NULL
       AND extract(quarter FROM s.shipped_on) = $4
     ORDER BY s.shipped_on, s.source_ref, s.id`,
    [actor.tenantId, projectId, importerId, slot.quarter],
  )).rows;
  let total = 0n;
  let embedded = 0n;
  let reviewed = 0;
  let reportingConfirmed = 0;
  let emissionConfirmed = 0;
  let provisional = 0;
  const provisionalDates = [];
  const emissions = new Map((emissionRows || await listShipmentEmissions(actor, { client }))
    .map((item) => [item.shipmentId, item.decision]));
  const shipments = rows.map((row) => {
    total += milli(row.quantity_t);
    const current = row.review_id && row.evidence_status === "STORED" && row.declared_document_type === "CUSTOMS_EXPORT"
      && row.scan_status === "CLEAN" && row.scan_sha256 === row.current_sha256
      && row.evidence_sha256 === row.current_sha256 && !row.replaced
      && row.product_cn_code_at_review === row.cn_code;
    const status = !row.review_id ? "UNREVIEWED" : !current ? "STALE" : row.matched ? "MATCHED" : "MISMATCH";
    if (status === "MATCHED") reviewed += 1;
    const reportingCurrent = Boolean(row.reporting_decision_id && row.production_assignment_id && row.production_linked
      && row.reporting_assignment_id === row.production_assignment_id && row.reporting_cn_code === row.cn_code
      && row.production_evidence_status === "STORED" && row.production_evidence_type === "PRODUCTION_RECORD"
      && row.production_current_sha256 === row.production_evidence_sha256
      && row.production_scan_status === "CLEAN" && row.production_scan_sha256 === row.production_evidence_sha256
      && !row.production_replaced);
    if (reportingCurrent) reportingConfirmed += 1;
    const emission = emissions.get(row.id);
    const emissionCurrent = Boolean(emission?.current && reportingCurrent);
    if (emissionCurrent) { emissionConfirmed += 1; embedded += micro(emission.embeddedTco2e); }
    if (emissionCurrent && emission.provisionalThrough) { provisional += 1; provisionalDates.push(emission.provisionalThrough); }
    return { shipmentId: row.id, shippedOn: row.shipped_on, quantityT: row.quantity_t,
      sourceRef: row.source_ref, product: row.product_name, cnCode: row.cn_code, status,
      evidenceId: row.evidence_id || null, evidenceFilename: row.filename || null,
      evidenceSha256: row.evidence_sha256 || null, reviewId: row.review_id || null,
      reviewSourceLocator: row.source_locator || null, reviewSourceLocators: row.source_locators || null,
      reviewer: row.reviewer_name || null,
      productionAssignmentId: row.production_assignment_id || null,
      productionFacilityId: row.facility_record_id || null,
      productionFacility: row.facility_name || null,
      productionRevision: row.production_revision || null,
      productionAssignedBy: row.production_assigned_by || null,
      productionCurrent: Boolean(row.production_assignment_id && row.production_linked),
      reportingDecisionId: row.reporting_decision_id || null,
      reportingRevision: row.reporting_revision || null,
      productionOn: row.production_on || null,
      reportingYear: row.production_on ? Number(row.production_on.slice(0, 4)) : null,
      productionEvidenceId: row.production_evidence_id || null,
      productionEvidenceFilename: row.production_evidence_filename || null,
      productionEvidenceSha256: row.production_evidence_sha256 || null,
      productionSourceLocator: row.production_source_locator || null,
      productionSourceQuote: row.production_source_quote || null,
      productionBatchRef: row.production_batch_ref || null,
      productionTraceabilityNote: row.production_traceability_note || null,
      reportingDecidedBy: row.reporting_decided_by || null,
      reportingCurrent,
      emissionDecisionId: emission?.id || null, emissionRevision: emission?.revision || null,
      emissionCurrent, sourceProjectId: emission?.sourceProjectId || null,
      sourceReportingYear: emission?.reportingYear || null,
      sourceSnapshotId: emission?.snapshotId || null,
      sourceEstimateSha256: emission?.estimateSha256 || null, sourceReviewId: emission?.reviewId || null,
      sourceSee: emission?.see ?? null, embeddedTco2e: emission?.embeddedTco2e || null,
      applicabilityNote: emission?.note || null, applicabilityConfirmedBy: emission?.confirmedBy || null,
      ...(emission?.provisionalThrough ? { provisionalThrough: emission.provisionalThrough } : {}) };
  });
  const ready = shipments.length && reviewed === shipments.length && reportingConfirmed === shipments.length
    && emissionConfirmed === shipments.length;
  return { kind: ready ? "QUARTER_DATA_PACKET" : "EXPORT_EVIDENCE", year: Number(year),
    quarter: Number(slot.quarter), tenantName, importer: slot.importer,
    importerId, shipments, summary: { shipmentCount: shipments.length, reviewedCount: reviewed,
      reportingConfirmedCount: reportingConfirmed, emissionConfirmedCount: emissionConfirmed,
      quantityT: tonnes(total), embeddedTco2e: ready ? emissionTonnes(embedded) : null,
      status: ready ? "QUARTER_DATA_READY"
        : shipments.length && reviewed === shipments.length ? "EXPORT_EVIDENCE_READY" : "REVIEW_PENDING",
      // Before the year's figures are final, say so and how far the data reaches (#315).
      ...(provisional ? { provisionalCount: provisional, provisionalThrough: provisionalDates.sort()[0] } : {}) },
    notice: ready && provisional
      ? `含企业登记发运、报关单人工核对、生产期间原件及具名确认适用的专家批准嵌入排放。其中 ${provisional} 笔的生产年度数据尚未完整，强度按截至 ${provisionalDates.sort()[0]} 的已批准数据计算，属暂定值；年度数据确定后会出新版本更新。仍须进口商核对并取得回执。不是欧盟法定季度申报表或已送达凭据。`
      : ready
      ? "含企业登记发运、报关单人工核对、生产期间原件及具名确认适用的专家批准年度平均嵌入排放；仍须进口商核对并取得回执。不是欧盟法定季度申报表或已送达凭据。"
      : "部分发运缺少有效报关单核对、生产年度或批次排放强度适用性确认；这是未就绪资料包，不是完整季度排放数据包、CBAM 申报表或进口商回执。" };
}

const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`
    : JSON.stringify(value);
const digest = (content) => crypto.createHash("sha256").update(canonical(content)).digest("hex");

async function quarterPacketVersionCurrent(client, actor, row, options = {}) {
  const latest = (await client.query(
    `SELECT id FROM cbam_quarter_export_pack_versions WHERE tenant_id = $1 AND package_id = $2
     ORDER BY revision DESC LIMIT 1`, [actor.tenantId, row.package_id],
  )).rows[0];
  if (latest?.id !== row.version_id || row.content?.summary?.status !== "QUARTER_DATA_READY"
    || digest(row.content) !== row.content_sha256) return false;
  const project = (await client.query(
    `SELECT p.service_year, t.name AS tenant_name FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE p.id = $1 AND p.tenant_id = $2`, [row.project_id, actor.tenantId],
  )).rows[0];
  if (!project) return false;
  const fresh = await sourceContent(client, actor, row.project_id, row.importer_id,
    { quarter: row.quarter, importer: row.importer }, project.service_year, project.tenant_name,
    await listShipmentEmissions(actor, { client, asOf: options.asOf }));
  return digest(fresh) === row.content_sha256;
}

// What still has to reach importers before a person may seal the year (#308): every
// importer and quarter with shipments needs its current, complete packet shared.
async function quarterPacksPendingSeal(client, actor, projectId, options = {}) {
  const rows = (await client.query(
    `SELECT p.importer_id, p.quarter, i.name AS importer, project.service_year, t.name AS tenant_name,
            v.id AS version_id, v.content, v.content_sha256,
            EXISTS (SELECT 1 FROM cbam_quarter_packet_shares share WHERE share.version_id = v.id) AS shared
     FROM cbam_quarter_packages p
     JOIN cbam_importers i ON i.id = p.importer_id AND i.tenant_id = p.tenant_id AND i.project_id = p.project_id
     JOIN portal_annual_projects project ON project.id = p.project_id AND project.tenant_id = p.tenant_id
     JOIN tenants t ON t.id = p.tenant_id
     LEFT JOIN LATERAL (SELECT * FROM cbam_quarter_export_pack_versions
       WHERE tenant_id = p.tenant_id AND project_id = p.project_id AND package_id = p.id
       ORDER BY revision DESC LIMIT 1) v ON true
     WHERE p.tenant_id = $1 AND p.project_id = $2
       AND EXISTS (SELECT 1 FROM cbam_export_shipments s WHERE s.tenant_id = p.tenant_id AND s.project_id = p.project_id
         AND s.importer_id = p.importer_id AND s.voided_at IS NULL AND extract(quarter FROM s.shipped_on) = p.quarter)
     ORDER BY i.name, p.quarter`, [actor.tenantId, projectId],
  )).rows;
  if (!rows.length) return [];
  const emissionRows = await listShipmentEmissions(actor, { client, asOf: options.asOf });
  const pending = [];
  for (const row of rows) {
    let reason = null;
    if (!row.version_id) reason = "NOT_CREATED";
    else {
      const fresh = await sourceContent(client, actor, projectId, row.importer_id,
        { quarter: row.quarter, importer: row.importer }, row.service_year, row.tenant_name, emissionRows);
      if (digest(fresh) !== row.content_sha256) reason = "STALE";
      else if (row.content?.summary?.status !== "QUARTER_DATA_READY") reason = "NOT_READY";
      else if (!row.shared) reason = "NOT_SHARED";
    }
    if (reason) pending.push({ importerId: row.importer_id, importer: row.importer, quarter: row.quarter, reason });
  }
  return pending;
}

async function createQuarterExportPack(actor, { projectId, importerId, quarter, requestId = null } = {}, options = {}) {
  assertActor(actor, projectId);
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const project = await member(client, actor, projectId, EDIT_ROLES);
    const slot = await slotFor(client, actor, { projectId, importerId, quarter }, true);
    const emissionRows = await listShipmentEmissions(actor, { client, asOf: options.asOf });
    const content = await sourceContent(client, actor, projectId, importerId, slot,
      project.service_year, project.tenant_name, emissionRows);
    if (!content.shipments.length) throw fail("VALIDATION_FAILED", 400, "这一季度尚无发运，不能生成资料包");
    const sha256 = digest(content);
    const last = (await client.query(
      `SELECT id, revision, content_sha256 FROM cbam_quarter_export_pack_versions
       WHERE tenant_id = $1 AND project_id = $2 AND package_id = $3 ORDER BY revision DESC LIMIT 1`,
      [actor.tenantId, projectId, slot.id],
    )).rows[0];
    if (last?.content_sha256 === sha256) return { id: last.id, revision: last.revision, sha256, created: false };
    const row = (await client.query(
      `INSERT INTO cbam_quarter_export_pack_versions
       (tenant_id, project_id, package_id, revision, content, content_sha256, created_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7) RETURNING id`,
      [actor.tenantId, projectId, slot.id, (last?.revision || 0) + 1, JSON.stringify(content), sha256, actor.userId],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.quarter_export_pack.create', 'cbam_quarter_export_pack_version', $4, $5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id, JSON.stringify({ projectId, importerId, quarter: slot.quarter, revision: (last?.revision || 0) + 1, sha256, requestId })],
    );
    return { id: row.id, revision: (last?.revision || 0) + 1, sha256, created: true };
  }, options);
}

function packetSheets(content, meta) {
  return [
    { name: "说明", rows: [["字段", "内容"], ["资料性质", content.kind === "QUARTER_DATA_PACKET"
      ? "进口商季度数据包，不是欧盟法定季度申报表或回执" : "未就绪的发运原件资料包，不是 CBAM 申报表"],
      ["企业", content.tenantName], ["进口商", content.importer], ["年度与季度", `${content.year} Q${content.quarter}`],
      ["版本", meta.revision], ["内容校验码 SHA-256", meta.sha256], ["发运笔数", content.summary.shipmentCount],
      ["人工核对一致笔数", content.summary.reviewedCount],
      ["生产年度归属有效笔数", content.summary.reportingConfirmedCount || 0],
      ["批次排放适用性有效笔数", content.summary.emissionConfirmedCount || 0],
      ["发运合计吨数", content.summary.quantityT],
      ["嵌入排放合计 tCO2e", content.summary.embeddedTco2e || "未就绪"],
      ...(content.summary.provisionalCount ? [["暂定强度笔数", `${content.summary.provisionalCount}（数据截至 ${content.summary.provisionalThrough}，年度确定后更新）`]] : []),
      ["说明", content.notice]], widths: [24, 100] },
    { name: "发运与出处", rows: [["发运日期", "产品", "CN 码", "出口吨数", "单据编号", "核对状态", "报关单文件", "报关单 SHA-256", "原件位置", "核对人", "发运记录 ID", "人工核对记录 ID", "生产设施归属", "归属确认人", "归属版本", "生产年度归属", "实际生产日期", "生产记录文件", "生产记录 SHA-256", "原件位置", "原文摘录", "批次编号", "关联说明", "归属确认人", "归属版本", "归属决定 ID", "排放适用性状态", "强度口径", "年度平均强度 tCO2e/t", "本笔嵌入排放 tCO2e", "测算年度", "快照 ID", "测算 SHA-256", "专家复核 ID", "适用性说明", "适用性确认人", "适用性版本", "适用性决定 ID"],
      ...content.shipments.map((row) => [row.shippedOn, row.product, row.cnCode, row.quantityT, row.sourceRef,
        { MATCHED: "人工逐项一致", MISMATCH: "人工比对不一致", STALE: "原件或产品已变更", UNREVIEWED: "未核对" }[row.status],
        row.evidenceFilename || "", row.evidenceSha256 || "", row.reviewSourceLocator || "", row.reviewer || "", row.shipmentId, row.reviewId || "",
        row.productionCurrent ? row.productionFacility : row.productionAssignmentId ? "归属已失效" : "待确认",
        row.productionAssignedBy || "", row.productionRevision || "",
        row.reportingCurrent ? row.reportingYear : row.reportingDecisionId ? "归属已失效" : "待确认",
        row.productionOn || "", row.productionEvidenceFilename || "", row.productionEvidenceSha256 || "",
        row.productionSourceLocator || "", row.productionSourceQuote || "", row.productionBatchRef || "",
        row.productionTraceabilityNote || "", row.reportingDecidedBy || "", row.reportingRevision || "",
        row.reportingDecisionId || "",
        row.emissionCurrent ? "具名确认有效" : row.emissionDecisionId ? "来源已失效" : "待确认",
        !row.emissionCurrent ? "" : row.provisionalThrough ? `暂定：截至 ${row.provisionalThrough} 的数据` : "全年",
        row.emissionCurrent ? row.sourceSee : "", row.emissionCurrent ? row.embeddedTco2e : "",
        row.sourceReportingYear || "", row.sourceSnapshotId || "", row.sourceEstimateSha256 || "",
        row.sourceReviewId || "", row.applicabilityNote || "", row.applicabilityConfirmedBy || "",
        row.emissionRevision || "", row.emissionDecisionId || ""])],
      widths: [14, 30, 14, 14, 24, 20, 34, 68, 30, 20, 40, 40, 24, 20, 12, 18, 16, 34, 68, 30, 50, 24, 50, 20, 12, 40, 20, 24, 20, 22, 14, 40, 68, 40, 50, 20, 12, 40] },
  ];
}

async function listQuarterExportPacks(actor, options = {}) {
  if (!actor?.userId || !actor.tenantId || actor.isDemo) return [];
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const rows = (await client.query(
      `SELECT p.id AS package_id, p.project_id, p.importer_id, p.quarter,
              i.name AS importer, project.service_year, t.name AS tenant_name,
              v.id AS version_id, v.revision, v.content, v.content_sha256, v.created_at,
              u.name AS created_by
       FROM cbam_quarter_packages p
       JOIN cbam_importers i ON i.id = p.importer_id AND i.tenant_id = p.tenant_id AND i.project_id = p.project_id
       JOIN portal_annual_projects project ON project.id = p.project_id AND project.tenant_id = p.tenant_id
       JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $2
         AND m.is_active AND m.archived_at IS NULL AND m.roles && $3::text[]
       LEFT JOIN LATERAL (SELECT * FROM cbam_quarter_export_pack_versions
         WHERE tenant_id = p.tenant_id AND project_id = p.project_id AND package_id = p.id
         ORDER BY revision DESC LIMIT 1) v ON true
       LEFT JOIN users u ON u.id = v.created_by
       WHERE p.tenant_id = $1 ORDER BY project.service_year DESC, i.name, p.quarter`,
      [actor.tenantId, actor.userId, VIEW_ROLES],
    )).rows;
    const emissionRows = rows.some((row) => row.version_id)
      ? await listShipmentEmissions(actor, { client, asOf: options.asOf }) : [];
    const out = [];
    for (const row of rows) {
      let current = null;
      if (row.version_id) {
        const fresh = await sourceContent(client, actor, row.project_id, row.importer_id,
          { quarter: row.quarter, importer: row.importer }, row.service_year, row.tenant_name, emissionRows);
        current = digest(fresh) === row.content_sha256;
      }
      out.push({ projectId: row.project_id, importerId: row.importer_id, importer: row.importer,
        quarter: row.quarter, versionId: row.version_id || null, revision: row.revision || null,
        sha256: row.content_sha256 || null, createdAt: row.created_at || null, createdBy: row.created_by || null,
        current, summary: row.content?.summary || null });
    }
    return out;
  }, options);
}

async function listQuarterPacketShares(actor, options = {}) {
  if (!actor?.userId || !actor.tenantId || actor.isDemo) return [];
  return withClient(async (client) => (await client.query(
    `SELECT share.id, share.project_id, pack.importer_id, pack.quarter, share.version_id,
            version.revision, version.content_sha256, share.importer_name, share.recipient,
            share.recipient_contact, share.channel, share.delivery_ref, share.shared_at,
            share.recorded_at, users.name AS recorded_by
     FROM cbam_quarter_packet_shares share
     JOIN cbam_quarter_packages pack ON pack.id = share.package_id AND pack.tenant_id = share.tenant_id
       AND pack.project_id = share.project_id
     JOIN cbam_quarter_export_pack_versions version ON version.id = share.version_id
       AND version.tenant_id = share.tenant_id AND version.project_id = share.project_id
     JOIN tenant_memberships membership ON membership.tenant_id = share.tenant_id AND membership.user_id = $2
       AND membership.is_active AND membership.archived_at IS NULL AND membership.roles && $3::text[]
     JOIN users ON users.id = share.recorded_by
     WHERE share.tenant_id = $1 ORDER BY share.shared_at DESC, share.id DESC`,
    [actor.tenantId, actor.userId, VIEW_ROLES],
  )).rows.map((row) => ({ id: row.id, projectId: row.project_id, importerId: row.importer_id,
    quarter: row.quarter, versionId: row.version_id, revision: row.revision,
    sha256: row.content_sha256, importer: row.importer_name, recipient: row.recipient,
    recipientContact: row.recipient_contact, channel: row.channel, deliveryRef: row.delivery_ref,
    sharedAt: row.shared_at, recordedAt: row.recorded_at, recordedBy: row.recorded_by })), options);
}

async function recordQuarterPacketShare(actor, { projectId, importerId, quarter, versionId,
  recipient, recipientContact, channel, deliveryRef, sharedAt, requestId = null } = {}, options = {}) {
  assertActor(actor, projectId);
  const name = String(recipient || "").trim();
  const contact = String(recipientContact || "").trim();
  const reference = String(deliveryRef || "").trim();
  const date = new Date(sharedAt);
  if (!UUID.test(String(versionId || "")) || name.length < 2 || name.length > 200
    || contact.length < 3 || contact.length > 200 || reference.length < 5 || reference.length > 500
    || !["EMAIL", "PORTAL", "OTHER"].includes(channel) || !Number.isFinite(date.getTime())
    || date.getTime() > Date.now() + 300000) throw fail("VALIDATION_FAILED", 400, "请填写实际分享时间、收件方、渠道与发送凭据");
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const project = await member(client, actor, projectId, EDIT_ROLES);
    const slot = await slotFor(client, actor, { projectId, importerId, quarter }, true);
    const version = (await client.query(
      `SELECT id, revision, content, content_sha256, created_at FROM cbam_quarter_export_pack_versions
       WHERE tenant_id = $1 AND project_id = $2 AND package_id = $3 AND id = $4`,
      [actor.tenantId, projectId, slot.id, versionId],
    )).rows[0];
    if (!version) throw fail("RESOURCE_NOT_FOUND", 404, "所选季度包版本不存在");
    const latest = (await client.query(
      `SELECT id FROM cbam_quarter_export_pack_versions WHERE tenant_id = $1 AND package_id = $2
       ORDER BY revision DESC LIMIT 1`, [actor.tenantId, slot.id],
    )).rows[0];
    if (latest.id !== versionId || version.content?.summary?.status !== "QUARTER_DATA_READY"
      || digest(version.content) !== version.content_sha256 || date.getTime() < new Date(version.created_at).getTime()) {
      throw fail("VALIDATION_FAILED", 400, "只能记录当前就绪版本生成之后的实际分享");
    }
    const fresh = await sourceContent(client, actor, projectId, importerId, slot,
      project.service_year, project.tenant_name, await listShipmentEmissions(actor, { client, asOf: options.asOf }));
    if (digest(fresh) !== version.content_sha256) throw fail("VALIDATION_FAILED", 400, "资料包来源已变化，请先生成新版本");
    const row = (await client.query(
      `INSERT INTO cbam_quarter_packet_shares
       (tenant_id, project_id, package_id, version_id, importer_name, recipient, recipient_contact,
        channel, delivery_ref, shared_at, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (version_id, channel, recipient_contact, delivery_ref) DO NOTHING RETURNING id`,
      [actor.tenantId, projectId, slot.id, versionId, slot.importer, name, contact,
        channel, reference, date.toISOString(), actor.userId],
    )).rows[0];
    if (!row) {
      const existing = (await client.query(
        `SELECT id, recipient, shared_at FROM cbam_quarter_packet_shares WHERE version_id = $1 AND channel = $2
         AND recipient_contact = $3 AND delivery_ref = $4`, [versionId, channel, contact, reference],
      )).rows[0];
      if (existing.recipient !== name || new Date(existing.shared_at).getTime() !== date.getTime()) {
        throw fail("REVISION_CONFLICT", 409, "这条发送凭据已记录为另一笔分享，请核对后使用新的凭据");
      }
      return { id: existing.id, created: false };
    }
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.cbam.quarter_packet.share','cbam_quarter_packet_share',$4,$5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id,
        JSON.stringify({ projectId, importerId, quarter: slot.quarter, versionId,
          sha256: version.content_sha256, recipient: name, channel, requestId })],
    );
    return { id: row.id, created: true };
  }, options);
}

async function listQuarterPacketReceiptClaims(actor, options = {}) {
  if (!actor?.userId || !actor.tenantId || actor.isDemo) return [];
  return withClient(async (client) => (await client.query(
    `SELECT claim.id, claim.project_id, claim.share_id, share.version_id, share.package_id,
            claim.evidence_id, claim.evidence_sha256, evidence.sha256 AS current_sha256,
            evidence.filename, evidence.status AS evidence_status, scan.status AS scan_status,
            scan.source_sha256 AS scan_sha256, claim.source_locator, claim.source_quote, claim.received_at,
            claim.received_by, claim.recorded_at, users.name AS recorded_by,
            EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = claim.tenant_id
              AND newer.supersedes_evidence_id = evidence.id AND newer.status = 'STORED') AS replaced
     FROM cbam_quarter_packet_receipt_claims claim
     JOIN cbam_quarter_packet_shares share ON share.id = claim.share_id AND share.tenant_id = claim.tenant_id
       AND share.project_id = claim.project_id
     JOIN portal_evidence evidence ON evidence.id = claim.evidence_id AND evidence.tenant_id = claim.tenant_id
     LEFT JOIN LATERAL (SELECT status, source_sha256 FROM evidence_processing_jobs
       WHERE evidence_id = evidence.id AND stage = 'SCAN' ORDER BY created_at DESC, id DESC LIMIT 1) scan ON true
     JOIN tenant_memberships membership ON membership.tenant_id = claim.tenant_id AND membership.user_id = $2
       AND membership.is_active AND membership.archived_at IS NULL AND membership.roles && $3::text[]
     JOIN users ON users.id = claim.recorded_by
     WHERE claim.tenant_id = $1 ORDER BY claim.recorded_at DESC, claim.id DESC`,
    [actor.tenantId, actor.userId, VIEW_ROLES],
  )).rows.map((row) => ({ id: row.id, projectId: row.project_id, shareId: row.share_id,
    versionId: row.version_id, packageId: row.package_id, evidenceId: row.evidence_id,
    evidenceSha256: row.evidence_sha256, evidenceFilename: row.filename,
    evidenceCurrent: row.evidence_status === "STORED" && row.current_sha256 === row.evidence_sha256
      && row.scan_status === "CLEAN" && row.scan_sha256 === row.evidence_sha256 && !row.replaced,
    sourceLocator: row.source_locator, sourceQuote: row.source_quote,
    receivedAt: row.received_at, receivedBy: row.received_by,
    recordedAt: row.recorded_at, recordedBy: row.recorded_by, status: "CUSTOMER_CLAIM_PENDING_IMPORTER_CONFIRMATION" })), options);
}

async function recordQuarterPacketReceiptClaim(actor, { projectId, shareId, evidenceId,
  sourceLocator, sourceQuote, receivedAt, receivedBy, requestId = null } = {}, options = {}) {
  assertActor(actor, projectId);
  if (!UUID.test(String(shareId || "")) || !UUID.test(String(evidenceId || "")))
    throw fail("VALIDATION_FAILED", 400, "请选择分享记录和回执原件");
  const locator = String(sourceLocator || "").trim();
  const quote = String(sourceQuote || "").trim();
  const recipient = String(receivedBy || "").trim();
  const date = new Date(receivedAt);
  if (locator.length < 2 || locator.length > 300 || quote.length < 5 || quote.length > 500
    || recipient.length < 2 || recipient.length > 200
    || !Number.isFinite(date.getTime()) || date.getTime() > Date.now() + 300000)
    throw fail("VALIDATION_FAILED", 400, "请填写原件位置、收件人和实际收件时间");
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const project = await member(client, actor, projectId, EDIT_ROLES);
    const share = (await client.query(
      `SELECT share.*, pack.importer_id, pack.quarter, version.content,
              version.content_sha256, version.revision
       FROM cbam_quarter_packet_shares share
       JOIN cbam_quarter_packages pack ON pack.id = share.package_id AND pack.tenant_id = share.tenant_id
         AND pack.project_id = share.project_id
       JOIN cbam_quarter_export_pack_versions version ON version.id = share.version_id
         AND version.tenant_id = share.tenant_id AND version.project_id = share.project_id
         AND version.package_id = share.package_id
       WHERE share.id = $1 AND share.tenant_id = $2 AND share.project_id = $3`,
      [shareId, actor.tenantId, projectId],
    )).rows[0];
    if (!share) throw fail("RESOURCE_NOT_FOUND", 404, "分享记录不存在");
    const slot = await slotFor(client, actor, { projectId, importerId: share.importer_id, quarter: share.quarter }, true);
    const latest = (await client.query(
      `SELECT id FROM cbam_quarter_export_pack_versions WHERE tenant_id = $1 AND package_id = $2
       ORDER BY revision DESC LIMIT 1`, [actor.tenantId, slot.id],
    )).rows[0];
    if (latest?.id !== share.version_id || share.content?.summary?.status !== "QUARTER_DATA_READY"
      || digest(share.content) !== share.content_sha256 || date.getTime() < new Date(share.shared_at).getTime())
      throw fail("VALIDATION_FAILED", 400, "只能对当前就绪版本在实际分享后记录回执原件");
    const fresh = await sourceContent(client, actor, projectId, share.importer_id, slot,
      project.service_year, project.tenant_name, await listShipmentEmissions(actor, { client, asOf: options.asOf }));
    if (digest(fresh) !== share.content_sha256)
      throw fail("VALIDATION_FAILED", 400, "资料包来源已变化，请先生成新版本");
    const evidence = (await client.query(
      `SELECT e.sha256, e.filename FROM portal_evidence e
       JOIN LATERAL (SELECT status, source_sha256 FROM evidence_processing_jobs
         WHERE evidence_id = e.id AND stage = 'SCAN' ORDER BY created_at DESC, id DESC LIMIT 1) scan
         ON scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.project_id = $3 AND e.status = 'STORED'
         AND e.declared_document_type IN ('UNCLASSIFIED', 'OTHER')
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = e.tenant_id
           AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')`,
      [evidenceId, actor.tenantId, projectId],
    )).rows[0];
    if (!evidence) throw fail("RESOURCE_NOT_FOUND", 404, "回执原件不存在、未通过安全检查或已被替代");
    const row = (await client.query(
      `INSERT INTO cbam_quarter_packet_receipt_claims
       (tenant_id, project_id, share_id, evidence_id, evidence_sha256, source_locator,
        source_quote, received_at, received_by, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (share_id, evidence_id, source_locator) DO NOTHING RETURNING id`,
      [actor.tenantId, projectId, shareId, evidenceId, evidence.sha256,
        locator, quote, date.toISOString(), recipient, actor.userId],
    )).rows[0];
    if (!row) throw fail("REVISION_CONFLICT", 409, "此回执原件位置已登记；请核对历史记录");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.cbam.quarter_packet.receipt_claim','cbam_quarter_packet_receipt_claim',$4,$5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id,
        JSON.stringify({ projectId, shareId, versionId: share.version_id,
          sha256: share.content_sha256, evidenceId, evidenceSha256: evidence.sha256, requestId })],
    );
    return { id: row.id, status: "CUSTOMER_CLAIM_PENDING_IMPORTER_CONFIRMATION" };
  }, options);
}

async function quarterExportPackFile(actor, { versionId, requestId = null } = {}, options = {}) {
  assertActor(actor, versionId);
  return withClient(async (client) => {
    const row = (await client.query(
      `SELECT v.id, v.project_id, v.revision, v.content, v.content_sha256,
              p.importer_id, p.quarter
       FROM cbam_quarter_export_pack_versions v JOIN cbam_quarter_packages p
         ON p.id = v.package_id AND p.tenant_id = v.tenant_id AND p.project_id = v.project_id
       WHERE v.id = $1 AND v.tenant_id = $2`, [versionId, actor.tenantId],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "资料包版本不存在");
    const project = await member(client, actor, row.project_id, VIEW_ROLES);
    if (digest(row.content) !== row.content_sha256) throw fail("DATA_INVALID", 500, "资料包内容校验失败");
    const bytes = writeXlsx(packetSheets(row.content, { revision: row.revision, sha256: row.content_sha256 }));
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.quarter_export_pack.download', 'cbam_quarter_export_pack_version', $4, $5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id, JSON.stringify({ projectId: row.project_id, revision: row.revision, sha256: row.content_sha256, requestId })],
    );
    const name = row.content.importer.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
    return { bytes, filename: `CBAM${row.content.kind === "QUARTER_DATA_PACKET" ? "季度数据包" : "发运原件资料包"}-${name}-${row.content.year}-Q${row.quarter}-v${row.revision}.xlsx` };
  }, options);
}

module.exports = { createQuarterExportPack, quarterExportPackFile, listQuarterExportPacks,
  listQuarterPacketShares, recordQuarterPacketShare,
  listQuarterPacketReceiptClaims, recordQuarterPacketReceiptClaim,
  quarterPacketVersionCurrent, quarterPacksPendingSeal, packetSheets, digest };
