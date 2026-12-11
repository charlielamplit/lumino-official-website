"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { portalCbam } = require("./service-binding-repository");
const { scopeContent } = require("./scope-repository");
const { deliverableSheets } = require("../cbam-deliverable.js");
const { writeXlsx } = require("../xlsx-writer.js");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const VIEW_ROLES = [...EDIT_ROLES, "customer_approver"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const digest = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function ready(client) {
  return (await client.query("SELECT to_regclass('annual_project_seals') IS NOT NULL AND to_regclass('annual_project_corrections') IS NOT NULL AS ready")).rows[0].ready;
}

async function access(client, session, projectId, roles, lock = false) {
  if (!session?.userId || !session.tenantId || session.isDemo) throw fail("AUTH_REQUIRED", 401, "请先登录真实企业工作区");
  if (!UUID.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "年度项目标识不正确");
  const row = (await client.query(
    `SELECT p.id, p.tenant_id, p.service_year, p.revision, p.sealed_at, t.name AS tenant_name
     FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
       AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
     JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
     WHERE p.id = $1 AND p.tenant_id = $2 ${lock ? "FOR UPDATE OF p" : ""}`,
    [projectId, session.tenantId, session.userId, roles],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号无权处理");
  return row;
}

async function portalAnnualArchive(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return { ready: false, seals: [] };
  return withClient(async (client) => {
    if (!await ready(client)) return { ready: false, seals: [] };
    const rows = (await client.query(
      `SELECT s.id, s.project_id, s.revision, s.snapshot_id, s.estimate_sha256,
              s.package_sha256, s.sealed_by_name, s.sealed_at,
              c.revision AS correction_revision, c.reason AS correction_reason,
              c.opened_by_name AS correction_opened_by, c.opened_at AS correction_opened_at
       FROM annual_project_seals s
       JOIN portal_annual_projects p ON p.id = s.project_id AND p.tenant_id = s.tenant_id
       JOIN tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = $2
         AND m.is_active AND m.archived_at IS NULL AND m.roles && $3::text[]
       LEFT JOIN annual_project_corrections c ON c.prior_seal_id = s.id
       WHERE s.tenant_id = $1 ORDER BY p.service_year DESC, s.revision DESC`,
      [session.tenantId, session.userId, VIEW_ROLES],
    )).rows;
    return { ready: true, seals: rows.map((row) => ({ id: row.id, projectId: row.project_id,
      revision: row.revision, snapshotId: row.snapshot_id, estimateSha256: row.estimate_sha256,
      packageSha256: row.package_sha256, sealedBy: row.sealed_by_name, sealedAt: row.sealed_at,
      correction: row.correction_revision ? { revision: row.correction_revision, reason: row.correction_reason,
        openedBy: row.correction_opened_by, openedAt: row.correction_opened_at } : null })) };
  }, options);
}

async function sealAnnualProject(session, { projectId, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    if (!await ready(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "年度封存数据表尚未就绪");
    const project = await access(client, session, projectId, EDIT_ROLES, true);
    if (project.sealed_at) throw fail("REVISION_CONFLICT", 409, "当前年度已封存");
    const cbam = (await portalCbam(session, { client })).find((item) => item.projectId === projectId);
    const snapshot = cbam?.snapshots?.[0];
    if (!snapshot?.current || !cbam.estimate || !cbam.review?.current || cbam.review.decision !== "APPROVED"
      || !cbam.approval?.current || cbam.approvalReturn?.current || !cbam.approval.dispatches?.length)
      throw fail("VALIDATION_FAILED", 400, "需先完成当前快照测算、专家签字、企业批准并记录交付");
    const verification = (await client.query(
      `SELECT id, snapshot_id, estimate_sha256, status, conclusion, report_ref FROM verification_cases
       WHERE tenant_id = $1 AND project_id = $2 ORDER BY opened_at DESC, id DESC LIMIT 1`,
      [project.tenant_id, projectId],
    )).rows[0];
    if (!verification || verification.snapshot_id !== snapshot.id || verification.estimate_sha256 !== cbam.estimate.sha256
      || verification.status !== "CLOSED" || !["VERIFIED", "VERIFIED_WITH_COMMENTS"].includes(verification.conclusion))
      throw fail("VALIDATION_FAILED", 400, "需由第三方核查通过当前快照后再封存");
    const previous = (await client.query(
      "SELECT snapshot_id FROM annual_project_seals WHERE project_id = $1 ORDER BY revision DESC LIMIT 1", [projectId],
    )).rows[0];
    if (previous?.snapshot_id === snapshot.id) throw fail("REVISION_CONFLICT", 409, "更正修订须重新锁定快照并完成复核、交付与核查");
    const { content } = await scopeContent(client, project.tenant_id, projectId);
    const sourceManifest = (await client.query(
      `SELECT i.binding_id, i.fact_version_id, v.evidence_id, v.evidence_sha256
       FROM service_input_snapshot_items i JOIN activity_fact_versions v ON v.id = i.fact_version_id AND v.tenant_id = i.tenant_id
       WHERE i.snapshot_id = $1 AND i.tenant_id = $2 ORDER BY i.binding_id`, [snapshot.id, project.tenant_id],
    )).rows;
    // What each value is and which file it came from, in words a verifier reads; the IDs stay for tracing.
    const named = new Map((await client.query(
      `SELECT i.binding_id, f.data_item_code, fac.payload->>'name' AS facility, prod.payload->>'name' AS product,
              v.period_start::text AS period_start, v.period_end::text AS period_end, v.value::text AS value, v.unit, e.filename
       FROM service_input_snapshot_items i
       JOIN activity_fact_versions v ON v.id = i.fact_version_id AND v.tenant_id = i.tenant_id
       JOIN activity_facts f ON f.id = i.fact_id AND f.tenant_id = i.tenant_id
       LEFT JOIN portal_project_records fac ON fac.id = f.facility_record_id
       LEFT JOIN portal_project_records prod ON prod.id = f.product_record_id
       LEFT JOIN portal_evidence e ON e.id = v.evidence_id
       WHERE i.snapshot_id = $1 AND i.tenant_id = $2`, [snapshot.id, project.tenant_id],
    )).rows.map((row) => [row.binding_id, row]));
    const ITEM = { PRODUCTION_T: "产量", PRECURSOR_T: "前体用量", PRECURSOR_SEE: "供应商排放声明", NATURAL_GAS_NM3: "天然气", OUTSOURCED_GAS_NM3: "外协工序用气" };
    // The seal time is fixed here so the package and the record say the same.
    const sealedAt = new Date();
    const sealedBy = session.name || session.email;
    const when = sealedAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    const sheets = [...deliverableSheets({ tenantName: project.tenant_name, year: String(project.service_year), content, cbam }),
      { name: "年度封存", rows: [["年度修订", String(project.revision)], ["封存人", sealedBy], ["封存时间（北京时间）", when], ["快照", snapshot.id],
        ["测算 SHA-256", cbam.estimate.sha256], ["第三方核查报告", verification.report_ref],
        ["企业批准", cbam.approval.approvedBy], ["已记录交付", String(cbam.approval.dispatches.length)]], widths: [22, 72] },
      { name: "封存来源索引", rows: [["数据项", "设施", "产品", "期间", "数值", "原件文件名", "原件 SHA-256", "使用记录", "事实版本", "原件"],
        ...sourceManifest.map((item) => {
          const row = named.get(item.binding_id) || {};
          const period = row.period_start === row.period_end ? row.period_start : `${row.period_start || ""} 至 ${row.period_end || ""}`;
          return [ITEM[row.data_item_code] || row.data_item_code || "", row.facility || "", row.product || "", period,
            row.value ? `${Number(row.value)} ${row.unit}` : "", row.filename || "", item.evidence_sha256, item.binding_id, item.fact_version_id, item.evidence_id];
        })],
      widths: [12, 12, 14, 24, 14, 36, 68, 38, 38, 38] }];
    const row = (await client.query(
      `INSERT INTO annual_project_seals (tenant_id, project_id, revision, snapshot_id, estimate_sha256,
         approval_id, verification_case_id, package_sheets, package_sha256, source_manifest, sealed_by, sealed_by_name, sealed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13) RETURNING id, sealed_at`,
      [project.tenant_id, projectId, project.revision, snapshot.id, cbam.estimate.sha256,
        cbam.approval.id, verification.id, JSON.stringify(sheets), digest(sheets), JSON.stringify(sourceManifest),
        session.userId, sealedBy, sealedAt],
    )).rows[0];
    await client.query("UPDATE portal_annual_projects SET sealed_at = $2, updated_at = now() WHERE id = $1", [projectId, row.sealed_at]);
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.annual.seal','annual_project_seal',$4,$5::jsonb)`,
      [project.tenant_id, session.userId, session.email, row.id, JSON.stringify({ projectId, revision: project.revision,
        snapshotId: snapshot.id, estimateSha256: cbam.estimate.sha256, requestId })],
    );
    return { id: row.id, revision: project.revision, sealedAt: row.sealed_at };
  }, options);
}

async function beginAnnualCorrection(session, { projectId, reason, requestId = null } = {}, options = {}) {
  const note = String(reason || "").replace(/\s+/g, " ").trim();
  if (note.length < 10 || note.length > 2000) throw fail("VALIDATION_FAILED", 400, "请说明更正原因（10–2000 字）");
  return withTransaction(async (client) => {
    if (!await ready(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "年度封存数据表尚未就绪");
    const project = await access(client, session, projectId, EDIT_ROLES, true);
    if (!project.sealed_at) throw fail("REVISION_CONFLICT", 409, "年度尚未封存或更正已开启");
    const prior = (await client.query(
      "SELECT id, revision FROM annual_project_seals WHERE project_id = $1 ORDER BY revision DESC LIMIT 1", [projectId],
    )).rows[0];
    if (!prior || prior.revision !== project.revision) throw fail("REVISION_CONFLICT", 409, "封存版本已有变化，请刷新");
    const revision = project.revision + 1;
    const row = (await client.query(
      `INSERT INTO annual_project_corrections (tenant_id, project_id, prior_seal_id, revision, reason, opened_by, opened_by_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, opened_at`,
      [project.tenant_id, projectId, prior.id, revision, note, session.userId, session.name || session.email],
    )).rows[0];
    await client.query("UPDATE portal_annual_projects SET revision = $2, sealed_at = NULL, updated_at = now() WHERE id = $1", [projectId, revision]);
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.annual.correction.begin','annual_project_correction',$4,$5::jsonb)`,
      [project.tenant_id, session.userId, session.email, row.id,
        JSON.stringify({ projectId, priorSealId: prior.id, revision, reason: note, requestId })],
    );
    return { id: row.id, revision, openedAt: row.opened_at };
  }, options);
}

async function annualSealedPackage(session, { sealId, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(sealId || ""))) throw fail("VALIDATION_FAILED", 400, "请选择封存版本");
  return withClient(async (client) => {
    if (!await ready(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "年度封存数据表尚未就绪");
    const row = (await client.query(
      `SELECT s.*, p.service_year, t.name AS tenant_name FROM annual_project_seals s
       JOIN portal_annual_projects p ON p.id = s.project_id AND p.tenant_id = s.tenant_id
       JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = s.tenant_id AND m.user_id = $3 AND m.is_active
         AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE s.id = $1 AND s.tenant_id = $2`, [sealId, session.tenantId, session.userId, VIEW_ROLES],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "封存版本不存在或无权下载");
    if (crypto.createHash("sha256").update(row.package_sheets).digest("hex") !== row.package_sha256)
      throw fail("DEPENDENCY_UNAVAILABLE", 503, "封存包校验失败");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.annual.seal.download','annual_project_seal',$4,$5::jsonb)`,
      [row.tenant_id, session.userId, session.email, sealId, JSON.stringify({ projectId: row.project_id, revision: row.revision, requestId })],
    );
    return { bytes: writeXlsx(JSON.parse(row.package_sheets)),
      filename: `CBAM年度封存包-${row.tenant_name}-${row.service_year}-修订${row.revision}.xlsx`,
      asciiName: `cbam-annual-seal-${row.service_year}-r${row.revision}.xlsx` };
  }, options);
}

module.exports = { portalAnnualArchive, sealAnnualProject, beginAnnualCorrection, annualSealedPackage };
