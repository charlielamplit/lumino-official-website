"use strict";

const { withClient } = require("./pool");

const MASTER_KINDS = new Set(["product", "facility"]);

// All helpers run inside the caller's transaction, after it checked authority.
async function linkMaster(client, record, masterId, versionId) {
  await client.query(
    `INSERT INTO project_master_links (record_id, tenant_id, project_id, master_id, version_id) VALUES ($1, $2, $3, $4, $5)`,
    [record.id, record.tenantId, record.projectId, masterId, versionId],
  );
}

async function registerMaster(client, record) {
  if (!MASTER_KINDS.has(record.kind)) return;
  const master = (await client.query(
    "INSERT INTO enterprise_masters (tenant_id, kind, created_by) VALUES ($1, $2, $3) RETURNING id",
    [record.tenantId, record.kind, record.userId],
  )).rows[0];
  const version = (await client.query(
    `INSERT INTO enterprise_master_versions (tenant_id, master_id, revision, payload, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4) RETURNING id`,
    [record.tenantId, master.id, JSON.stringify(record.payload), record.userId],
  )).rows[0];
  await linkMaster(client, record, master.id, version.id);
}

// Editing inside one project adds a version and moves only that project's pin.
async function reviseMaster(client, record) {
  if (!MASTER_KINDS.has(record.kind)) return;
  const link = (await client.query(
    `SELECT l.master_id, l.version_id, v.payload = $3::jsonb AS unchanged
     FROM project_master_links l JOIN enterprise_masters m ON m.id = l.master_id
     JOIN enterprise_master_versions v ON v.id = l.version_id
     WHERE l.record_id = $1 AND l.tenant_id = $2 FOR UPDATE OF m, l`,
    [record.id, record.tenantId, JSON.stringify(record.payload)],
  )).rows[0];
  if (!link) return registerMaster(client, record);
  if (link.unchanged) return;
  const version = (await client.query(
    `INSERT INTO enterprise_master_versions (tenant_id, master_id, revision, parent_version_id, payload, created_by)
     SELECT $1, $2, max(revision) + 1, $3, $4::jsonb, $5 FROM enterprise_master_versions WHERE master_id = $2 RETURNING id`,
    [record.tenantId, link.master_id, link.version_id, JSON.stringify(record.payload), record.userId],
  )).rows[0];
  await client.query("UPDATE project_master_links SET version_id = $2, linked_at = now() WHERE record_id = $1", [record.id, version.id]);
}

async function latestMasterVersions(client, tenantId, masterIds) {
  return (await client.query(
    `SELECT m.id, m.kind, v.id AS version_id, v.revision, v.payload
     FROM enterprise_masters m
     JOIN LATERAL (SELECT id, revision, payload FROM enterprise_master_versions
                   WHERE master_id = m.id ORDER BY revision DESC LIMIT 1) v ON true
     WHERE m.tenant_id = $1 AND m.id = ANY($2::uuid[]) ORDER BY m.kind, m.created_at, m.id FOR SHARE OF m`,
    [tenantId, masterIds],
  )).rows;
}

async function portalMasters(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return [];
  return withClient(async (client) => {
    if (!(await client.query("SELECT to_regclass('project_master_links') IS NOT NULL AS ready")).rows[0].ready) return [];
    const rows = (await client.query(
      `SELECT m.id, m.kind, v.id AS version_id, v.revision, v.payload,
              coalesce((SELECT json_agg(json_build_object('projectId', p.id, 'year', p.service_year, 'recordId', l.record_id,
                          'versionId', l.version_id, 'revision', pinned.revision) ORDER BY p.service_year)
                        FROM project_master_links l JOIN portal_annual_projects p ON p.id = l.project_id
                        JOIN enterprise_master_versions pinned ON pinned.id = l.version_id
                        WHERE l.master_id = m.id AND l.tenant_id = m.tenant_id), '[]'::json) AS uses
       FROM enterprise_masters m
       JOIN LATERAL (SELECT id, revision, payload FROM enterprise_master_versions
                     WHERE master_id = m.id ORDER BY revision DESC LIMIT 1) v ON true
       WHERE m.tenant_id = $1
         AND EXISTS (SELECT 1 FROM project_master_links active_link
                     WHERE active_link.master_id = m.id AND active_link.tenant_id = m.tenant_id)
       ORDER BY m.kind DESC, m.created_at, m.id`,
      [session.tenantId],
    )).rows;
    return rows.map((row) => ({ id: row.id, kind: row.kind, versionId: row.version_id, revision: row.revision,
      name: row.payload.name, cnCode: row.payload.cnCode, variant: row.payload.variant, location: row.payload.location, uses: row.uses }));
  }, options);
}

module.exports = { linkMaster, registerMaster, reviseMaster, latestMasterVersions, portalMasters };
