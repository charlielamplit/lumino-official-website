"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { hashToken } = require("./identity-repository");
const { quarterPacketVersionCurrent, packetSheets, digest } = require("./quarter-export-pack-repository");
const { writeXlsx } = require("../xlsx-writer.js");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const VIEW_ROLES = ["customer_admin", "customer_owner", "customer_approver"];
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const secret = () => crypto.randomBytes(32).toString("base64url");

async function shareFor(client, tenantId, shareId) {
  return (await client.query(
    `SELECT share.id AS share_id, share.tenant_id, share.project_id, share.package_id,
            share.version_id, share.recipient, share.recipient_contact, share.shared_at,
            pack.importer_id, pack.quarter, importer.name AS importer,
            version.revision, version.content, version.content_sha256
     FROM cbam_quarter_packet_shares share
     JOIN cbam_quarter_packages pack ON pack.id = share.package_id AND pack.tenant_id = share.tenant_id
       AND pack.project_id = share.project_id
     JOIN cbam_importers importer ON importer.id = pack.importer_id AND importer.tenant_id = share.tenant_id
     JOIN cbam_quarter_export_pack_versions version ON version.id = share.version_id
       AND version.package_id = share.package_id AND version.tenant_id = share.tenant_id
     WHERE share.id = $1 AND share.tenant_id = $2`, [shareId, tenantId],
  )).rows[0] || null;
}

async function issueImporterPacketLink(actor, { shareId, requestId = null } = {}, options = {}) {
  if (!actor?.userId || !actor.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(shareId || ""))) throw fail("VALIDATION_FAILED", 400, "请选择分享记录");
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const share = await shareFor(client, actor.tenantId, shareId);
    if (!share) throw fail("RESOURCE_NOT_FOUND", 404, "分享记录不存在");
    const allowed = (await client.query(
      `SELECT 1 FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       JOIN tenants t ON t.id = m.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
         AND m.roles && $3::text[]`, [actor.tenantId, actor.userId, EDIT_ROLES],
    )).rowCount;
    if (!allowed) throw fail("RESOURCE_NOT_FOUND", 404, "当前账号不能邀请进口商");
    const email = String(share.recipient_contact).trim().toLowerCase();
    if (!EMAIL.test(email)) throw fail("VALIDATION_FAILED", 400, "分享记录需要进口商工作邮箱，才能生成受限邀请链接");
    await client.query("SELECT id FROM cbam_quarter_packages WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [share.package_id, actor.tenantId]);
    if ((await client.query("SELECT 1 FROM cbam_importer_packet_receipts WHERE share_id = $1", [shareId])).rowCount)
      throw fail("REVISION_CONFLICT", 409, "这次分享已经由受邀方确认收到");
    if (!await quarterPacketVersionCurrent(client, actor, share, options))
      throw fail("VALIDATION_FAILED", 400, "资料包已过期，请先生成并分享当前版本");
    await client.query("UPDATE cbam_importer_packet_links SET revoked_at = now() WHERE share_id = $1 AND revoked_at IS NULL", [shareId]);
    const token = secret();
    const row = (await client.query(
      `INSERT INTO cbam_importer_packet_links
       (tenant_id, project_id, share_id, token_hash, recipient_email, issued_by, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,now() + interval '72 hours') RETURNING id, expires_at`,
      [actor.tenantId, share.project_id, shareId, hashToken(token), email, actor.userId],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.cbam.importer_link.issue','cbam_importer_packet_link',$4,$5::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, row.id,
        JSON.stringify({ shareId, versionId: share.version_id, sha256: share.content_sha256, recipientEmail: email, requestId })],
    );
    return { token, expiresAt: row.expires_at, recipientEmail: email, shareId };
  }, options);
}

async function sessionFor(client, token) {
  if (!/^[A-Za-z0-9_-]{32,}$/.test(String(token || ""))) return null;
  const session = (await client.query(
    `SELECT session.link_id, session.recipient_name, link.tenant_id, link.project_id,
            link.share_id, link.recipient_email, link.issued_by
     FROM cbam_importer_packet_sessions session
     JOIN cbam_importer_packet_links link ON link.id = session.link_id
     WHERE session.token_hash = $1 AND session.revoked_at IS NULL AND session.expires_at > now()
       AND link.revoked_at IS NULL AND link.redeemed_at IS NOT NULL`, [hashToken(token)],
  )).rows[0];
  if (!session) return null;
  const share = await shareFor(client, session.tenant_id, session.share_id);
  if (!share || digest(share.content) !== share.content_sha256) return null;
  return { ...session, share };
}

async function redeemImporterPacketLink({ token, email, name, requestId = null } = {}, options = {}) {
  const address = String(email || "").trim().toLowerCase();
  const person = String(name || "").replace(/\s+/g, " ").trim();
  if (!/^[A-Za-z0-9_-]{32,}$/.test(String(token || "")) || !EMAIL.test(address)
    || person.length < 2 || person.length > 200) throw fail("VALIDATION_FAILED", 400, "请填写邀请链接、工作邮箱和姓名");
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const link = (await client.query(
      `SELECT id, tenant_id, project_id, share_id, recipient_email, issued_by
       FROM cbam_importer_packet_links
       WHERE token_hash = $1 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       FOR UPDATE`, [hashToken(token)],
    )).rows[0];
    if (!link || link.recipient_email !== address) throw fail("RESOURCE_NOT_FOUND", 404, "邀请链接已失效或收件邮箱不匹配");
    const share = await shareFor(client, link.tenant_id, link.share_id);
    if (!share || !await quarterPacketVersionCurrent(client,
      { tenantId: link.tenant_id, userId: link.issued_by }, share, options))
      throw fail("VALIDATION_FAILED", 400, "资料包来源已变化，请联系企业负责人重新分享");
    const sessionToken = secret();
    await client.query("UPDATE cbam_importer_packet_links SET redeemed_at = now() WHERE id = $1", [link.id]);
    await client.query(
      `INSERT INTO cbam_importer_packet_sessions (token_hash, link_id, recipient_name, expires_at)
       VALUES ($1,$2,$3,now() + interval '12 hours')`, [hashToken(sessionToken), link.id, person],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,'portal.cbam.importer_link.redeem','cbam_importer_packet_link',$3,$4::jsonb)`,
      [link.tenant_id, address, link.id, JSON.stringify({ shareId: link.share_id, requestId })],
    );
    return { token: sessionToken, expiresInHours: 12 };
  }, options);
}

async function importerPacketView(token, options = {}) {
  return withClient(async (client) => {
    const session = await sessionFor(client, token);
    if (!session?.share) throw fail("AUTH_REQUIRED", 401, "访问已失效，请联系发送方重新邀请");
    const receipt = (await client.query(
      `SELECT id, recipient_name, recipient_email, confirmed_at FROM cbam_importer_packet_receipts
       WHERE share_id = $1`, [session.share_id],
    )).rows[0] || null;
    let current = false;
    try {
      current = await quarterPacketVersionCurrent(client,
        { tenantId: session.tenant_id, userId: session.issued_by }, session.share, options);
    } catch { current = false; }
    const share = session.share;
    return { importer: share.importer, enterprise: share.content.tenantName,
      year: share.content.year, quarter: share.quarter, revision: share.revision,
      sha256: share.content_sha256, sharedAt: share.shared_at,
      summary: share.content.summary, current, recipientEmail: session.recipient_email,
      recipientName: session.recipient_name, receipt: receipt ? {
        id: receipt.id, recipientName: receipt.recipient_name,
        recipientEmail: receipt.recipient_email, confirmedAt: receipt.confirmed_at } : null };
  }, options);
}

async function importerPacketFile(token, { requestId = null } = {}, options = {}) {
  return withClient(async (client) => {
    const session = await sessionFor(client, token);
    if (!session?.share) throw fail("AUTH_REQUIRED", 401, "访问已失效，请联系发送方重新邀请");
    const row = session.share;
    const name = row.importer.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);
    const bytes = writeXlsx(packetSheets(row.content, { revision: row.revision, sha256: row.content_sha256 }));
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,'portal.cbam.importer_packet.download','cbam_quarter_export_pack_version',$3,$4::jsonb)`,
      [session.tenant_id, session.recipient_email, row.version_id,
        JSON.stringify({ shareId: session.share_id, sha256: row.content_sha256, requestId })],
    );
    return { bytes, filename: `CBAM季度数据包-${name}-${row.content.year}-Q${row.quarter}-v${row.revision}.xlsx` };
  }, options);
}

async function confirmImporterPacketReceipt(token, { accepted, requestId = null } = {}, options = {}) {
  if (accepted !== true) throw fail("VALIDATION_FAILED", 400, "请确认已收到并核对资料包版本");
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const session = await sessionFor(client, token);
    if (!session?.share) throw fail("AUTH_REQUIRED", 401, "访问已失效，请联系发送方重新邀请");
    const row = session.share;
    await client.query("SELECT id FROM cbam_quarter_packages WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [row.package_id, session.tenant_id]);
    const existing = (await client.query(
      "SELECT id, link_id FROM cbam_importer_packet_receipts WHERE share_id = $1", [row.share_id],
    )).rows[0];
    if (existing) {
      if (existing.link_id !== session.link_id) throw fail("REVISION_CONFLICT", 409, "此分享已经由另一受邀会话确认");
      return { id: existing.id, created: false };
    }
    if (!await quarterPacketVersionCurrent(client,
      { tenantId: session.tenant_id, userId: session.issued_by }, row, options))
      throw fail("VALIDATION_FAILED", 400, "资料包来源已变化，不能确认收到当前版本");
    const receipt = (await client.query(
      `INSERT INTO cbam_importer_packet_receipts
       (tenant_id, project_id, share_id, link_id, version_id, packet_sha256, recipient_name, recipient_email)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, confirmed_at`,
      [session.tenant_id, row.project_id, row.share_id, session.link_id, row.version_id,
        row.content_sha256, session.recipient_name, session.recipient_email],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,'portal.cbam.importer_packet.receipt','cbam_importer_packet_receipt',$3,$4::jsonb)`,
      [session.tenant_id, session.recipient_email, receipt.id,
        JSON.stringify({ shareId: row.share_id, versionId: row.version_id, sha256: row.content_sha256, requestId })],
    );
    return { id: receipt.id, created: true, confirmedAt: receipt.confirmed_at };
  }, options);
}

async function listImporterPacketReceipts(actor, options = {}) {
  if (!actor?.userId || !actor.tenantId || actor.isDemo) return [];
  return withClient(async (client) => (await client.query(
    `SELECT receipt.id, receipt.project_id, receipt.share_id, receipt.version_id, receipt.packet_sha256,
            receipt.recipient_name, receipt.recipient_email, receipt.confirmed_at
     FROM cbam_importer_packet_receipts receipt
     JOIN tenant_memberships membership ON membership.tenant_id = receipt.tenant_id AND membership.user_id = $2
       AND membership.is_active AND membership.archived_at IS NULL AND membership.roles && $3::text[]
     WHERE receipt.tenant_id = $1 ORDER BY receipt.confirmed_at DESC`,
    [actor.tenantId, actor.userId, VIEW_ROLES],
  )).rows.map((row) => ({ id: row.id, projectId: row.project_id, shareId: row.share_id,
    versionId: row.version_id, sha256: row.packet_sha256, recipientName: row.recipient_name,
    recipientEmail: row.recipient_email, confirmedAt: row.confirmed_at,
    method: "INVITED_LINK" })), options);
}

module.exports = { issueImporterPacketLink, redeemImporterPacketLink, importerPacketView,
  importerPacketFile, confirmImporterPacketReceipt, listImporterPacketReceipts };
