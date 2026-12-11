"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { resolveSession } = require("./identity-repository");
const { issueLink, UNUSABLE } = require("./members-repository");

// Lumino operations: every customer enterprise and annual project, where each one stands,
// opening a new customer, and who reviews it. Staff with the ops or admin role only.
const OPS_ROLES = ["ops", "admin"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const STAFF_ROLES = ["sales", "ops", "admin", "expert", "reviewer"];

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}
const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

async function resolveOpsSession(token, options = {}) {
  const session = await resolveSession(token, options);
  if (!session || !session.roles.some((role) => OPS_ROLES.includes(role))) return null;
  return session;
}

async function audit(client, tenantId, staff, action, entityType, entityId, payload) {
  await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [tenantId, staff.userId, staff.email || null, action, entityType, String(entityId), JSON.stringify(payload || {})],
  );
}

// Where a project stands, from what has been saved; the customer's page has the detail.
// The order after approval follows the customer's progress (cbam-progress.js): send to the
// importer, then third-party verification, then seal the year.
const STAGES = {
  SCOPE: ["03", "确认年度范围", "客户"], PLAN: ["04", "监测计划", "Lumino 专家"], PLAN_SIGN: ["04", "监测计划签收", "客户"],
  DATA: ["06", "季度数据采集", "客户"], REVIEW: ["07", "专家复核", "Lumino 专家"], RETURNED: ["07", "按退回意见修改", "客户"],
  APPROVAL: ["08", "批准交付包", "客户"], APPROVER_RETURN: ["08", "按审批退回意见补充", "客户与 Lumino 专家"], DISPATCH: ["08", "发给进口商并记录", "客户"],
  VERIFY: ["09", "发起第三方核查", "Lumino 专家"], VERIFY_ANSWER: ["09", "回复核查发现", "客户"], VERIFYING: ["09", "第三方核查进行中", "核查机构"],
  VERIFY_FAILED: ["09", "按核查意见修改", "客户"], SEAL: ["09", "封存本年度", "客户"], DONE: ["09", "已封存", "—"],
};
function stageOf(row) {
  if (row.sealed_at) return "DONE";
  if (!row.scope_confirmed) return "SCOPE";
  if (!row.plan_status || row.plan_status === "DRAFT" || row.plan_status === "IN_REVIEW" || row.plan_status === "CHANGES_REQUESTED") return "PLAN";
  if (row.plan_status === "PUBLISHED") return "PLAN_SIGN";
  if (!row.snapshot_id) return "DATA";
  if (row.review_snapshot !== row.snapshot_id) return "REVIEW";
  if (row.review_decision === "RETURNED") return "RETURNED";
  if (row.deliverable_returned) return "APPROVER_RETURN";
  if (!row.deliverable_approved) return "APPROVAL";
  if (!row.dispatched) return "DISPATCH";
  // A verification of an earlier snapshot does not count for the current one.
  if (!row.verification_status || row.verification_snapshot !== row.snapshot_id) return "VERIFY";
  if (row.verification_status !== "CLOSED") return row.verification_open_findings ? "VERIFY_ANSWER" : "VERIFYING";
  if (row.verification_conclusion === "NOT_VERIFIED") return "VERIFY_FAILED";
  return "SEAL";
}

async function listCustomers(staff, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => {
    const tenants = (await client.query(
      `SELECT t.id, t.name, t.created_at,
              (SELECT json_agg(json_build_object('userId', u.id, 'email', u.email, 'name', u.name, 'pending', u.password_hash = $1, 'active', m.is_active) ORDER BY m.created_at)
                 FROM tenant_memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = t.id AND 'customer_admin' = ANY(m.roles) AND m.archived_at IS NULL) AS admins,
              (SELECT count(*)::int FROM tenant_memberships m WHERE m.tenant_id = t.id AND m.is_active AND m.archived_at IS NULL) AS member_count,
              (SELECT l.public_id FROM leads l WHERE l.converted_tenant_id = t.id) AS lead_id
       FROM tenants t WHERE NOT t.is_demo AND t.archived_at IS NULL
         AND EXISTS (SELECT 1 FROM tenant_memberships m WHERE m.tenant_id = t.id AND m.roles && ARRAY['customer_admin','customer_owner','customer_approver','customer_contrib']::text[])
         AND NOT EXISTS (SELECT 1 FROM tenant_memberships m WHERE m.tenant_id = t.id AND m.roles && $2::text[])
       ORDER BY t.name`, [UNUSABLE, STAFF_ROLES],
    )).rows;
    const projects = (await client.query(
      `SELECT p.id, p.tenant_id, p.service_year,
              EXISTS (SELECT 1 FROM scope_confirmations c WHERE c.project_id = p.id) AS scope_confirmed,
              (SELECT status FROM monitoring_plans mp WHERE mp.project_id = p.id ORDER BY revision DESC LIMIT 1) AS plan_status,
              (SELECT id FROM service_input_snapshots s WHERE s.project_id = p.id ORDER BY revision DESC LIMIT 1) AS snapshot_id,
              r.snapshot_id AS review_snapshot, r.decision AS review_decision,
              EXISTS (SELECT 1 FROM deliverable_approvals d WHERE d.review_id = r.id) AS deliverable_approved,
              EXISTS (SELECT 1 FROM deliverable_returns d WHERE d.review_id = r.id) AS deliverable_returned,
              EXISTS (SELECT 1 FROM deliverable_dispatches x JOIN deliverable_approvals d ON d.id = x.approval_id WHERE d.review_id = r.id) AS dispatched,
              p.sealed_at, vc.status AS verification_status, vc.conclusion AS verification_conclusion, vc.snapshot_id AS verification_snapshot,
              (SELECT count(*)::int FROM verification_findings f WHERE f.case_id = vc.id
                 AND NOT EXISTS (SELECT 1 FROM verification_events e WHERE e.finding_id = f.id)) AS verification_open_findings,
              (SELECT max(created_at) FROM audit_events e WHERE e.tenant_id = p.tenant_id) AS last_activity,
              (SELECT count(*)::int FROM portal_project_records mr WHERE mr.project_id = p.id AND mr.kind = 'material_request'
                 AND mr.payload->>'dueDate' < ((now() AT TIME ZONE 'Asia/Shanghai')::date)::text
                 AND mr.payload->>'dataItemCode' NOT IN ('SCOPE_DOCUMENTS','UNFILED_DOCUMENTS')
                 AND NOT EXISTS (SELECT 1 FROM portal_evidence e WHERE e.material_request_id = mr.id AND e.status = 'STORED')) AS material_overdue,
              (SELECT count(*)::int FROM portal_project_records mr WHERE mr.project_id = p.id AND mr.kind = 'material_request'
                 AND mr.payload->>'dueDate' BETWEEN ((now() AT TIME ZONE 'Asia/Shanghai')::date)::text AND (((now() AT TIME ZONE 'Asia/Shanghai')::date + 7))::text
                 AND mr.payload->>'dataItemCode' NOT IN ('SCOPE_DOCUMENTS','UNFILED_DOCUMENTS')
                 AND NOT EXISTS (SELECT 1 FROM portal_evidence e WHERE e.material_request_id = mr.id AND e.status = 'STORED')) AS material_soon,
              (SELECT count(*)::int FROM cbam_quarter_packages q WHERE q.project_id = p.id AND q.due_date < (now() AT TIME ZONE 'Asia/Shanghai')::date
                 AND NOT EXISTS (SELECT 1 FROM cbam_quarter_export_pack_versions v WHERE v.package_id = q.id)) AS pack_overdue,
              (SELECT count(*)::int FROM cbam_quarter_packages q WHERE q.project_id = p.id AND q.due_date BETWEEN (now() AT TIME ZONE 'Asia/Shanghai')::date AND (now() AT TIME ZONE 'Asia/Shanghai')::date + 7
                 AND NOT EXISTS (SELECT 1 FROM cbam_quarter_export_pack_versions v WHERE v.package_id = q.id)) AS pack_soon,
              (SELECT json_agg(json_build_object('userId', u.id, 'name', u.name, 'email', u.email, 'assignedBy', a.assigned_by)) FROM service_assignments a JOIN users u ON u.id = a.staff_user_id
                 WHERE a.project_id = p.id AND a.role = 'EXPERT' AND a.revoked_at IS NULL) AS experts,
              (SELECT json_agg(json_build_object('userId', u.id, 'name', u.name, 'email', u.email)) FROM service_assignments a JOIN users u ON u.id = a.staff_user_id
                 WHERE a.project_id = p.id AND a.role = 'REVIEWER' AND a.revoked_at IS NULL) AS reviewers
       FROM portal_annual_projects p
       LEFT JOIN LATERAL (SELECT id, snapshot_id, decision FROM cbam_reviews r WHERE r.project_id = p.id ORDER BY created_at DESC, id DESC LIMIT 1) r ON true
       LEFT JOIN LATERAL (SELECT id, status, conclusion, snapshot_id FROM verification_cases v WHERE v.project_id = p.id ORDER BY opened_at DESC LIMIT 1) vc ON true
       WHERE p.tenant_id = ANY($1::uuid[]) ORDER BY p.service_year DESC`, [tenants.map((row) => row.id)],
    )).rows;
    const blockers = tenants.length ? (await client.query(
      `WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS day)
       SELECT mr.tenant_id, mr.project_id, mr.id AS target_id, 'material' AS kind,
              mr.payload->>'title' AS title, mr.payload->>'dueDate' AS due_date,
              coalesce(owner.name, coordinator.name, '企业负责人') AS owner_name,
              coalesce(owner.email::text, coordinator.email::text, '') AS owner_email
       FROM portal_project_records mr CROSS JOIN today
       LEFT JOIN users owner ON owner.id::text = mr.payload->>'assigneeUserId' AND owner.is_active AND owner.archived_at IS NULL
       LEFT JOIN LATERAL (
         SELECT u.name, u.email FROM tenant_memberships m JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = mr.tenant_id AND m.is_active AND m.archived_at IS NULL
           AND u.is_active AND u.archived_at IS NULL AND m.roles && ARRAY['customer_admin','customer_owner']::text[]
         ORDER BY CASE WHEN 'customer_owner' = ANY(m.roles) THEN 0 ELSE 1 END, m.created_at LIMIT 1
       ) coordinator ON true
       WHERE mr.tenant_id = ANY($1::uuid[]) AND mr.kind = 'material_request'
         AND mr.payload->>'dueDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
         AND (mr.payload->>'dueDate')::date <= today.day + 7
         AND mr.payload->>'dataItemCode' NOT IN ('SCOPE_DOCUMENTS','UNFILED_DOCUMENTS')
         AND NOT EXISTS (SELECT 1 FROM portal_evidence e WHERE e.material_request_id = mr.id AND e.status = 'STORED')
       UNION ALL
       SELECT q.tenant_id, q.project_id, q.id AS target_id, 'quarter_pack' AS kind,
              i.name || ' · Q' || q.quarter::text || ' 季度资料包' AS title, q.due_date::text AS due_date,
              coalesce(coordinator.name, '企业负责人') AS owner_name,
              coalesce(coordinator.email::text, '') AS owner_email
       FROM cbam_quarter_packages q JOIN cbam_importers i ON i.id = q.importer_id AND i.tenant_id = q.tenant_id
       CROSS JOIN today
       LEFT JOIN LATERAL (
         SELECT u.name, u.email FROM tenant_memberships m JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = q.tenant_id AND m.is_active AND m.archived_at IS NULL
           AND u.is_active AND u.archived_at IS NULL AND m.roles && ARRAY['customer_admin','customer_owner']::text[]
         ORDER BY CASE WHEN 'customer_owner' = ANY(m.roles) THEN 0 ELSE 1 END, m.created_at LIMIT 1
       ) coordinator ON true
       WHERE q.tenant_id = ANY($1::uuid[]) AND q.due_date <= today.day + 7
         AND NOT EXISTS (SELECT 1 FROM cbam_quarter_export_pack_versions v WHERE v.package_id = q.id)
       ORDER BY due_date, title`, [tenants.map((row) => row.id)],
    )).rows : [];
    const experts = (await client.query(
      `SELECT DISTINCT u.id, u.name, u.email, u.is_active AND m.is_active AS active FROM users u JOIN tenant_memberships m ON m.user_id = u.id AND 'expert' = ANY(m.roles) AND m.archived_at IS NULL
       WHERE u.archived_at IS NULL ORDER BY u.name`,
    )).rows.map((row) => ({ userId: row.id, name: row.name, email: row.email, active: row.active }));
    const reviewers = (await client.query(
      `SELECT DISTINCT u.id, u.name, u.email, u.is_active AND m.is_active AS active FROM users u JOIN tenant_memberships m ON m.user_id = u.id AND 'reviewer' = ANY(m.roles) AND m.archived_at IS NULL
       WHERE u.archived_at IS NULL ORDER BY u.name`,
    )).rows.map((row) => ({ userId: row.id, name: row.name, email: row.email, active: row.active }));
    const now = Date.now();
    return {
      customers: tenants.map((tenant) => ({
        tenantId: tenant.id, name: tenant.name, createdAt: tenant.created_at, admins: tenant.admins || [], memberCount: tenant.member_count, leadId: tenant.lead_id || null,
        projects: projects.filter((row) => row.tenant_id === tenant.id).map((row) => {
          const stage = stageOf(row);
          const last = row.last_activity ? new Date(row.last_activity) : null;
          return { projectId: row.id, year: String(row.service_year), stage, stageId: STAGES[stage][0], stageTitle: STAGES[stage][1], waitingOn: STAGES[stage][2],
            lastActivity: last, idleDays: last ? Math.floor((now - last.getTime()) / 86400000) : null,
            deadlines: { overdueMaterials: row.material_overdue, soonMaterials: row.material_soon,
              overduePacks: row.pack_overdue, soonPacks: row.pack_soon },
            blockers: blockers.filter((item) => item.tenant_id === tenant.id && item.project_id === row.id)
              .map((item) => ({ targetId: item.target_id, kind: item.kind, title: item.title, dueDate: item.due_date,
                ownerName: item.owner_name, ownerEmail: item.owner_email,
                blocks: item.kind === 'material' ? '材料收集与数据核对；快照覆盖需复核' : '该进口商的季度资料包生成与交付',
                nextAction: item.kind === 'material' ? '由责任人上传材料并核对数据' : '由企业负责人生成季度资料包并完成交付' })),
            experts: row.experts || [], reviewers: row.reviewers || [] };
        }),
      })),
      experts,
      reviewers,
      canManageStaff: staff.roles.includes("admin"),
    };
  }, options);
}

// A new customer: the enterprise and its administrator, who sets a password through a link.
async function createCustomer(staff, { tenantName, adminEmail, adminName, leadId = null, requestId = null } = {}, options = {}) {
  const name = clean(tenantName, 120);
  const email = clean(adminEmail, 254).toLowerCase();
  const person = clean(adminName, 60);
  if (name.length < 2 || !EMAIL.test(email) || !person) throw fail("VALIDATION_FAILED", 400, "请填写企业全称、管理员姓名和邮箱");
  if (leadId !== null && leadId !== undefined && !/^[A-Za-z0-9-]{4,64}$/.test(String(leadId))) throw fail("VALIDATION_FAILED", 400, "线索编号不正确");
  return withTransaction(async (client) => {
    // Opened from a lead: the lead must exist, be real and not yet opened.
    const lead = leadId ? (await client.query(
      "SELECT id, public_id, converted_tenant_id FROM leads WHERE public_id = $1 AND NOT is_demo AND deleted_at IS NULL FOR UPDATE", [String(leadId)],
    )).rows[0] : null;
    if (leadId && !lead) throw fail("RESOURCE_NOT_FOUND", 404, "线索不存在");
    if (lead?.converted_tenant_id) throw fail("CONFLICT", 409, "这条线索已开通为客户");
    if ((await client.query("SELECT 1 FROM tenants WHERE name = $1 AND NOT is_demo AND archived_at IS NULL", [name])).rowCount) throw fail("CONFLICT", 409, "已有同名企业");
    const existing = (await client.query("SELECT id, password_hash <> $2 AS has_password FROM users WHERE email = $1 AND archived_at IS NULL", [email, UNUSABLE])).rows[0];
    if (existing && (await client.query("SELECT 1 FROM tenant_memberships WHERE user_id = $1 AND roles && $2::text[]", [existing.id, STAFF_ROLES])).rowCount) {
      throw fail("VALIDATION_FAILED", 400, "该邮箱属于 Lumino 员工");
    }
    const slug = `c-${crypto.randomBytes(5).toString("hex")}`;
    const tenant = (await client.query("INSERT INTO tenants (slug, name, is_demo) VALUES ($1, $2, false) RETURNING id", [slug, name])).rows[0];
    const user = existing || (await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id", [email, UNUSABLE, person])).rows[0];
    await client.query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, ARRAY['customer_admin'])", [tenant.id, user.id]);
    const link = existing?.has_password ? null : await issueLink(client, { tenantId: tenant.id, userId: user.id, purpose: "ONBOARD", createdBy: staff.userId });
    if (lead) {
      await client.query(
        `UPDATE leads SET status = 'converted', converted_tenant_id = $2, converted_at = now(), updated_at = now(), revision = revision + 1,
           notes = notes || jsonb_build_array(jsonb_build_object('at', now(), 'byUserId', $3::uuid, 'byEmail', $4::text, 'text', $5::text)) WHERE id = $1`,
        [lead.id, tenant.id, staff.userId || null, staff.email || null, `已开通为客户：${name}`],
      );
    }
    await audit(client, tenant.id, staff, "ops.customer.create", "tenant", tenant.id, { adminEmail: email, leadId: lead?.public_id || null, requestId });
    return { tenantId: tenant.id, userId: user.id, link, existingAccount: Boolean(existing?.has_password) };
  }, options);
}

// A fresh link for a customer administrator who has not set a password or lost it.
async function reissueAdminLink(staff, { tenantId, userId, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(tenantId || "")) || !UUID.test(String(userId || ""))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `SELECT u.password_hash = $3 AS pending FROM tenant_memberships m JOIN users u ON u.id = m.user_id JOIN tenants t ON t.id = m.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE m.tenant_id = $1 AND m.user_id = $2 AND 'customer_admin' = ANY(m.roles) AND m.is_active AND m.archived_at IS NULL`, [tenantId, userId, UNUSABLE],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "没有这个企业管理员");
    const link = await issueLink(client, { tenantId, userId, purpose: row.pending ? "ONBOARD" : "RESET", createdBy: staff.userId });
    await audit(client, tenantId, staff, "ops.customer.admin_link", "user", userId, { purpose: row.pending ? "ONBOARD" : "RESET", requestId });
    return { link };
  }, options);
}

// Assign or change the expert of a project; without an expert, revoke.
async function setProjectExpert(staff, { projectId, expertUserId = null, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(projectId || "")) || (expertUserId && !UUID.test(String(expertUserId)))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    const project = (await client.query(
      `SELECT p.id, p.tenant_id FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL WHERE p.id = $1 FOR UPDATE OF p`, [projectId],
    )).rows[0];
    if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在");
    if (expertUserId && !(await client.query(
      `SELECT 1 FROM users u JOIN tenant_memberships m ON m.user_id = u.id AND 'expert' = ANY(m.roles) AND m.is_active AND m.archived_at IS NULL
       WHERE u.id = $1 AND u.is_active AND u.archived_at IS NULL`, [expertUserId],
    )).rowCount) throw fail("VALIDATION_FAILED", 400, "该专家账号不可用");
    const revoked = (await client.query(
      `UPDATE service_assignments SET revoked_at = now() WHERE project_id = $1 AND role = 'EXPERT' AND revoked_at IS NULL AND staff_user_id IS DISTINCT FROM $2 RETURNING staff_user_id`,
      [projectId, expertUserId],
    )).rows.map((row) => row.staff_user_id);
    let assigned = false;
    if (expertUserId) {
      assigned = Boolean((await client.query(
        `INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by) VALUES ($1, $2, $3, 'EXPERT', $4)
         ON CONFLICT (project_id, staff_user_id, role) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
        [project.tenant_id, projectId, expertUserId, clean(staff.email || "ops", 200)],
      )).rowCount);
    }
    await audit(client, project.tenant_id, staff, expertUserId ? "portal.service.assign" : "portal.service.revoke", "portal_annual_project", projectId,
      { role: "EXPERT", expertUserId, revoked, requestId });
    return { projectId, assigned, revoked: revoked.length };
  }, options);
}

async function setProjectReviewer(staff, { projectId, reviewerUserId = null, requestId = null } = {}, options = {}) {
  if (!staff?.roles?.some((role) => OPS_ROLES.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "由运营指派复核人");
  if (!UUID.test(String(projectId || "")) || (reviewerUserId && !UUID.test(String(reviewerUserId)))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    const project = (await client.query(
      `SELECT p.id, p.tenant_id FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL WHERE p.id = $1 FOR UPDATE OF p`, [projectId],
    )).rows[0];
    if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在");
    if (reviewerUserId && !(await client.query(
      `SELECT 1 FROM users u JOIN tenant_memberships m ON m.user_id = u.id AND 'reviewer' = ANY(m.roles) AND m.is_active AND m.archived_at IS NULL
       WHERE u.id = $1 AND u.is_active AND u.archived_at IS NULL`, [reviewerUserId],
    )).rowCount) throw fail("VALIDATION_FAILED", 400, "该复核人账号不可用");
    const revoked = (await client.query(
      `UPDATE service_assignments SET revoked_at = now() WHERE project_id = $1 AND role = 'REVIEWER' AND revoked_at IS NULL AND staff_user_id IS DISTINCT FROM $2 RETURNING staff_user_id`,
      [projectId, reviewerUserId],
    )).rows.map((row) => row.staff_user_id);
    let assigned = false;
    if (reviewerUserId) assigned = Boolean((await client.query(
      `INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by) VALUES ($1,$2,$3,'REVIEWER',$4)
       ON CONFLICT (project_id, staff_user_id, role) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
      [project.tenant_id, projectId, reviewerUserId, clean(staff.email || "ops", 200)],
    )).rowCount);
    await audit(client, project.tenant_id, staff, reviewerUserId ? "portal.service.assign" : "portal.service.revoke", "portal_annual_project", projectId,
      { role: "REVIEWER", reviewerUserId, revoked, requestId });
    return { projectId, assigned, revoked: revoked.length };
  }, options);
}

// Admins only: an expert who leaves can no longer sign in; their projects need a new expert.
async function setExpertActive(staff, { userId, active, requestId = null } = {}, options = {}) {
  if (!staff.roles.includes("admin")) throw fail("CAPABILITY_FORBIDDEN", 403, "由 Lumino 管理员停用员工账号");
  if (!UUID.test(String(userId || "")) || typeof active !== "boolean") throw fail("VALIDATION_FAILED", 400, "标识不正确");
  if (userId === staff.userId) throw fail("VALIDATION_FAILED", 400, "不能停用自己");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `UPDATE tenant_memberships SET is_active = $2, updated_at = now(), revision = revision + 1 WHERE user_id = $1 AND 'expert' = ANY(roles) AND archived_at IS NULL RETURNING tenant_id`,
      [userId, active],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "没有这个专家账号");
    if (!active) await client.query("UPDATE staff_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    const open = (await client.query("SELECT count(*)::int AS n FROM service_assignments WHERE staff_user_id = $1 AND revoked_at IS NULL", [userId])).rows[0].n;
    await audit(client, row.tenant_id, staff, active ? "ops.staff.enable" : "ops.staff.disable", "user", userId, { requestId });
    return { userId, active, openAssignments: open };
  }, options);
}

// What the public advisor brings in: questions, clicks to the contact page, topics, and
// the leads it produced (and how many became customers). Counts only.
async function advisorSummary(staff, options = {}) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => {
    const ready = (await client.query("SELECT to_regclass('advisor_events') IS NOT NULL AS ready")).rows[0].ready;
    const windows = {};
    for (const days of [7, 30]) {
      const events = ready ? (await client.query(
        `SELECT count(*) FILTER (WHERE kind = 'request')::int AS questions,
                count(*) FILTER (WHERE kind = 'cta' AND cta_type = 'contact')::int AS contact_clicks,
                count(*) FILTER (WHERE kind = 'request' AND (NOT ok OR model_failed))::int AS failures
         FROM advisor_events WHERE created_at > now() - make_interval(days => $1)`, [days],
      )).rows[0] : { questions: 0, contact_clicks: 0, failures: 0 };
      const leads = (await client.query(
        `SELECT count(*)::int AS leads, count(converted_tenant_id)::int AS converted FROM leads
         WHERE NOT is_demo AND deleted_at IS NULL AND (source LIKE 'advisor%' OR source LIKE 'homepage-advisor%') AND created_at > now() - make_interval(days => $1)`, [days],
      )).rows[0];
      windows[days] = { ...events, ...leads };
    }
    const topics = ready ? (await client.query(
      `SELECT topic_id, count(*)::int AS n FROM advisor_events WHERE kind = 'client' AND topic_id IS NOT NULL AND created_at > now() - interval '30 days'
       GROUP BY topic_id ORDER BY n DESC LIMIT 6`,
    )).rows : [];
    return { last7: windows[7], last30: windows[30], topics: topics.map((row) => ({ topicId: row.topic_id, count: row.n })), recording: ready };
  }, options);
}

module.exports = { advisorSummary, resolveOpsSession, listCustomers, createCustomer, reissueAdminLink, setProjectExpert, setProjectReviewer, setExpertActive, OPS_STAGES: STAGES, opsStageOf: stageOf };
