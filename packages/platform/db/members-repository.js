"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { hashPassword, hashToken } = require("./identity-repository");

// Enterprise members, one-time links to set a password, and Lumino's operations view.
// No e-mail is sent: a link is shown to whoever created it, who passes it on.
const LINK_HOURS = 72;
const MEMBER_ROLES = { customer_contrib: "资料员", customer_approver: "审批人", customer_owner: "负责人", customer_admin: "企业管理员" };
const MANAGE_ROLES = ["customer_admin", "customer_owner"];
const UNUSABLE = "!"; // never matches a scrypt hash: the person sets a password through a link
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}
const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

async function audit(client, tenantId, actor, action, entityId, payload) {
  await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1, $2, $3, $4, 'user', $5, $6::jsonb)`,
    [tenantId, actor?.userId || null, actor?.email || null, action, String(entityId), JSON.stringify(payload || {})],
  );
}

// A fresh link replaces any unused one for the same person and enterprise.
async function issueLink(client, { tenantId, userId, purpose, createdBy }) {
  await client.query("UPDATE account_setup_links SET replaced_at = now() WHERE tenant_id = $1 AND user_id = $2 AND used_at IS NULL AND replaced_at IS NULL", [tenantId, userId]);
  const token = crypto.randomBytes(32).toString("base64url");
  const row = (await client.query(
    `INSERT INTO account_setup_links (tenant_id, user_id, token_hash, purpose, created_by, expires_at) VALUES ($1, $2, $3, $4, $5, now() + make_interval(hours => $6)) RETURNING expires_at`,
    [tenantId, userId, hashToken(token), purpose, createdBy || null, LINK_HOURS],
  )).rows[0];
  return { token, expiresAt: row.expires_at };
}

async function manager(client, session) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const row = (await client.query(
    `SELECT m.roles FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL AND m.roles && $3::text[]`,
    [session.tenantId, session.userId, MANAGE_ROLES],
  )).rows[0];
  if (!row) throw fail("CAPABILITY_FORBIDDEN", 403, "由企业管理员或负责人管理成员");
}

async function listMembers(session, options = {}) {
  return withClient(async (client) => {
    await manager(client, session);
    return (await client.query(
      `SELECT u.id, u.email, u.name, m.roles, m.is_active, m.created_at, u.password_hash = $2 AS pending,
              (SELECT max(created_at) FROM portal_sessions s WHERE s.user_id = u.id AND s.tenant_id = m.tenant_id) AS last_login,
              (SELECT l.expires_at FROM account_setup_links l WHERE l.tenant_id = m.tenant_id AND l.user_id = u.id AND l.used_at IS NULL AND l.replaced_at IS NULL AND l.expires_at > now() ORDER BY l.created_at DESC LIMIT 1) AS link_expires
       FROM tenant_memberships m JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.archived_at IS NULL AND m.roles && $3::text[] ORDER BY m.is_active DESC, m.created_at`,
      [session.tenantId, UNUSABLE, Object.keys(MEMBER_ROLES)],
    )).rows.map((row) => ({ userId: row.id, email: row.email, name: row.name, roles: row.roles, active: row.is_active, pending: row.pending,
      lastLogin: row.last_login, linkExpiresAt: row.link_expires, self: row.id === session.userId }));
  }, options);
}

// An administrator invites a member by e-mail with one role; the link is shown to pass on.
async function inviteMember(session, { email, name, role, requestId = null } = {}, options = {}) {
  const address = clean(email, 254).toLowerCase();
  const who = clean(name, 60);
  if (!EMAIL.test(address) || who.length < 1 || !MEMBER_ROLES[role]) throw fail("VALIDATION_FAILED", 400, "请填写邮箱、姓名并选择角色");
  return withTransaction(async (client) => {
    await manager(client, session);
    const existing = (await client.query("SELECT id, is_active FROM users WHERE email = $1 AND archived_at IS NULL", [address])).rows[0];
    if (existing && (await client.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2", [session.tenantId, existing.id])).rowCount) {
      throw fail("CONFLICT", 409, "该邮箱已是本企业成员");
    }
    // Lumino staff cannot be added to a customer enterprise.
    if (existing && (await client.query("SELECT 1 FROM tenant_memberships WHERE user_id = $1 AND roles && ARRAY['sales','ops','admin','expert']::text[]", [existing.id])).rowCount) {
      throw fail("VALIDATION_FAILED", 400, "该邮箱属于 Lumino 员工");
    }
    const user = existing || (await client.query("INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id, is_active", [address, UNUSABLE, who])).rows[0];
    await client.query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3::text[])", [session.tenantId, user.id, [role]]);
    // Someone who already has a password elsewhere signs in with it; a new person sets one.
    const hasPassword = existing && (await client.query("SELECT password_hash <> $2 AS set FROM users WHERE id = $1", [existing.id, UNUSABLE])).rows[0].set;
    const link = hasPassword ? null : await issueLink(client, { tenantId: session.tenantId, userId: user.id, purpose: "INVITE", createdBy: session.userId });
    await audit(client, session.tenantId, session, "portal.member.invite", user.id, { email: address, role, requestId });
    return { userId: user.id, link, existingAccount: Boolean(hasPassword) };
  }, options);
}

// A new link for a member who has not set a password or has forgotten it.
async function reissueMemberLink(session, { userId, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(userId || ""))) throw fail("VALIDATION_FAILED", 400, "成员标识不正确");
  return withTransaction(async (client) => {
    await manager(client, session);
    const member = (await client.query("SELECT m.is_active, u.password_hash = $3 AS pending FROM tenant_memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.archived_at IS NULL",
      [session.tenantId, userId, UNUSABLE])).rows[0];
    if (!member) throw fail("RESOURCE_NOT_FOUND", 404, "成员不存在");
    if (!member.is_active) throw fail("VALIDATION_FAILED", 400, "成员已停用，请先恢复");
    const link = await issueLink(client, { tenantId: session.tenantId, userId, purpose: member.pending ? "INVITE" : "RESET", createdBy: session.userId });
    await audit(client, session.tenantId, session, "portal.member.link", userId, { purpose: member.pending ? "INVITE" : "RESET", requestId });
    return { link };
  }, options);
}

// Disabling ends the member's sessions in this enterprise; the last manager stays.
async function setMemberActive(session, { userId, active, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(userId || "")) || typeof active !== "boolean") throw fail("VALIDATION_FAILED", 400, "成员标识不正确");
  return withTransaction(async (client) => {
    await manager(client, session);
    if (userId === session.userId) throw fail("VALIDATION_FAILED", 400, "不能停用自己");
    const member = (await client.query("SELECT roles FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND archived_at IS NULL FOR UPDATE", [session.tenantId, userId])).rows[0];
    if (!member) throw fail("RESOURCE_NOT_FOUND", 404, "成员不存在");
    await client.query("UPDATE tenant_memberships SET is_active = $3, updated_at = now(), revision = revision + 1 WHERE tenant_id = $1 AND user_id = $2", [session.tenantId, userId, active]);
    if (!active) {
      await client.query("UPDATE portal_sessions SET revoked_at = now() WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL", [userId, session.tenantId]);
      await client.query("UPDATE account_setup_links SET replaced_at = now() WHERE tenant_id = $1 AND user_id = $2 AND used_at IS NULL AND replaced_at IS NULL", [session.tenantId, userId]);
    }
    await audit(client, session.tenantId, session, active ? "portal.member.enable" : "portal.member.disable", userId, { requestId });
    return { userId, active };
  }, options);
}

// The person behind a link: shown before they set a password.
async function peekSetupLink({ token } = {}, options = {}) {
  return withClient(async (client) => {
    const row = (await client.query(
      `SELECT u.email, t.name AS tenant_name, l.purpose FROM account_setup_links l JOIN users u ON u.id = l.user_id JOIN tenants t ON t.id = l.tenant_id
       WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.replaced_at IS NULL AND l.expires_at > now()`, [hashToken(String(token || ""))],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "链接已失效，请联系企业管理员重新生成");
    return { email: row.email, tenantName: row.tenant_name, purpose: row.purpose };
  }, options);
}

// Setting the password through a link; it then works once only.
async function completeAccountSetup({ token, password, requestId = null } = {}, options = {}) {
  const secret = String(password ?? "");
  if (secret.length < 10 || secret.length > 128 || !/[A-Za-z]/.test(secret) || !/\d/.test(secret)) throw fail("VALIDATION_FAILED", 400, "密码至少 10 位，须同时包含字母和数字");
  return withTransaction(async (client) => {
    const link = (await client.query(
      `SELECT l.id, l.user_id, l.tenant_id, l.purpose, u.email FROM account_setup_links l JOIN users u ON u.id = l.user_id
       JOIN tenant_memberships m ON m.tenant_id = l.tenant_id AND m.user_id = l.user_id AND m.is_active AND m.archived_at IS NULL
       WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.replaced_at IS NULL AND l.expires_at > now() FOR UPDATE OF l`, [hashToken(String(token || ""))],
    )).rows[0];
    if (!link) throw fail("RESOURCE_NOT_FOUND", 404, "链接已失效，请联系企业管理员重新生成");
    await client.query("UPDATE account_setup_links SET used_at = now() WHERE id = $1", [link.id]);
    await client.query("UPDATE users SET password_hash = $2, updated_at = now(), revision = revision + 1 WHERE id = $1", [link.user_id, hashPassword(secret)]);
    // A reset ends the sessions opened with the old password.
    if (link.purpose === "RESET") {
      await client.query("UPDATE portal_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [link.user_id]);
      await client.query("UPDATE staff_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [link.user_id]);
    }
    // A Lumino colleague's link: they then sign in as staff, not into a customer workspace.
    const staff = (await client.query("SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND roles && ARRAY['admin','ops','expert','reviewer','sales']::text[]", [link.tenant_id, link.user_id])).rowCount > 0;
    await client.query("DELETE FROM portal_login_attempts WHERE email_hash = $1", [crypto.createHash("sha256").update(String(link.email).toLowerCase()).digest("hex")]);
    await audit(client, link.tenant_id, { userId: link.user_id, email: link.email }, "portal.member.password_set", link.user_id, { purpose: link.purpose, requestId });
    return { email: link.email, tenantId: link.tenant_id, staff };
  }, options);
}

module.exports = { MEMBER_ROLES, issueLink, listMembers, inviteMember, reissueMemberLink, setMemberActive, peekSetupLink, completeAccountSetup, UNUSABLE };
