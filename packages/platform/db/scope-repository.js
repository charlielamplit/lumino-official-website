"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { createRecordWith, updateRecordWith, validatedRecord } = require("./portal-repository");

const EDIT_ROLES = ["customer_admin", "customer_owner"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

const text = (value, max) => {
  const out = String(value ?? "").replace(/\s+/g, " ").trim();
  if (out.length > max) throw fail("VALIDATION_FAILED", 400, `内容不能超过 ${max} 字符`);
  return out;
};

async function listScopeCandidates(session, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => {
    // Until migration 025 has run there is nothing to list.
    if (!(await client.query("SELECT to_regclass('scope_candidates') IS NOT NULL AS ready")).rows[0].ready) return [];
    return (await client.query(
    `SELECT c.id, c.project_id, c.evidence_id, c.kind, c.proposal, c.source_locators, c.flags, c.status, c.revision,
            c.decided_at, c.decision_note, c.applied_record_id, c.created_at, e.filename, e.declared_document_type, u.name AS decided_by
     FROM scope_candidates c
     JOIN portal_evidence e ON e.id = c.evidence_id AND e.tenant_id = c.tenant_id
     JOIN tenant_memberships m ON m.tenant_id = c.tenant_id AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
     LEFT JOIN users u ON u.id = c.decided_by
     WHERE c.tenant_id = $1 AND c.status <> 'SUPERSEDED'
     ORDER BY c.status = 'READY_FOR_REVIEW' DESC, c.created_at DESC, c.ordinal LIMIT 200`,
    [session.tenantId, session.userId],
  )).rows.map((row) => ({ id: row.id, projectId: row.project_id, evidenceId: row.evidence_id, kind: row.kind, proposal: row.proposal,
    sourceLocators: row.source_locators, flags: row.flags, status: row.status, revision: row.revision, filename: row.filename,
    documentType: row.declared_document_type, decidedBy: row.decided_by, decidedAt: row.decided_at, note: row.decision_note,
    appliedRecordId: row.applied_record_id, createdAt: row.created_at }));
  }, options);
}

// What the confirmer chose, applied with the same rules as the forms.
async function applyCandidate(client, session, candidate, choice, requestId, changeReason) {
  const project = candidate.project_id;
  if (candidate.kind === "PRODUCT") {
    const payload = validatedRecord("product", { name: choice?.name || candidate.proposal.name, cnCode: choice?.cnCode, variant: choice?.variant, origin: choice?.origin || "OWN" });
    return createRecordWith(client, session, { projectId: project, kind: "product", payload, changeReason, requestId });
  }
  const recordId = candidate.kind === "PRECURSOR" ? choice?.productRecordId : choice?.linkId;
  if (!UUID.test(String(recordId || ""))) throw fail("VALIDATION_FAILED", 400, candidate.kind === "PRECURSOR" ? "请选择使用该前体的产品" : "请选择外协所属的产品与设施");
  const current = (await client.query(
    "SELECT payload FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND kind = $4 FOR UPDATE",
    [recordId, session.tenantId, project, candidate.kind === "PRECURSOR" ? "product" : "production_link"],
  )).rows[0]?.payload;
  if (!current) throw fail("RESOURCE_NOT_FOUND", 404, "所选记录不属于当前项目");
  if (candidate.kind === "PRECURSOR") {
    const precursor = { cnCode: text(choice.cnCode, 10), sourcing: "PURCHASED", supplier: text(choice.supplier ?? candidate.proposal.supplier, 120),
      country: text(choice.country, 60), producer: text(choice.producer, 120), consumption: "" };
    return updateRecordWith(client, session, { recordId, kind: "product",
      record: { ...current, precursors: [...(current.precursors || []), precursor] }, changeReason, requestId });
  }
  const step = { step: choice.step || candidate.proposal.step, contractor: text(choice.contractor ?? candidate.proposal.contractor, 120), energy: choice.energy || "UNKNOWN" };
  return updateRecordWith(client, session, { recordId, kind: "production_link",
    record: { ...current, outsourced: [...(current.outsourced || []), step] }, changeReason, requestId });
}

async function decideScopeCandidate(session, { candidateId, expectedRevision, decision, note = null, choice = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(candidateId || "")) || !Number.isInteger(expectedRevision) || !["accept", "reject"].includes(decision)) {
    throw fail("VALIDATION_FAILED", 400, "候选或决定不正确");
  }
  const reason = note === null ? null : text(note, 500) || null;
  return withTransaction(async (client) => {
    const candidate = (await client.query(
      `SELECT c.* FROM scope_candidates c
       JOIN portal_annual_projects p ON p.id = c.project_id AND p.tenant_id = c.tenant_id AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
         AND (to_jsonb(p)->>'sealed_at') IS NULL
       JOIN tenants t ON t.id = c.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = c.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE c.id = $1 AND c.tenant_id = $2 FOR UPDATE OF c`,
      [candidateId, session.tenantId, session.userId, EDIT_ROLES],
    )).rows[0];
    if (!candidate) throw fail("RESOURCE_NOT_FOUND", 404, "候选不存在或当前账号不能处理");
    if (candidate.status !== "READY_FOR_REVIEW" || candidate.revision !== expectedRevision) throw fail("CONFLICT", 409, "候选已被处理或已更新，请刷新");
    const record = decision === "accept" ? await applyCandidate(client, session, candidate, choice || {}, requestId, reason) : null;
    await client.query(
      `UPDATE scope_candidates SET status = $2, revision = revision + 1, decided_by = $3, decided_at = now(), decision_note = $4, applied_record_id = $5
       WHERE id = $1`,
      [candidateId, decision === "accept" ? "ACCEPTED" : "REJECTED", session.userId, reason, record?.id || null],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, 'scope_candidate', $5, $6::jsonb)`,
      [session.tenantId, session.userId, session.email, `portal.scope.candidate.${decision}`, candidateId,
        JSON.stringify({ projectId: candidate.project_id, kind: candidate.kind, recordId: record?.id || null, note: reason, requestId })],
    );
    return { candidateId, status: decision === "accept" ? "ACCEPTED" : "REJECTED", record };
  }, options);
}


// The year's scope as one canonical document: what a confirmation freezes and hashes.
async function scopeContent(client, tenantId, projectId) {
  const rows = (await client.query(
    `SELECT id, kind, payload FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind IN ('product', 'facility', 'production_link') ORDER BY kind, id`,
    [tenantId, projectId],
  )).rows;
  const of = (kind) => rows.filter((row) => row.kind === kind);
  const statements = (await client.query(
    `SELECT id, decision, product_record_id, excluded_name, excluded_cn_code, reason
     FROM cbam_product_scope_statements WHERE tenant_id = $1 AND project_id = $2 AND voided_at IS NULL
     ORDER BY decision, product_record_id, excluded_cn_code, excluded_name, id`,
    [tenantId, projectId],
  )).rows;
  const content = {
    products: of("product").map(({ id, payload }) => ({ id, name: payload.name, cnCode: payload.cnCode, variant: payload.variant || "", origin: payload.origin || "OWN", precursors: payload.precursors || [],
      ...(payload.cbamMethod ? { cbamMethod: payload.cbamMethod } : {}), ...(payload.country ? { country: payload.country } : {}), ...(payload.quantityTonnes ? { quantityTonnes: payload.quantityTonnes } : {}) })),
    facilities: of("facility").map(({ id, payload }) => ({ id, name: payload.name, location: payload.location })),
    links: of("production_link").map(({ id, payload }) => ({ id, productId: payload.productId, facilityId: payload.facilityId,
      ...(payload.processSummary ? { processSummary: payload.processSummary } : {}), outsourced: payload.outsourced ?? null })),
    ...(statements.length ? { productStatements: statements.map((row) => ({ id: row.id, decision: row.decision,
      productId: row.product_record_id, name: row.excluded_name, cnCode: row.excluded_cn_code, reason: row.reason })) } : {}),
  };
  return { content, sha256: crypto.createHash("sha256").update(JSON.stringify(content)).digest("hex") };
}

// What still has to be answered before the scope can be confirmed.
async function scopeBlockers(client, tenantId, projectId, content) {
  const own = content.products.filter((product) => product.origin !== "RESALE" && product.cbamMethod !== "EU_DEFAULT");
  const open = Number((await client.query(
    "SELECT count(*) FROM scope_candidates WHERE tenant_id = $1 AND project_id = $2 AND status = 'READY_FOR_REVIEW'", [tenantId, projectId],
  )).rows[0].count);
  return [
    ...(!content.products.length ? [{ code: "NO_PRODUCTS" }] : []),
    ...(open ? [{ code: "CANDIDATES_OPEN", count: open }] : []),
    ...own.filter((product) => !content.links.some((link) => link.productId === product.id)).map((product) => ({ code: "PRODUCT_UNLINKED", productId: product.id })),
    ...own.filter((product) => !product.precursors.length).map((product) => ({ code: "PRECURSORS_MISSING", productId: product.id })),
    ...content.links.filter((link) => !Array.isArray(link.outsourced) && own.some((product) => product.id === link.productId)).map((link) => ({ code: "OUTSOURCING_UNDECLARED", linkId: link.id })),
  ];
}

async function scopeState(client, tenantId, projectId) {
  const { content, sha256 } = await scopeContent(client, tenantId, projectId);
  const latest = (await client.query(
    `SELECT c.revision, c.content_sha256, c.confirmed_at, c.note, u.name AS confirmed_by FROM scope_confirmations c JOIN users u ON u.id = c.confirmed_by
     WHERE c.tenant_id = $1 AND c.project_id = $2 ORDER BY c.revision DESC LIMIT 1`, [tenantId, projectId],
  )).rows[0];
  return { projectId, sha256, blockers: await scopeBlockers(client, tenantId, projectId, content),
    counts: { products: content.products.length, facilities: content.facilities.length, links: content.links.length },
    confirmation: latest ? { revision: latest.revision, confirmedBy: latest.confirmed_by, confirmedAt: latest.confirmed_at, note: latest.note, current: latest.content_sha256 === sha256 } : null };
}

async function portalScope(session, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => {
    if (!(await client.query("SELECT to_regclass('scope_confirmations') IS NOT NULL AS ready")).rows[0].ready) return [];
    const projects = (await client.query(
      `SELECT p.id FROM portal_annual_projects p JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
       WHERE p.tenant_id = $1 ORDER BY p.service_year DESC`, [session.tenantId, session.userId],
    )).rows;
    const states = [];
    for (const project of projects) states.push(await scopeState(client, session.tenantId, project.id));
    return states;
  }, options);
}

// The confirmer sees a version of the scope; if it changed meanwhile, nothing is recorded.
async function confirmScope(session, { projectId, expectedSha256, note = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(projectId || "")) || !/^[0-9a-f]{64}$/.test(String(expectedSha256 || ""))) throw fail("VALIDATION_FAILED", 400, "项目或范围版本不正确");
  const remark = note === null ? null : text(note, 500) || null;
  return withTransaction(async (client) => {
    const project = (await client.query(
      `SELECT p.id FROM portal_annual_projects p
       JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
         AND (to_jsonb(p)->>'sealed_at') IS NULL FOR UPDATE OF p`,
      [projectId, session.tenantId, session.userId, EDIT_ROLES],
    )).rows[0];
    if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能确认范围");
    const { content, sha256 } = await scopeContent(client, session.tenantId, projectId);
    if (sha256 !== expectedSha256) throw fail("CONFLICT", 409, "年度范围已有改动，请刷新后重新核对");
    const blockers = await scopeBlockers(client, session.tenantId, projectId, content);
    if (blockers.length) throw Object.assign(fail("VALIDATION_FAILED", 400, "年度范围还有未完成的事项"), { details: { blockers } });
    const previous = (await client.query(
      "SELECT revision, content_sha256 FROM scope_confirmations WHERE tenant_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1", [session.tenantId, projectId],
    )).rows[0];
    if (previous?.content_sha256 === sha256) throw fail("CONFLICT", 409, "当前范围已确认，无需重复确认");
    const revision = (previous?.revision || 0) + 1;
    const row = (await client.query(
      `INSERT INTO scope_confirmations (tenant_id, project_id, revision, content, content_sha256, note, confirmed_by)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7) RETURNING id, confirmed_at`,
      [session.tenantId, projectId, revision, JSON.stringify(content), sha256, remark, session.userId],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.scope.confirm', 'scope_confirmation', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, row.id, JSON.stringify({ projectId, revision, sha256, counts: { products: content.products.length, facilities: content.facilities.length, links: content.links.length }, requestId })],
    );
    return { id: row.id, projectId, revision, sha256, confirmedAt: row.confirmed_at };
  }, options);
}

module.exports = { listScopeCandidates, decideScopeCandidate, portalScope, confirmScope, scopeState, scopeContent };
