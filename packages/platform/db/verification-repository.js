"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { hashToken } = require("./identity-repository");
const { portalCbam } = require("./service-binding-repository");
const { scopeContent } = require("./scope-repository");
const { assignment, assignedStaffProject, planSignedForScope } = require("./review-repository");
const { deliverableSheets } = require("../cbam-deliverable.js");
const { writeXlsx } = require("../xlsx-writer.js");
const { DATA_ITEMS } = require("../data-items.js");

// Stage 09: a signed snapshot is frozen in a case. New cases use a scoped
// invitation so the verifier records findings and their closure independently.
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const VIEW_ROLES = ["customer_admin", "customer_owner", "customer_approver", "customer_contrib"];
const SEVERITIES = ["NON_CONFORMITY", "MISSTATEMENT", "RECOMMENDATION"];
const CONCLUSIONS = ["VERIFIED", "VERIFIED_WITH_COMMENTS", "NOT_VERIFIED"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,}$/;
const secret = () => crypto.randomBytes(32).toString("base64url");
const DOCUMENTS = { ENERGY_INVOICE: "能源账单", METER_RECORD: "仪表读数", USAGE_LEDGER: "用量台账", PRODUCTION_RECORD: "生产记录", CUSTOMS_EXPORT: "出口报关单",
  PURCHASE_INVOICE: "采购发票", GOODS_RECEIPT: "入库单", MATERIAL_ISSUE: "领料单", SUPPLIER_DECLARATION: "供应商排放声明", VERIFICATION_REPORT: "核查报告",
  CONTRACTOR_BATCH_RECORD: "外协厂批次计量记录", CONTRACTOR_CONFIRMATION: "外协厂年度数据确认函", UNCLASSIFIED: "未声明" };
const SEVERITY_LABELS = { NON_CONFORMITY: "不符合项", MISSTATEMENT: "错报", RECOMMENDATION: "改进建议" };
const CONTROL_RECORD_LABELS = { CALIBRATION_CERTIFICATE: "仪表校准证书", INTERNAL_REVIEW: "内部核对表", OUTSOURCED_CONTROL: "外协方控制记录",
  IT_CONTROL: "信息系统控制记录", CORRECTION_RECORD: "异常与纠正记录", OTHER: "其他控制记录" };

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

const clean = (value, min, max, message) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length < min || text.length > max) throw fail("VALIDATION_FAILED", 400, message);
  return text;
};

// Who may act on the project, and as which side.
async function access(client, actor, projectId, { asExpert = false, roles = VIEW_ROLES } = {}) {
  if (!actor?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (asExpert) return { ...(await assignment(client, actor, projectId)), side: "LUMINO" };
  if (!UUID.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "项目标识不正确");
  const row = (await client.query(
    `SELECT p.tenant_id, p.service_year, t.name AS tenant_name FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
     WHERE p.id = $1 AND p.tenant_id = $2`,
    [projectId, actor.tenantId, actor.userId, roles],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能处理");
  return { ...row, side: "CUSTOMER" };
}

async function externalSchemaReady(client) {
  return (await client.query("SELECT to_regclass('verification_external_invites') IS NOT NULL AND to_regclass('verification_external_sessions') IS NOT NULL AS ready")).rows[0].ready;
}
// The values in a verified snapshot, named so a verifier can point a finding at one,
// and the customer and expert can open the original it came from.
const ITEM_LABELS = { PRODUCTION_T: "产量", PRECURSOR_T: "前体用量", PRECURSOR_SEE: "供应商排放声明", NATURAL_GAS_NM3: "天然气", OUTSOURCED_GAS_NM3: "外协工序用气" };
async function snapshotItems(client, tenantId, snapshotId) {
  return (await client.query(
    `SELECT i.binding_id, i.fact_id, v.evidence_id, e.filename, f.data_item_code, fac.payload->>'name' AS facility, prod.payload->>'name' AS product,
            v.period_start::text AS period_start, v.period_end::text AS period_end, v.value::text AS value, v.unit
     FROM service_input_snapshot_items i
     JOIN activity_fact_versions v ON v.id = i.fact_version_id AND v.tenant_id = i.tenant_id
     JOIN activity_facts f ON f.id = i.fact_id AND f.tenant_id = i.tenant_id
     LEFT JOIN portal_project_records fac ON fac.id = f.facility_record_id
     LEFT JOIN portal_project_records prod ON prod.id = f.product_record_id
     LEFT JOIN portal_evidence e ON e.id = v.evidence_id
     WHERE i.snapshot_id = $1 AND i.tenant_id = $2
     ORDER BY fac.payload->>'name', f.data_item_code, prod.payload->>'name', v.period_start`, [snapshotId, tenantId],
  )).rows.map((row) => ({ bindingId: row.binding_id, factId: row.fact_id, evidenceId: row.evidence_id, filename: row.filename,
    label: [row.facility, ITEM_LABELS[row.data_item_code] || row.data_item_code, row.product].filter(Boolean).join(" · "),
    period: row.period_start === row.period_end ? row.period_start : `${row.period_start} 至 ${row.period_end}`,
    value: `${Number(row.value).toLocaleString("zh-CN", { maximumFractionDigits: 6 })} ${row.unit}` }));
}

async function caseState(client, tenantId, projectId, caseId = null) {
  if (!(await client.query("SELECT to_regclass('verification_cases') IS NOT NULL AS ready")).rows[0].ready) return null;
  const found = (await client.query(
    `SELECT c.*, c.report_date::text AS report_day, s.revision AS snapshot_revision, u.name AS opened_by_name, cu.name AS closed_by_name FROM verification_cases c
     JOIN service_input_snapshots s ON s.id = c.snapshot_id JOIN users u ON u.id = c.opened_by LEFT JOIN users cu ON cu.id = c.closed_by
     WHERE c.tenant_id = $1 AND c.project_id = $2 ${caseId ? "AND c.id = $3" : ""} ORDER BY c.opened_at DESC, c.id DESC LIMIT 1`,
    caseId ? [tenantId, projectId, caseId] : [tenantId, projectId],
  )).rows[0];
  if (!found) return null;
  const externalReady = await externalSchemaReady(client);
  const invitation = externalReady ? (await client.query(
    `SELECT recipient_email, redeemed_at, expires_at, revoked_at FROM verification_external_invites
     WHERE case_id = $1 ORDER BY issued_at DESC, id DESC LIMIT 1`, [found.id],
  )).rows[0] : null;
  const findings = (await client.query(
    `SELECT f.id, f.ref, f.text, f.severity, f.binding_id, f.created_at,
            coalesce(to_jsonb(f)->>'external_actor_name', u.name) AS created_by_name,
            CASE WHEN to_jsonb(f)->>'external_actor_name' IS NULL THEN 'LUMINO' ELSE 'VERIFIER' END AS created_by_side
     FROM verification_findings f LEFT JOIN users u ON u.id = f.created_by
     WHERE f.case_id = $1 ORDER BY f.created_at, f.ref`, [found.id],
  )).rows;
  const events = (await client.query(
    "SELECT finding_id, kind, text, author_name, author_side, created_at FROM verification_events WHERE tenant_id = $1 AND finding_id = ANY($2::uuid[]) ORDER BY created_at, id",
    [tenantId, findings.map((row) => row.id)],
  )).rows;
  const items = await snapshotItems(client, tenantId, found.snapshot_id);
  const byBinding = new Map(items.map((item) => [item.bindingId, item]));
  return {
    id: found.id, verifier: found.verifier, status: found.status, openedBy: found.opened_by_name, openedAt: found.opened_at, snapshotId: found.snapshot_id,
    snapshotItems: items,
    externalRequired: Boolean(found.external_required), externalReady,
    externalInvite: invitation ? { recipientEmail: invitation.recipient_email, redeemed: Boolean(invitation.redeemed_at),
      active: !invitation.revoked_at && new Date(invitation.expires_at).getTime() > Date.now() } : null,
    snapshotRevision: found.snapshot_revision, estimateSha256: found.estimate_sha256, conclusion: found.conclusion, reportRef: found.report_ref,
    reportDate: found.report_day || null, closedBy: found.external_closed_by || found.closed_by_name, closedAt: found.closed_at, packageFrozen: Boolean(found.package_sheets),
    findings: findings.map((row) => {
      const history = events.filter((event) => event.finding_id === row.id).map((event) => ({ kind: event.kind, text: event.text, author: event.author_name, side: event.author_side, at: event.created_at }));
      const status = history.some((event) => event.kind === "CLOSED") ? "CLOSED" : history.some((event) => event.kind === "RESPONSE") ? "ANSWERED" : "OPEN";
      return { id: row.id, ref: row.ref, text: row.text, severity: row.severity, bindingId: row.binding_id, binding: byBinding.get(row.binding_id) || null,
        createdBy: row.created_by_name, createdBySide: row.created_by_side, createdAt: row.created_at, status, history };
    }),
  };
}

async function portalVerification(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return [];
  return withClient(async (client) => {
    const projects = (await client.query(
      `SELECT p.id FROM portal_annual_projects p JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
       WHERE p.tenant_id = $1`, [session.tenantId, session.userId],
    )).rows;
    const out = [];
    for (const project of projects) out.push({ projectId: project.id, case: await caseState(client, session.tenantId, project.id) });
    return out;
  }, options);
}

const projectVerification = (expert, projectId, options = {}) => withClient(async (client) => {
  const found = await assignedStaffProject(client, expert, projectId);
  return caseState(client, found.tenant_id, projectId);
}, options);

const audit = (client, tenantId, actor, action, entityId, payload) => client.query(
  `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1, $2, $3, $4, 'verification_case', $5, $6::jsonb)`,
  [tenantId, actor.userId, actor.email || null, action, entityId, JSON.stringify(payload)],
);

async function openCase(client, tenantId, projectId, caseId = null) {
  const row = (await client.query(
    `SELECT * FROM verification_cases WHERE tenant_id = $1 AND project_id = $2 AND status = 'OPEN' ${caseId ? "AND id = $3" : ""} FOR UPDATE`,
    caseId ? [tenantId, projectId, caseId] : [tenantId, projectId],
  )).rows[0];
  if (!row) throw fail("VALIDATION_FAILED", 400, "没有进行中的核查");
  return row;
}

async function externalSession(client, token) {
  if (!TOKEN.test(String(token || "")) || !await externalSchemaReady(client)) return null;
  return (await client.query(
    `SELECT s.id AS session_id, s.verifier_name, i.id AS invite_id, i.recipient_email,
            c.id AS case_id, c.tenant_id, c.project_id, c.status, c.external_required,
            p.service_year, t.name AS tenant_name
     FROM verification_external_sessions s
     JOIN verification_external_invites i ON i.id = s.invite_id
     JOIN verification_cases c ON c.id = i.case_id AND c.tenant_id = i.tenant_id
     JOIN portal_annual_projects p ON p.id = c.project_id AND p.tenant_id = c.tenant_id
     JOIN tenants t ON t.id = c.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
       AND i.revoked_at IS NULL AND i.redeemed_at IS NOT NULL AND c.external_required`,
    [hashToken(token)],
  )).rows[0] || null;
}

const externalAudit = (client, session, action, entityType, entityId, payload) => client.query(
  `INSERT INTO audit_events (tenant_id, actor_email_snapshot, action, entity_type, entity_id, payload)
   VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
  [session.tenant_id, session.recipient_email, action, entityType, entityId,
    JSON.stringify({ ...payload, inviteId: session.invite_id, verifierName: session.verifier_name })],
);

async function issueVerifierInvite(expert, { projectId, caseId, email, requestId = null } = {}, options = {}) {
  const address = String(email || "").trim().toLowerCase();
  if (!UUID.test(String(caseId || "")) || !EMAIL.test(address)) throw fail("VALIDATION_FAILED", 400, "请选择核查项目并填写核查员工作邮箱");
  return withTransaction(async (client) => {
    const found = await access(client, expert, projectId, { asExpert: true });
    if (!await externalSchemaReady(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "第三方核查员入口尚未就绪");
    const current = await openCase(client, found.tenant_id, projectId, caseId);
    if (!current.external_required) throw fail("VALIDATION_FAILED", 400, "历史核查不支持外部邀请");
    await client.query("UPDATE verification_external_invites SET revoked_at = now() WHERE case_id = $1 AND revoked_at IS NULL", [caseId]);
    const token = secret();
    const row = (await client.query(
      `INSERT INTO verification_external_invites (tenant_id, case_id, token_hash, recipient_email, issued_by, expires_at)
       VALUES ($1,$2,$3,$4,$5,now() + interval '72 hours') RETURNING id, expires_at`,
      [found.tenant_id, caseId, hashToken(token), address, expert.userId],
    )).rows[0];
    await audit(client, found.tenant_id, expert, "portal.verification.invite.issue", caseId,
      { projectId, inviteId: row.id, recipientEmail: address, requestId });
    return { token, expiresAt: row.expires_at, recipientEmail: address, caseId };
  }, options);
}

async function redeemVerifierInvite({ token, email, name, requestId = null } = {}, options = {}) {
  const address = String(email || "").trim().toLowerCase();
  const person = clean(name, 2, 200, "请填写核查员姓名");
  if (!TOKEN.test(String(token || "")) || !EMAIL.test(address)) throw fail("VALIDATION_FAILED", 400, "请填写有效邀请和核查员工作邮箱");
  return withTransaction(async (client) => {
    if (!await externalSchemaReady(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "第三方核查员入口尚未就绪");
    const invite = (await client.query(
      `SELECT i.*, c.status, c.external_required FROM verification_external_invites i
       JOIN verification_cases c ON c.id = i.case_id AND c.tenant_id = i.tenant_id
       WHERE i.token_hash = $1 AND i.revoked_at IS NULL AND i.redeemed_at IS NULL AND i.expires_at > now()
       FOR UPDATE OF i`, [hashToken(token)],
    )).rows[0];
    if (!invite || invite.recipient_email !== address || invite.status !== "OPEN" || !invite.external_required)
      throw fail("RESOURCE_NOT_FOUND", 404, "邀请已失效或工作邮箱不匹配");
    const sessionToken = secret();
    await client.query("UPDATE verification_external_invites SET redeemed_at = now() WHERE id = $1", [invite.id]);
    await client.query(
      `INSERT INTO verification_external_sessions (invite_id, token_hash, verifier_name, expires_at)
       VALUES ($1,$2,$3,now() + interval '12 hours')`, [invite.id, hashToken(sessionToken), person],
    );
    await externalAudit(client, { tenant_id: invite.tenant_id, recipient_email: address, invite_id: invite.id, verifier_name: person },
      "portal.verification.invite.redeem", "verification_external_invite", invite.id, { caseId: invite.case_id, requestId });
    return { token: sessionToken, expiresInHours: 12 };
  }, options);
}

async function externalVerifierView(token, options = {}) {
  return withClient(async (client) => {
    const session = await externalSession(client, token);
    if (!session) throw fail("AUTH_REQUIRED", 401, "核查员访问已过期或已撤销");
    const state = await caseState(client, session.tenant_id, session.project_id, session.case_id);
    return { enterprise: session.tenant_name, year: String(session.service_year),
      verifierName: session.verifier_name, recipientEmail: session.recipient_email, case: state };
  }, options);
}

async function externalAddFinding(token, { ref, text, severity, bindingId = null, requestId = null } = {}, options = {}) {
  const label = clean(ref, 1, 40, "请填写发现编号");
  const body = clean(text, 2, 2000, "请填写核查发现");
  if (!SEVERITIES.includes(severity) || bindingId && !UUID.test(String(bindingId))) throw fail("VALIDATION_FAILED", 400, "发现类别或关联数据不正确");
  return withTransaction(async (client) => {
    const session = await externalSession(client, token);
    if (!session) throw fail("AUTH_REQUIRED", 401, "核查员访问已过期或已撤销");
    const current = await openCase(client, session.tenant_id, session.project_id, session.case_id);
    if (bindingId && !(await client.query("SELECT 1 FROM service_input_snapshot_items WHERE snapshot_id = $1 AND binding_id = $2", [current.snapshot_id, bindingId])).rowCount)
      throw fail("VALIDATION_FAILED", 400, "关联数据不在获授权快照中");
    if ((await client.query("SELECT 1 FROM verification_findings WHERE case_id = $1 AND ref = $2", [current.id, label])).rowCount)
      throw fail("CONFLICT", 409, "发现编号重复");
    const row = (await client.query(
      `INSERT INTO verification_findings (tenant_id, case_id, ref, text, severity, binding_id, external_actor_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [session.tenant_id, current.id, label, body, severity, bindingId, session.verifier_name],
    )).rows[0];
    await externalAudit(client, session, "portal.verification.finding.add_external", "verification_finding", row.id,
      { caseId: current.id, ref: label, requestId });
    return { id: row.id };
  }, options);
}

async function externalCloseFinding(token, { findingId, text, requestId = null } = {}, options = {}) {
  const body = clean(text, 2, 2000, "请写明关闭依据");
  if (!UUID.test(String(findingId || ""))) throw fail("VALIDATION_FAILED", 400, "核查发现不正确");
  return withTransaction(async (client) => {
    const session = await externalSession(client, token);
    if (!session) throw fail("AUTH_REQUIRED", 401, "核查员访问已过期或已撤销");
    const current = await openCase(client, session.tenant_id, session.project_id, session.case_id);
    const finding = (await client.query("SELECT id FROM verification_findings WHERE id = $1 AND case_id = $2", [findingId, current.id])).rows[0];
    if (!finding) throw fail("RESOURCE_NOT_FOUND", 404, "发现不属于获授权核查");
    if ((await client.query("SELECT 1 FROM verification_events WHERE finding_id = $1 AND kind = 'CLOSED'", [findingId])).rowCount)
      throw fail("CONFLICT", 409, "这条发现已关闭");
    await client.query(
      `INSERT INTO verification_events (tenant_id, finding_id, kind, text, author_name, author_side)
       VALUES ($1,$2,'CLOSED',$3,$4,'VERIFIER')`,
      [session.tenant_id, findingId, body, session.verifier_name],
    );
    await externalAudit(client, session, "portal.verification.finding.close_external", "verification_finding", findingId,
      { caseId: current.id, requestId });
    return { findingId };
  }, options);
}

async function externalCloseVerification(token, { conclusion, reportRef, reportDate, requestId = null } = {}, options = {}) {
  if (!CONCLUSIONS.includes(conclusion)) throw fail("VALIDATION_FAILED", 400, "请选择核查结论");
  const ref = clean(reportRef, 1, 120, "请填写核查报告编号");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(reportDate || "")) || Number.isNaN(Date.parse(reportDate))) throw fail("VALIDATION_FAILED", 400, "请填写核查报告日期");
  return withTransaction(async (client) => {
    const session = await externalSession(client, token);
    if (!session) throw fail("AUTH_REQUIRED", 401, "核查员访问已过期或已撤销");
    const current = await openCase(client, session.tenant_id, session.project_id, session.case_id);
    const state = await caseState(client, session.tenant_id, session.project_id, current.id);
    if (conclusion !== "NOT_VERIFIED" && state.findings.some((item) => item.status !== "CLOSED"))
      throw fail("VALIDATION_FAILED", 400, "还有核查发现未关闭");
    await client.query(
      `UPDATE verification_cases SET status = 'CLOSED', conclusion = $2, report_ref = $3,
         report_date = $4, external_closed_by = $5, closed_at = now() WHERE id = $1 AND status = 'OPEN'`,
      [current.id, conclusion, ref, reportDate, session.verifier_name],
    );
    await externalAudit(client, session, "portal.verification.close_external", "verification_case", current.id,
      { conclusion, reportRef: ref, reportDate, requestId });
    return { id: current.id, conclusion };
  }, options);
}

function controlEvidenceSheets(plan, links) {
  const controls = plan.content?.sections?.find((section) => section.id === "controls")?.items || [];
  const byKey = new Map(controls.map((control) => [control.key, control]));
  const currentCount = (key) => links.filter((link) => link.control_key === key && link.file_state === "当前").length;
  const controlRows = [["计划版本", "计划 SHA-256", "设施", "控制类别", "适用性", "实际程序", "频次或触发条件", "责任岗位", "形成的记录及位置", "不适用原因", "当前关联原件", "资料状态"],
    ...(controls.length ? controls.map((control) => {
      const count = currentCount(control.key);
      return [plan.revision, plan.content_sha256 || "", control.facilityName, control.title,
        { APPLICABLE: "适用", NOT_APPLICABLE: "不适用", UNDECIDED: "待判断" }[control.applicability] || "待判断",
        control.procedure || "", control.frequency || "", control.ownerRole || "", control.record || "", control.reason || "", count,
        control.applicability === "APPLICABLE" ? count ? "已关联原件，内容待核查" : "未关联原件，不代表未执行"
          : control.applicability === "NOT_APPLICABLE" ? "不适用理由待核查" : "适用性待确认"];
    }) : [[plan.revision, plan.content_sha256 || "", "", "历史计划无结构化控制项", "", "", "", "", "", "", "", "待补充"]])];
  const evidenceRows = [["计划版本", "设施", "控制类别", "覆盖起", "覆盖止", "设备或流程", "责任岗位", "原件文件名", "原件 SHA-256", "资产版本 ID", "登记人", "登记时间", "发起核查时原件状态", "核验状态", "记录类别"],
    ...links.map((link) => { const control = byKey.get(link.control_key); return [plan.revision, control?.facilityName || "历史设施",
      control?.title || link.control_key, link.period_start, link.period_end, link.subject, link.owner_role,
      link.filename, link.sha256, link.asset_version_id, link.registered_by_name,
      new Date(link.registered_at).toISOString().replace("T", " ").slice(0, 16), link.file_state, "已归档，内容待核查",
      CONTROL_RECORD_LABELS[link.record_type] || CONTROL_RECORD_LABELS.OTHER]; })];
  return [{ name: "监测控制清单", rows: controlRows, widths: [12, 66, 20, 24, 12, 58, 22, 18, 36, 30, 16, 26] },
    { name: "控制证据索引", rows: evidenceRows, widths: [12, 20, 24, 12, 12, 26, 18, 30, 66, 40, 14, 20, 24, 24, 22] }];
}

function controlFindingSheet(plan, findings) {
  const controls = new Map((plan.content?.sections?.find((section) => section.id === "controls")?.items || []).map((item) => [item.key, item]));
  const contextLabel = (item) => {
    try {
      if (item.precursor_key) {
        const [cn, sourcing, supplier, country, producer] = JSON.parse(item.precursor_key);
        return `前体 CN ${cn} · ${sourcing === "OWN" ? "自产" : [supplier, producer, country].filter(Boolean).join(" · ")}`;
      }
      if (item.step_key) return `外协 ${JSON.parse(item.step_key).join(" · ")}`;
    } catch { return "历史记录：上下文待核对"; }
    return "";
  };
  return { name: "异常与纠正登记", widths: [12, 66, 22, 24, 18, 36, 12, 12, 18, 40, 30, 66, 42, 20, 25, 25, 24, 24, 20, 42, 42, 20, 40, 42], rows: [
    ["计划版本", "计划 SHA-256", "设施", "控制项", "数据项", "前体或外协工序", "期间起", "期间止", "来源", "来源数值版本或候选 ID", "原件", "原件 SHA-256", "登记的问题及动作", "登记人", "原数值与确认人", "当前数值与确认人", "版本状态", "核验状态", "企业处理结论", "实际处理动作", "复核方法与结论", "具名核对人", "处理数值版本 ID", "同一人复核原因"],
    ...findings.map((item) => {
      const control = controls.get(item.control_key);
      const original = item.fact_version_id ? `${item.original_value} ${item.original_unit} · ${item.original_confirmed_by}`
        : item.source_kind === "CANDIDATE" ? `${item.original_value} ${item.original_unit} · 待确认` : "";
      const latest = item.latest_version_id && item.latest_version_id !== item.fact_version_id
        ? `${item.latest_value} ${item.latest_unit} · ${item.latest_confirmed_by}` : "";
      return [plan.revision, plan.content_sha256 || "", control?.facilityName || "历史设施", control?.title || item.control_key,
        `${item.data_item_code}${item.product_name ? ` · ${item.product_name}` : ""}`, contextLabel(item), item.period_start, item.period_end,
        { GAP: "缺口", CANDIDATE: "待确认数值", FACT_VERSION: "已确认数值" }[item.source_kind] || item.source_kind,
        item.fact_version_id || item.candidate_id || "", item.filename || "", item.sha256 || "", item.description,
        item.registered_by_name, original, latest,
        latest ? item.source_kind === "CANDIDATE" ? "候选已确认，处理结果待复核" : "已有更正版本，待复核" : item.source_kind === "GAP" ? "缺口补齐情况待核对"
          : item.source_kind === "CANDIDATE" ? "数值待确认或退回" : "尚无更正版本",
        item.resolution_id ? item.resolution_current ? "企业已具名处理，仍待第三方核查" : "处理后数值又变化，需重新评估"
          : "待企业具名处理，非核查结论",
        { CORRECTED: "数值已更正", FILLED: "缺口已补齐", CONFIRMED: "候选已确认", UNCHANGED: "核对后维持原值" }[item.outcome] || "",
        item.action_taken || "", item.verification_note || "", item.verified_by_name || "", item.resolved_fact_version_id || "",
        item.same_person_reason || ""];
    }),
  ] };
}

async function frozenControlEvidenceSheets(client, tenantId, projectId) {
  const plan = (await client.query(
    `SELECT id, revision, status, content, content_sha256 FROM monitoring_plans
     WHERE tenant_id = $1 AND project_id = $2 AND status IN ('PUBLISHED', 'CHANGES_REQUESTED', 'SIGNED')
     ORDER BY revision DESC LIMIT 1`, [tenantId, projectId],
  )).rows[0];
  if (plan?.status !== "SIGNED") throw fail("CONFLICT", 409, "当前监测计划尚未签收");
  const links = (await client.query(
    `SELECT link.control_key, link.record_type, link.period_start::text, link.period_end::text, link.subject, link.owner_role,
            link.asset_version_id, link.registered_at, e.filename, e.sha256, u.name AS registered_by_name,
            CASE WHEN EXISTS (SELECT 1 FROM evidence_voids v WHERE v.tenant_id = link.tenant_id AND v.evidence_id = e.id) THEN '已作废'
                 WHEN EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = link.tenant_id
                   AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') THEN '已替代'
                 ELSE '当前' END AS file_state
     FROM monitoring_control_evidence link
     JOIN enterprise_assets a ON a.id = link.asset_id AND a.tenant_id = link.tenant_id
     JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = link.tenant_id
     JOIN users u ON u.id = link.registered_by
     WHERE link.tenant_id = $1 AND link.project_id = $2 AND link.plan_id = $3
     ORDER BY link.control_key, link.registered_at, link.id`, [tenantId, projectId, plan.id],
  )).rows;
  const findings = (await client.query(
    `SELECT r.control_key, r.data_item_code,
            coalesce(r.precursor_key, candidate.precursor_key, original_fact.precursor_key) AS precursor_key,
            coalesce(r.step_key, candidate.step_key, original_fact.step_key) AS step_key,
            product.payload->>'name' AS product_name, r.period_start::text, r.period_end::text,
            r.source_kind, r.candidate_id, r.fact_version_id, r.description, u.name AS registered_by_name,
            e.filename, e.sha256, coalesce(original.value::text, candidate.raw_value) AS original_value,
            coalesce(original.unit, candidate.raw_unit) AS original_unit,
            old_user.name AS original_confirmed_by, latest.id AS latest_version_id,
            latest.value::text AS latest_value, latest.unit AS latest_unit, new_user.name AS latest_confirmed_by,
            resolution.id AS resolution_id, resolution.outcome, resolution.action_taken,
            resolution.verification_note, resolution.same_person_reason, resolution.resolved_fact_version_id,
            verifier.name AS verified_by_name,
            CASE WHEN resolution.outcome = 'UNCHANGED' THEN original.id = latest.id
                 ELSE fixed.id = post_resolution.id END AS resolution_current
     FROM monitoring_control_findings r
     JOIN users u ON u.id = r.registered_by
     LEFT JOIN portal_project_records product ON product.id = r.product_record_id AND product.tenant_id = r.tenant_id
     LEFT JOIN portal_evidence e ON e.id = r.evidence_id AND e.tenant_id = r.tenant_id
     LEFT JOIN extraction_candidates candidate ON candidate.id = r.candidate_id AND candidate.tenant_id = r.tenant_id
     LEFT JOIN activity_fact_versions original ON original.id = r.fact_version_id AND original.tenant_id = r.tenant_id
     LEFT JOIN activity_facts original_fact ON original_fact.id = original.fact_id AND original_fact.tenant_id = r.tenant_id
     LEFT JOIN users old_user ON old_user.id = original.confirmed_by
     LEFT JOIN activity_fact_versions applied ON applied.candidate_id = r.candidate_id AND applied.tenant_id = r.tenant_id
     LEFT JOIN LATERAL (SELECT v.* FROM activity_fact_versions v WHERE v.fact_id = coalesce(original.fact_id, applied.fact_id)
       AND v.tenant_id = r.tenant_id ORDER BY v.revision DESC LIMIT 1) latest ON true
     LEFT JOIN users new_user ON new_user.id = latest.confirmed_by
     LEFT JOIN monitoring_control_finding_resolutions resolution ON resolution.finding_id = r.id AND resolution.tenant_id = r.tenant_id
     LEFT JOIN users verifier ON verifier.id = resolution.verified_by
     LEFT JOIN activity_fact_versions fixed ON fixed.id = resolution.resolved_fact_version_id AND fixed.tenant_id = r.tenant_id
     LEFT JOIN LATERAL (SELECT v.id FROM activity_fact_versions v WHERE v.fact_id = fixed.fact_id
       AND v.tenant_id = r.tenant_id ORDER BY v.revision DESC LIMIT 1) post_resolution ON true
     WHERE r.tenant_id = $1 AND r.project_id = $2 AND r.plan_id = $3
     ORDER BY r.registered_at, r.id`, [tenantId, projectId, plan.id],
  )).rows;
  return [...controlEvidenceSheets(plan, links), controlFindingSheet(plan, findings)];
}

// Only a signed, current estimate goes to the verifier.
async function openVerification(expert, { projectId, verifier, requestId = null } = {}, options = {}) {
  const name = clean(verifier, 2, 200, "请填写核查机构名称");
  return withTransaction(async (client) => {
    const found = await access(client, expert, projectId, { asExpert: true });
    if (!await externalSchemaReady(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "第三方核查员入口尚未就绪");
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const cbam = (await portalCbam({ userId: expert.userId, tenantId: found.tenant_id, isDemo: false })).find((item) => item.projectId === projectId);
    if (!cbam?.review?.current || cbam.review.decision !== "APPROVED" || cbam.approvalReturn?.current) throw fail("VALIDATION_FAILED", 400, "最新测算经专家签字且未被审批人退回后，才能交付核查");
    // Verification is of the year: quarterly packs may go out earlier, the annual report may not.
    if (!(cbam.snapshots[0].coverage || []).every((line) => line.coveredDays >= line.daysInYear)) throw fail("VALIDATION_FAILED", 400, "全年数据尚未覆盖，不能发起年度核查");
    if (!await planSignedForScope(client, found.tenant_id, projectId)) throw fail("VALIDATION_FAILED", 400, "企业尚未签收当前年度范围的监测计划，不能发起核查");
    if ((await client.query("SELECT 1 FROM verification_cases WHERE project_id = $1 AND status = 'OPEN'", [projectId])).rowCount) throw fail("CONFLICT", 409, "已有进行中的核查");
    // The sheets of the signed version are frozen with the case.
    const sheets = [...deliverableSheets({ tenantName: found.tenant_name, year: String(found.service_year), content: (await scopeContent(client, found.tenant_id, projectId)).content, cbam }),
      ...await frozenControlEvidenceSheets(client, found.tenant_id, projectId)];
    const row = (await client.query(
      `INSERT INTO verification_cases (tenant_id, project_id, snapshot_id, estimate_sha256, verifier, opened_by, package_sheets, external_required) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, true) RETURNING id`,
      [found.tenant_id, projectId, cbam.snapshots[0].id, cbam.estimate.sha256, name, expert.userId, JSON.stringify(sheets)],
    )).rows[0];
    await audit(client, found.tenant_id, expert, "portal.verification.open", row.id, { projectId, verifier: name, requestId });
    return { id: row.id };
  }, options);
}

async function addFinding(expert, { projectId, ref, text, severity, bindingId = null, requestId = null } = {}, options = {}) {
  const label = clean(ref, 1, 40, "请填写发现编号");
  const body = clean(text, 2, 2000, "请填写核查发现");
  if (!SEVERITIES.includes(severity)) throw fail("VALIDATION_FAILED", 400, "请选择发现类别");
  if (bindingId !== null && !UUID.test(String(bindingId))) throw fail("VALIDATION_FAILED", 400, "关联数据不正确");
  return withTransaction(async (client) => {
    const found = await access(client, expert, projectId, { asExpert: true });
    const current = await openCase(client, found.tenant_id, projectId);
    if (current.external_required) throw fail("CAPABILITY_FORBIDDEN", 403, "此核查由受邀核查员独立提出发现");
    if (bindingId && !(await client.query("SELECT 1 FROM service_input_snapshot_items WHERE snapshot_id = $1 AND binding_id = $2", [current.snapshot_id, bindingId])).rowCount) {
      throw fail("VALIDATION_FAILED", 400, "关联数据不在送核查的快照中");
    }
    if ((await client.query("SELECT 1 FROM verification_findings WHERE case_id = $1 AND ref = $2", [current.id, label])).rowCount) throw fail("CONFLICT", 409, "发现编号重复");
    const row = (await client.query(
      `INSERT INTO verification_findings (tenant_id, case_id, ref, text, severity, binding_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [found.tenant_id, current.id, label, body, severity, bindingId, expert.userId],
    )).rows[0];
    await audit(client, found.tenant_id, expert, "portal.verification.finding.add", current.id, { projectId, findingId: row.id, ref: label, severity, requestId });
    return { id: row.id };
  }, options);
}

// A response from either side, or (Lumino only) the verifier's closure of a finding.
async function recordFindingEvent(actor, { projectId, findingId, kind, text, asExpert = false, requestId = null } = {}, options = {}) {
  if (!["RESPONSE", "CLOSED"].includes(kind) || (kind === "CLOSED" && !asExpert)) throw fail("VALIDATION_FAILED", 400, "操作不正确");
  if (!UUID.test(String(findingId || ""))) throw fail("VALIDATION_FAILED", 400, "核查发现不正确");
  const body = clean(text, 2, 2000, kind === "CLOSED" ? "请写明核查机构关闭的依据" : "请填写回复");
  return withTransaction(async (client) => {
    const found = await access(client, actor, projectId, { asExpert, roles: EDIT_ROLES });
    const finding = (await client.query(
      `SELECT f.id, c.id AS case_id, c.status, coalesce((to_jsonb(c)->>'external_required')::boolean, false) AS external_required
       FROM verification_findings f JOIN verification_cases c ON c.id = f.case_id
       WHERE f.id = $1 AND f.tenant_id = $2 AND c.project_id = $3 FOR UPDATE OF c`, [findingId, found.tenant_id, projectId],
    )).rows[0];
    if (!finding) throw fail("RESOURCE_NOT_FOUND", 404, "核查发现不存在");
    if (finding.status !== "OPEN") throw fail("VALIDATION_FAILED", 400, "核查已结束");
    if (kind === "CLOSED" && finding.external_required) throw fail("CAPABILITY_FORBIDDEN", 403, "此核查发现须由受邀核查员独立关闭");
    if ((await client.query("SELECT 1 FROM verification_events WHERE finding_id = $1 AND kind = 'CLOSED'", [findingId])).rowCount) throw fail("CONFLICT", 409, "这条发现已关闭");
    const name = (await client.query("SELECT name FROM users WHERE id = $1", [actor.userId])).rows[0]?.name || actor.email;
    await client.query(
      `INSERT INTO verification_events (tenant_id, finding_id, kind, text, author_user_id, author_name, author_side) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [found.tenant_id, findingId, kind, body, actor.userId, name, found.side],
    );
    await audit(client, found.tenant_id, actor, kind === "CLOSED" ? "portal.verification.finding.close" : "portal.verification.finding.respond", finding.case_id, { projectId, findingId, side: found.side, requestId });
    return { findingId, kind };
  }, options);
}

// A positive conclusion needs every finding closed; "not verified" may stand on open ones.
async function closeVerification(expert, { projectId, conclusion, reportRef, reportDate, requestId = null } = {}, options = {}) {
  if (!CONCLUSIONS.includes(conclusion)) throw fail("VALIDATION_FAILED", 400, "请选择核查结论");
  const ref = clean(reportRef, 1, 120, "请填写核查报告编号");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(reportDate || "")) || Number.isNaN(Date.parse(reportDate))) throw fail("VALIDATION_FAILED", 400, "请填写核查报告日期");
  return withTransaction(async (client) => {
    const found = await access(client, expert, projectId, { asExpert: true });
    const current = await openCase(client, found.tenant_id, projectId);
    if (current.external_required) throw fail("CAPABILITY_FORBIDDEN", 403, "此核查须由受邀核查员独立记录结论");
    const state = await caseState(client, found.tenant_id, projectId);
    if (conclusion !== "NOT_VERIFIED" && state.findings.some((item) => item.status !== "CLOSED")) throw fail("VALIDATION_FAILED", 400, "还有核查发现未关闭");
    await client.query(
      `UPDATE verification_cases SET status = 'CLOSED', conclusion = $2, report_ref = $3, report_date = $4, closed_by = $5, closed_at = now() WHERE id = $1 AND status = 'OPEN'`,
      [current.id, conclusion, ref, reportDate, expert.userId],
    );
    await audit(client, found.tenant_id, expert, "portal.verification.close", current.id, { projectId, conclusion, reportRef: ref, reportDate, requestId });
    return { id: current.id, conclusion };
  }, options);
}

// What goes to the verifier: the deliverable of the case's snapshot, the source of
// every input with its file checksum, and the findings so far.
async function verificationPackage(actor, { projectId, asExpert = false, externalToken = null, requestId = null } = {}, options = {}) {
  return withClient(async (client) => {
    const session = externalToken ? await externalSession(client, externalToken) : null;
    if (externalToken && !session) throw fail("AUTH_REQUIRED", 401, "核查员访问已过期或已撤销");
    const found = session || await access(client, actor, projectId, { asExpert, roles: ["customer_admin", "customer_owner", "customer_approver"] });
    const selectedProjectId = session?.project_id || projectId;
    const state = await caseState(client, found.tenant_id, selectedProjectId, session?.case_id || null);
    if (!state) throw fail("VALIDATION_FAILED", 400, "还没有核查");
    // The package as it went to the verifier; cases from before it was frozen need the current version.
    const frozen = (await client.query("SELECT package_sheets FROM verification_cases WHERE id = $1", [state.id])).rows[0]?.package_sheets || null;
    if (session && !frozen) throw fail("CONFLICT", 409, "核查快照资料包尚未冻结");
    const cbam = frozen ? null : (await portalCbam({ userId: actor.userId, tenantId: found.tenant_id, isDemo: false })).find((item) => item.projectId === projectId);
    if (!frozen && (!cbam?.snapshots?.[0] || cbam.snapshots[0].id !== state.snapshotId || cbam.estimate?.sha256 !== state.estimateSha256 || !cbam.review?.current)) {
      throw fail("CONFLICT", 409, "送核查的快照已不是最新版本，请重新签字并发起核查");
    }
    const content = frozen ? null : (await scopeContent(client, found.tenant_id, selectedProjectId)).content;
    const inputs = (await client.query(
      `SELECT i.binding_id, f.data_item_code, fac.payload->>'name' AS facility, v.raw_value, v.raw_unit, v.period_start::text AS period_start, v.period_end::text AS period_end, v.source_locators,
              e.filename, e.declared_document_type, v.evidence_sha256, u.name AS confirmed_by, v.confirmed_at, v.verifier, v.verification_ref, ve.filename AS report_file, v.verification_evidence_sha256
       FROM service_input_snapshot_items i
       JOIN activity_fact_versions v ON v.id = i.fact_version_id AND v.tenant_id = i.tenant_id
       JOIN activity_facts f ON f.id = i.fact_id AND f.tenant_id = i.tenant_id
       JOIN portal_project_records fac ON fac.id = f.facility_record_id
       JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
       LEFT JOIN portal_evidence ve ON ve.id = v.verification_evidence_id AND ve.tenant_id = v.tenant_id
       JOIN users u ON u.id = v.confirmed_by
       WHERE i.snapshot_id = $1 AND i.tenant_id = $2 ORDER BY f.data_item_code, v.period_start, e.filename`, [state.snapshotId, found.tenant_id],
    )).rows;
    const where = (locators) => Object.values(locators || {}).filter((item) => item && (item.quote || item.note)).map((item) => item.note
      ? `补录：${item.note}` : `${[item.sheet, item.page ? `第${item.page}页` : "", item.line ? `第${item.line}行` : ""].filter(Boolean).join("")}“${item.quote}”`).slice(0, 4).join("；");
    const index = [["数据项", "设施", "原始数值", "单位", "期间起", "期间止", "原件", "单据种类", "原件 SHA-256", "原文位置", "确认人", "确认时间", "供应商声明核查机构", "核查报告编号", "核查报告文件", "核查报告 SHA-256"],
      ...inputs.map((row) => [DATA_ITEMS[row.data_item_code]?.title || row.data_item_code, row.facility, String(row.raw_value), row.raw_unit, row.period_start,
        row.period_end, row.filename, DOCUMENTS[row.declared_document_type] || row.declared_document_type, row.evidence_sha256, where(row.source_locators),
        row.confirmed_by, new Date(row.confirmed_at).toISOString().replace("T", " ").slice(0, 16), row.verifier || "", row.verification_ref || "", row.report_file || "", row.verification_evidence_sha256 || ""])];
    const findings = [["编号", "类别", "内容", "状态", "往来记录"],
      ...state.findings.map((item) => [item.ref, SEVERITY_LABELS[item.severity], item.text, { OPEN: "待回复", ANSWERED: "已回复", CLOSED: "已关闭" }[item.status],
        item.history.map((event) => `${event.kind === "CLOSED" ? event.side === "VERIFIER" ? "核查员关闭" : "Lumino 代录关闭" : "回复"}（${event.author}）：${event.text}`).join("\n")])];
    const sheets = frozen || deliverableSheets({ tenantName: found.tenant_name, year: String(found.service_year), content, cbam });
    sheets[0].rows.push(["核查机构", state.verifier], ["发起核查", `${state.openedBy} · ${new Date(state.openedAt).toISOString().slice(0, 10)}`]);
    const bytes = writeXlsx([...sheets, { name: "证据索引", rows: index, widths: [18, 10, 12, 8, 12, 12, 28, 14, 66, 40, 10, 18, 18, 16, 24, 66] },
      { name: "核查发现", rows: findings, widths: [10, 12, 60, 10, 80] }]);
    if (session) await externalAudit(client, session, "portal.verification.package.download_external", "verification_case", state.id,
      { projectId: selectedProjectId, snapshotId: state.snapshotId, requestId });
    else await audit(client, found.tenant_id, actor, "portal.verification.package.download", state.id, { projectId, asExpert, requestId });
    return { bytes, filename: `CBAM核查资料包-${found.tenant_name}-${found.service_year}-快照第${state.snapshotRevision}版.xlsx` };
  }, options);
}

const externalVerificationPackage = (token, { requestId = null } = {}, options = {}) =>
  verificationPackage(null, { externalToken: token, requestId }, options);

module.exports = { portalVerification, projectVerification, openVerification, addFinding, recordFindingEvent, closeVerification, verificationPackage,
  controlEvidenceSheets, controlFindingSheet, issueVerifierInvite, redeemVerifierInvite, externalVerifierView, externalAddFinding, externalCloseFinding,
  externalCloseVerification, externalVerificationPackage };
