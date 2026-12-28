"use strict";

const { withClient } = require("./pool");

// What the Agent did and what people decided about it, newest first. Only labels,
// statuses, file names and actors; no document text and no values leave here.
const DECISIONS = ["portal.scope.candidate.accept", "portal.scope.candidate.reject", "portal.scope.confirm", "portal.evidence.file",
  "portal.candidate.confirm", "portal.candidate.reject", "portal.candidate.return", "portal.cbam.snapshot.create", "portal.cbam.estimate.create"];

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

async function portalAgentLog(session, { limit = 40 } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (session.isDemo) return [];
  return withClient(async (client) => {
    const member = (await client.query(
      "SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND is_active AND archived_at IS NULL", [session.tenantId, session.userId],
    )).rowCount;
    if (!member) return [];
    const jobs = (await client.query(
      `SELECT j.status, j.error_code, j.updated_at, j.extractor_version, e.id AS evidence_id, e.filename, e.project_id, r.payload->>'dataItemCode' AS item
       FROM extraction_jobs j
       JOIN portal_evidence e ON e.id = j.evidence_id AND e.tenant_id = j.tenant_id
       JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id
       WHERE j.tenant_id = $1 ORDER BY j.updated_at DESC LIMIT $2`,
      [session.tenantId, limit],
    )).rows.map((row) => ({ at: row.updated_at, by: "AGENT", projectId: row.project_id, evidenceId: row.evidence_id, filename: row.filename,
      action: row.extractor_version.endsWith("-filing") ? "FILING" : row.extractor_version.endsWith("-shipment") ? "SHIPMENT" : row.item === "SCOPE_DOCUMENTS" ? "SCOPE" : "USAGE", item: row.item, status: row.status, errorCode: row.error_code }));
    const decisions = (await client.query(
      `SELECT a.action, a.created_at, a.payload, u.name FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.tenant_id = $1 AND a.action = ANY($2::text[]) ORDER BY a.created_at DESC LIMIT $3`,
      [session.tenantId, DECISIONS, limit],
    )).rows.map((row) => ({ at: row.created_at, by: "PERSON", actor: row.name || "已停用账号", projectId: row.payload?.projectId || null,
      action: row.action.replace(/^portal\./, ""), kind: row.payload?.kind || null, item: row.payload?.dataItemCode || null, revision: row.payload?.revision || null }));
    return [...jobs, ...decisions].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, limit);
  }, options);
}

// A compact project change trail for the scope history tab. The full before/after
// payload stays in audit_events; the workspace receives only the action and reason.
async function portalScopeChangeLog(session, { limit = 80 } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!(session.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role))) return [];
  return withClient(async (client) => {
    const member = (await client.query(
      "SELECT 1 FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND is_active AND archived_at IS NULL", [session.tenantId, session.userId],
    )).rowCount;
    if (!member) return [];
    const rows = (await client.query(
      `SELECT a.action, a.created_at, a.payload, u.name
       FROM audit_events a
       JOIN portal_annual_projects p ON p.id::text = a.payload->>'projectId' AND p.tenant_id = a.tenant_id
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.tenant_id = $1 AND a.action = ANY($2::text[]) AND a.payload->>'changeReason' IS NOT NULL
       ORDER BY a.created_at DESC LIMIT $3`,
      [session.tenantId, ["portal.project.record.create", "portal.project.record.update", "portal.project.products.add", "portal.project.masters.reuse", "portal.project.master.adopt", "portal.expert.scope.record.update"], Math.min(Math.max(Number(limit) || 80, 1), 100)],
    )).rows;
    return rows.map((row) => ({ projectId: row.payload.projectId, at: row.created_at,
      actor: row.name || "已停用账号", action: row.action,
      kind: row.payload.kind || null, reason: row.payload.changeReason }));
  }, options);
}

module.exports = { portalAgentLog, portalScopeChangeLog };
