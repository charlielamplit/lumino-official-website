"use strict";

const { withTransaction } = require("./pool");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

function dateForYear(value, year) {
  if (value === null || value === "") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!match) throw fail("VALIDATION_FAILED", 400, "请填写有效截止日期");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.toISOString().slice(0, 10) !== value || Number(match[1]) < year || Number(match[1]) > year + 2)
    throw fail("VALIDATION_FAILED", 400, "截止日期须在项目年度至后两年内");
  return value;
}

async function setPortalDeadline(actor, { projectId, kind, targetId, dueDate, requestId = null } = {}, options = {}) {
  if (!actor?.userId || !actor.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(projectId || "")) || !UUID.test(String(targetId || "")) || !["material", "quarter_pack"].includes(kind))
    throw fail("VALIDATION_FAILED", 400, "截止日期的目标不正确");
  return withTransaction(async (client) => {
    const project = (await client.query(
      `SELECT p.service_year FROM portal_annual_projects p
       JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
         AND m.is_active AND m.archived_at IS NULL AND m.roles && ARRAY['customer_admin','customer_owner']::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE p.id = $1 AND p.tenant_id = $2`, [projectId, actor.tenantId, actor.userId],
    )).rows[0];
    if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号无权设置期限");
    const date = dateForYear(dueDate, Number(project.service_year));
    let before;
    if (kind === "material") {
      const row = (await client.query(
        `SELECT payload FROM portal_project_records WHERE id = $1 AND project_id = $2 AND tenant_id = $3
           AND kind = 'material_request' AND payload->>'dataItemCode' NOT IN ('SCOPE_DOCUMENTS','UNFILED_DOCUMENTS') FOR UPDATE`,
        [targetId, projectId, actor.tenantId],
      )).rows[0];
      if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "材料计划不存在");
      before = row.payload.dueDate || null;
      if (before !== date) await client.query(
        `UPDATE portal_project_records SET payload = CASE WHEN $2::text IS NULL THEN payload - 'dueDate'
          ELSE jsonb_set(payload, '{dueDate}', to_jsonb($2::text), true) END WHERE id = $1`, [targetId, date],
      );
    } else {
      const row = (await client.query(
        `SELECT due_date::text AS due_date FROM cbam_quarter_packages
         WHERE id = $1 AND project_id = $2 AND tenant_id = $3 FOR UPDATE`, [targetId, projectId, actor.tenantId],
      )).rows[0];
      if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "季度交付计划不存在");
      before = row.due_date;
      if (before !== date) await client.query("UPDATE cbam_quarter_packages SET due_date = $2::date WHERE id = $1", [targetId, date]);
    }
    if (before !== date) await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.deadline.set', $4, $5, $6::jsonb)`,
      [actor.tenantId, actor.userId, actor.email || null, kind, targetId, JSON.stringify({ projectId, before, dueDate: date, requestId })],
    );
    return { projectId, kind, targetId, dueDate: date, changed: before !== date };
  }, options);
}

module.exports = { setPortalDeadline };
