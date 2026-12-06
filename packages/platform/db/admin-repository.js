"use strict";

// Lumino platform administration. The admin role is the platform super-administrator:
// it manages Lumino staff accounts (and, in later slices, enterprises, logs and system
// state). Every change is recorded in audit_events.
const { withClient, withTransaction } = require("./pool");
const { ensureDefaultTenant } = require("./identity-repository");
const { issueLink, UNUSABLE } = require("./members-repository");

const STAFF_ROLES = ["admin", "ops", "expert", "sales"];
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

module.exports = { STAFF_ROLES, listStaff, createStaff, setStaffRoles, setStaffActive, reissueStaffLink };
