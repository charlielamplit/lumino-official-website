// Local synthetic preview only. This is deliberately not a general project-delete API.
import pool from "../../packages/platform/db/pool.js";
const { withClient, withTransaction } = pool;

const EMAIL = "chenjing@jiangnan-steel.example";
const TENANT = "c-d73c75348c";
const DATABASE = "lumino_ia02";
const YEAR = 2026;

function denied() {
  return Object.assign(new Error("此操作仅供陈静的本地演示账号使用"), { code: "CAPABILITY_FORBIDDEN", httpStatus: 403 });
}

function unsafe(message) {
  return Object.assign(new Error(message), { code: "REVISION_CONFLICT", httpStatus: 409 });
}

function allowedSession(session) {
  return process.env.PORTAL_DEMO_RESET_ENABLED === "1" && process.env.VERCEL !== "1"
    && session?.email === EMAIL && session?.tenantSlug === TENANT && !session?.isDemo
    && session?.roles?.includes("customer_admin");
}

export async function demoWizardResetAvailable(session) {
  if (!allowedSession(session)) return false;
  return withClient(async (client) => (await client.query("SELECT current_database() = $1 AS allowed", [DATABASE])).rows[0].allowed);
}

const identifier = (name) => `"${String(name).replaceAll('"', '""')}"`;

export async function resetDemoWizard(session, { projectId, requestId }) {
  if (!allowedSession(session)) throw denied();
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(projectId || ""))) throw denied();
  return withTransaction(async (client) => {
    if (!(await client.query("SELECT current_database() = $1 AS allowed", [DATABASE])).rows[0].allowed) throw denied();
    const tenant = (await client.query("SELECT slug FROM tenants WHERE id = $1 AND archived_at IS NULL FOR UPDATE", [session.tenantId])).rows[0];
    if (tenant?.slug !== TENANT) throw denied();
    const projects = (await client.query(
      "SELECT id, status, sealed_at FROM portal_annual_projects WHERE tenant_id = $1 AND service_year = $2 FOR UPDATE",
      [session.tenantId, YEAR],
    )).rows;
    if (projects.length !== 1 || projects[0].id !== projectId || projects[0].status !== "SETUP_DRAFT" || projects[0].sealed_at)
      throw unsafe("只可重置当前演示年度尚未确认的项目草稿");

    // Every other project-scoped table must be empty. This also catches tables added later.
    const projectTables = (await client.query(`SELECT c.table_schema, c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND c.column_name = 'project_id' AND t.table_type = 'BASE TABLE'`)).rows;
    for (const { table_schema, table_name } of projectTables) {
      if (["portal_project_records", "project_master_links"].includes(table_name)) continue;
      const found = await client.query(`SELECT 1 FROM ${identifier(table_schema)}.${identifier(table_name)} WHERE project_id = $1 LIMIT 1`, [projectId]);
      if (found.rowCount) throw unsafe("项目已有资料、确认或业务数据，无法一键重置；请联系维护人员核对");
    }
    const projectReferences = (await client.query(`SELECT n.nspname AS schema_name, t.relname AS table_name, a.attname AS column_name
      FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.confrelid = 'portal_annual_projects'::regclass
        AND array_length(c.conkey, 1) = 1 AND n.nspname = 'public'`)).rows;
    for (const ref of projectReferences) {
      if (["portal_project_records", "project_master_links"].includes(ref.table_name)) continue;
      const found = await client.query(`SELECT 1 FROM ${identifier(ref.schema_name)}.${identifier(ref.table_name)}
        WHERE ${identifier(ref.column_name)} = $1 LIMIT 1`, [projectId]);
      if (found.rowCount) throw unsafe("项目已有其他业务引用，无法一键重置");
    }
    const records = (await client.query(
      "SELECT id, kind FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 FOR UPDATE",
      [session.tenantId, projectId],
    )).rows;
    if (records.some(({ kind }) => !["product", "facility"].includes(kind)))
      throw unsafe("项目已有收资或其他业务记录，无法一键重置");

    // Catch links to a record even when the referencing table has no project_id column.
    if (records.length) {
      const recordIds = records.map(({ id }) => id);
      const references = (await client.query(`SELECT n.nspname AS schema_name, t.relname AS table_name, a.attname AS column_name
        FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.confrelid = 'portal_project_records'::regclass
          AND array_length(c.conkey, 1) = 1 AND n.nspname = 'public'`)).rows;
      for (const ref of references) {
        if (ref.table_name === "project_master_links") continue;
        const found = await client.query(`SELECT 1 FROM ${identifier(ref.schema_name)}.${identifier(ref.table_name)}
          WHERE ${identifier(ref.column_name)} = ANY($1::uuid[]) LIMIT 1`, [recordIds]);
        if (found.rowCount) throw unsafe("产品或设施已有其他引用，无法一键重置");
      }
    }
    await client.query("DELETE FROM project_master_links WHERE tenant_id = $1 AND project_id = $2", [session.tenantId, projectId]);
    await client.query("DELETE FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2", [session.tenantId, projectId]);
    const deleted = await client.query("DELETE FROM portal_annual_projects WHERE tenant_id = $1 AND id = $2", [session.tenantId, projectId]);
    if (deleted.rowCount !== 1) throw unsafe("项目状态已改变，请刷新后重试");
    await client.query(`INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
      VALUES ($1, $2, $3, 'portal.demo.wizard_reset', 'portal_annual_project', $4, $5::jsonb)`,
    [session.tenantId, session.userId, session.email, projectId, JSON.stringify({ year: YEAR, records: records.length, requestId })]);
    return { reset: true, year: YEAR };
  });
}
