"use strict";

const { withTransaction } = require("./pool");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EDIT_ROLES = ["customer_admin", "customer_owner"];
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

async function projectEditor(client, session, projectId) {
  const row = (await client.query(
    `SELECT p.id FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
     JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
     WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE') AND p.sealed_at IS NULL FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId, EDIT_ROLES],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能说明产品范围");
}

async function saveProductScopeStatement(session, { projectId, decision, productId = null, name = null, cnCode = null, reason, statementId = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const explanation = String(reason || "").replace(/\s+/g, " ").trim();
  const productName = String(name || "").replace(/\s+/g, " ").trim();
  const code = String(cnCode || "").trim();
  if (!UUID.test(String(projectId || "")) || !["INCLUDED", "EXCLUDED"].includes(decision)
    || explanation.length < 5 || explanation.length > 500
    || (decision === "INCLUDED" && !UUID.test(String(productId || "")))
    || (statementId && (decision !== "EXCLUDED" || !UUID.test(String(statementId))))
    || (decision === "EXCLUDED" && (productName.length < 2 || productName.length > 120 || !/^\d{8}(?:\d{2})?$/.test(code)))) {
    throw fail("VALIDATION_FAILED", 400, "请填写产品、CN 码和本年度业务依据");
  }
  return withTransaction(async (client) => {
    await projectEditor(client, session, projectId);
    if (decision === "INCLUDED") {
      const product = (await client.query(
        "SELECT id FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND id = $3 AND kind = 'product'",
        [session.tenantId, projectId, productId],
      )).rows[0];
      if (!product) throw fail("RESOURCE_NOT_FOUND", 404, "产品不属于当前项目");
    }
    const params = [session.tenantId, projectId, decision, decision === "INCLUDED" ? productId : null,
      decision === "EXCLUDED" ? productName : null, decision === "EXCLUDED" ? code : null, session.userId];
    const previous = statementId ? (await client.query(
      `SELECT id, reason, excluded_name, excluded_cn_code FROM cbam_product_scope_statements
       WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND decision = 'EXCLUDED' AND voided_at IS NULL FOR UPDATE`,
      [statementId, session.tenantId, projectId],
    )).rows[0] : (await client.query(
      `SELECT id, reason FROM cbam_product_scope_statements
       WHERE tenant_id = $1 AND project_id = $2 AND decision = $3 AND voided_at IS NULL
         AND (($3 = 'INCLUDED' AND product_record_id = $4)
           OR ($3 = 'EXCLUDED' AND lower(excluded_name) = lower($5) AND excluded_cn_code = $6))`,
      params.slice(0, 6),
    )).rows[0];
    if (statementId && !previous) throw fail("RESOURCE_NOT_FOUND", 404, "未列入记录不存在或已修改，请刷新后重试");
    if (statementId) {
      const duplicate = (await client.query(
        `SELECT id FROM cbam_product_scope_statements WHERE tenant_id = $1 AND project_id = $2
         AND decision = 'EXCLUDED' AND voided_at IS NULL AND id <> $3
         AND lower(excluded_name) = lower($4) AND excluded_cn_code = $5`,
        [session.tenantId, projectId, statementId, productName, code],
      )).rows[0];
      if (duplicate) throw fail("CONFLICT", 409, "同名、同 CN 码的未列入记录已存在，请修改该记录");
      if (previous.reason === explanation && previous.excluded_name === productName && previous.excluded_cn_code === code) return { id: previous.id, unchanged: true };
      await client.query(
        "UPDATE cbam_product_scope_statements SET voided_by = $3, voided_at = now(), void_reason = '由新说明替代' WHERE id = $1 AND tenant_id = $2 AND voided_at IS NULL",
        [statementId, session.tenantId, session.userId],
      );
    } else {
      if (previous?.reason === explanation) return { id: previous.id, unchanged: true };
      await client.query(
        `UPDATE cbam_product_scope_statements SET voided_by = $7, voided_at = now(), void_reason = '由新说明替代'
         WHERE tenant_id = $1 AND project_id = $2 AND decision = $3 AND voided_at IS NULL
           AND (($3 = 'INCLUDED' AND product_record_id = $4)
             OR ($3 = 'EXCLUDED' AND lower(excluded_name) = lower($5) AND excluded_cn_code = $6))`,
        params,
      );
    }
    const row = (await client.query(
      `INSERT INTO cbam_product_scope_statements
         (tenant_id, project_id, product_record_id, excluded_name, excluded_cn_code, decision, reason, created_by)
       VALUES ($1, $2, $4, $5, $6, $3, $8, $7) RETURNING id`,
      [...params, explanation],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.product_scope.save', 'cbam_product_scope_statement', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, row.id,
        JSON.stringify({ projectId, decision, productId: params[3], name: params[4], cnCode: params[5], reason: explanation,
          ...(statementId ? { replacesStatementId: statementId } : {}), requestId })],
    );
    return { id: row.id };
  }, options);
}

async function voidProductScopeStatement(session, { statementId, reason, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  const note = String(reason || "").trim();
  if (!UUID.test(String(statementId || "")) || note.length < 2 || note.length > 500) throw fail("VALIDATION_FAILED", 400, "请填写撤回原因");
  return withTransaction(async (client) => {
    const row = (await client.query("SELECT project_id FROM cbam_product_scope_statements WHERE id = $1 AND tenant_id = $2 AND voided_at IS NULL", [statementId, session.tenantId])).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "范围说明不存在");
    await projectEditor(client, session, row.project_id);
    const changed = (await client.query(
      "UPDATE cbam_product_scope_statements SET voided_by = $3, voided_at = now(), void_reason = $4 WHERE id = $1 AND tenant_id = $2 AND voided_at IS NULL RETURNING id",
      [statementId, session.tenantId, session.userId, note],
    )).rows[0];
    if (!changed) throw fail("CONFLICT", 409, "范围说明已撤回");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.cbam.product_scope.void', 'cbam_product_scope_statement', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email || null, statementId, JSON.stringify({ projectId: row.project_id, reason: note, requestId })],
    );
    return { id: statementId };
  }, options);
}

module.exports = { saveProductScopeStatement, voidProductScopeStatement };
