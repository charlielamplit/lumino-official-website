#!/usr/bin/env node
// Operator check: customer projects that need a Lumino expert and have none. Run daily
// until notifications reach the team (see docs/ops/portal-launch-runbook.md).
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const db = require("../../packages/platform/db/index.js");

const rows = await db.withClient(async (client) => (await client.query(
  `SELECT t.slug, t.name, p.service_year, max(c.confirmed_at) AS confirmed_at
   FROM portal_annual_projects p
   JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
   JOIN scope_confirmations c ON c.project_id = p.id
   WHERE NOT EXISTS (SELECT 1 FROM service_assignments a WHERE a.project_id = p.id AND a.role = 'EXPERT' AND a.revoked_at IS NULL)
   GROUP BY t.slug, t.name, p.service_year ORDER BY max(c.confirmed_at)`,
)).rows);
for (const row of rows) {
  console.log(`${row.name}（${row.slug}）· ${row.service_year} 年度 · 范围确认于 ${new Date(row.confirmed_at).toISOString().slice(0, 10)} · 指派：node scripts/db/assign-expert.mjs --expert <专家邮箱> --tenant ${row.slug} --year ${row.service_year} --by <你的名字>`);
}
if (!rows.length) console.log("没有待指派专家的项目。");
await db.closePool();
