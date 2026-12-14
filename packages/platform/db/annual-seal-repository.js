"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { portalCbam } = require("./service-binding-repository");
const { scopeContent } = require("./scope-repository");
const { deliverableSheets } = require("../cbam-deliverable.js");
const { writeXlsx } = require("../xlsx-writer.js");
const { quarterPacksPendingSeal } = require("./quarter-export-pack-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const VIEW_ROLES = [...EDIT_ROLES, "customer_approver"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const digest = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

const PACK_REASON = { NOT_CREATED: "尚未生成", STALE: "来源已变化，需重新生成", NOT_READY: "数据尚未就绪", NOT_SHARED: "尚未记录发出" };
const ITEM = { PRODUCTION_T: "产量", PRECURSOR_T: "前体用量", PRECURSOR_SEE: "供应商排放声明", NATURAL_GAS_NM3: "天然气", OUTSOURCED_GAS_NM3: "外协工序用气" };
const NATURAL_BY = "系统自然封存";

// A year seals itself a set time after the production year ends (#308): by default
// twelve months, so year N on 1 January of N+2, with a reminder 30 days before.
function naturalSealConfig(env = process.env) {
  const months = Number(env.ANNUAL_NATURAL_SEAL_MONTHS || 12);
  const notice = Number(env.ANNUAL_NATURAL_SEAL_NOTICE_DAYS || 30);
  return { months: Number.isInteger(months) && months >= 1 && months <= 60 ? months : 12,
    noticeDays: Number.isInteger(notice) && notice >= 1 && notice <= 180 ? notice : 30 };
}

function naturalSealOn(year, config = naturalSealConfig()) {
  const total = (Number(year) + 1) * 12 + config.months;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}-01`;
}

async function ready(client) {
  return (await client.query(
    `SELECT to_regclass('annual_project_corrections') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'annual_project_seals' AND column_name = 'seal_kind') AS ready`,
  )).rows[0].ready;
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

// Each sealed value and the original it came from, in words a verifier reads; the IDs
// stay for tracing. A snapshot's items when there is one, otherwise the values in use.
async function sourceIndex(client, tenantId, { snapshotId = null, projectId = null }) {
  const from = snapshotId
    ? { sql: "service_input_snapshot_items i JOIN activity_fact_versions v ON v.id = i.fact_version_id AND v.tenant_id = i.tenant_id JOIN activity_facts f ON f.id = i.fact_id AND f.tenant_id = i.tenant_id",
      where: "i.snapshot_id = $1 AND i.tenant_id = $2", binding: "i.binding_id", version: "i.fact_version_id", value: snapshotId }
    : { sql: "service_asset_bindings i JOIN activity_fact_versions v ON v.id = i.fact_version_id AND v.tenant_id = i.tenant_id JOIN activity_facts f ON f.id = i.fact_id AND f.tenant_id = i.tenant_id",
      where: "i.project_id = $1 AND i.tenant_id = $2 AND i.status = 'ACTIVE'", binding: "i.id", version: "i.fact_version_id", value: projectId };
  const rows = (await client.query(
    `SELECT ${from.binding} AS binding_id, ${from.version} AS fact_version_id, v.evidence_id, v.evidence_sha256,
            f.data_item_code, fac.payload->>'name' AS facility, prod.payload->>'name' AS product,
            v.period_start::text AS period_start, v.period_end::text AS period_end, v.value::text AS value, v.unit, e.filename
     FROM ${from.sql}
     LEFT JOIN portal_project_records fac ON fac.id = f.facility_record_id
     LEFT JOIN portal_project_records prod ON prod.id = f.product_record_id
     LEFT JOIN portal_evidence e ON e.id = v.evidence_id
     WHERE ${from.where} ORDER BY 1`, [from.value, tenantId],
  )).rows;
  const manifest = rows.map((row) => ({ binding_id: row.binding_id, fact_version_id: row.fact_version_id,
    evidence_id: row.evidence_id, evidence_sha256: row.evidence_sha256 }));
  const sheet = { name: "封存来源索引", rows: [["数据项", "设施", "产品", "期间", "数值", "原件文件名", "原件 SHA-256", "使用记录", "事实版本", "原件"],
    ...rows.map((row) => {
      const period = row.period_start === row.period_end ? row.period_start : `${row.period_start || ""} 至 ${row.period_end || ""}`;
      return [ITEM[row.data_item_code] || row.data_item_code || "", row.facility || "", row.product || "", period,
        row.value ? `${Number(row.value)} ${row.unit}` : "", row.filename || "", row.evidence_sha256 || "", row.binding_id, row.fact_version_id, row.evidence_id || ""];
    })],
  widths: [12, 12, 14, 24, 14, 36, 68, 38, 38, 38] };
  return { manifest, sheet };
}

async function portalAnnualArchive(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return { ready: false, seals: [] };
  return withClient(async (client) => {
    if (!await ready(client)) return { ready: false, seals: [] };
    const rows = (await client.query(
      `SELECT s.id, s.project_id, s.revision, s.snapshot_id, s.estimate_sha256,
              s.package_sha256, s.sealed_by_name, s.sealed_at, s.seal_kind,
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
    // Per open year: when it would seal itself, and which quarterly packs still have to go out.
    const projects = [];
    const years = (await client.query(
      `SELECT p.id, p.service_year, p.sealed_at, EXISTS (SELECT 1 FROM annual_project_seals s WHERE s.project_id = p.id) AS ever_sealed
       FROM portal_annual_projects p JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $2
         AND m.is_active AND m.archived_at IS NULL AND m.roles && $3::text[]
       WHERE p.tenant_id = $1 ORDER BY p.service_year DESC`, [session.tenantId, session.userId, VIEW_ROLES],
    )).rows;
    for (const project of years) {
      // A year that was ever sealed by a person ends with a person again, after its correction.
      projects.push({ projectId: project.id, naturalSealOn: project.ever_sealed ? null : naturalSealOn(project.service_year),
        pendingPacks: project.sealed_at ? [] : await quarterPacksPendingSeal(client, session, project.id) });
    }
    return { ready: true, projects, seals: rows.map((row) => ({ id: row.id, projectId: row.project_id,
      revision: row.revision, snapshotId: row.snapshot_id, estimateSha256: row.estimate_sha256, kind: row.seal_kind,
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
    // Packs go out before the year is sealed, so nothing has to be reopened to send them (#308).
    const pending = await quarterPacksPendingSeal(client, session, projectId);
    if (pending.length) throw fail("VALIDATION_FAILED", 400, `封存前须先把本年度季度资料包发给进口商：${pending
      .map((item) => `${item.importer} 第 ${item.quarter} 季度${PACK_REASON[item.reason]}`).join("；")}`);
    const previous = (await client.query(
      "SELECT snapshot_id FROM annual_project_seals WHERE project_id = $1 ORDER BY revision DESC LIMIT 1", [projectId],
    )).rows[0];
    if (previous?.snapshot_id === snapshot.id) throw fail("REVISION_CONFLICT", 409, "更正修订须重新锁定快照并完成复核、交付与核查");
    const { content } = await scopeContent(client, project.tenant_id, projectId);
    const { manifest: sourceManifest, sheet: sourceSheet } = await sourceIndex(client, project.tenant_id, { snapshotId: snapshot.id });
    // The seal time is fixed here so the package and the record say the same.
    const sealedAt = new Date();
    const sealedBy = session.name || session.email;
    const when = sealedAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    const sheets = [...deliverableSheets({ tenantName: project.tenant_name, year: String(project.service_year), content, cbam }),
      { name: "年度封存", rows: [["年度修订", String(project.revision)], ["封存人", sealedBy], ["封存时间（北京时间）", when], ["快照", snapshot.id],
        ["测算 SHA-256", cbam.estimate.sha256], ["第三方核查报告", verification.report_ref],
        ["企业批准", cbam.approval.approvedBy], ["已记录交付", String(cbam.approval.dispatches.length)]], widths: [22, 72] },
      sourceSheet];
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

const dayNumber = (value) => Math.floor(Date.parse(`${value}T00:00:00Z`) / 86400000);
const COORDINATORS = ["customer_admin", "customer_owner"];

// Seal one year that was never sealed by a person, as the year stands: the record says
// which steps were done and which were not, so nothing looks more finished than it was.
async function sealNaturally(projectId, due, config, options = {}) {
  return withTransaction(async (client) => {
    const project = (await client.query(
      `SELECT p.id, p.tenant_id, p.service_year, p.revision, p.sealed_at, t.name AS tenant_name
       FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE p.id = $1 FOR UPDATE OF p`, [projectId],
    )).rows[0];
    if (!project || project.sealed_at) return false;
    if ((await client.query("SELECT 1 FROM annual_project_seals WHERE project_id = $1 LIMIT 1", [projectId])).rows.length) return false;
    const cbam = (await portalCbam({ userId: "system", tenantId: project.tenant_id }, { client }))
      .find((item) => item.projectId === projectId) || {};
    const snapshot = cbam.snapshots?.[0] || null;
    const estimate = snapshot ? cbam.estimate || null : null;
    const reviewed = Boolean(cbam.review?.current && cbam.review.decision === "APPROVED");
    const approved = Boolean(cbam.approval?.current && !cbam.approvalReturn?.current);
    const verification = (await client.query(
      `SELECT id, snapshot_id, estimate_sha256, status, conclusion, report_ref FROM verification_cases
       WHERE tenant_id = $1 AND project_id = $2 ORDER BY opened_at DESC, id DESC LIMIT 1`,
      [project.tenant_id, projectId],
    )).rows[0] || null;
    const verified = Boolean(verification && snapshot && estimate && verification.snapshot_id === snapshot.id
      && verification.estimate_sha256 === estimate.sha256 && verification.status === "CLOSED"
      && ["VERIFIED", "VERIFIED_WITH_COMMENTS"].includes(verification.conclusion));
    const packs = (await client.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM cbam_quarter_packet_shares share WHERE share.version_id = (
                  SELECT v.id FROM cbam_quarter_export_pack_versions v WHERE v.package_id = q.id ORDER BY v.revision DESC LIMIT 1)))::int AS shared
       FROM cbam_quarter_packages q WHERE q.tenant_id = $1 AND q.project_id = $2
         AND EXISTS (SELECT 1 FROM cbam_export_shipments s WHERE s.tenant_id = q.tenant_id AND s.project_id = q.project_id
           AND s.importer_id = q.importer_id AND s.voided_at IS NULL AND extract(quarter FROM s.shipped_on) = q.quarter)`,
      [project.tenant_id, projectId],
    )).rows[0];
    const { content } = await scopeContent(client, project.tenant_id, projectId);
    const { manifest, sheet: sourceSheet } = snapshot
      ? await sourceIndex(client, project.tenant_id, { snapshotId: snapshot.id })
      : await sourceIndex(client, project.tenant_id, { projectId });
    const sealedAt = new Date();
    const when = sealedAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
    let deliverable = [];
    if (snapshot && estimate && cbam.review) {
      try { deliverable = deliverableSheets({ tenantName: project.tenant_name, year: String(project.service_year), content, cbam }); }
      catch { deliverable = []; }
    }
    const scope = deliverable.length ? [] : [{ name: "封存时范围", rows: [["类别", "名称", "CN 编码"],
      ...(content.facilities || []).map((item) => ["设施", item.name || "", ""]),
      ...(content.products || []).map((item) => ["产品", `${item.name || ""}${item.variant ? ` · ${item.variant}` : ""}`, item.cnCode || ""])],
    widths: [10, 40, 14] }];
    const sheets = [...deliverable, ...scope,
      { name: "年度封存", rows: [["封存方式", NATURAL_BY], ["依据", `${project.service_year} 生产年度结束已满 ${config.months} 个月，数据不再变动，系统于 ${due} 按规则封存`],
        ["年度修订", String(project.revision)], ["封存时间（北京时间）", when],
        ["输入快照", snapshot ? `第 ${snapshot.revision} 版${snapshot.current ? "" : "（快照之后数据仍有变动）"} · ${snapshot.id}` : "未锁定"],
        ["内部测算", estimate ? estimate.sha256 : "未测算"],
        ["专家复核", reviewed ? `${cbam.review.reviewer} 复核通过` : "未完成"],
        ["企业批准", approved ? cbam.approval.approvedBy : "未批准"],
        ["已记录交付", String(approved ? cbam.approval.dispatches?.length || 0 : 0)],
        ["第三方核查", verified ? `通过 · 报告 ${verification.report_ref}` : verification ? "未完成或未覆盖当前快照" : "未开启"],
        ["季度资料包", packs.total ? `有发运的 ${packs.total} 个进口商季度中，${packs.shared} 个的最新版本已记录发出` : "无登记发运"],
        ["说明", "自然封存只记录封存当时年度达到的状态，未完成的步骤不视为已完成。需要修改时，由企业负责人或项目协调人说明原因，开启更正版本。"]],
      widths: [22, 72] },
      sourceSheet];
    const row = (await client.query(
      `INSERT INTO annual_project_seals (tenant_id, project_id, revision, snapshot_id, estimate_sha256, approval_id,
         verification_case_id, package_sheets, package_sha256, source_manifest, sealed_by, sealed_by_name, sealed_at, seal_kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,NULL,$11,$12,'NATURAL') RETURNING id, sealed_at`,
      [project.tenant_id, projectId, project.revision, snapshot?.id || null, estimate?.sha256 || null,
        approved ? cbam.approval.id : null, verified ? verification.id : null, JSON.stringify(sheets), digest(sheets),
        JSON.stringify(manifest), NATURAL_BY, sealedAt],
    )).rows[0];
    await client.query("UPDATE portal_annual_projects SET sealed_at = $2, updated_at = now() WHERE id = $1", [projectId, row.sealed_at]);
    await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
       VALUES ($1,'portal.annual.seal.natural','annual_project_seal',$2,$3::jsonb)`,
      [project.tenant_id, row.id, JSON.stringify({ projectId, year: project.service_year, revision: project.revision, due,
        snapshotId: snapshot?.id || null, verified, packs })],
    );
    return true;
  }, options);
}

// Tell the coordinators before the system seals a year; once per person and date.
async function remindNaturalSeal(project, due, options = {}) {
  return withTransaction(async (client) => {
    const rows = (await client.query(
      `INSERT INTO portal_deadline_notifications (tenant_id, project_id, target_id, kind, due_date, stage, recipient_user_id, title)
       SELECT $1, $2, $2, 'natural_seal', $3::date, 'SOON', u.id, $4
       FROM tenant_memberships m JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $5::text[]
       ON CONFLICT (target_id, recipient_user_id, due_date, stage) DO NOTHING RETURNING id, recipient_user_id`,
      [project.tenant_id, project.id, due, `${project.service_year} 年度将于 ${due} 自然封存`, COORDINATORS],
    )).rows;
    for (const row of rows) {
      await client.query(
        `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
         VALUES ($1,'portal.deadline.reminder.delivered','portal_deadline_notification',$2,$3::jsonb)`,
        [project.tenant_id, String(row.id), JSON.stringify({ projectId: project.id, targetId: project.id,
          kind: "natural_seal", dueDate: due, stage: "SOON", recipientUserId: row.recipient_user_id })],
      );
    }
    return rows.length;
  }, options);
}

// Called daily by the reminder worker. Each due year seals in its own transaction, so one
// failure does not hold back the rest; a retry finds it sealed and moves on.
async function planNaturalSeals({ today = null } = {}, options = {}) {
  if (today !== null && !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw fail("VALIDATION_FAILED", 400, "日期不正确");
  const config = naturalSealConfig();
  const found = await withClient(async (client) => {
    if (!await ready(client)) return null;
    const day = today || (await client.query("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS today")).rows[0].today;
    const rows = (await client.query(
      `SELECT p.id, p.tenant_id, p.service_year FROM portal_annual_projects p
       JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE p.sealed_at IS NULL AND NOT EXISTS (SELECT 1 FROM annual_project_seals s WHERE s.project_id = p.id)
       ORDER BY p.service_year, p.id`,
    )).rows;
    return { day, rows };
  }, options);
  if (!found) return { sealed: 0, reminded: 0, failed: [], reason: "migration_pending" };
  let sealed = 0;
  let reminded = 0;
  const failed = [];
  for (const project of found.rows) {
    const due = naturalSealOn(project.service_year, config);
    try {
      if (due <= found.day) sealed += await sealNaturally(project.id, due, config, options) ? 1 : 0;
      else if (dayNumber(due) - dayNumber(found.day) <= config.noticeDays) reminded += await remindNaturalSeal(project, due, options);
    } catch (error) {
      failed.push({ projectId: project.id, code: error.code || "seal_failed" });
    }
  }
  return { sealed, reminded, failed, today: found.day };
}

module.exports = { portalAnnualArchive, sealAnnualProject, beginAnnualCorrection, annualSealedPackage,
  planNaturalSeals, naturalSealOn, naturalSealConfig };
