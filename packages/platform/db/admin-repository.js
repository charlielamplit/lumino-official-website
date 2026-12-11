"use strict";

// Lumino platform administration. The admin role is the platform super-administrator:
// it manages Lumino staff accounts (and, in later slices, enterprises, logs and system
// state). Every change is recorded in audit_events.
const { OCR_CODES } = require("../evidence-ocr.js");
const { withClient, withTransaction } = require("./pool");
const { ensureDefaultTenant } = require("./identity-repository");
const { issueLink, UNUSABLE } = require("./members-repository");

const STAFF_ROLES = ["admin", "ops", "expert", "reviewer", "sales"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const CUSTOMER_ROLES = ["customer_admin", "customer_owner", "customer_contrib", "customer_approver"];

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}
const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function requireAdmin(staff) {
  if (!staff?.userId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!staff.roles?.includes("admin")) throw fail("CAPABILITY_FORBIDDEN", 403, "只有 Lumino 管理员可以操作");
}

// Roles in a fixed order; the first is the one a person lands in after signing in.
function normalizeRoles(roles) {
  const list = [...new Set((Array.isArray(roles) ? roles : []).map(String))];
  if (!list.length || list.some((role) => !STAFF_ROLES.includes(role))) throw fail("VALIDATION_FAILED", 400, "请选择至少一个角色");
  return STAFF_ROLES.filter((role) => list.includes(role));
}

async function audit(client, tenantId, staff, action, entityId, payload) {
  await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1, $2, $3, $4, 'user', $5, $6::jsonb)`,
    [tenantId, staff.userId, staff.email || null, action, String(entityId), JSON.stringify(payload || {})],
  );
}

async function staffMembership(client, userId) {
  const tenant = await ensureDefaultTenant(client);
  const row = (await client.query(
    `SELECT m.roles, m.is_active, u.email, u.name FROM tenant_memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.archived_at IS NULL AND m.roles && $3::text[] FOR UPDATE OF m`,
    [tenant.id, userId, STAFF_ROLES],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "没有这个员工账号");
  return { tenant, row };
}

async function listStaff(staff, options = {}) {
  requireAdmin(staff);
  return withClient(async (client) => {
    const tenant = await ensureDefaultTenant(client);
    return (await client.query(
      `SELECT u.id, u.email, u.name, m.roles, m.is_active AND u.is_active AS active, u.password_hash = $3 AS pending,
              (SELECT max(created_at) FROM staff_sessions s WHERE s.user_id = u.id) AS last_login,
              (SELECT count(*)::int FROM service_assignments a WHERE a.staff_user_id = u.id AND a.revoked_at IS NULL) AS assignments
       FROM tenant_memberships m JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.archived_at IS NULL AND u.archived_at IS NULL AND m.roles && $2::text[]
       ORDER BY m.is_active DESC, u.name, u.email`,
      [tenant.id, STAFF_ROLES, UNUSABLE],
    )).rows.map((row) => ({ userId: row.id, email: row.email, name: row.name, roles: STAFF_ROLES.filter((role) => row.roles.includes(role)),
      active: row.active, pending: row.pending, lastLogin: row.last_login, assignments: row.assignments, self: row.id === staff.userId }));
  }, options);
}

// A new colleague: no password yet; the link lets them set one (72 hours).
async function createStaff(staff, { email, name, roles, requestId = null } = {}, options = {}) {
  requireAdmin(staff);
  const address = clean(email, 254).toLowerCase();
  const person = clean(name, 60);
  if (!EMAIL.test(address) || !person) throw fail("VALIDATION_FAILED", 400, "请填写姓名和工作邮箱");
  const list = normalizeRoles(roles);
  return withTransaction(async (client) => {
    const tenant = await ensureDefaultTenant(client);
    const existing = (await client.query("SELECT id FROM users WHERE email = $1 AND archived_at IS NULL", [address])).rows[0];
    if (existing && (await client.query("SELECT 1 FROM tenant_memberships WHERE user_id = $1 AND roles && $2::text[] AND archived_at IS NULL", [existing.id, CUSTOMER_ROLES])).rowCount) {
      throw fail("VALIDATION_FAILED", 400, "这个邮箱是客户账号，不能作为员工账号");
    }
    if (existing && (await client.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND archived_at IS NULL", [tenant.id, existing.id])).rowCount) {
      throw fail("CONFLICT", 409, "这个员工账号已存在");
    }
    const user = existing || (await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id", [address, UNUSABLE, person])).rows[0];
    await client.query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3::text[])", [tenant.id, user.id, list]);
    const link = await issueLink(client, { tenantId: tenant.id, userId: user.id, purpose: "ONBOARD", createdBy: staff.userId });
    await audit(client, tenant.id, staff, "admin.staff.create", user.id, { email: address, roles: list, requestId });
    return { userId: user.id, link };
  }, options);
}

async function setStaffRoles(staff, { userId, roles, requestId = null } = {}, options = {}) {
  requireAdmin(staff);
  if (!UUID.test(String(userId || ""))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  const list = normalizeRoles(roles);
  if (userId === staff.userId && !list.includes("admin")) throw fail("VALIDATION_FAILED", 400, "不能去掉自己的管理员角色");
  return withTransaction(async (client) => {
    const { tenant, row } = await staffMembership(client, userId);
    await client.query("UPDATE tenant_memberships SET roles = $3::text[], updated_at = now(), revision = revision + 1 WHERE tenant_id = $1 AND user_id = $2", [tenant.id, userId, list]);
    // A role taken away must not linger in an open session.
    if (row.roles.some((role) => !list.includes(role))) await client.query("UPDATE staff_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    const open = list.includes("expert") ? 0 : (await client.query("SELECT count(*)::int AS n FROM service_assignments WHERE staff_user_id = $1 AND revoked_at IS NULL", [userId])).rows[0].n;
    await audit(client, tenant.id, staff, "admin.staff.roles", userId, { from: row.roles, to: list, requestId });
    return { userId, roles: list, openAssignmentsWithoutExpertRole: open };
  }, options);
}

async function setStaffActive(staff, { userId, active, requestId = null } = {}, options = {}) {
  requireAdmin(staff);
  if (!UUID.test(String(userId || "")) || typeof active !== "boolean") throw fail("VALIDATION_FAILED", 400, "标识不正确");
  if (userId === staff.userId) throw fail("VALIDATION_FAILED", 400, "不能停用自己");
  return withTransaction(async (client) => {
    const { tenant } = await staffMembership(client, userId);
    await client.query("UPDATE tenant_memberships SET is_active = $3, updated_at = now(), revision = revision + 1 WHERE tenant_id = $1 AND user_id = $2", [tenant.id, userId, active]);
    if (!active) await client.query("UPDATE staff_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    const open = (await client.query("SELECT count(*)::int AS n FROM service_assignments WHERE staff_user_id = $1 AND revoked_at IS NULL", [userId])).rows[0].n;
    await audit(client, tenant.id, staff, active ? "admin.staff.enable" : "admin.staff.disable", userId, { requestId });
    return { userId, active, openAssignments: open };
  }, options);
}

// A forgotten password or a link that ran out: a fresh one-time link.
async function reissueStaffLink(staff, { userId, requestId = null } = {}, options = {}) {
  requireAdmin(staff);
  if (!UUID.test(String(userId || ""))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    const { tenant, row } = await staffMembership(client, userId);
    if (!row.is_active) throw fail("VALIDATION_FAILED", 400, "账号已停用，请先恢复");
    const pending = (await client.query("SELECT password_hash = $2 AS pending FROM users WHERE id = $1", [userId, UNUSABLE])).rows[0].pending;
    const link = await issueLink(client, { tenantId: tenant.id, userId, purpose: pending ? "ONBOARD" : "RESET", createdBy: staff.userId });
    await audit(client, tenant.id, staff, "admin.staff.link", userId, { purpose: pending ? "ONBOARD" : "RESET", requestId });
    return { link };
  }, options);
}

// ——— Enterprises ———
async function tenantAudit(client, tenantId, staff, action, payload) {
  await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1::uuid, $2, $3, $4, 'tenant', $1::text, $5::jsonb)`,
    [tenantId, staff.userId, staff.email || null, action, JSON.stringify(payload || {})],
  );
}

async function customerTenant(client, tenantId) {
  if (!UUID.test(String(tenantId || ""))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  const lumino = await ensureDefaultTenant(client);
  const row = (await client.query("SELECT id, name, archived_at, agent_enabled FROM tenants WHERE id = $1 AND id <> $2 AND NOT is_demo FOR UPDATE", [tenantId, lumino.id])).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "没有这个企业");
  return row;
}

async function listTenants(staff, options = {}) {
  requireAdmin(staff);
  return withClient(async (client) => {
    const lumino = await ensureDefaultTenant(client);
    const rows = (await client.query(
      `SELECT t.id, t.name, t.slug, t.created_at, t.archived_at, t.agent_enabled,
              (SELECT count(*)::int FROM tenant_memberships m WHERE m.tenant_id = t.id AND m.is_active AND m.archived_at IS NULL) AS members,
              (SELECT count(*)::int FROM portal_annual_projects p WHERE p.tenant_id = t.id) AS projects,
              (SELECT max(created_at) FROM audit_events a WHERE a.tenant_id = t.id) AS last_activity
       FROM tenants t WHERE NOT t.is_demo AND t.id <> $1 ORDER BY t.archived_at NULLS FIRST, t.name`, [lumino.id],
    )).rows;
    const admins = (await client.query(
      `SELECT m.tenant_id, u.id, u.name, u.email, m.is_active AS active, u.password_hash = $1 AS pending
       FROM tenant_memberships m JOIN users u ON u.id = m.user_id
       WHERE 'customer_admin' = ANY(m.roles) AND m.archived_at IS NULL AND u.archived_at IS NULL ORDER BY m.created_at`, [UNUSABLE],
    )).rows;
    return rows.map((row) => ({ tenantId: row.id, name: row.name, slug: row.slug, createdAt: row.created_at, suspended: Boolean(row.archived_at), agentEnabled: row.agent_enabled,
      members: row.members, projects: row.projects, lastActivity: row.last_activity,
      admins: admins.filter((item) => item.tenant_id === row.id).map((item) => ({ userId: item.id, name: item.name, email: item.email, active: item.active, pending: item.pending })) }));
  }, options);
}

// Suspended: nobody of the enterprise can sign in; its data stays. Restoring brings it back.
async function setTenantActive(staff, { tenantId, active, requestId = null } = {}, options = {}) {
  requireAdmin(staff);
  if (typeof active !== "boolean") throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    await customerTenant(client, tenantId);
    await client.query(`UPDATE tenants SET archived_at = ${active ? "NULL" : "now()"}, updated_at = now() WHERE id = $1`, [tenantId]);
    if (!active) await client.query("UPDATE portal_sessions SET revoked_at = now() WHERE tenant_id = $1 AND revoked_at IS NULL", [tenantId]);
    await tenantAudit(client, tenantId, staff, active ? "admin.tenant.restore" : "admin.tenant.suspend", { requestId });
    return { tenantId, suspended: !active };
  }, options);
}

// Whether the Agent reads this enterprise's documents (the server-wide switch still applies).
async function setTenantAgent(staff, { tenantId, enabled, requestId = null } = {}, options = {}) {
  requireAdmin(staff);
  if (typeof enabled !== "boolean") throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    await customerTenant(client, tenantId);
    await client.query("UPDATE tenants SET agent_enabled = $2, updated_at = now() WHERE id = $1", [tenantId, enabled]);
    await tenantAudit(client, tenantId, staff, enabled ? "admin.tenant.agent_on" : "admin.tenant.agent_off", { requestId });
    return { tenantId, agentEnabled: enabled };
  }, options);
}

// A new administrator for an enterprise (the contact left, or a second one is needed);
// the previous one can be disabled in the same step. At least one active admin remains.
async function replaceTenantAdmin(staff, { tenantId, email, name, disableUserId = null, requestId = null } = {}, options = {}) {
  requireAdmin(staff);
  const address = clean(email, 254).toLowerCase();
  const person = clean(name, 60);
  if (!EMAIL.test(address) || !person) throw fail("VALIDATION_FAILED", 400, "请填写新管理员的姓名和邮箱");
  if (disableUserId && !UUID.test(String(disableUserId))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    await customerTenant(client, tenantId);
    const existing = (await client.query("SELECT id, password_hash <> $2 AS has_password FROM users WHERE email = $1 AND archived_at IS NULL", [address, UNUSABLE])).rows[0];
    if (existing && (await client.query("SELECT 1 FROM tenant_memberships WHERE user_id = $1 AND roles && $2::text[] AND archived_at IS NULL", [existing.id, STAFF_ROLES])).rowCount) {
      throw fail("VALIDATION_FAILED", 400, "该邮箱属于 Lumino 员工");
    }
    const user = existing || (await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id", [address, UNUSABLE, person])).rows[0];
    const member = (await client.query("SELECT roles FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND archived_at IS NULL FOR UPDATE", [tenantId, user.id])).rows[0];
    if (member) {
      await client.query(`UPDATE tenant_memberships SET roles = (SELECT array_agg(DISTINCT r) FROM unnest(roles || ARRAY['customer_admin']) r), is_active = true, updated_at = now(), revision = revision + 1
        WHERE tenant_id = $1 AND user_id = $2`, [tenantId, user.id]);
    } else {
      await client.query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, ARRAY['customer_admin'])", [tenantId, user.id]);
    }
    if (disableUserId) {
      if (disableUserId === user.id) throw fail("VALIDATION_FAILED", 400, "新旧管理员是同一个人");
      const old = (await client.query("UPDATE tenant_memberships SET is_active = false, updated_at = now(), revision = revision + 1 WHERE tenant_id = $1 AND user_id = $2 AND archived_at IS NULL RETURNING user_id", [tenantId, disableUserId])).rows[0];
      if (!old) throw fail("RESOURCE_NOT_FOUND", 404, "原管理员不在这个企业");
      await client.query("UPDATE portal_sessions SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL", [tenantId, disableUserId]);
    }
    const link = existing?.has_password ? null : await issueLink(client, { tenantId, userId: user.id, purpose: "ONBOARD", createdBy: staff.userId });
    await tenantAudit(client, tenantId, staff, "admin.tenant.admin_replace", { newAdminEmail: address, disabledUserId: disableUserId, requestId });
    return { tenantId, userId: user.id, link, existingAccount: Boolean(existing?.has_password) };
  }, options);
}

// ——— Support: a read-only look at an enterprise, and the operations log ———
const OPS_ROLES = ["ops", "admin"];

// Who in Lumino opened which enterprise is recorded; the session-like object only reads.
async function supportSession(staff, { tenantId, requestId = null } = {}, options = {}) {
  if (!staff?.roles?.some((role) => OPS_ROLES.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "由 Lumino 运营或管理员查看");
  return withTransaction(async (client) => {
    if (!UUID.test(String(tenantId || ""))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
    const lumino = await ensureDefaultTenant(client);
    const tenant = (await client.query("SELECT id, name, slug, agent_enabled, archived_at FROM tenants WHERE id = $1 AND id <> $2 AND NOT is_demo", [tenantId, lumino.id])).rows[0];
    if (!tenant) throw fail("RESOURCE_NOT_FOUND", 404, "没有这个企业");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1::uuid, $2, $3, 'ops.tenant.view', 'tenant', $1::text, $4::jsonb)`,
      [tenant.id, staff.userId, staff.email || null, JSON.stringify({ requestId })],
    );
    // Reads go through the customer's own read paths, as the enterprise administrator sees them
    // (those paths check membership); only GET reads use this object, never a change.
    const reader = (await client.query(
      `SELECT m.user_id, m.roles FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.archived_at IS NULL
       WHERE m.tenant_id = $1 AND m.is_active AND m.archived_at IS NULL AND m.roles && $2::text[]
       ORDER BY ('customer_admin' = ANY(m.roles)) DESC, m.created_at LIMIT 1`, [tenant.id, CUSTOMER_ROLES],
    )).rows[0];
    if (!reader) throw fail("RESOURCE_NOT_FOUND", 404, "这个企业没有在用的成员，无法查看");
    return { userId: reader.user_id, email: null, tenantId: tenant.id, tenantSlug: tenant.slug, tenantName: tenant.name, isDemo: false,
      agentEnabled: tenant.agent_enabled, suspended: Boolean(tenant.archived_at), roles: reader.roles, readOnly: true, viewedBy: staff.userId };
  }, options);
}

async function supportMembers(staff, { tenantId } = {}, options = {}) {
  if (!staff?.roles?.some((role) => OPS_ROLES.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "由 Lumino 运营或管理员查看");
  return withClient(async (client) => (await client.query(
    `SELECT u.name, u.email, m.roles, m.is_active AND u.is_active AS active, u.password_hash = $3 AS pending,
            (SELECT max(created_at) FROM portal_sessions s WHERE s.user_id = u.id AND s.tenant_id = m.tenant_id) AS last_login
     FROM tenant_memberships m JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = $1 AND m.archived_at IS NULL AND m.roles && $2::text[] ORDER BY m.created_at`,
    [tenantId, CUSTOMER_ROLES, UNUSABLE],
  )).rows.map((row) => ({ name: row.name, email: row.email, roles: row.roles, active: row.active, pending: row.pending, lastLogin: row.last_login })), options);
}

// The operations log. Administrators search everything; operations see one enterprise at a time.
async function auditLog(staff, { tenantId = null, actor = "", action = "", from = null, to = null, limit = 200 } = {}, options = {}) {
  const isAdmin = staff?.roles?.includes("admin");
  if (!isAdmin && !(staff?.roles?.includes("ops") && tenantId)) throw fail("CAPABILITY_FORBIDDEN", 403, "只有 Lumino 管理员可以查看全部操作日志");
  if (tenantId && !UUID.test(String(tenantId))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if ((from && !day.test(from)) || (to && !day.test(to))) throw fail("VALIDATION_FAILED", 400, "日期格式不正确");
  const max = Math.min(Math.max(Number(limit) || 200, 1), 500);
  return withClient(async (client) => (await client.query(
    `SELECT a.created_at, a.action, a.entity_type, a.entity_id, a.payload, a.actor_email_snapshot AS actor_email,
            u.name AS actor_name, t.name AS tenant_name, a.tenant_id
     FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id LEFT JOIN tenants t ON t.id = a.tenant_id
     WHERE ($1::uuid IS NULL OR a.tenant_id = $1) AND ($2 = '' OR a.actor_email_snapshot ILIKE '%' || $2 || '%' OR u.name ILIKE '%' || $2 || '%')
       AND ($3 = '' OR a.action ILIKE $3 || '%') AND ($4::date IS NULL OR a.created_at >= $4::date) AND ($5::date IS NULL OR a.created_at < $5::date + 1)
     ORDER BY a.created_at DESC LIMIT $6`,
    [tenantId || null, clean(actor, 120), clean(action, 80), from || null, to || null, max],
  )).rows.map((row) => ({ at: row.created_at, action: row.action, entityType: row.entity_type, entityId: row.entity_id,
    actor: row.actor_name || row.actor_email || "系统", actorEmail: row.actor_email, tenant: row.tenant_name, tenantId: row.tenant_id,
    detail: Object.fromEntries(Object.entries(row.payload || {}).filter(([key]) => key !== "requestId").slice(0, 6)) })), options);
}

// ——— System state: background work (security scan, parsing, Agent reading, lead notices) ———
const STAGES = {
  scan: { table: "evidence_processing_jobs", extra: "AND j.stage = 'SCAN'", ok: ["CLEAN"], bad: ["FAILED", "REJECTED"], label: "安全检查" },
  parse: { table: "evidence_parse_jobs", extra: "", ok: ["SUCCEEDED"], bad: ["FAILED", "NEEDS_MANUAL_REVIEW"], label: "解析" },
  extract: { table: "extraction_jobs", extra: "", ok: ["SUCCEEDED"], bad: ["FAILED", "NEEDS_MANUAL_REVIEW"], label: "Agent 读取" },
};

async function systemStatus(staff, options = {}) {
  if (!staff?.roles?.some((role) => OPS_ROLES.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "由 Lumino 运营或管理员查看");
  return withClient(async (client) => {
    const stages = {};
    for (const [key, stage] of Object.entries(STAGES)) {
      const counts = Object.fromEntries((await client.query(
        `SELECT j.status, count(*)::int AS n FROM ${stage.table} j WHERE j.created_at > now() - interval '7 days' ${stage.extra} GROUP BY j.status`,
      )).rows.map((row) => [row.status, row.n]));
      const waiting = (await client.query(
        `SELECT count(*)::int AS n, min(j.created_at) AS oldest FROM ${stage.table} j WHERE j.status IN ('QUEUED', 'RUNNING') ${stage.extra}`,
      )).rows[0];
      const last = (await client.query(`SELECT max(j.finished_at) AS at FROM ${stage.table} j WHERE j.finished_at IS NOT NULL ${stage.extra}`)).rows[0].at;
      const problems = (await client.query(
        `SELECT j.id, j.status, j.error_code, j.attempts, coalesce(j.finished_at, j.updated_at) AS at, e.filename, t.name AS tenant
         FROM ${stage.table} j JOIN portal_evidence e ON e.id = j.evidence_id JOIN tenants t ON t.id = j.tenant_id
         WHERE j.status = ANY($1::text[]) AND j.created_at > now() - interval '7 days' AND NOT t.is_demo ${stage.extra}
         ORDER BY coalesce(j.finished_at, j.updated_at) DESC LIMIT 30`, [stage.bad],
      )).rows.map((row) => ({ jobId: row.id, status: row.status, errorCode: row.error_code, attempts: row.attempts, at: row.at, filename: row.filename, tenant: row.tenant }));
      stages[key] = { label: stage.label, counts, waiting: waiting.n, oldestWaiting: waiting.oldest, lastFinished: last, problems };
    }
    const outbox = Object.fromEntries((await client.query(
      "SELECT status, count(*)::int AS n FROM outbox_events WHERE created_at > now() - interval '7 days' GROUP BY status",
    )).rows.map((row) => [row.status, row.n]));
    return { stages, outbox, at: new Date().toISOString() };
  }, options);
}

// A failed job back in the queue (not a tampered one). A picture or scan that went to a person
// may be tried again once text recognition is on.
async function retryJob(staff, { stage, jobId, requestId = null } = {}, options = {}) {
  if (!staff?.roles?.some((role) => OPS_ROLES.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "由 Lumino 运营或管理员操作");
  const target = STAGES[stage];
  if (!target || !UUID.test(String(jobId || ""))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
  return withTransaction(async (client) => {
    const notBefore = stage === "scan" ? "" : ", not_before = now()";
    const row = (await client.query(
      `UPDATE ${target.table} j SET status = 'QUEUED', error_code = NULL, lease_until = NULL, finished_at = NULL, updated_at = now()${notBefore}
       FROM tenants t WHERE j.id = $1 AND t.id = j.tenant_id AND NOT t.is_demo
         AND (j.status = 'FAILED' OR ($2 AND j.status = 'NEEDS_MANUAL_REVIEW' AND j.error_code = ANY($3::text[])))
         AND j.error_code IS DISTINCT FROM 'OBJECT_INTEGRITY_MISMATCH' AND j.error_code IS DISTINCT FROM 'DERIVATIVE_INTEGRITY_MISMATCH' ${target.extra}
       RETURNING j.tenant_id, j.evidence_id`, [jobId, stage === "parse", [...OCR_CODES, "OCR_NO_TEXT"]],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "这个任务不能重试（不是失败状态，或文件校验不一致）");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1, $2, $3, 'ops.job.retry', 'portal_evidence', $4, $5::jsonb)`,
      [row.tenant_id, staff.userId, staff.email || null, String(row.evidence_id), JSON.stringify({ stage, jobId, requestId })],
    );
    return { jobId, stage, status: "QUEUED" };
  }, options);
}

module.exports = { STAFF_ROLES, listStaff, createStaff, setStaffRoles, setStaffActive, reissueStaffLink, listTenants, setTenantActive, setTenantAgent, replaceTenantAdmin, supportSession, supportMembers, auditLog, systemStatus, retryJob };
