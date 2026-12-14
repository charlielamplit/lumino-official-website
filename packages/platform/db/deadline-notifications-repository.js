"use strict";

const { withClient, withTransaction } = require("./pool");

const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const dayNumber = (value) => Math.floor(Date.parse(`${value}T00:00:00Z`) / 86400000);

function stageFor(dueDate, today) {
  const days = dayNumber(dueDate) - dayNumber(today);
  if (days > 7) return null;
  if (days >= 2) return "SOON";
  if (days >= 0) return "DUE";
  return `OVERDUE_${Math.floor((-days - 1) / 7)}`;
}

async function ready(client) {
  return (await client.query("SELECT to_regclass('portal_deadline_notifications') IS NOT NULL AS ready")).rows[0].ready;
}

// Called by a dedicated worker. Delivery is the durable, user-scoped inbox row;
// each due-date version gets at most one reminder per stage, even after retries.
async function planDeadlineNotifications({ today = null } = {}, options = {}) {
  if (today !== null && !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw fail("VALIDATION_FAILED", 400, "日期不正确");
  return withTransaction(async (client) => {
    if (!await ready(client)) return { created: 0, skipped: 0, reason: "migration_pending" };
    const day = today || (await client.query("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS today")).rows[0].today;
    const candidates = (await client.query(
      `SELECT mr.tenant_id, mr.project_id, mr.id AS target_id, 'material' AS kind,
              mr.payload->>'dueDate' AS due_date, coalesce(mr.payload->>'title', '待收材料') AS title,
              recipient.id AS recipient_user_id
       FROM portal_project_records mr
       JOIN portal_annual_projects p ON p.id = mr.project_id AND p.tenant_id = mr.tenant_id AND p.sealed_at IS NULL
       JOIN tenants t ON t.id = mr.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN LATERAL (
         SELECT u.id FROM tenant_memberships m JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = mr.tenant_id AND m.is_active AND m.archived_at IS NULL
           AND u.is_active AND u.archived_at IS NULL
           AND (u.id::text = mr.payload->>'assigneeUserId' OR m.roles && ARRAY['customer_admin','customer_owner']::text[])
         ORDER BY CASE WHEN u.id::text = mr.payload->>'assigneeUserId' THEN 0 ELSE 1 END,
           CASE WHEN 'customer_owner' = ANY(m.roles) THEN 0 ELSE 1 END, m.created_at LIMIT 1
       ) recipient ON true
       WHERE mr.kind = 'material_request' AND mr.payload->>'dueDate' ~ '^\\d{4}-\\d{2}-\\d{2}$'
         AND mr.payload->>'dueDate' <= ($1::date + 7)::text
         AND mr.payload->>'dataItemCode' NOT IN ('SCOPE_DOCUMENTS','UNFILED_DOCUMENTS')
         AND NOT EXISTS (SELECT 1 FROM portal_evidence e WHERE e.material_request_id = mr.id AND e.status = 'STORED')
       UNION ALL
       SELECT q.tenant_id, q.project_id, q.id AS target_id, 'quarter_pack' AS kind,
              q.due_date::text AS due_date, i.name || ' · Q' || q.quarter::text || ' 季度资料包' AS title,
              recipient.id AS recipient_user_id
       FROM cbam_quarter_packages q
       JOIN cbam_importers i ON i.id = q.importer_id AND i.tenant_id = q.tenant_id
       JOIN portal_annual_projects p ON p.id = q.project_id AND p.tenant_id = q.tenant_id AND p.sealed_at IS NULL
       JOIN tenants t ON t.id = q.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN LATERAL (
         SELECT u.id FROM tenant_memberships m JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = q.tenant_id AND m.is_active AND m.archived_at IS NULL
           AND u.is_active AND u.archived_at IS NULL AND m.roles && ARRAY['customer_admin','customer_owner']::text[]
         ORDER BY CASE WHEN 'customer_owner' = ANY(m.roles) THEN 0 ELSE 1 END, m.created_at LIMIT 1
       ) recipient ON true
       WHERE q.due_date <= $1::date + 7
         AND NOT EXISTS (SELECT 1 FROM cbam_quarter_export_pack_versions v WHERE v.package_id = q.id)
       ORDER BY due_date, target_id`, [day],
    )).rows;
    let created = 0;
    for (const item of candidates) {
      const stage = stageFor(item.due_date, day);
      if (!stage) continue;
      const row = (await client.query(
        `INSERT INTO portal_deadline_notifications
           (tenant_id, project_id, target_id, kind, due_date, stage, recipient_user_id, title)
         VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8)
         ON CONFLICT (target_id, recipient_user_id, due_date, stage) DO NOTHING RETURNING id`,
        [item.tenant_id, item.project_id, item.target_id, item.kind, item.due_date, stage, item.recipient_user_id, item.title],
      )).rows[0];
      if (!row) continue;
      await client.query(
        `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
         VALUES ($1,'portal.deadline.reminder.delivered','portal_deadline_notification',$2,$3::jsonb)`,
        [item.tenant_id, String(row.id), JSON.stringify({ projectId: item.project_id, targetId: item.target_id,
          kind: item.kind, dueDate: item.due_date, stage, recipientUserId: item.recipient_user_id })],
      );
      created += 1;
    }
    return { created, skipped: candidates.length - created, today: day };
  }, options);
}

async function portalDeadlineNotifications(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return [];
  return withClient(async (client) => {
    if (!await ready(client)) return [];
    const rows = (await client.query(
      `SELECT n.id, n.project_id, n.target_id, n.kind, n.due_date::text AS due_date,
              n.stage, n.title, n.created_at
       FROM portal_deadline_notifications n
       JOIN tenant_memberships m ON m.tenant_id = n.tenant_id AND m.user_id = n.recipient_user_id
         AND m.is_active AND m.archived_at IS NULL
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       JOIN portal_annual_projects p ON p.id = n.project_id AND p.tenant_id = n.tenant_id AND p.sealed_at IS NULL
       WHERE n.tenant_id = $1 AND n.recipient_user_id = $2 AND n.read_at IS NULL
         AND ((n.kind = 'material' AND EXISTS (
           SELECT 1 FROM portal_project_records mr WHERE mr.id = n.target_id AND mr.tenant_id = n.tenant_id
             AND mr.project_id = n.project_id AND mr.payload->>'dueDate' = n.due_date::text
             AND NOT EXISTS (SELECT 1 FROM portal_evidence e WHERE e.material_request_id = mr.id AND e.status = 'STORED')
             AND (mr.payload->>'assigneeUserId' = n.recipient_user_id::text OR (
               NOT EXISTS (SELECT 1 FROM tenant_memberships assigned JOIN users assignee ON assignee.id = assigned.user_id
                 WHERE assigned.tenant_id = n.tenant_id AND assignee.id::text = mr.payload->>'assigneeUserId'
                   AND assigned.is_active AND assigned.archived_at IS NULL AND assignee.is_active AND assignee.archived_at IS NULL)
               AND m.roles && ARRAY['customer_admin','customer_owner']::text[]))
         )) OR (n.kind = 'quarter_pack' AND EXISTS (
           SELECT 1 FROM cbam_quarter_packages q WHERE q.id = n.target_id AND q.tenant_id = n.tenant_id
             AND q.project_id = n.project_id AND q.due_date = n.due_date
             AND NOT EXISTS (SELECT 1 FROM cbam_quarter_export_pack_versions v WHERE v.package_id = q.id)
         )) OR (n.kind = 'natural_seal' AND n.target_id = n.project_id
           AND m.roles && ARRAY['customer_admin','customer_owner']::text[]
           AND NOT EXISTS (SELECT 1 FROM annual_project_seals s WHERE s.project_id = n.project_id)))
         ORDER BY n.created_at DESC, n.id DESC LIMIT 30`,
      [session.tenantId, session.userId],
    )).rows;
    return rows.map((row) => ({ id: row.id, projectId: row.project_id, targetId: row.target_id,
      kind: row.kind, dueDate: row.due_date, stage: row.stage, title: row.title, createdAt: row.created_at }));
  }, options);
}

async function readPortalDeadlineNotification(session, { id, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) throw fail("AUTH_REQUIRED", 401, "请先登录真实企业工作区");
  if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw fail("VALIDATION_FAILED", 400, "提醒标识不正确");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `UPDATE portal_deadline_notifications n SET read_at = now()
       FROM tenant_memberships m JOIN users u ON u.id = m.user_id
       WHERE n.id = $1 AND n.tenant_id = $2 AND n.recipient_user_id = $3 AND n.read_at IS NULL
         AND m.tenant_id = n.tenant_id AND m.user_id = n.recipient_user_id
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
       RETURNING n.id, n.project_id`, [Number(id), session.tenantId, session.userId],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "提醒不存在或已处理");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.deadline.reminder.read','portal_deadline_notification',$4,$5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, String(row.id), JSON.stringify({ projectId: row.project_id, requestId })],
    );
    return { id: row.id };
  }, options);
}

module.exports = { stageFor, planDeadlineNotifications, portalDeadlineNotifications, readPortalDeadlineNotification };
