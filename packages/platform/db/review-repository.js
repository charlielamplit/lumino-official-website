"use strict";

const { withClient, withTransaction } = require("./pool");
const { resolveSession } = require("./identity-repository");
const { portalCbam } = require("./service-binding-repository");
const { scopeState, scopeContent } = require("./scope-repository");
const { buildDeliverable } = require("../cbam-deliverable.js");

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

// A Lumino staff session with the expert role. Experts read only assigned projects.
async function resolveExpertSession(token, options = {}) {
  const session = await resolveSession(token, options);
  if (!session || !session.roles.includes("expert")) return null;
  return session;
}

async function assignment(client, staff, projectId) {
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "项目标识不正确");
  const row = (await client.query(
    `SELECT a.tenant_id, p.service_year, t.name AS tenant_name FROM service_assignments a
     JOIN portal_annual_projects p ON p.id = a.project_id AND p.tenant_id = a.tenant_id
     JOIN tenants t ON t.id = a.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE a.project_id = $1 AND a.staff_user_id = $2 AND a.role = 'EXPERT' AND a.revoked_at IS NULL`,
    [projectId, staff.userId],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或未指派给你");
  return row;
}

async function listExpertProjects(staff, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => (await client.query(
    `SELECT a.project_id, a.created_at AS assigned_at, p.service_year, t.name AS tenant_name,
            (SELECT revision FROM service_input_snapshots s WHERE s.project_id = p.id ORDER BY revision DESC LIMIT 1) AS snapshot_revision,
            (SELECT decision FROM cbam_reviews r WHERE r.project_id = p.id ORDER BY created_at DESC, id DESC LIMIT 1) AS last_decision
     FROM service_assignments a
     JOIN portal_annual_projects p ON p.id = a.project_id AND p.tenant_id = a.tenant_id
     JOIN tenants t ON t.id = a.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE a.staff_user_id = $1 AND a.role = 'EXPERT' AND a.revoked_at IS NULL ORDER BY t.name, p.service_year DESC`,
    [staff.userId],
  )).rows.map((row) => ({ projectId: row.project_id, tenantName: row.tenant_name, year: String(row.service_year), assignedAt: row.assigned_at,
    snapshotRevision: row.snapshot_revision, lastDecision: row.last_decision })), options);
}

// What the expert needs to judge the estimate: the confirmed scope, the inputs and
// the result. Read through the same functions the customer's own pages use.
async function expertProject(staff, projectId, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const found = await withClient((client) => assignment(client, staff, projectId), options);
  const cbam = (await portalCbam({ userId: staff.userId, tenantId: found.tenant_id, isDemo: false }, options)).find((item) => item.projectId === projectId) || null;
  const scope = await withClient((client) => scopeState(client, found.tenant_id, projectId), options);
  const { content } = await withClient((client) => scopeContent(client, found.tenant_id, projectId), options);
  const reviews = await withClient(async (client) => (await client.query(
    `SELECT decision, comment, reviewer_name, created_at, snapshot_id, estimate_sha256 FROM cbam_reviews WHERE tenant_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC LIMIT 20`,
    [found.tenant_id, projectId],
  )).rows.map((row) => ({ decision: row.decision, comment: row.comment, reviewer: row.reviewer_name, createdAt: row.created_at, snapshotId: row.snapshot_id })), options);
  return { projectId, tenantName: found.tenant_name, year: String(found.service_year), scope, content, cbam, reviews };
}

// Signs or returns the estimate of the latest snapshot. The expert must have seen
// that estimate: a newer snapshot or estimate refuses the decision.
async function reviewEstimate(staff, { projectId, snapshotId, estimateSha256, decision, comment = null, requestId = null } = {}, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!["APPROVED", "RETURNED"].includes(decision) || !/^[0-9a-f-]{36}$/i.test(String(snapshotId || "")) || !/^[0-9a-f]{64}$/.test(String(estimateSha256 || ""))) {
    throw fail("VALIDATION_FAILED", 400, "复核结论不正确");
  }
  const remark = String(comment ?? "").replace(/\s+/g, " ").trim();
  if (remark.length > 2000 || (decision === "RETURNED" && remark.length < 2)) throw fail("VALIDATION_FAILED", 400, "退回时请写明意见");
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const latest = (await client.query(
      `SELECT s.id, e.content_sha256 FROM service_input_snapshots s
       LEFT JOIN LATERAL (SELECT content_sha256 FROM cbam_estimates WHERE snapshot_id = s.id ORDER BY created_at DESC, id DESC LIMIT 1) e ON true
       WHERE s.tenant_id = $1 AND s.project_id = $2 ORDER BY s.revision DESC LIMIT 1`,
      [found.tenant_id, projectId],
    )).rows[0];
    if (!latest?.content_sha256) throw fail("VALIDATION_FAILED", 400, "最新快照还没有内部测算");
    if (latest.id !== snapshotId || latest.content_sha256 !== estimateSha256) throw fail("CONFLICT", 409, "客户已更新快照或测算，请刷新后重新复核");
    const reviewed = (await client.query(
      "SELECT 1 FROM cbam_reviews WHERE snapshot_id = $1 AND estimate_sha256 = $2", [snapshotId, estimateSha256],
    )).rowCount;
    if (reviewed) throw fail("CONFLICT", 409, "这一版测算已有复核结论");
    const row = (await client.query(
      `INSERT INTO cbam_reviews (tenant_id, project_id, snapshot_id, estimate_sha256, decision, comment, reviewer_user_id, reviewer_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, created_at`,
      [found.tenant_id, projectId, snapshotId, estimateSha256, decision, remark || null, staff.userId, staff.name || staff.email],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, 'cbam_review', $5, $6::jsonb)`,
      [found.tenant_id, staff.userId, staff.email, decision === "APPROVED" ? "portal.cbam.review.approve" : "portal.cbam.review.return", row.id,
        JSON.stringify({ projectId, snapshotId, estimateSha256, requestId })],
    );
    return { id: row.id, decision, createdAt: row.created_at };
  }, options);
}

// The enterprise's approver releases the version the expert signed. Coordinators prepare;
// an approver or the owner approves; an enterprise without either lets its administrator.
const APPROVE_ROLES = ["customer_approver", "customer_owner"];
async function approveDeliverable(session, { projectId, reviewId, note = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || "")) || !/^[0-9a-f-]{36}$/i.test(String(reviewId || ""))) throw fail("VALIDATION_FAILED", 400, "交付包标识不正确");
  const remark = String(note ?? "").replace(/\s+/g, " ").trim();
  if (remark.length > 1000) throw fail("VALIDATION_FAILED", 400, "说明过长");
  return withTransaction(async (client) => {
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
    if (!member) throw fail("CAPABILITY_FORBIDDEN", 403, "由审批人或负责人批准");
    const cbam = (await portalCbam(session)).find((item) => item.projectId === projectId);
    if (!cbam?.review?.current || cbam.review.decision !== "APPROVED") throw fail("VALIDATION_FAILED", 400, "最新测算经 Lumino 专家签字后才能批准");
    if (cbam.review.id !== reviewId) throw fail("CONFLICT", 409, "交付包已更新，请刷新后重新审阅");
    if (cbam.approval?.current) throw fail("CONFLICT", 409, "这一版交付包已批准");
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
    if (asExpert) return assignment(client, actor, projectId);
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

module.exports = { assignment, cbamDeliverable, resolveExpertSession, listExpertProjects, expertProject, reviewEstimate, assignExpert, approveDeliverable };
