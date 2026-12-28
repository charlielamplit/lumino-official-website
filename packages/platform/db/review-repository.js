"use strict";

const { withClient, withTransaction } = require("./pool");
const { resolveSession } = require("./identity-repository");
const { portalCbam } = require("./service-binding-repository");
const { portalUsage } = require("./extraction-repository");
const { scopeState, scopeContent } = require("./scope-repository");
const { updateRecordWith, reservePortalEvidence, setPortalEvidenceStatus } = require("./portal-repository");
const { buildDeliverable } = require("../cbam-deliverable.js");
const { REFERENCE, FACTOR_ITEMS } = require("../fuel-factors.js");

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

// The workbench serves preparers and independent reviewers; project assignments
// still determine which records and mutations each person can access.
async function resolveExpertSession(token, options = {}) {
  const session = await resolveSession(token, options);
  if (!session || !session.roles.some((role) => ["expert", "reviewer"].includes(role))) return null;
  return session;
}

async function roleAssignment(client, staff, projectId, role = "EXPERT") {
  if (!staff?.roles?.includes(role.toLowerCase())) throw fail("CAPABILITY_FORBIDDEN", 403, "当前员工角色不能处理此项目");
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "项目标识不正确");
  const row = (await client.query(
    `SELECT a.tenant_id, p.service_year, t.name AS tenant_name, a.role AS assignment_role FROM service_assignments a
     JOIN portal_annual_projects p ON p.id = a.project_id AND p.tenant_id = a.tenant_id
     JOIN tenants t ON t.id = a.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE a.project_id = $1 AND a.staff_user_id = $2 AND a.role = $3 AND a.revoked_at IS NULL`,
    [projectId, staff.userId, role],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或未指派给你");
  return row;
}
const assignment = (client, staff, projectId) => roleAssignment(client, staff, projectId, "EXPERT");
const reviewerAssignment = (client, staff, projectId) => roleAssignment(client, staff, projectId, "REVIEWER");
async function assignedStaffProject(client, staff, projectId) {
  for (const role of ["REVIEWER", "EXPERT"]) {
    if (!staff?.roles?.includes(role.toLowerCase())) continue;
    try { return await roleAssignment(client, staff, projectId, role); }
    catch (error) { if (error.code !== "RESOURCE_NOT_FOUND") throw error; }
  }
  throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或未指派给你");
}
function samePersonReason(staff, preparer, value) {
  const reason = String(value ?? "").replace(/\s+/g, " ").trim();
  if (reason.length > 500 || (staff.userId === preparer.id && reason.length < 2))
    throw fail("VALIDATION_FAILED", 400, "由同一人制备和复核时，请说明原因（2–500 字）");
  return staff.userId === preparer.id ? reason : null;
}

// What the expert must do on a project now, most urgent first; and what is only waiting.
const ATTENTION = { FINDINGS: [0, "核查发现待关闭"], MATERIAL_ANSWER: [1, "客户已回复逐项材料问题"], DEFAULT_REVIEW: [1, "前体默认值待复核"], DEFAULT_PATH: [1, "前体默认值待说明"], FACTORS: [1, "排放因子待处理"], APPROVER_RETURN: [1, "审批人退回，待重新签字"], REVIEW: [1, "测算待复核"], PLAN_REVIEW: [1, "监测计划待复核"], PLAN: [2, "待起草监测计划"], PLAN_REVISE: [2, "待修订监测计划"], STALE: [5, "客户已改数据，等待新快照"], WAITING: [6, "等待客户"], DONE: [7, "本版已签字"] };
async function defaultPathSchemaReady(client) {
  return (await client.query(`SELECT to_regclass('expert_material_questions') IS NOT NULL
    AND to_regclass('expert_material_events') IS NOT NULL
    AND to_regclass('cbam_default_path_proposals') IS NOT NULL
    AND to_regclass('cbam_default_path_reviews') IS NOT NULL AS ready`)).rows[0].ready;
}
async function uncheckedDefaultPaths(client, projectId, state) {
  if (!state?.snapshots?.[0]?.current || !state.estimate) return [];
  const decisions = (await client.query(
    `SELECT p.product_record_id, p.facility_record_id, p.precursor_index, r.decision
     FROM cbam_default_path_proposals p LEFT JOIN cbam_default_path_reviews r ON r.proposal_id = p.id
     WHERE p.project_id = $1 AND p.snapshot_id = $2 AND p.estimate_sha256 = $3
     ORDER BY p.created_at DESC, p.id DESC`, [projectId, state.snapshots[0].id, state.estimate.sha256],
  )).rows;
  const latest = new Map();
  for (const row of decisions) {
    const key = `${row.product_record_id}:${row.facility_record_id}:${row.precursor_index}`;
    if (!latest.has(key)) latest.set(key, row.decision);
  }
  return state.estimate.products.flatMap((product) => product.precursors.map((line, index) =>
    line.source === "EU_DEFAULT" && line.value !== null
      && latest.get(`${product.productRecordId}:${product.facilityRecordId}:${index}`) !== "APPROVED" ? product.name : null).filter(Boolean));
}
async function attentionFor(client, staff, row) {
  const cbam = (await portalCbam({ userId: staff.userId, tenantId: row.tenant_id, isDemo: false })).find((item) => item.projectId === row.project_id);
  const judgementsReady = await defaultPathSchemaReady(client);
  if (row.assignment_role === "REVIEWER") {
    const pendingFactor = (await client.query(
      `SELECT 1 FROM cbam_fuel_factor_proposals p LEFT JOIN cbam_fuel_factor_reviews r ON r.proposal_id = p.id
       WHERE p.project_id = $1 AND r.id IS NULL LIMIT 1`, [row.project_id],
    )).rowCount;
    if (pendingFactor) return "FACTORS";
    if (judgementsReady && cbam?.snapshots?.[0]?.current && cbam.estimate && (await client.query(
      `SELECT 1 FROM cbam_default_path_proposals p LEFT JOIN cbam_default_path_reviews r ON r.proposal_id = p.id
       WHERE p.project_id = $1 AND p.snapshot_id = $2 AND p.estimate_sha256 = $3 AND r.id IS NULL LIMIT 1`,
      [row.project_id, cbam.snapshots[0].id, cbam.estimate.sha256],
    )).rowCount) return "DEFAULT_REVIEW";
    if ((await client.query("SELECT 1 FROM monitoring_plans WHERE project_id = $1 AND status = 'IN_REVIEW' LIMIT 1", [row.project_id])).rowCount) return "PLAN_REVIEW";
    if (cbam?.estimatePreparation && cbam.snapshots?.[0]?.current && (!cbam.review?.current || cbam.approvalReturn?.current)) return "REVIEW";
    return "WAITING";
  }
  const answered = (await client.query("SELECT to_regclass('verification_findings') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
    `SELECT count(*)::int AS n FROM verification_cases c JOIN verification_findings f ON f.case_id = c.id
     WHERE c.project_id = $1 AND c.status = 'OPEN' AND EXISTS (SELECT 1 FROM verification_events e WHERE e.finding_id = f.id AND e.kind = 'RESPONSE')
       AND NOT EXISTS (SELECT 1 FROM verification_events e WHERE e.finding_id = f.id AND e.kind = 'CLOSED')`, [row.project_id],
  )).rows[0].n : 0;
  if (answered) return "FINDINGS";
  if (judgementsReady && (await client.query(
    `SELECT 1 FROM expert_material_questions q WHERE q.project_id = $1
       AND EXISTS (SELECT 1 FROM expert_material_events e WHERE e.question_id = q.id AND e.kind = 'ANSWER')
       AND NOT EXISTS (SELECT 1 FROM expert_material_events e WHERE e.question_id = q.id AND e.kind = 'CLOSED') LIMIT 1`,
    [row.project_id],
  )).rowCount) return "MATERIAL_ANSWER";
  if (cbam?.missingFactors?.length) return "FACTORS";
  if (cbam?.review?.current && cbam.approvalReturn?.current) return "APPROVER_RETURN";
  if (cbam?.estimate && cbam.snapshots?.[0]?.current && !cbam.estimatePreparation)
    return judgementsReady && (await uncheckedDefaultPaths(client, row.project_id, cbam)).length ? "DEFAULT_PATH" : "REVIEW";
  const scope = await scopeState(client, row.tenant_id, row.project_id);
  if (scope.confirmation?.current && (await client.query("SELECT to_regclass('monitoring_plans') IS NOT NULL AS ready")).rows[0].ready) {
    const plan = (await client.query("SELECT status, scope_sha256 FROM monitoring_plans WHERE project_id = $1 ORDER BY revision DESC LIMIT 1", [row.project_id])).rows[0];
    if (!plan) return "PLAN";
    if (plan.status === "CHANGES_REQUESTED" || (plan.scope_sha256 !== scope.sha256 && plan.status !== "DRAFT")) return "PLAN_REVISE";
    if (plan.status === "DRAFT") return "PLAN";
  }
  if (cbam?.review?.decision === "APPROVED" && !cbam.snapshots?.[0]?.current) return "STALE";
  if (cbam?.review?.current && cbam.review.decision === "APPROVED") return "DONE";
  return "WAITING";
}

async function listExpertProjects(staff, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => {
    const rows = (await client.query(
    `SELECT a.project_id, a.tenant_id, a.role AS assignment_role, a.assigned_by, a.created_at AS assigned_at, p.service_year, t.name AS tenant_name,
            (SELECT revision FROM service_input_snapshots s WHERE s.project_id = p.id ORDER BY revision DESC LIMIT 1) AS snapshot_revision,
            (SELECT decision FROM cbam_reviews r WHERE r.project_id = p.id ORDER BY created_at DESC, id DESC LIMIT 1) AS last_decision
     FROM service_assignments a
     JOIN portal_annual_projects p ON p.id = a.project_id AND p.tenant_id = a.tenant_id
     JOIN tenants t ON t.id = a.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE a.staff_user_id = $1 AND a.role IN ('EXPERT', 'REVIEWER') AND lower(a.role) = ANY($2::text[]) AND a.revoked_at IS NULL ORDER BY t.name, p.service_year DESC`,
    [staff.userId, staff.roles || []],
    )).rows;
    const items = [];
    for (const row of rows) {
      const attention = await attentionFor(client, staff, row);
      items.push({ projectId: row.project_id, assignmentRole: row.assignment_role, tenantName: row.tenant_name, year: String(row.service_year), assignedAt: row.assigned_at,
        snapshotRevision: row.snapshot_revision, lastDecision: row.last_decision, attention,
        attentionLabel: attention === "REVIEW" && row.assignment_role === "EXPERT" ? "测算待提交复核" : ATTENTION[attention][1],
        carriedOver: String(row.assigned_by || "").startsWith("沿用") });
    }
    // Work for the expert first; then by company and year as before.
    return items.sort((a, b) => ATTENTION[a.attention][0] - ATTENTION[b.attention][0]);
  }, options);
}

// A new year keeps the expert of the year before; operators may still reassign.
async function carryOverExpert(session, { projectId } = {}, options = {}) {
  return withTransaction(async (client) => {
    const project = (await client.query("SELECT id, tenant_id, service_year FROM portal_annual_projects WHERE id = $1 AND tenant_id = $2", [projectId, session.tenantId])).rows[0];
    if (!project) return { carried: 0 };
    const previous = (await client.query(
      `SELECT a.staff_user_id, p.service_year FROM service_assignments a JOIN portal_annual_projects p ON p.id = a.project_id
       WHERE a.tenant_id = $1 AND a.role = 'EXPERT' AND a.revoked_at IS NULL AND p.service_year = (
         SELECT max(service_year) FROM portal_annual_projects q JOIN service_assignments b ON b.project_id = q.id AND b.revoked_at IS NULL
         WHERE q.tenant_id = $1 AND q.service_year < $2)`, [project.tenant_id, project.service_year],
    )).rows;
    let carried = 0;
    for (const row of previous) {
      const inserted = (await client.query(
        `INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by) VALUES ($1, $2, $3, 'EXPERT', $4)
         ON CONFLICT (project_id, staff_user_id, role) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
        [project.tenant_id, project.id, row.staff_user_id, `沿用 ${row.service_year} 年度`],
      )).rows[0];
      if (inserted) {
        carried += 1;
        await client.query(`INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload) VALUES ($1, 'portal.service.assign', 'service_assignment', $2, $3::jsonb)`,
          [project.tenant_id, inserted.id, JSON.stringify({ projectId: project.id, role: "EXPERT", assignedBy: `沿用 ${row.service_year} 年度` })]);
      }
    }
    return { carried };
  }, options);
}

// What the expert needs to judge the estimate: the confirmed scope, the inputs and
// the result. Read through the same functions the customer's own pages use.
async function expertProject(staff, projectId, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const role = options.assignmentRole;
  if (role && !["EXPERT", "REVIEWER"].includes(role)) throw fail("VALIDATION_FAILED", 400, "项目角色不正确");
  const found = await withClient((client) => role ? roleAssignment(client, staff, projectId, role) : assignedStaffProject(client, staff, projectId), options);
  const cbam = (await portalCbam({ userId: staff.userId, tenantId: found.tenant_id, isDemo: false }, options)).find((item) => item.projectId === projectId) || null;
  const scope = await withClient((client) => scopeState(client, found.tenant_id, projectId), options);
  const { content } = await withClient((client) => scopeContent(client, found.tenant_id, projectId), options);
  const scopeHistory = await withClient(async (client) => {
    const confirmations = (await client.query(
      `SELECT c.revision, c.content_sha256, c.confirmed_at, u.name AS actor
       FROM scope_confirmations c LEFT JOIN users u ON u.id = c.confirmed_by
       WHERE c.tenant_id = $1 AND c.project_id = $2 ORDER BY c.confirmed_at DESC LIMIT 30`,
      [found.tenant_id, projectId],
    )).rows.map((row) => ({ at: row.confirmed_at, title: `年度范围第 ${row.revision} 版确认`,
      detail: `${row.actor || "已停用账号"} 具名确认`, state: row.content_sha256 === scope.sha256 ? "当前版本" : "历史版本" }));
    const changes = (await client.query(
      `SELECT a.action, a.created_at, a.payload, u.name AS actor FROM audit_events a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.tenant_id = $1 AND a.payload->>'projectId' = $2
         AND a.action = ANY($3::text[]) AND a.payload->>'changeReason' IS NOT NULL
       ORDER BY a.created_at DESC LIMIT 80`,
      [found.tenant_id, projectId, ["portal.project.record.create", "portal.project.record.update", "portal.project.products.add", "portal.project.masters.reuse", "portal.project.master.adopt", "portal.expert.scope.record.update"]],
    )).rows.map((row) => ({ at: row.created_at,
      title: `${({ product: "产品", facility: "生产设施", production_link: "生产路线" })[row.payload.kind] || "年度范围"}修订`,
      detail: `${row.actor || "已停用账号"} · 原因：${row.payload.changeReason}`, state: "已记录" }));
    const candidates = (await client.query("SELECT to_regclass('scope_candidates') IS NOT NULL AS ready")).rows[0].ready
      ? (await client.query(
        `SELECT c.kind, c.proposal, c.status, c.created_at, c.decided_at, e.filename, u.name AS actor
         FROM scope_candidates c JOIN portal_evidence e ON e.id = c.evidence_id AND e.tenant_id = c.tenant_id
         LEFT JOIN users u ON u.id = c.decided_by
         WHERE c.tenant_id = $1 AND c.project_id = $2 AND c.status <> 'SUPERSEDED'
         ORDER BY c.created_at DESC LIMIT 100`, [found.tenant_id, projectId],
      )).rows.map((row) => ({ at: row.decided_at || row.created_at,
        title: `${({ PRODUCT: "产品", PRECURSOR: "前体", OUTSOURCED_STEP: "外协工序" })[row.kind] || "范围"}候选 · ${row.proposal?.name || "待核对"}`,
        detail: `来自 ${row.filename}${row.actor ? ` · ${row.actor} 处理` : ""}`,
        state: ({ READY_FOR_REVIEW: "待核对", ACCEPTED: "已采用", REJECTED: "未采用" })[row.status] || "处理中" })) : [];
    const files = (await client.query(
      `SELECT e.filename, e.created_at, scan.status AS scan_status, parse.status AS parse_status
       FROM portal_evidence e JOIN portal_project_records r ON r.id = e.material_request_id
         AND r.tenant_id = e.tenant_id AND r.project_id = e.project_id
       LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
       LEFT JOIN LATERAL (SELECT status FROM evidence_parse_jobs
                          WHERE tenant_id = $1 AND evidence_id = e.id
                          ORDER BY created_at DESC, id DESC LIMIT 1) parse ON true
       WHERE e.tenant_id = $1 AND e.project_id = $2 AND e.status = 'STORED'
         AND r.kind = 'material_request' AND r.payload->>'dataItemCode' = 'SCOPE_DOCUMENTS'
       ORDER BY e.created_at DESC LIMIT 100`, [found.tenant_id, projectId],
    )).rows.map((row) => ({ at: row.created_at, title: `原件 · ${row.filename}`,
      detail: "上传资料只作为候选来源；采用后才改变年度范围。",
      state: row.scan_status === "FAILED" ? "安全检查失败" : row.scan_status !== "CLEAN" ? "安全检查中"
        : row.parse_status === "FAILED" ? "文件解析失败" : row.parse_status === "SUCCEEDED" ? "文本已解析" : "文件解析中" }));
    return [...confirmations, ...changes, ...candidates, ...files].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }, options);
  const reviews = await withClient(async (client) => (await client.query(
    `SELECT decision, comment, reviewer_name, created_at, snapshot_id, estimate_sha256 FROM cbam_reviews WHERE tenant_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC LIMIT 20`,
    [found.tenant_id, projectId],
  )).rows.map((row) => ({ decision: row.decision, comment: row.comment, reviewer: row.reviewer_name, createdAt: row.created_at, snapshotId: row.snapshot_id })), options);
  // Where each value used this year came from: file, quoted source lines, Agent or manual entry, who confirmed.
  const bound = new Set((cbam?.bindings || []).map((item) => item.factId));
  const facts = (await portalUsage({ userId: staff.userId, tenantId: found.tenant_id, isDemo: false }, options)).facts
    .filter((fact) => bound.has(fact.id))
    .map((fact) => ({ id: fact.id, evidenceId: fact.evidenceId, filename: fact.filename, sourceLocators: fact.sourceLocators, origin: fact.origin,
      enteredBy: fact.enteredBy, confirmedBy: fact.confirmedBy, confirmedAt: fact.confirmedAt, rawValue: fact.rawValue, rawUnit: fact.rawUnit }));
  const factorProposals = await withClient(async (client) => (await client.query(
    `SELECT p.id, p.data_item_code, p.ncv_gj, p.ef_t_per_gj, p.source, p.proposer_name, p.proposed_by,
            r.decision, r.note, r.reviewer_name, r.same_person_reason
     FROM cbam_fuel_factor_proposals p LEFT JOIN cbam_fuel_factor_reviews r ON r.proposal_id = p.id
     WHERE p.project_id = $1 ORDER BY p.created_at DESC LIMIT 30`, [projectId],
  )).rows.map((row) => ({ id: row.id, dataItemCode: row.data_item_code, ncv: row.ncv_gj, ef: row.ef_t_per_gj,
    source: row.source, proposer: row.proposer_name, proposedBy: row.proposed_by, decision: row.decision,
    note: row.note, reviewer: row.reviewer_name, samePersonReason: row.same_person_reason })), options);
  return { projectId, assignmentRole: found.assignment_role, tenantName: found.tenant_name, year: String(found.service_year), scope, scopeHistory, content, cbam, reviews, facts, fuelReference: REFERENCE, factorProposals };
}

async function reviseExpertScopeRecord(staff, { projectId, recordId, kind, record, changeReason, expectedScopeSha256, requestId = null } = {}, options = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(recordId || "")) || !/^[0-9a-f]{64}$/.test(String(expectedScopeSha256 || ""))
    || !["product", "facility", "production_link"].includes(kind)) throw fail("VALIDATION_FAILED", 400, "请刷新后选择要修订的范围记录");
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    await client.query("SELECT id FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    if ((await scopeState(client, found.tenant_id, projectId)).sha256 !== expectedScopeSha256)
      throw fail("CONFLICT", 409, "年度范围已有改动，请刷新后重新核对");
    const saved = await updateRecordWith(client, { ...staff, tenantId: found.tenant_id },
      { recordId, kind, record, changeReason, requestId, expectedProjectId: projectId, editor: "expert" });
    return { record: saved, scope: await scopeState(client, found.tenant_id, projectId) };
  }, options);
}

// An original file of a project assigned to this expert; every download is recorded.
async function expertEvidence(staff, evidenceId, requestId = null, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(evidenceId || ""))) throw fail("VALIDATION_FAILED", 400, "文件标识不正确");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `SELECT e.id, e.tenant_id, e.object_key, e.filename, e.media_type, e.byte_length, e.sha256
       FROM portal_evidence e
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
         AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       JOIN service_assignments a ON a.project_id = e.project_id AND a.tenant_id = e.tenant_id
         AND a.staff_user_id = $2 AND a.role IN ('EXPERT', 'REVIEWER') AND a.revoked_at IS NULL
       JOIN tenants t ON t.id = e.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE e.id = $1 AND e.status = 'STORED'`,
      [evidenceId, staff.userId],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "文件不存在或项目未指派给你");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'expert.evidence.download', 'portal_evidence', $4, $5::jsonb)`,
      [row.tenant_id, staff.userId, staff.email || null, evidenceId, JSON.stringify({ requestId })],
    );
    return { id: row.id, objectKey: row.object_key, filename: row.filename, mediaType: row.media_type, byteLength: row.byte_length, sha256: row.sha256 };
  }, options);
}

async function reserveExpertEvidence(staff, { projectId, ...upload } = {}, options = {}) {
  const found = await withClient((client) => assignment(client, staff, projectId), options);
  return reservePortalEvidence({ ...staff, tenantId: found.tenant_id }, upload,
    { ...options, expertProjectId: projectId });
}

async function setExpertEvidenceStatus(staff, projectId, evidenceId, status, requestId = null, options = {}) {
  const found = await withClient((client) => assignment(client, staff, projectId), options);
  return setPortalEvidenceStatus({ ...staff, tenantId: found.tenant_id }, evidenceId, status, requestId,
    { ...options, expertProjectId: projectId });
}

// The assigned preparer freezes the exact estimate they have checked.
// The customer has signed the monitoring plan of the scope as it now stands (the latest
// revision the customer has seen; one still with Lumino does not undo it): the method the
// numbers were collected by. Without it there is nothing to sign against or verify against.
async function planSignedForScope(client, tenantId, projectId) {
  if (!(await client.query("SELECT to_regclass('monitoring_plans') IS NOT NULL AS ready")).rows[0].ready) return false;
  const plan = (await client.query(
    "SELECT status, scope_sha256 FROM monitoring_plans WHERE project_id = $1 AND status IN ('PUBLISHED', 'CHANGES_REQUESTED', 'SIGNED') ORDER BY revision DESC LIMIT 1", [projectId],
  )).rows[0];
  return plan?.status === "SIGNED" && plan.scope_sha256 === (await scopeContent(client, tenantId, projectId)).sha256;
}

async function prepareEstimate(staff, { projectId, snapshotId, estimateSha256, requestId = null } = {}, options = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(snapshotId || "")) || !/^[0-9a-f]{64}$/.test(String(estimateSha256 || "")))
    throw fail("VALIDATION_FAILED", 400, "测算版本不正确");
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const state = (await portalCbam({ userId: staff.userId, tenantId: found.tenant_id, isDemo: false })).find((item) => item.projectId === projectId);
    if (!state?.snapshots?.[0]?.current || state.snapshots[0].id !== snapshotId || state.estimate?.sha256 !== estimateSha256)
      throw fail("CONFLICT", 409, "快照或测算已有变化，请刷新后重新提交");
    if (state.estimatePreparation) throw fail("CONFLICT", 409, "这一版测算已提交复核");
    if (!await defaultPathSchemaReady(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "专家逐项判断的数据表尚未就绪");
    const unchecked = await uncheckedDefaultPaths(client, projectId, state);
    if (unchecked.length) throw fail("VALIDATION_FAILED", 400, `有 ${unchecked.length} 项前体默认值尚未经具名复核，请逐项说明后再提交测算`);
    if (!await planSignedForScope(client, found.tenant_id, projectId))
      throw fail("VALIDATION_FAILED", 400, "企业尚未签收当前年度范围的监测计划，不能提交测算复核；请先起草并发布监测计划");
    const row = (await client.query(
      `INSERT INTO cbam_estimate_preparations (tenant_id, project_id, snapshot_id, estimate_sha256, prepared_by, preparer_name)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
      [found.tenant_id, projectId, snapshotId, estimateSha256, staff.userId, staff.name || staff.email],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.cbam.estimate.submit_review','cbam_estimate_preparation',$4,$5::jsonb)`,
      [found.tenant_id, staff.userId, staff.email, row.id, JSON.stringify({ projectId, snapshotId, estimateSha256, requestId })],
    );
    return { id: row.id, createdAt: row.created_at };
  }, options);
}

// A reviewer signs or returns only the precise version submitted by a preparer.
async function reviewEstimate(staff, { projectId, snapshotId, estimateSha256, decision, comment = null, samePersonReason: reason = null, requestId = null } = {}, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!["APPROVED", "RETURNED"].includes(decision) || !/^[0-9a-f-]{36}$/i.test(String(snapshotId || "")) || !/^[0-9a-f]{64}$/.test(String(estimateSha256 || ""))) {
    throw fail("VALIDATION_FAILED", 400, "复核结论不正确");
  }
  const remark = String(comment ?? "").replace(/\s+/g, " ").trim();
  if (remark.length > 2000 || (decision === "RETURNED" && remark.length < 2)) throw fail("VALIDATION_FAILED", 400, "退回时请写明意见");
  return withTransaction(async (client) => {
    const found = await reviewerAssignment(client, staff, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const latest = (await client.query(
      `SELECT s.id, e.content_sha256, e.content FROM service_input_snapshots s
       LEFT JOIN LATERAL (SELECT content_sha256, content FROM cbam_estimates WHERE snapshot_id = s.id ORDER BY created_at DESC, id DESC LIMIT 1) e ON true
       WHERE s.tenant_id = $1 AND s.project_id = $2 ORDER BY s.revision DESC LIMIT 1`,
      [found.tenant_id, projectId],
    )).rows[0];
    if (!latest?.content_sha256) throw fail("VALIDATION_FAILED", 400, "最新快照还没有内部测算");
    if (latest.id !== snapshotId || latest.content_sha256 !== estimateSha256) throw fail("CONFLICT", 409, "客户已更新快照或测算，请刷新后重新复核");
    const state = (await portalCbam({ userId: staff.userId, tenantId: found.tenant_id, isDemo: false })).find((item) => item.projectId === projectId);
    if (!state?.snapshots?.[0]?.current) throw fail("CONFLICT", 409, "客户数据已变化，请重新锁定快照后复核");
    const preparer = (await client.query(
      `SELECT prepared_by AS id, preparer_name AS name FROM cbam_estimate_preparations
       WHERE tenant_id = $1 AND project_id = $2 AND snapshot_id = $3 AND estimate_sha256 = $4`,
      [found.tenant_id, projectId, snapshotId, estimateSha256],
    )).rows[0];
    if (!preparer) throw fail("VALIDATION_FAILED", 400, "制备专家尚未提交这一版测算供复核");
    const soloReason = samePersonReason(staff, preparer, reason);
    // A signature covers numbers: a product that should have one and has none is returned, not signed.
    const NOT_CALCULABLE = new Set(["RESALE_PRODUCT", "SECTOR_NOT_SUPPORTED"]);
    if (decision === "APPROVED" && JSON.parse(latest.content).products.some((item) => item.see === null && !item.issues.some((issue) => NOT_CALCULABLE.has(issue.code)))) {
      throw fail("VALIDATION_FAILED", 400, "仍有产品没有算出数值，不能签字；请确定排放因子或退回给客户");
    }
    if (decision === "APPROVED" && JSON.parse(latest.content).products.some((item) => item.method && item.method !== "LEGACY_ACTUAL" && item.certificates === null))
      throw fail("VALIDATION_FAILED", 400, "核算方法已声明，但免费配额或成本仍未算出；请核对默认值路线与供应商核查数据");
    if (decision === "APPROVED" && !await planSignedForScope(client, found.tenant_id, projectId))
      throw fail("VALIDATION_FAILED", 400, "企业尚未签收当前年度范围的监测计划，不能签字；可以退回，或等监测计划签收后再签");
    const reviewed = (await client.query(
      `SELECT r.id, r.decision, EXISTS (SELECT 1 FROM deliverable_returns d WHERE d.review_id = r.id) AS approver_returned
       FROM cbam_reviews r WHERE r.snapshot_id = $1 AND r.estimate_sha256 = $2 ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
      [snapshotId, estimateSha256],
    )).rows[0];
    // A returned signature may be replaced on the same numbers only if the expert
    // records how the approver's objection was resolved. Both signatures remain.
    if (reviewed && !(reviewed.decision === "APPROVED" && reviewed.approver_returned && decision === "APPROVED" && remark.length >= 2)) {
      throw fail("CONFLICT", 409, "这一版测算已有复核结论；审批退回后重新签字须说明处理结果");
    }
    const row = (await client.query(
      `INSERT INTO cbam_reviews (tenant_id, project_id, snapshot_id, estimate_sha256, decision, comment, reviewer_user_id, reviewer_name, preparer_user_id, preparer_name, same_person_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, created_at`,
      [found.tenant_id, projectId, snapshotId, estimateSha256, decision, remark || null, staff.userId, staff.name || staff.email,
        preparer.id, preparer.name, soloReason],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, 'cbam_review', $5, $6::jsonb)`,
      [found.tenant_id, staff.userId, staff.email, decision === "APPROVED" ? "portal.cbam.review.approve" : "portal.cbam.review.return", row.id,
        JSON.stringify({ projectId, snapshotId, estimateSha256, preparerUserId: preparer.id, independent: !soloReason, samePersonReason: soloReason, requestId })],
    );
    return { id: row.id, decision, createdAt: row.created_at };
  }, options);
}

// The enterprise's approver releases the version the expert signed. Coordinators prepare;
// an approver or the owner approves; an enterprise without either lets its administrator.
const APPROVE_ROLES = ["customer_approver", "customer_owner"];
async function deliverableApprover(client, session, projectId) {
  const member = (await client.query(
    `SELECT p.tenant_id, u.name, u.email FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL
     JOIN users u ON u.id = m.user_id
     WHERE p.id = $1 AND p.tenant_id = $2 AND (m.roles && $4::text[] OR ('customer_admin' = ANY(m.roles) AND NOT EXISTS (
       SELECT 1 FROM tenant_memberships o JOIN users ou ON ou.id = o.user_id AND ou.is_active AND ou.archived_at IS NULL
       WHERE o.tenant_id = p.tenant_id AND o.is_active AND o.archived_at IS NULL AND o.roles && $4::text[]))) FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId, APPROVE_ROLES],
  )).rows[0];
  if (!member) throw fail("CAPABILITY_FORBIDDEN", 403, "由审批人或负责人处理交付包");
  return member;
}
async function approveDeliverable(session, { projectId, reviewId, note = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || "")) || !/^[0-9a-f-]{36}$/i.test(String(reviewId || ""))) throw fail("VALIDATION_FAILED", 400, "交付包标识不正确");
  const remark = String(note ?? "").replace(/\s+/g, " ").trim();
  if (remark.length > 1000) throw fail("VALIDATION_FAILED", 400, "说明过长");
  return withTransaction(async (client) => {
    const member = await deliverableApprover(client, session, projectId);
    const cbam = (await portalCbam(session)).find((item) => item.projectId === projectId);
    if (!cbam?.review?.current || cbam.review.decision !== "APPROVED" || !cbam.snapshots?.[0]?.current) throw fail("VALIDATION_FAILED", 400, "最新测算经 Lumino 专家签字且数据未变化后才能批准");
    if (cbam.review.id !== reviewId) throw fail("CONFLICT", 409, "交付包已更新，请刷新后重新审阅");
    if (cbam.approval?.current) throw fail("CONFLICT", 409, "这一版交付包已批准");
    if (cbam.approvalReturn?.current) throw fail("CONFLICT", 409, "这一版已被审批人退回，须经专家重新签字");
    const row = (await client.query(
      `INSERT INTO deliverable_approvals (tenant_id, project_id, review_id, note, approved_by, approver_name) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
      [member.tenant_id, projectId, reviewId, remark || null, session.userId, member.name || member.email],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.deliverable.approve', 'deliverable_approval', $4, $5::jsonb)`,
      [member.tenant_id, session.userId, member.email, row.id, JSON.stringify({ projectId, reviewId, requestId })],
    );
    return { id: row.id, createdAt: row.created_at };
  }, options);
}

async function returnDeliverable(session, { projectId, reviewId, reason, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || "")) || !/^[0-9a-f-]{36}$/i.test(String(reviewId || ""))) throw fail("VALIDATION_FAILED", 400, "交付包标识不正确");
  const why = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (why.length < 2 || why.length > 2000) throw fail("VALIDATION_FAILED", 400, "退回时请写明需补充或修改的内容");
  return withTransaction(async (client) => {
    const member = await deliverableApprover(client, session, projectId);
    const cbam = (await portalCbam(session)).find((item) => item.projectId === projectId);
    if (!cbam?.review?.current || cbam.review.decision !== "APPROVED" || !cbam.snapshots?.[0]?.current) throw fail("VALIDATION_FAILED", 400, "只有当前已签字的交付包可以退回");
    if (cbam.review.id !== reviewId) throw fail("CONFLICT", 409, "交付包已更新，请刷新后重新审阅");
    if (cbam.approval?.current || cbam.approvalReturn?.current) throw fail("CONFLICT", 409, "这一版已作出审批决定");
    const row = (await client.query(
      `INSERT INTO deliverable_returns (tenant_id, project_id, review_id, reason, returned_by, returner_name)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
      [member.tenant_id, projectId, reviewId, why, session.userId, member.name || member.email],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.deliverable.return', 'deliverable_return', $4, $5::jsonb)`,
      [member.tenant_id, session.userId, member.email, row.id, JSON.stringify({ projectId, reviewId, requestId })],
    );
    return { id: row.id, createdAt: row.created_at };
  }, options);
}

// A preparer proposes a sourced factor; only a reviewed factor enters a snapshot.
async function proposeFuelFactor(staff, { projectId, dataItemCode, ncv, ef, source, requestId = null } = {}, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const number = (value) => (/^\d+(?:\.\d+)?$/.test(String(value ?? "").trim()) ? String(value).trim() : null);
  const why = String(source ?? "").replace(/\s+/g, " ").trim();
  if (!FACTOR_ITEMS.includes(dataItemCode) || !number(ncv) || !number(ef) || Number(ncv) <= 0 || Number(ncv) >= 1000 || Number(ef) <= 0 || Number(ef) >= 1 || why.length < 4 || why.length > 500) {
    throw fail("VALIDATION_FAILED", 400, "请填写低位发热量、排放因子与出处");
  }
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const pending = await client.query(
      `SELECT 1 FROM cbam_fuel_factor_proposals p LEFT JOIN cbam_fuel_factor_reviews r ON r.proposal_id = p.id
       WHERE p.project_id = $1 AND p.data_item_code = $2 AND r.id IS NULL LIMIT 1`, [projectId, dataItemCode],
    );
    if (pending.rowCount) throw fail("CONFLICT", 409, "这一排放因子仍待复核，请先处理当前提案");
    const row = (await client.query(
      `INSERT INTO cbam_fuel_factor_proposals (tenant_id, project_id, data_item_code, ncv_gj, ef_t_per_gj, source, proposed_by, proposer_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [found.tenant_id, projectId, dataItemCode, number(ncv), number(ef), why, staff.userId, staff.name || staff.email],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1, $2, $3, 'portal.cbam.fuel_factor.propose', 'cbam_fuel_factor_proposal', $4, $5::jsonb)`,
      [found.tenant_id, staff.userId, staff.email, row.id, JSON.stringify({ projectId, dataItemCode, ncv: number(ncv), ef: number(ef), source: why, requestId })],
    );
    return { id: row.id };
  }, options);
}

async function reviewFuelFactor(staff, { projectId, proposalId, decision, note = null, samePersonReason: reason = null, requestId = null } = {}, options = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(proposalId || "")) || !["APPROVED", "RETURNED"].includes(decision))
    throw fail("VALIDATION_FAILED", 400, "排放因子复核参数不正确");
  const remark = String(note ?? "").replace(/\s+/g, " ").trim();
  if (remark.length > 2000 || (decision === "RETURNED" && remark.length < 2)) throw fail("VALIDATION_FAILED", 400, "退回时请写明意见");
  return withTransaction(async (client) => {
    const found = await reviewerAssignment(client, staff, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const proposal = (await client.query(
      `SELECT p.* FROM cbam_fuel_factor_proposals p LEFT JOIN cbam_fuel_factor_reviews r ON r.proposal_id = p.id
       WHERE p.id = $1 AND p.project_id = $2 AND p.tenant_id = $3 AND r.id IS NULL`, [proposalId, projectId, found.tenant_id],
    )).rows[0];
    if (!proposal) throw fail("CONFLICT", 409, "这条排放因子已复核，请刷新");
    const soloReason = samePersonReason(staff, { id: proposal.proposed_by }, reason);
    const row = (await client.query(
      `INSERT INTO cbam_fuel_factor_reviews (tenant_id, project_id, proposal_id, decision, note, reviewer_user_id, reviewer_name, same_person_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [found.tenant_id, projectId, proposalId, decision, remark || null, staff.userId, staff.name || staff.email, soloReason],
    )).rows[0];
    if (decision === "APPROVED") await client.query(
      `INSERT INTO cbam_fuel_factors (tenant_id, project_id, data_item_code, ncv_gj, ef_t_per_gj, source, approved_by, approver_name, review_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [found.tenant_id, projectId, proposal.data_item_code, proposal.ncv_gj, proposal.ef_t_per_gj, proposal.source,
        staff.userId, staff.name || staff.email, row.id],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,$4,'cbam_fuel_factor_review',$5,$6::jsonb)`,
      [found.tenant_id, staff.userId, staff.email, decision === "APPROVED" ? "portal.cbam.fuel_factor.review.approve" : "portal.cbam.fuel_factor.review.return",
        row.id, JSON.stringify({ projectId, proposalId, independent: !soloReason, samePersonReason: soloReason, requestId })],
    );
    return { id: row.id, decision };
  }, options);
}

// Operator script only: gives an expert one customer project.
async function assignExpert({ staffEmail, tenantSlug, year, assignedBy }, options = {}) {
  return withTransaction(async (client) => {
    const staff = (await client.query(
      `SELECT u.id FROM users u JOIN tenant_memberships m ON m.user_id = u.id AND m.is_active AND m.archived_at IS NULL AND 'expert' = ANY(m.roles)
       WHERE lower(u.email) = lower($1) AND u.is_active AND u.archived_at IS NULL LIMIT 1`, [staffEmail],
    )).rows[0];
    if (!staff) throw fail("RESOURCE_NOT_FOUND", 404, "没有这个专家账号");
    const project = (await client.query(
      `SELECT p.id, p.tenant_id FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE t.slug = $1 AND p.service_year = $2`, [tenantSlug, Number(year)],
    )).rows[0];
    if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "没有这个企业年度项目");
    const row = (await client.query(
      `INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by) VALUES ($1, $2, $3, 'EXPERT', $4)
       ON CONFLICT (project_id, staff_user_id, role) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
      [project.tenant_id, project.id, staff.id, String(assignedBy || "operator").slice(0, 200)],
    )).rows[0];
    if (row) await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload) VALUES ($1, 'portal.service.assign', 'service_assignment', $2, $3::jsonb)`,
      [project.tenant_id, row.id, JSON.stringify({ projectId: project.id, staffEmail, role: "EXPERT", assignedBy })],
    );
    return { projectId: project.id, created: Boolean(row) };
  }, options);
}


// The deliverable of the signed estimate, for the customer's editors and approvers or
// the assigned expert. Without a current signature there is nothing to deliver.
async function cbamDeliverable(actor, { projectId, asExpert = false, requestId = null } = {}, options = {}) {
  if (!actor?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const found = await withClient(async (client) => {
    if (asExpert) return assignedStaffProject(client, actor, projectId);
    if (!/^[0-9a-f-]{36}$/i.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "项目标识不正确");
    const row = (await client.query(
      `SELECT p.tenant_id, p.service_year, t.name AS tenant_name FROM portal_annual_projects p
       JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       WHERE p.id = $1 AND p.tenant_id = $2`,
      [projectId, actor.tenantId, actor.userId, ["customer_admin", "customer_owner", "customer_approver"]],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能下载交付包");
    return row;
  }, options);
  const cbam = (await portalCbam({ userId: actor.userId, tenantId: found.tenant_id, isDemo: false }, options)).find((item) => item.projectId === projectId);
  if (!cbam?.snapshots?.[0] || !cbam.estimate || !cbam.review?.current || cbam.review.decision !== "APPROVED") {
    throw fail("VALIDATION_FAILED", 400, "最新测算经 Lumino 专家复核签字后，才能生成交付包");
  }
  const { content } = await withClient((client) => scopeContent(client, found.tenant_id, projectId), options);
  const bytes = buildDeliverable({ tenantName: found.tenant_name, year: String(found.service_year), content, cbam });
  await withClient((client) => client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
     VALUES ($1, $2, $3, 'portal.cbam.deliverable.download', 'portal_annual_project', $4, $5::jsonb)`,
    [found.tenant_id, actor.userId, actor.email || null, projectId, JSON.stringify({ snapshotRevision: cbam.snapshots[0].revision, estimateSha256: cbam.estimate.sha256, asExpert, requestId })],
  ), options);
  return { bytes, filename: `CBAM交付包-${found.tenant_name}-${found.service_year}-快照第${cbam.snapshots[0].revision}版.xlsx` };
}

// The coordinator records that the approved version went to an importer, and when.
const DISPATCH_ROLES = ["customer_admin", "customer_owner"];
const uuid = (value) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(value || ""));
async function addExportShipment(session, { projectId, productId, importerId, shippedOn, quantityT, sourceRef, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const date = String(shippedOn || "");
  const parsedDate = new Date(`${date}T00:00:00Z`);
  const latestLocalDate = new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const quantity = String(quantityT || "").trim();
  const reference = String(sourceRef || "").replace(/\s+/g, " ").trim();
  if (![projectId, productId, importerId].every(uuid) || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date || date > latestLocalDate
    || !/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0
    || reference.length < 2 || reference.length > 200) throw fail("VALIDATION_FAILED", 400, "请核对发运日期、吨数与单据编号");
  return withTransaction(async (client) => {
    const project = (await client.query(
      `SELECT p.service_year FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       WHERE p.id = $1 AND p.tenant_id = $2 FOR UPDATE OF p`,
      [projectId, session.tenantId, session.userId, DISPATCH_ROLES],
    )).rows[0];
    if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能登记发运");
    if (Number(date.slice(0, 4)) !== project.service_year) throw fail("VALIDATION_FAILED", 400, "发运日期须属于当前年度项目");
    const row = (await client.query(
      `INSERT INTO cbam_export_shipments (tenant_id, project_id, product_record_id, importer_id, shipped_on, quantity_t, source_ref, created_by)
       SELECT $1, $2, r.id, i.id, $5::date, $6::numeric, $7, $8
       FROM portal_project_records r JOIN cbam_importers i ON i.tenant_id = r.tenant_id AND i.project_id = r.project_id
       WHERE r.tenant_id = $1 AND r.project_id = $2 AND r.id = $3 AND r.kind = 'product' AND i.id = $4
       ON CONFLICT DO NOTHING RETURNING id`,
      [session.tenantId, projectId, productId, importerId, date, quantity, reference, session.userId],
    )).rows[0];
    if (!row) throw fail("CONFLICT", 409, "产品、进口商不存在，或这笔发运已登记");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.shipment.create', 'cbam_export_shipment', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, row.id, JSON.stringify({ projectId, productId, importerId, shippedOn: date, quantityT: quantity, sourceRef: reference, requestId })],
    );
    return { id: row.id };
  }, options);
}

async function voidExportShipment(session, { shipmentId, reason, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const note = String(reason || "").trim();
  if (!uuid(shipmentId) || note.length < 2 || note.length > 500) throw fail("VALIDATION_FAILED", 400, "请填写作废原因");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `UPDATE cbam_export_shipments s SET voided_by = $3, voided_at = now(), void_reason = $4
       FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $5::text[]
       WHERE s.id = $1 AND s.tenant_id = $2 AND s.project_id = p.id AND s.voided_at IS NULL
       RETURNING s.id, s.project_id`,
      [shipmentId, session.tenantId, session.userId, note, DISPATCH_ROLES],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "发运记录不存在或当前账号不能作废");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.shipment.void', 'cbam_export_shipment', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, row.id, JSON.stringify({ projectId: row.project_id, reason: note, requestId })],
    );
    return { id: row.id };
  }, options);
}
async function addImporter(session, { projectId, name, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const importer = String(name || "").replace(/\s+/g, " ").trim();
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || "")) || importer.length < 2 || importer.length > 200) {
    throw fail("VALIDATION_FAILED", 400, "请填写进口商名称");
  }
  return withTransaction(async (client) => {
    const project = (await client.query(
      `SELECT p.id FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       WHERE p.id = $1 AND p.tenant_id = $2 FOR UPDATE OF p`,
      [projectId, session.tenantId, session.userId, DISPATCH_ROLES],
    )).rows[0];
    if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能设置进口商");
    const existing = (await client.query(
      "SELECT id FROM cbam_importers WHERE tenant_id = $1 AND project_id = $2 AND lower(name) = lower($3)",
      [session.tenantId, projectId, importer],
    )).rows[0];
    if (existing) return { id: existing.id, created: false };
    const row = (await client.query(
      "INSERT INTO cbam_importers (tenant_id, project_id, name, created_by) VALUES ($1, $2, $3, $4) RETURNING id",
      [session.tenantId, projectId, importer, session.userId],
    )).rows[0];
    await client.query(
      "INSERT INTO cbam_quarter_packages (tenant_id, project_id, importer_id, quarter) SELECT $1, $2, $3, generate_series(1, 4)",
      [session.tenantId, projectId, row.id],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.importer.create', 'cbam_importer', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, row.id, JSON.stringify({ projectId, name: importer, requestId })],
    );
    return { id: row.id, created: true };
  }, options);
}
async function recordDispatch(session, { projectId, importer, sentOn, note = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const name = String(importer ?? "").replace(/\s+/g, " ").trim();
  const remark = String(note ?? "").replace(/\s+/g, " ").trim();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(sentOn || "")) ? String(sentOn) : null;
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || "")) || name.length < 2 || name.length > 200 || !day || remark.length > 500) {
    throw fail("VALIDATION_FAILED", 400, "请填写进口商和发出日期");
  }
  return withTransaction(async (client) => {
    const member = (await client.query(
      `SELECT u.name FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id WHERE p.id = $1 AND p.tenant_id = $2 FOR UPDATE OF p`,
      [projectId, session.tenantId, session.userId, DISPATCH_ROLES],
    )).rows[0];
    if (!member) throw fail("CAPABILITY_FORBIDDEN", 403, "由项目协调人或企业管理员记录");
    const cbam = (await portalCbam(session)).find((item) => item.projectId === projectId);
    if (!cbam?.approval?.current || !cbam.snapshots?.[0]?.current) throw fail("VALIDATION_FAILED", 400, "这一版交付包尚未批准，或批准后数据已变化");
    // Not before the approval (Beijing date), not in the future.
    const beijing = (value) => new Date(new Date(value).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    if (day < beijing(cbam.approval.createdAt) || day > beijing(Date.now())) throw fail("VALIDATION_FAILED", 400, "发出日期须在批准之后、今天之前");
    const row = (await client.query(
      `INSERT INTO deliverable_dispatches (tenant_id, project_id, approval_id, importer, sent_on, note, recorded_by, recorder_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at`,
      [session.tenantId, projectId, cbam.approval.id, name, day, remark || null, session.userId, member.name],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.deliverable.dispatch', 'deliverable_dispatch', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, row.id, JSON.stringify({ projectId, approvalId: cbam.approval.id, importer: name, sentOn: day, requestId })],
    );
    return { id: row.id, importer: name, sentOn: day, createdAt: row.created_at };
  }, options);
}

module.exports = { planSignedForScope, proposeFuelFactor, reviewFuelFactor, prepareEstimate, addImporter, addExportShipment, voidExportShipment, recordDispatch, carryOverExpert, assignment, reviewerAssignment, assignedStaffProject, samePersonReason, cbamDeliverable, resolveExpertSession, listExpertProjects, expertProject, reviseExpertScopeRecord, expertEvidence, reserveExpertEvidence, setExpertEvidenceStatus, reviewEstimate, assignExpert, approveDeliverable, returnDeliverable };
