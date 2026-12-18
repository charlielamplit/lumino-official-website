"use strict";

const { withClient } = require("./pool");

const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus, publicDetail: true });
const KEY = /^[a-z][a-z0-9:-]{1,47}$/;

async function ready(client) {
  return (await client.query("SELECT to_regclass('portal_user_guides') IS NOT NULL AS ready")).rows[0].ready;
}

// The guides this person closed in this enterprise (#322). Without the table, none.
async function portalGuides(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return { dismissed: [] };
  return withClient(async (client) => {
    if (!await ready(client)) return { dismissed: [] };
    const rows = (await client.query(
      "SELECT guide_key FROM portal_user_guides WHERE tenant_id = $1 AND user_id = $2 ORDER BY guide_key",
      [session.tenantId, session.userId])).rows;
    return { dismissed: rows.map((row) => row.guide_key) };
  }, options);
}

// Close one guide, show it again, or show all of them again ("reset"). Only the person's own
// state changes; a read-only view by Lumino staff never writes.
async function setPortalGuide(session, { key = null, dismissed = true, reset = false } = {}, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) throw fail("AUTH_REQUIRED", 401, "请先登录真实企业工作区");
  if (session.readOnly) throw fail("CAPABILITY_FORBIDDEN", 403, "只读查看不能更改指引");
  if (!reset && !KEY.test(String(key || ""))) throw fail("VALIDATION_FAILED", 400, "指引标识不正确");
  return withClient(async (client) => {
    if (!await ready(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "指引暂不可用");
    if (reset) {
      await client.query("DELETE FROM portal_user_guides WHERE tenant_id = $1 AND user_id = $2", [session.tenantId, session.userId]);
    } else if (dismissed) {
      await client.query(
        `INSERT INTO portal_user_guides (tenant_id, user_id, guide_key) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, user_id, guide_key) DO NOTHING`, [session.tenantId, session.userId, key]);
    } else {
      await client.query("DELETE FROM portal_user_guides WHERE tenant_id = $1 AND user_id = $2 AND guide_key = $3",
        [session.tenantId, session.userId, key]);
    }
    const rows = (await client.query(
      "SELECT guide_key FROM portal_user_guides WHERE tenant_id = $1 AND user_id = $2 ORDER BY guide_key",
      [session.tenantId, session.userId])).rows;
    return { dismissed: rows.map((row) => row.guide_key) };
  }, options);
}

module.exports = { portalGuides, setPortalGuide };
