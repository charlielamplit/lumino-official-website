"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { MAX_EVIDENCE_BYTES, MEDIA_TYPES } = require("../evidence-formats.js");
const { DATA_ITEMS, DOCUMENT_TYPES, FUEL_ITEMS, dataItem } = require("../data-items.js");
const { normalizeOutsourced } = require("../outsourced-steps.js");
const { normalizePrecursors, assertDistinctVariant, clean } = require("../product-variants.js");
const { linkMaster, registerMaster, reviseMaster, latestMasterVersions } = require("./enterprise-master-repository");
const { hashPassword, verifyPassword, hashToken } = require("./identity-repository");
const cnCatalog = require("../../../apps/site/calculator/data/cn-codes.json");
const cnCatalogByCode = new Map(cnCatalog.map((item) => [item.cnCode, item]));

const CUSTOMER_ROLES = ["customer_admin", "customer_owner", "customer_contrib", "customer_approver"];
const isScopedContributor = (session) => (session?.roles || []).includes("customer_contrib")
  && !(session.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
const SESSION_HOURS = 12;
// A session in use stays open: each use moves the end to 12 hours later, but never past
// 7 days from signing in. Written at most every 10 minutes.
const SESSION_MAX_DAYS = 7;
const LOGIN_ATTEMPTS = 5;
const DUMMY_PASSWORD_HASH = hashPassword("no-such-portal-account");

function portalError(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

function normalizeEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) || value.length > 254) {
    throw portalError("VALIDATION_FAILED", 400, "邮箱格式不正确");
  }
  return value;
}

async function provisionPortalAccount({ email, password, name, tenantSlug, tenantName, isDemo = false }, options = {}) {
  const normalizedEmail = normalizeEmail(email);
  if (String(password || "").length < 12 || String(password).length > 256) throw portalError("VALIDATION_FAILED", 400, "密码长度须为 12 至 256 位");
  if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(String(tenantSlug || ""))) throw portalError("VALIDATION_FAILED", 400, "租户标识不正确");
  if (!String(tenantName || "").trim() || !String(name || "").trim()) throw portalError("VALIDATION_FAILED", 400, "姓名与企业名称必填");
  return withTransaction(async (client) => {
    const tenant = (await client.query(
      `INSERT INTO tenants (slug, name, is_demo) VALUES ($1, $2, $3) RETURNING id, slug, name, is_demo`,
      [tenantSlug, String(tenantName).trim(), Boolean(isDemo)],
    )).rows[0];
    const user = (await client.query(
      `INSERT INTO users (email, password_hash, name) VALUES ($1, $2, $3) RETURNING id, email, name`,
      [normalizedEmail, hashPassword(password), String(name).trim()],
    )).rows[0];
    await client.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3::text[])`,
      [tenant.id, user.id, ["customer_admin"]],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
       VALUES ($1, 'portal.account.provision', 'user', $2, $3::jsonb)`,
      [tenant.id, user.id, JSON.stringify({ source: "admin_cli", isDemo: Boolean(isDemo) })],
    );
    return { tenant, user };
  }, options);
}

async function authenticatePortal({ email, password, tenantId = null, requestId = null }, options = {}) {
  const normalizedEmail = normalizeEmail(email);
  const emailHash = crypto.createHash("sha256").update(normalizedEmail).digest("hex");
  const outcome = await withTransaction(async (client) => {
    const counter = (await client.query(
      `SELECT failures, locked_until FROM portal_login_attempts WHERE email_hash = $1 FOR UPDATE`,
      [emailHash],
    )).rows[0];
    if (counter?.locked_until && new Date(counter.locked_until).getTime() > Date.now()) return { denied: true, rateLimited: true };

    const result = await client.query(
      `SELECT u.id AS user_id, u.email, u.name, u.password_hash,
              m.tenant_id, m.roles, t.name AS tenant_name, t.is_demo
       FROM users u
       JOIN tenant_memberships m ON m.user_id = u.id
       JOIN tenants t ON t.id = m.tenant_id
       WHERE u.email = $1 AND u.is_active AND u.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND t.archived_at IS NULL
         AND m.roles && $2::text[]
       ORDER BY m.created_at ASC, t.name ASC LIMIT 50`,
      [normalizedEmail, CUSTOMER_ROLES],
    );
    // One account may work for several enterprises; the password is the user's, the
    // enterprise is chosen after it is checked.
    const first = result.rows[0] || null;
    const passwordValid = verifyPassword(password, first?.password_hash || DUMMY_PASSWORD_HASH);
    const row = !passwordValid ? null : result.rows.length === 1 && !tenantId ? first : result.rows.find((item) => item.tenant_id === tenantId) || null;
    if (passwordValid && !tenantId && result.rows.length > 1) {
      await client.query(`DELETE FROM portal_login_attempts WHERE email_hash = $1`, [emailHash]);
      return { chooseTenant: true, tenants: result.rows.map((item) => ({ id: item.tenant_id, name: item.tenant_name, isDemo: item.is_demo })) };
    }
    if (!row || !passwordValid) {
      const counted = (await client.query(
        `INSERT INTO portal_login_attempts (email_hash, failures, window_started_at, locked_until)
         VALUES ($1, 1, now(), NULL)
         ON CONFLICT (email_hash) DO UPDATE SET
           failures = CASE WHEN portal_login_attempts.window_started_at < now() - interval '15 minutes' THEN 1 ELSE portal_login_attempts.failures + 1 END,
           window_started_at = CASE WHEN portal_login_attempts.window_started_at < now() - interval '15 minutes' THEN now() ELSE portal_login_attempts.window_started_at END,
           locked_until = CASE WHEN portal_login_attempts.window_started_at < now() - interval '15 minutes' THEN NULL
             WHEN portal_login_attempts.failures + 1 >= 5 THEN now() + interval '15 minutes' ELSE NULL END
         RETURNING failures, locked_until`,
        [emailHash],
      )).rows[0];
      return { denied: true, failures: counted };
    }
    await client.query(`DELETE FROM portal_login_attempts WHERE email_hash = $1`, [emailHash]);
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600 * 1000).toISOString();
    await client.query(
      `INSERT INTO portal_sessions (token_hash, user_id, tenant_id, expires_at) VALUES ($1, $2, $3, $4)`,
      [hashToken(token), row.user_id, row.tenant_id, expiresAt],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.login', 'user', $4, $5::jsonb)`,
      [row.tenant_id, row.user_id, row.email, String(row.user_id), JSON.stringify({ requestId })],
    );
    return { token, expiresAt, user: { id: row.user_id, email: row.email, name: row.name, role: row.roles[0], roles: row.roles }, tenant: { id: row.tenant_id, name: row.tenant_name, isDemo: row.is_demo } };
  }, options);
  if (outcome.denied) {
    // How many tries are left is said per address, whether or not it has an account.
    const locked = outcome.rateLimited || Boolean(outcome.failures?.locked_until);
    const left = Math.max(0, LOGIN_ATTEMPTS - Number(outcome.failures?.failures || 0));
    throw Object.assign(portalError(locked ? "RATE_LIMITED" : "AUTH_INVALID", locked ? 429 : 401, "邮箱或密码错误"),
      locked ? {} : { fieldErrors: [{ field: "password", code: `ATTEMPTS_LEFT_${left}` }] });
  }
  return outcome;
}

async function resolvePortalSession(token, options = {}) {
  if (!token) return null;
  return withClient(async (client) => {
    const result = await client.query(
      `SELECT s.user_id, s.tenant_id, s.expires_at, s.revoked_at, s.created_at,
              u.email, u.name, u.is_active AS user_active, u.archived_at AS user_archived,
              m.roles, m.is_active AS member_active, m.archived_at AS member_archived,
              t.name AS tenant_name, t.slug AS tenant_slug, t.is_demo, t.archived_at AS tenant_archived, t.agent_enabled
       FROM portal_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN tenant_memberships m ON m.user_id = s.user_id AND m.tenant_id = s.tenant_id
       JOIN tenants t ON t.id = s.tenant_id
       WHERE s.token_hash = $1`,
      [hashToken(token)],
    );
    const row = result.rows[0];
    if (!row || row.revoked_at || new Date(row.expires_at).getTime() <= Date.now()
      || !row.user_active || row.user_archived || !row.member_active || row.member_archived || row.tenant_archived
      || !row.roles?.some((role) => CUSTOMER_ROLES.includes(role))) return null;
    if (new Date(row.expires_at).getTime() - Date.now() < (SESSION_HOURS * 60 - 10) * 60 * 1000) {
      await client.query(
        `UPDATE portal_sessions SET last_seen_at = now(), expires_at = least(now() + make_interval(hours => $2), created_at + make_interval(days => $3))
         WHERE token_hash = $1 AND revoked_at IS NULL`, [hashToken(token), SESSION_HOURS, SESSION_MAX_DAYS],
      );
    }
    return { userId: row.user_id, tenantId: row.tenant_id, email: row.email, name: row.name, roles: row.roles, tenantName: row.tenant_name, tenantSlug: row.tenant_slug, isDemo: row.is_demo, agentEnabled: Boolean(row.agent_enabled), expiresAt: row.expires_at };
  }, options);
}

async function revokePortalSession(token, options = {}) {
  if (!token) return false;
  return withClient(async (client) => {
    const result = await client.query(`UPDATE portal_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [hashToken(token)]);
    return result.rowCount > 0;
  }, options);
}

async function portalWorkspace(session, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  return withClient(async (client) => {
    const scoped = isScopedContributor(session);
    const projects = await client.query(
      `SELECT id, service_year, status, revision, created_at, to_jsonb(portal_annual_projects)->>'sealed_at' AS sealed_at
       FROM portal_annual_projects WHERE tenant_id = $1 ORDER BY service_year DESC`,
      [session.tenantId],
    );
    const deliveryPlans = await client.query(
      `SELECT i.id, i.project_id, i.name, p.id AS package_id, p.quarter, p.due_date::text AS due_date, count(s.id)::int AS shipment_count,
              coalesce(sum(s.quantity_t), 0)::text AS declared_quantity_t
       FROM cbam_importers i JOIN cbam_quarter_packages p ON p.tenant_id = i.tenant_id AND p.project_id = i.project_id AND p.importer_id = i.id
       LEFT JOIN cbam_export_shipments s ON s.tenant_id = i.tenant_id AND s.project_id = i.project_id AND s.importer_id = i.id
         AND extract(quarter FROM s.shipped_on) = p.quarter AND s.voided_at IS NULL
       WHERE i.tenant_id = $1 GROUP BY i.id, i.project_id, i.name, p.id, p.quarter ORDER BY i.name, p.quarter`,
      [session.tenantId],
    );
    const exportShipments = await client.query(
      `SELECT s.id, s.project_id, s.product_record_id, s.importer_id, s.shipped_on::text AS shipped_on,
              s.quantity_t::text AS quantity_t, s.source_ref, s.created_at, s.voided_at, s.void_reason,
              r.payload->>'name' AS product_name, r.payload->>'cnCode' AS cn_code, i.name AS importer_name, u.name AS entered_by, vu.name AS voided_by
       FROM cbam_export_shipments s
       JOIN portal_project_records r ON r.tenant_id = s.tenant_id AND r.project_id = s.project_id AND r.id = s.product_record_id
       JOIN cbam_importers i ON i.tenant_id = s.tenant_id AND i.project_id = s.project_id AND i.id = s.importer_id
       JOIN users u ON u.id = s.created_by
       LEFT JOIN users vu ON vu.id = s.voided_by
       WHERE s.tenant_id = $1 ORDER BY s.shipped_on DESC, s.created_at DESC`,
      [session.tenantId],
    );
    const shipmentReviews = await client.query(
      `SELECT DISTINCT ON (v.shipment_id) v.id, v.shipment_id, v.evidence_id, v.evidence_sha256,
              v.source_locator, v.source_locators, v.observed_ref, v.observed_cn_code, v.observed_quantity::text,
              v.observed_unit, v.product_cn_code_at_review, v.cn_mapping_confirmed, v.matched, v.reviewed_at,
              e.filename, e.sha256 AS current_sha256, e.status AS evidence_status,
              e.declared_document_type, scan.status AS scan_status, scan.source_sha256 AS scan_sha256,
              r.payload->>'cnCode' AS current_cn_code, s.voided_at AS shipment_voided_at,
              u.name AS reviewed_by,
              EXISTS (SELECT 1 FROM portal_evidence replacement WHERE replacement.tenant_id = v.tenant_id
                AND replacement.supersedes_evidence_id = e.id AND replacement.status = 'STORED') AS replaced
       FROM cbam_shipment_evidence_reviews v
       JOIN cbam_export_shipments s ON s.id = v.shipment_id AND s.tenant_id = v.tenant_id
       JOIN portal_project_records r ON r.id = s.product_record_id AND r.tenant_id = v.tenant_id
       JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
       LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
       JOIN users u ON u.id = v.reviewed_by
       WHERE v.tenant_id = $1 ORDER BY v.shipment_id, v.reviewed_at DESC, v.id DESC`,
      [session.tenantId],
    );
    // Each current customs original: the latest shipment reading, and whether it runs by itself.
    const shipmentReads = await client.query(
      `SELECT e.id AS evidence_id, j.status, j.error_code,
              (SELECT count(*)::int FROM cbam_shipment_source_candidates c WHERE c.job_id = j.id) AS candidates,
              e.created_at >= COALESCE((SELECT applied_at FROM schema_migrations
                WHERE id = '045_cbam_shipment_source_candidates'), '-infinity'::timestamptz) AS auto,
              q.requested_at, u.name AS requested_by
       FROM portal_evidence e
       LEFT JOIN LATERAL (SELECT id, status, error_code FROM extraction_jobs x WHERE x.tenant_id = e.tenant_id
         AND x.evidence_id = e.id AND x.extractor_version LIKE '%-shipment' ORDER BY x.created_at DESC, x.id DESC LIMIT 1) j ON true
       LEFT JOIN shipment_source_read_requests q ON q.tenant_id = e.tenant_id AND q.evidence_id = e.id
       LEFT JOIN users u ON u.id = q.requested_by
       WHERE e.tenant_id = $1 AND e.status = 'STORED' AND e.declared_document_type = 'CUSTOMS_EXPORT'`, [session.tenantId],
    );
    const shipmentCandidates = await client.query(
      `SELECT c.id, c.project_id, c.evidence_id, c.proposal, c.source_locators, c.flags, c.status, c.revision,
              e.filename, e.status AS evidence_status, e.declared_document_type,
              scan.status AS scan_status, scan.source_sha256 AS scan_sha256,
              e.sha256 AS evidence_sha256, d.source_sha256 AS derivative_source_sha256,
              EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = c.tenant_id
                AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') AS replaced,
              EXISTS (SELECT 1 FROM evidence_derivatives later WHERE later.tenant_id = c.tenant_id
                AND later.evidence_id = e.id AND (later.created_at, later.id) > (d.created_at, d.id)) AS newer_derivative
       FROM cbam_shipment_source_candidates c
       JOIN portal_evidence e ON e.id = c.evidence_id AND e.tenant_id = c.tenant_id
       JOIN extraction_jobs j ON j.id = c.job_id AND j.tenant_id = c.tenant_id
       JOIN evidence_derivatives d ON d.id = j.derivative_id AND d.tenant_id = c.tenant_id
       LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
       WHERE c.tenant_id = $1 AND c.status = 'READY_FOR_REVIEW'
       ORDER BY c.created_at DESC, c.id DESC LIMIT 100`, [session.tenantId],
    );
    const productScope = await client.query(
      `SELECT s.id, s.project_id, s.product_record_id, s.excluded_name, s.excluded_cn_code, s.decision, s.reason,
              s.created_at, u.name AS recorded_by, r.payload->>'name' AS product_name, r.payload->>'cnCode' AS product_cn_code
       FROM cbam_product_scope_statements s JOIN users u ON u.id = s.created_by
       LEFT JOIN portal_project_records r ON r.tenant_id = s.tenant_id AND r.project_id = s.project_id AND r.id = s.product_record_id
       WHERE s.tenant_id = $1 AND s.voided_at IS NULL ORDER BY s.created_at DESC, s.id DESC`,
      [session.tenantId],
    );
    const export12m = await client.query(
      `SELECT l.project_id, l.record_id, coalesce(sum(s.quantity_t), 0)::text AS quantity_t,
              count(s.id)::int AS shipment_count, (current_date - interval '12 months')::date::text AS period_start,
              current_date::text AS period_end
       FROM project_master_links l JOIN enterprise_masters m ON m.tenant_id = l.tenant_id AND m.id = l.master_id AND m.kind = 'product'
       LEFT JOIN project_master_links prior ON prior.tenant_id = l.tenant_id AND prior.master_id = l.master_id
       LEFT JOIN cbam_export_shipments s ON s.tenant_id = l.tenant_id AND s.product_record_id = prior.record_id
         AND s.voided_at IS NULL AND s.shipped_on BETWEEN (current_date - interval '12 months')::date AND current_date
       WHERE l.tenant_id = $1 GROUP BY l.project_id, l.record_id ORDER BY l.project_id, l.record_id`,
      [session.tenantId],
    );
    const records = await client.query(
      `SELECT r.id, r.project_id, r.kind, r.payload, r.created_at, master.master_id
       FROM portal_project_records r JOIN portal_annual_projects p ON p.id = r.project_id
       LEFT JOIN project_master_links master ON master.record_id = r.id AND master.tenant_id = r.tenant_id
       WHERE r.tenant_id = $1 AND p.tenant_id = $1 ORDER BY r.created_at, r.id`,
      [session.tenantId],
    );
    const evidence = options.includeEvidence === false ? { rows: [] } : await client.query(
      `SELECT e.id, e.project_id, e.material_request_id, e.version, e.filename, e.media_type,
              e.declared_document_type, e.supersedes_evidence_id,
              e.byte_length, e.sha256, e.created_at, e.stored_at,
              scan.status AS scan_status, scan.error_code AS scan_error_code,
              parse.status AS parse_status, parse.error_code AS parse_error_code
       FROM portal_evidence e JOIN portal_annual_projects p ON p.id = e.project_id
       LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
       LEFT JOIN LATERAL (SELECT status, error_code FROM evidence_parse_jobs
                          WHERE tenant_id = $1 AND evidence_id = e.id
                          ORDER BY created_at DESC, id DESC LIMIT 1) parse ON true
       WHERE e.tenant_id = $1 AND p.tenant_id = $1 AND e.status = 'STORED'
       ORDER BY e.created_at DESC, e.id DESC`,
      [session.tenantId],
    );
    const assetCatalogExists = (await client.query("SELECT to_regclass('enterprise_assets') IS NOT NULL AS available")).rows[0].available;
    // shortcut: facility name is the current project label; pin a master version when enterprise master data lands.
    const assets = assetCatalogExists ? await client.query(
      `SELECT a.id, a.source_evidence_id, a.project_id, a.material_request_id,
              a.facility_record_id, a.requested_period, a.created_at,
              v.id AS version_id, v.revision, v.class_code, v.classification_status,
              v.classification_source, v.declared_document_type,
              taxonomy.label AS class_label, taxonomy.data_item_code, e.filename, e.sha256,
              e.supersedes_evidence_id, facility.payload->>'name' AS facility_name,
              scan.status AS scan_status, scan.error_code AS scan_error_code,
              parse.status AS parse_status, parse.error_code AS parse_error_code,
              (SELECT d.stats->'skippedSheets' FROM evidence_derivatives d WHERE d.tenant_id = $1 AND d.evidence_id = e.id ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS skipped_sheets
       FROM enterprise_assets a
       JOIN LATERAL (SELECT id, revision, class_code, classification_status,
                           classification_source, declared_document_type
                     FROM enterprise_asset_versions WHERE tenant_id = $1 AND asset_id = a.id
                     ORDER BY revision DESC LIMIT 1) v ON true
       JOIN enterprise_asset_taxonomy taxonomy ON taxonomy.class_code = v.class_code
       JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = $1 AND e.status = 'STORED'
       LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
       LEFT JOIN LATERAL (SELECT status, error_code FROM evidence_parse_jobs
                          WHERE tenant_id = $1 AND evidence_id = e.id
                          ORDER BY created_at DESC, id DESC LIMIT 1) parse ON true
       -- Unfiled documents have no facility yet.
       LEFT JOIN portal_project_records facility ON facility.id = a.facility_record_id
         AND facility.tenant_id = $1 AND facility.kind = 'facility'
       WHERE a.tenant_id = $1 AND NOT $2::boolean
       ORDER BY a.created_at DESC, a.id DESC`,
      [session.tenantId, Boolean(session.isDemo)],
    ) : { rows: [] };
    // Voided uploads stay listed for audit, apart from the files in use.
    const voided = !session.isDemo && (await client.query("SELECT to_regclass('evidence_voids') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
      `SELECT e.id, e.project_id, e.filename, v.reason, v.voider_name, v.created_at FROM evidence_voids v JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
       WHERE v.tenant_id = $1 ORDER BY v.created_at DESC LIMIT 100`, [session.tenantId],
    )).rows : [];
    // Who works in this enterprise, so the page can say who does a step: names and roles only.
    const team = (await client.query(
      `SELECT u.id, u.name, m.roles FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE m.tenant_id = $1 AND m.is_active AND m.archived_at IS NULL AND m.roles && $2::text[] ORDER BY m.created_at`, [session.tenantId, CUSTOMER_ROLES],
    )).rows.map((row) => ({ id: row.id, name: row.name, roles: row.roles, self: row.id === session.userId }));
    const assigned = scoped ? records.rows.filter((row) => row.kind === "material_request"
      && row.payload.assigneeUserId === session.userId) : [];
    const requestIds = new Set(assigned.map((row) => row.id));
    const facilityIds = new Set(assigned.map((row) => row.payload.facilityId).filter(Boolean));
    const links = records.rows.filter((row) => row.kind === "production_link" && facilityIds.has(row.payload.facilityId));
    const productIds = new Set(links.map((row) => row.payload.productId));
    const visibleRecords = scoped ? records.rows.filter((row) => requestIds.has(row.id)
      || row.kind === "facility" && facilityIds.has(row.id)
      || row.kind === "production_link" && facilityIds.has(row.payload.facilityId)
      || row.kind === "product" && productIds.has(row.id)) : records.rows;
    const visibleEvidence = scoped ? evidence.rows.filter((row) => requestIds.has(row.material_request_id)) : evidence.rows;
    // Where this enterprise came from: the lead it was opened from, and the trial it carried.
    const origin = !session.isDemo && (await client.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'leads' AND column_name = 'converted_tenant_id'")).rowCount ? (await client.query(
      "SELECT public_id, context FROM leads WHERE converted_tenant_id = $1 AND deleted_at IS NULL", [session.tenantId],
    )).rows[0] : null;
    return {
      origin: !scoped && origin ? { leadId: origin.public_id, cnCode: /^\d{8}$/.test(String(origin.context?.cnCode || "")) ? origin.context.cnCode : null,
        quantity: Number(origin.context?.quantity) > 0 ? Number(origin.context.quantity) : null, year: origin.context?.year || null } : null,
      team,
      today: (await client.query("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS today")).rows[0].today,
      deliveryPlans: (scoped ? [] : deliveryPlans.rows).map((row) => ({ importerId: row.id, projectId: row.project_id, importer: row.name,
        packageId: row.package_id, quarter: row.quarter, dueDate: row.due_date,
        shipmentCount: row.shipment_count, declaredQuantityT: row.declared_quantity_t })),
      exportShipments: (scoped ? [] : exportShipments.rows).map((row) => ({ id: row.id, projectId: row.project_id, productId: row.product_record_id,
        importerId: row.importer_id, shippedOn: row.shipped_on, quarter: Math.floor((Number(row.shipped_on.slice(5, 7)) - 1) / 3) + 1,
        quantityT: row.quantity_t, sourceRef: row.source_ref, product: row.product_name, cnCode: row.cn_code,
        importer: row.importer_name, enteredBy: row.entered_by, createdAt: row.created_at,
        voidedAt: row.voided_at, voidReason: row.void_reason, voidedBy: row.voided_by })),
      shipmentReviews: (scoped ? [] : shipmentReviews.rows).map((row) => {
        const current = !row.shipment_voided_at && row.evidence_status === "STORED"
          && row.declared_document_type === "CUSTOMS_EXPORT" && row.scan_status === "CLEAN"
          && row.scan_sha256 === row.current_sha256
          && row.evidence_sha256 === row.current_sha256 && !row.replaced
          && row.product_cn_code_at_review === row.current_cn_code;
        return { id: row.id, shipmentId: row.shipment_id, evidenceId: row.evidence_id, filename: row.filename,
          sourceLocator: row.source_locator, sourceLocators: row.source_locators,
          observedRef: row.observed_ref, observedCnCode: row.observed_cn_code,
          observedQuantity: row.observed_quantity, observedUnit: row.observed_unit,
          productCnCodeAtReview: row.product_cn_code_at_review, cnMappingConfirmed: row.cn_mapping_confirmed,
          reviewedBy: row.reviewed_by,
          reviewedAt: row.reviewed_at, status: current ? (row.matched ? "MATCHED" : "MISMATCH") : "STALE" };
      }),
      shipmentReads: (scoped ? [] : shipmentReads.rows).map((row) => ({ evidenceId: row.evidence_id, status: row.status,
        errorCode: row.error_code, candidates: row.candidates, auto: row.auto, requestedAt: row.requested_at, requestedBy: row.requested_by })),
      shipmentCandidates: (scoped ? [] : shipmentCandidates.rows).map((row) => ({ id: row.id, projectId: row.project_id,
        evidenceId: row.evidence_id, filename: row.filename, proposal: row.proposal, sourceLocators: row.source_locators,
        flags: row.flags, revision: row.revision,
        current: row.evidence_status === "STORED" && row.declared_document_type === "CUSTOMS_EXPORT"
          && row.scan_status === "CLEAN" && row.scan_sha256 === row.evidence_sha256
          && row.derivative_source_sha256 === row.evidence_sha256 && !row.replaced && !row.newer_derivative })),
      productScope: (scoped ? [] : productScope.rows).map((row) => ({ id: row.id, projectId: row.project_id, productId: row.product_record_id,
        name: row.product_name || row.excluded_name, cnCode: row.product_cn_code || row.excluded_cn_code,
        decision: row.decision, reason: row.reason, recordedBy: row.recorded_by, createdAt: row.created_at })),
      export12m: (scoped ? [] : export12m.rows).map((row) => ({ projectId: row.project_id, productId: row.record_id, quantityT: row.quantity_t,
        shipmentCount: row.shipment_count, periodStart: row.period_start, periodEnd: row.period_end })),
      voidedEvidence: (scoped ? [] : voided).map((row) => ({ id: row.id, projectId: row.project_id, filename: row.filename, reason: row.reason, voidedBy: row.voider_name, voidedAt: row.created_at })),
      user: { id: session.userId, name: session.name, email: session.email, roles: session.roles },
      tenant: { id: session.tenantId, name: session.tenantName, isDemo: session.isDemo },
      projects: projects.rows.map((row) => ({
        id: row.id, year: row.service_year, status: row.status,
        revision: row.revision, createdAt: row.created_at, sealedAt: row.sealed_at,
      })),
      records: visibleRecords.map((row) => ({
        id: row.id, projectId: row.project_id, kind: row.kind,
        ...row.payload, masterId: row.master_id || null, createdAt: row.created_at,
      })),
      evidence: visibleEvidence.map((row) => ({
        id: row.id, projectId: row.project_id, materialRequestId: row.material_request_id,
        version: row.version, filename: row.filename, mediaType: row.media_type,
        declaredDocumentType: row.declared_document_type, supersedesEvidenceId: row.supersedes_evidence_id,
        byteLength: row.byte_length, sha256: row.sha256,
        createdAt: row.created_at, storedAt: row.stored_at,
        scanStatus: row.scan_status || "QUEUED", scanErrorCode: row.scan_error_code,
        parseStatus: row.parse_status, parseErrorCode: row.parse_error_code,
      })),
      assets: (scoped ? assets.rows.filter((row) => requestIds.has(row.material_request_id)) : assets.rows).map((row) => ({
        id: row.id, evidenceId: row.source_evidence_id, projectId: row.project_id,
        materialRequestId: row.material_request_id, facilityRecordId: row.facility_record_id,
        facilityName: row.facility_name, requestedPeriod: row.requested_period,
        versionId: row.version_id, revision: row.revision,
        classCode: row.class_code, classLabel: row.class_label, dataItemCode: row.data_item_code,
        classificationStatus: row.classification_status,
        classificationSource: row.classification_source,
        skippedSheets: row.skipped_sheets || [], declaredDocumentType: row.declared_document_type, filename: row.filename,
        sha256: row.sha256, supersedesEvidenceId: row.supersedes_evidence_id,
        createdAt: row.created_at,
        scanStatus: row.scan_status || "QUEUED", scanErrorCode: row.scan_error_code,
        parseStatus: row.parse_status, parseErrorCode: row.parse_error_code,
      })),
    };
  }, options);
}

// A mistaken upload is voided with a reason; the original stays for audit. A file any
// confirmed value or adopted scope item came from is corrected instead.
async function voidPortalEvidence(session, { evidenceId, reason, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  const why = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (!/^[0-9a-f-]{36}$/i.test(String(evidenceId || "")) || why.length < 2 || why.length > 300) throw portalError("VALIDATION_FAILED", 400, "请写明作废原因");
  return withTransaction(async (client) => {
    const evidence = (await client.query(
      `SELECT e.id, e.tenant_id, e.project_id, e.filename, u.name, u.email FROM portal_evidence e
       JOIN tenant_memberships m ON m.tenant_id = e.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
       JOIN users u ON u.id = m.user_id
       JOIN tenants t ON t.id = e.tenant_id AND NOT t.is_demo
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED' FOR UPDATE OF e`,
      [evidenceId, session.tenantId, session.userId, ["customer_admin", "customer_owner"]],
    )).rows[0];
    if (!evidence) throw portalError("RESOURCE_NOT_FOUND", 404, "文件不存在或当前账号不能作废");
    const used = (await client.query(
      `SELECT 1 FROM activity_fact_versions WHERE tenant_id = $1 AND (evidence_id = $2 OR verification_evidence_id = $2)
       UNION ALL SELECT 1 FROM scope_candidates WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'ACCEPTED' LIMIT 1`,
      [session.tenantId, evidenceId],
    )).rowCount;
    if (used) throw portalError("REVISION_CONFLICT", 409, "已有确认的数据来自这份文件，请用更正");
    await client.query("UPDATE portal_evidence SET status = 'VOIDED' WHERE id = $1", [evidenceId]);
    await client.query(
      `INSERT INTO evidence_voids (tenant_id, evidence_id, reason, voided_by, voider_name) VALUES ($1, $2, $3, $4, $5)`,
      [session.tenantId, evidenceId, why, session.userId, evidence.name || evidence.email],
    );
    // Proposals read from it no longer stand.
    await client.query("UPDATE extraction_candidates SET status = 'SUPERSEDED', revision = revision + 1 WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW'", [session.tenantId, evidenceId]);
    await client.query("UPDATE scope_candidates SET status = 'SUPERSEDED', revision = revision + 1 WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW'", [session.tenantId, evidenceId]);
    await client.query("UPDATE filing_candidates SET status = 'SUPERSEDED', revision = revision + 1 WHERE tenant_id = $1 AND evidence_id = $2 AND status = 'READY_FOR_REVIEW'", [session.tenantId, evidenceId]);
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.evidence.void', 'portal_evidence', $4, $5::jsonb)`,
      [session.tenantId, session.userId, evidence.email, evidenceId, JSON.stringify({ projectId: evidence.project_id, filename: evidence.filename, reason: why, requestId })],
    );
    return { evidenceId, status: "VOIDED" };
  }, options);
}

async function reservePortalEvidence(session, { materialRequestId, filename, mediaType, byteLength, sha256, declaredDocumentType = "UNCLASSIFIED", supersedesEvidenceId = null, requestId = null }, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(materialRequestId || ""))) throw portalError("VALIDATION_FAILED", 400, "材料计划标识不正确");
  if (typeof filename !== "string" || !filename || filename.length > 180 || /[\\/\x00-\x1f\x7f]/.test(filename)) throw portalError("VALIDATION_FAILED", 400, "文件名不正确");
  if (!Number.isInteger(byteLength) || byteLength < 1 || byteLength > MAX_EVIDENCE_BYTES || !/^[0-9a-f]{64}$/.test(String(sha256 || ""))
    || !Object.values(MEDIA_TYPES).includes(mediaType)) throw portalError("VALIDATION_FAILED", 400, "文件内容不符合上传要求");
  if (!DOCUMENT_TYPES.includes(declaredDocumentType)) {
    throw portalError("VALIDATION_FAILED", 400, "请选择有效的资料类型");
  }
  if (supersedesEvidenceId !== null && !/^[0-9a-f-]{36}$/i.test(String(supersedesEvidenceId))) {
    throw portalError("VALIDATION_FAILED", 400, "被替代文件标识不正确");
  }
  const expertProjectId = options.expertProjectId || null;
  if (expertProjectId && supersedesEvidenceId) throw portalError("VALIDATION_FAILED", 400, "专家补充原件不能替换企业上传的文件");
  return withTransaction(async (client) => {
    const request = (await client.query(
      expertProjectId ? `SELECT r.project_id, r.payload->>'dataItemCode' AS item FROM portal_project_records r
       JOIN portal_annual_projects p ON p.id = r.project_id AND p.tenant_id = r.tenant_id
       JOIN tenants t ON t.id = r.tenant_id
       JOIN service_assignments a ON a.project_id = r.project_id AND a.tenant_id = r.tenant_id
         AND a.staff_user_id = $3 AND a.role = 'EXPERT' AND a.revoked_at IS NULL
       JOIN users u ON u.id = a.staff_user_id
       WHERE r.id = $1 AND r.tenant_id = $2 AND r.project_id = $4
         AND r.kind = 'material_request' AND r.payload->>'status' = 'DRAFT'
         AND r.payload->>'dataItemCode' = 'SCOPE_DOCUMENTS'
         AND p.status IN ('SETUP_DRAFT', 'ACTIVE') AND p.sealed_at IS NULL
         AND NOT t.is_demo AND t.archived_at IS NULL AND u.is_active
       FOR UPDATE OF r` : `SELECT r.project_id, r.payload->>'dataItemCode' AS item FROM portal_project_records r
       JOIN enterprise_asset_taxonomy taxonomy ON taxonomy.data_item_code = r.payload->>'dataItemCode'
       JOIN portal_annual_projects p ON p.id = r.project_id AND p.tenant_id = r.tenant_id
       JOIN tenants t ON t.id = r.tenant_id
       JOIN tenant_memberships m ON m.tenant_id = r.tenant_id AND m.user_id = $3
       JOIN users u ON u.id = m.user_id
       WHERE r.id = $1 AND r.tenant_id = $2 AND r.kind = 'material_request'
         AND r.payload->>'status' = 'DRAFT' AND r.payload->>'dataItemCode' = ANY($5::text[])
         AND p.status IN ('SETUP_DRAFT', 'ACTIVE') AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $4::text[]
         AND (m.roles && ARRAY['customer_admin','customer_owner']::text[]
           OR r.payload->>'assigneeUserId' = $3::text) FOR UPDATE OF r`,
      expertProjectId ? [materialRequestId, session.tenantId, session.userId, expertProjectId]
        : [materialRequestId, session.tenantId, session.userId, ["customer_admin", "customer_owner", "customer_contrib"], Object.keys(DATA_ITEMS)],
    )).rows[0];
    if (!request) throw portalError("RESOURCE_NOT_FOUND", 404, "材料计划不存在或当前账号无权上传");
    // The same file twice would be filed and read twice; a correction names the file it replaces.
    if (!supersedesEvidenceId && (await client.query(
      `SELECT 1 FROM portal_evidence e WHERE e.tenant_id = $1 AND e.project_id = $2 AND e.sha256 = $3 AND e.status IN ('PENDING', 'STORED')
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') LIMIT 1`,
      [session.tenantId, request.project_id, sha256],
    )).rowCount) throw portalError("REVISION_CONFLICT", 409, "这份文件已经上传过");
    if (supersedesEvidenceId) {
      const previous = (await client.query(
        `SELECT id FROM portal_evidence WHERE id = $1 AND tenant_id = $2 AND material_request_id = $3
           AND status = 'STORED' FOR UPDATE`,
        [supersedesEvidenceId, session.tenantId, materialRequestId],
      )).rows[0];
      if (!previous) throw portalError("RESOURCE_NOT_FOUND", 404, "被替代文件不属于当前材料计划");
      const alreadyReplaced = (await client.query(
        `SELECT 1 FROM portal_evidence WHERE supersedes_evidence_id = $1 AND status IN ('PENDING', 'STORED')`,
        [supersedesEvidenceId],
      )).rows[0];
      if (alreadyReplaced) throw portalError("REVISION_CONFLICT", 409, "该文件已有更正记录，请刷新后重试");
    }
    const evidenceId = crypto.randomUUID();
    const usage = (await client.query(
      `SELECT coalesce(max(version), 0) + 1 AS next_version,
              count(*) FILTER (WHERE status = 'STORED')::int AS stored_count,
              count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS recent_count
       FROM portal_evidence WHERE material_request_id = $1`,
      [materialRequestId],
    )).rows[0];
    // The unfiled inbox takes a year's documents at once; files leave it when they are filed.
    const inbox = Boolean(dataItem(request.item)?.inbox);
    if (usage.stored_count >= (inbox ? 200 : 20)) throw portalError("VALIDATION_FAILED", 400, inbox ? "待归类资料最多 200 份，请先归类" : "同一材料计划最多保存 20 个文件版本");
    if (usage.recent_count >= (inbox ? 200 : 40)) throw portalError("RATE_LIMITED", 429, "今日上传尝试过多，请稍后再试");
    const version = Number(usage.next_version);
    const objectKey = `portal-evidence/${session.tenantId}/${request.project_id}/${materialRequestId}/${evidenceId}`;
    const row = (await client.query(
      `INSERT INTO portal_evidence (id, tenant_id, project_id, material_request_id, version, object_key,
         filename, media_type, byte_length, sha256, created_by, expert_uploaded_by, declared_document_type, supersedes_evidence_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING id, project_id, material_request_id, version, object_key, filename, media_type,
                 byte_length, sha256, declared_document_type, supersedes_evidence_id`,
      [evidenceId, session.tenantId, request.project_id, materialRequestId, version, objectKey, filename, mediaType, byteLength, sha256,
        expertProjectId ? null : session.userId, expertProjectId ? session.userId : null, declaredDocumentType, supersedesEvidenceId],
    )).rows[0];
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.evidence.reserve', 'portal_evidence', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, evidenceId, JSON.stringify({ materialRequestId, uploadOrder: version, sha256, byteLength, declaredDocumentType, supersedesEvidenceId, expertUpload: Boolean(expertProjectId), requestId })],
    );
    return { id: row.id, projectId: row.project_id, materialRequestId: row.material_request_id, version: row.version,
      objectKey: row.object_key, filename: row.filename, mediaType: row.media_type, byteLength: row.byte_length, sha256: row.sha256,
      declaredDocumentType: row.declared_document_type, supersedesEvidenceId: row.supersedes_evidence_id };
  }, options);
}

async function setPortalEvidenceStatus(session, evidenceId, status, requestId = null, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!["STORED", "FAILED"].includes(status)) throw portalError("VALIDATION_FAILED", 400, "证据状态不正确");
  const expertProjectId = options.expertProjectId || null;
  return withTransaction(async (client) => {
    const row = (await client.query(
      expertProjectId ? `UPDATE portal_evidence e SET status = $4, stored_at = CASE WHEN $4 = 'STORED' THEN now() ELSE NULL END
       FROM portal_project_records r, service_assignments a, users u
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.expert_uploaded_by = $3 AND e.status = 'PENDING'
         AND e.project_id = $5 AND r.id = e.material_request_id AND r.tenant_id = e.tenant_id
         AND r.project_id = e.project_id AND r.kind = 'material_request'
         AND r.payload->>'dataItemCode' = 'SCOPE_DOCUMENTS'
         AND a.project_id = e.project_id AND a.tenant_id = e.tenant_id
         AND a.staff_user_id = $3 AND a.role = 'EXPERT' AND a.revoked_at IS NULL
         AND u.id = $3 AND u.is_active
       RETURNING e.id, e.project_id, e.material_request_id, e.version, e.filename, e.media_type,
                 e.byte_length, e.sha256, e.stored_at, e.declared_document_type, e.supersedes_evidence_id`
        : `UPDATE portal_evidence e SET status = $4, stored_at = CASE WHEN $4 = 'STORED' THEN now() ELSE NULL END
       FROM portal_project_records r, tenant_memberships m, users u
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.created_by = $3 AND e.status = 'PENDING'
         AND r.id = e.material_request_id AND r.tenant_id = e.tenant_id
         AND m.tenant_id = e.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL
         AND u.id = $3 AND u.is_active AND u.archived_at IS NULL
         AND (m.roles && ARRAY['customer_admin','customer_owner']::text[]
           OR ('customer_contrib' = ANY(m.roles) AND r.payload->>'assigneeUserId' = $3::text))
       RETURNING e.id, e.project_id, e.material_request_id, e.version, e.filename, e.media_type,
                 e.byte_length, e.sha256, e.stored_at, e.declared_document_type, e.supersedes_evidence_id`,
      expertProjectId ? [evidenceId, session.tenantId, session.userId, status, expertProjectId]
        : [evidenceId, session.tenantId, session.userId, status],
    )).rows[0];
    if (!row) throw portalError("RESOURCE_NOT_FOUND", 404, "待上传文件不存在");
    let asset = null;
    if (status === "STORED") {
      const inserted = (await client.query(
        `INSERT INTO enterprise_assets (tenant_id, asset_type, source_evidence_id, project_id,
           material_request_id, facility_record_id, requested_period, created_by, expert_uploaded_by, created_at)
         SELECT e.tenant_id, 'EVIDENCE', e.id, e.project_id, e.material_request_id,
                (r.payload->>'facilityId')::uuid, r.payload->>'period', e.created_by, e.expert_uploaded_by, e.stored_at
         FROM portal_evidence e
         JOIN portal_project_records r ON r.id = e.material_request_id
           AND r.tenant_id = e.tenant_id AND r.project_id = e.project_id
         JOIN enterprise_asset_taxonomy taxonomy ON taxonomy.data_item_code = r.payload->>'dataItemCode'
         WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED' AND r.kind = 'material_request'
         ON CONFLICT (source_evidence_id) DO NOTHING RETURNING id`,
        [evidenceId, session.tenantId],
      )).rows[0];
      asset = inserted || (await client.query(
        `SELECT id FROM enterprise_assets WHERE tenant_id = $1 AND source_evidence_id = $2`,
        [session.tenantId, evidenceId],
      )).rows[0];
      if (!asset) throw portalError("DEPENDENCY_UNAVAILABLE", 503, "证据分类字典不可用");
      const version = (await client.query(
        `INSERT INTO enterprise_asset_versions (tenant_id, asset_id, revision, class_code,
           classification_status, classification_source, declared_document_type, created_by, expert_uploaded_by)
         SELECT a.tenant_id, a.id, 1, taxonomy.class_code, 'PROPOSED', 'MATERIAL_REQUEST',
                e.declared_document_type, e.created_by, e.expert_uploaded_by
         FROM enterprise_assets a
         JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = a.tenant_id
         JOIN portal_project_records r ON r.id = a.material_request_id AND r.tenant_id = a.tenant_id
         JOIN enterprise_asset_taxonomy taxonomy ON taxonomy.data_item_code = r.payload->>'dataItemCode'
         WHERE a.id = $1 AND a.tenant_id = $2
         ON CONFLICT (asset_id, revision) DO NOTHING RETURNING id`,
        [asset.id, session.tenantId],
      )).rows[0] || (await client.query(
        `SELECT id FROM enterprise_asset_versions WHERE tenant_id = $1 AND asset_id = $2 AND revision = 1`,
        [session.tenantId, asset.id],
      )).rows[0];
      if (!version) throw portalError("DEPENDENCY_UNAVAILABLE", 503, "证据分类版本不可用");
      asset.versionId = version.id;
      await client.query(
        `INSERT INTO evidence_processing_jobs (tenant_id, evidence_id, stage, source_sha256)
         VALUES ($1, $2, 'SCAN', $3) ON CONFLICT (evidence_id, stage) DO NOTHING`,
        [session.tenantId, evidenceId, row.sha256],
      );
    }
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $4, 'portal_evidence', $5, $6::jsonb)`,
      [session.tenantId, session.userId, session.email, `${expertProjectId ? "expert" : "portal"}.evidence.${status.toLowerCase()}`, evidenceId, JSON.stringify({ requestId })],
    );
    return { id: row.id, projectId: row.project_id, materialRequestId: row.material_request_id, version: row.version,
      filename: row.filename, mediaType: row.media_type, byteLength: row.byte_length, sha256: row.sha256, storedAt: row.stored_at,
      declaredDocumentType: row.declared_document_type, supersedesEvidenceId: row.supersedes_evidence_id,
      ...(asset ? { assetId: asset.id, assetVersionId: asset.versionId, scanStatus: "QUEUED" } : {}) };
  }, options);
}

async function getPortalEvidence(session, evidenceId, requestId = null, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(evidenceId || ""))) throw portalError("VALIDATION_FAILED", 400, "文件标识不正确");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `SELECT e.id, e.object_key, e.filename, e.media_type, e.byte_length, e.sha256
       FROM portal_evidence e
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
         AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       JOIN portal_annual_projects p ON p.id = e.project_id AND p.tenant_id = e.tenant_id
       JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id
       JOIN tenants t ON t.id = e.tenant_id
       JOIN tenant_memberships m ON m.tenant_id = e.tenant_id AND m.user_id = $3
       JOIN users u ON u.id = m.user_id
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED'
         AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $4::text[]
         AND (m.roles && ARRAY['customer_admin','customer_owner','customer_approver']::text[]
           OR r.payload->>'assigneeUserId' = $3::text)`,
      [evidenceId, session.tenantId, session.userId, CUSTOMER_ROLES],
    )).rows[0];
    if (!row) throw portalError("RESOURCE_NOT_FOUND", 404, "文件不存在或当前账号无权访问");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.evidence.download', 'portal_evidence', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, evidenceId, JSON.stringify({ requestId })],
    );
    return { id: row.id, objectKey: row.object_key, filename: row.filename, mediaType: row.media_type,
      byteLength: row.byte_length, sha256: row.sha256 };
  }, options);
}

// Reuse the original's tenant, membership and assignee check before disclosing
// its parsed cells. The derivative is kept in private storage, never in workspace JSON.
async function getPortalEvidencePreview(session, evidenceId, requestId = null, options = {}) {
  const original = await getPortalEvidence(session, evidenceId, requestId, options);
  const derivative = await withClient(async (client) => (await client.query(
    `SELECT d.object_key, d.sha256, d.byte_length
     FROM evidence_derivatives d
     JOIN portal_evidence e ON e.id = d.evidence_id AND e.tenant_id = d.tenant_id AND e.status = 'STORED'
     JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id
     JOIN tenant_memberships m ON m.tenant_id = e.tenant_id AND m.user_id = $4
     WHERE d.tenant_id = $1 AND d.evidence_id = $2 AND d.source_sha256 = $3
       AND m.is_active AND m.archived_at IS NULL AND m.roles && $5::text[]
       AND (m.roles && ARRAY['customer_admin','customer_owner','customer_approver']::text[]
         OR r.payload->>'assigneeUserId' = $4::text)
     ORDER BY d.created_at DESC, d.id DESC LIMIT 1`,
    [session.tenantId, original.id, original.sha256, session.userId, CUSTOMER_ROLES],
  )).rows[0] || null, options);
  return { original, derivative };
}

async function claimEvidenceScanJob(options = {}) {
  return withTransaction(async (client) => {
    const job = (await client.query(
      `SELECT j.id, j.tenant_id, j.evidence_id, j.attempts, j.source_sha256,
              e.object_key, e.byte_length
       FROM evidence_processing_jobs j
       JOIN portal_evidence e ON e.id = j.evidence_id AND e.tenant_id = j.tenant_id
       WHERE j.stage = 'SCAN' AND e.status = 'STORED' AND j.source_sha256 = e.sha256
         AND (j.status = 'QUEUED' OR (j.status = 'RUNNING' AND j.lease_until < now()))
       ORDER BY j.created_at, j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
    )).rows[0];
    if (!job) return null;
    const claimed = (await client.query(
      `UPDATE evidence_processing_jobs
       SET status = 'RUNNING', attempts = attempts + 1,
           lease_until = now() + interval '10 minutes', updated_at = now(), error_code = NULL
       WHERE id = $1 RETURNING attempts`,
      [job.id],
    )).rows[0];
    return { id: job.id, tenantId: job.tenant_id, evidenceId: job.evidence_id,
      objectKey: job.object_key, byteLength: job.byte_length, sha256: job.source_sha256,
      attempt: claimed.attempts };
  }, options);
}

async function finishEvidenceScanJob({ jobId, attempt, status, errorCode = null }, options = {}) {
  if (!["CLEAN", "REJECTED", "FAILED"].includes(status) || !Number.isInteger(attempt) || attempt < 1
    || (errorCode !== null && (!/^[A-Z0-9_]{1,64}$/.test(errorCode)))) {
    throw portalError("VALIDATION_FAILED", 400, "扫描结果不正确");
  }
  return withTransaction(async (client) => {
    const row = (await client.query(
      `UPDATE evidence_processing_jobs
       SET status = $3, error_code = $4, lease_until = NULL,
           finished_at = now(), updated_at = now()
       WHERE id = $1 AND attempts = $2 AND status = 'RUNNING' AND lease_until >= now()
       RETURNING tenant_id, evidence_id`,
      [jobId, attempt, status, errorCode],
    )).rows[0];
    if (!row) return false;
    await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
       VALUES ($1, 'portal.evidence.scan', 'portal_evidence', $2, $3::jsonb)`,
      [row.tenant_id, row.evidence_id, JSON.stringify({ status, errorCode, attempt })],
    );
    return true;
  }, options);
}

async function requeueEvidenceScanJob(session, evidenceId, requestId = null, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(evidenceId || ""))) throw portalError("VALIDATION_FAILED", 400, "文件标识不正确");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `UPDATE evidence_processing_jobs j
       SET status = 'QUEUED', error_code = NULL, lease_until = NULL,
           finished_at = NULL, updated_at = now()
       FROM portal_evidence e, portal_project_records r, tenants t, tenant_memberships m, users u
       WHERE j.evidence_id = $1 AND j.tenant_id = $2 AND j.stage = 'SCAN'
         AND j.status = 'FAILED' AND j.error_code IS DISTINCT FROM 'OBJECT_INTEGRITY_MISMATCH'
         AND e.id = j.evidence_id AND e.tenant_id = $2
         AND r.id = e.material_request_id AND r.tenant_id = e.tenant_id
         AND e.status = 'STORED' AND t.id = $2 AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.tenant_id = $2 AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL
         AND u.id = $3 AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $4::text[]
         AND (m.roles && ARRAY['customer_admin','customer_owner']::text[]
           OR r.payload->>'assigneeUserId' = $3::text) RETURNING j.id`,
      [evidenceId, session.tenantId, session.userId, ["customer_admin", "customer_owner", "customer_contrib"]],
    )).rows[0];
    if (!row) throw portalError("RESOURCE_NOT_FOUND", 404, "无法重试该文件的安全检查");
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.evidence.scan.retry', 'portal_evidence', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, evidenceId, JSON.stringify({ requestId })],
    );
    return { evidenceId, scanStatus: "QUEUED" };
  }, options);
}

async function createPortalAnnualProject(session, { serviceYear, confirmedTenantName, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  const year = Number(serviceYear);
  if (!Number.isInteger(year) || year < 2026 || year > 2100) throw portalError("VALIDATION_FAILED", 400, "请确认项目年度");
  const tenantName = String(confirmedTenantName || "").trim();
  if (tenantName.length < 2 || tenantName.length > 120) throw portalError("VALIDATION_FAILED", 400, "企业名称须为 2 至 120 个字符");
  return withTransaction(async (client) => {
    const authority = (await client.query(
      `SELECT t.name, t.is_demo, m.roles
       FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id
       JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = $1 AND m.user_id = $2
         AND m.is_active AND m.archived_at IS NULL
         AND u.is_active AND u.archived_at IS NULL AND t.archived_at IS NULL
       FOR UPDATE OF t`,
      [session.tenantId, session.userId],
    )).rows[0];
    if (!authority) throw portalError("AUTH_REQUIRED", 401, "登录已失效");
    if (authority.is_demo || !authority.roles.some((role) => ["customer_admin", "customer_owner"].includes(role))) throw portalError("FORBIDDEN_ROLE", 403, "当前角色不能创建项目");
    if (tenantName !== authority.name) {
      await client.query(`UPDATE tenants SET name = $1 WHERE id = $2`, [tenantName, session.tenantId]);
      await client.query(
        `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
         VALUES ($1, $2, $3, 'portal.tenant.rename', 'tenant', $4, $5::jsonb)`,
        [session.tenantId, session.userId, session.email, session.tenantId, JSON.stringify({ previousName: authority.name, nextName: tenantName, requestId })],
      );
    }
    const result = await client.query(
      `INSERT INTO portal_annual_projects (tenant_id, service_year, created_by)
       VALUES ($1, $2, $3) ON CONFLICT (tenant_id, service_year) DO NOTHING
       RETURNING id, service_year, status, revision, created_at`,
      [session.tenantId, year, session.userId],
    );
    const created = Boolean(result.rows[0]);
    const row = result.rows[0] || (await client.query(
      `SELECT id, service_year, status, revision, created_at FROM portal_annual_projects WHERE tenant_id = $1 AND service_year = $2`,
      [session.tenantId, year],
    )).rows[0];
    if (created) await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.project.create', 'portal_annual_project', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, row.id, JSON.stringify({ serviceYear: year, requestId })],
    );
    return { id: row.id, year: row.service_year, status: row.status, revision: row.revision, createdAt: row.created_at, created };
  }, options);
}

function validatedRecord(kind, raw) {
  const value = (key, max = 120) => {
    const text = String(raw?.[key] || "").trim();
    if (!text || text.length > max) throw portalError("VALIDATION_FAILED", 400, `${key} 必填且不能超过 ${max} 字符`);
    return text;
  };
  if (kind === "product") {
    const cnCode = value("cnCode", 10);
    if (!/^\d{8}(?:\d{2})?$/.test(cnCode) || !cnCatalogByCode.has(cnCode)) throw portalError("VALIDATION_FAILED", 400, "请从 CN 目录选择有效编码");
    const variant = clean(raw?.variant, 60);
    const precursors = normalizePrecursors(raw?.precursors, { cnCode, isKnownCn: (code) => cnCatalogByCode.has(code) });
    const origin = String(raw?.origin ?? "OWN");
    if (!["OWN", "RESALE"].includes(origin)) throw portalError("VALIDATION_FAILED", 400, "产品性质不正确");
    const method = String(raw?.cbamMethod || "");
    if (method && !["EU_DEFAULT", "MIXED", "ACTUAL"].includes(method)) throw portalError("VALIDATION_FAILED", 400, "核算方法不正确");
    if (method && origin === "RESALE") throw portalError("VALIDATION_FAILED", 400, "外购转售品不能声明本厂生产核算方法");
    const country = clean(raw?.country, 60);
    const quantity = raw?.quantityTonnes === undefined || raw?.quantityTonnes === "" ? null : Number(raw.quantityTonnes);
    if (quantity !== null && (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1e12)) throw portalError("VALIDATION_FAILED", 400, "申报数量须为有效的正数（吨）");
    if (method && (!country || quantity === null)) throw portalError("VALIDATION_FAILED", 400, "选择核算方法后须填写产品原产国和申报数量");
    return { name: value("name"), cnCode, ...(origin === "RESALE" ? { origin } : {}), ...(variant ? { variant } : {}), ...(precursors.length ? { precursors } : {}),
      ...(method ? { cbamMethod: method } : {}), ...(country ? { country } : {}), ...(quantity !== null ? { quantityTonnes: quantity } : {}) };
  }
  if (kind === "facility") {
    return { name: value("name"), location: value("location") };
  }
  if (kind === "production_link") {
    const productId = value("productId", 36);
    const facilityId = value("facilityId", 36);
    if (![productId, facilityId].every((id) => /^[0-9a-f-]{36}$/i.test(id))) throw portalError("VALIDATION_FAILED", 400, "请选择项目内的产品和设施");
    const processSummary = String(raw?.processSummary || "").trim();
    if (processSummary.length > 500) throw portalError("VALIDATION_FAILED", 400, "工艺说明不能超过 500 字符");
    const outsourced = normalizeOutsourced(raw?.outsourced);
    return { productId, facilityId, processSummary, ...(outsourced ? { outsourced } : {}) };
  }
  if (kind === "material_request") throw portalError("VALIDATION_FAILED", 400, "请通过设施与季度建立材料计划");
  throw portalError("VALIDATION_FAILED", 400, "记录类型不正确");
}

async function checkProductVariant(client, session, projectId, payload, recordId = null) {
  const siblings = (await client.query(
    `SELECT payload FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'product'
       AND payload->>'cnCode' = $3 AND ($4::uuid IS NULL OR id <> $4)`,
    [session.tenantId, projectId, payload.cnCode, recordId],
  )).rows.map((row) => row.payload);
  assertDistinctVariant(payload, siblings);
}

async function validateProductionLinkReferences(client, session, projectId, payload) {
  const rows = (await client.query(
    `SELECT id, kind, payload FROM portal_project_records
     WHERE tenant_id = $1 AND project_id = $2 AND id = ANY($3::uuid[])`,
    [session.tenantId, projectId, [payload.productId, payload.facilityId]],
  )).rows;
  if (!rows.some((row) => row.id === payload.productId && row.kind === "product")
    || !rows.some((row) => row.id === payload.facilityId && row.kind === "facility")) {
    throw portalError("VALIDATION_FAILED", 400, "产品与设施必须属于当前项目");
  }
  if (rows.some((row) => row.id === payload.productId && row.payload.origin === "RESALE")) throw portalError("VALIDATION_FAILED", 400, "外购转售品不在本厂生产");
}

async function createPortalProjectRecord(session, { projectId, kind, record, changeReason = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || ""))) throw portalError("VALIDATION_FAILED", 400, "项目标识不正确");
  const payload = validatedRecord(kind, record);
  return withTransaction((client) => createRecordWith(client, session, { projectId, kind, payload, changeReason, requestId }), options);
}

function scopeChangeReason(status, reason) {
  const note = String(reason || "").replace(/\s+/g, " ").trim();
  if (status === "ACTIVE" && (note.length < 10 || note.length > 500)) throw portalError("VALIDATION_FAILED", 400, "请说明年度范围修订原因（10–500 字）");
  return note || null;
}

// Shared by the form and by accepted Agent candidates, inside the caller's transaction.
async function createRecordWith(client, session, { projectId, kind, payload, changeReason = null, requestId = null }) {
  {
    const allowed = (await client.query(
      `SELECT p.status FROM portal_annual_projects p
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
       JOIN tenants t ON t.id = p.tenant_id
       JOIN users u ON u.id = m.user_id
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
         AND (to_jsonb(p)->>'sealed_at') IS NULL
         AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $4::text[] FOR UPDATE OF p`,
      [projectId, session.tenantId, session.userId, ["customer_admin", "customer_owner"]],
    )).rows[0];
    if (!allowed) throw portalError("FORBIDDEN_ROLE", 403, "当前账号不能编辑此项目");
    changeReason = scopeChangeReason(allowed.status, changeReason);
    if (kind === "production_link") await validateProductionLinkReferences(client, session, projectId, payload);
    if (kind === "product") await checkProductVariant(client, session, projectId, payload);
    const row = (await client.query(
      `INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by)
       VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT DO NOTHING
       RETURNING id, project_id, kind, payload, created_at`,
      [session.tenantId, projectId, kind, JSON.stringify(payload), session.userId],
    )).rows[0];
    if (!row) throw portalError("VALIDATION_FAILED", 400, "该产品与设施的关系已存在");
    await registerMaster(client, { id: row.id, tenantId: session.tenantId, projectId, kind, payload, userId: session.userId });
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.project.record.create', 'portal_project_record', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, row.id, JSON.stringify({ projectId, kind, changeReason, after: payload, requestId })],
    );
    return { id: row.id, projectId: row.project_id, kind: row.kind, ...row.payload, createdAt: row.created_at };
  }
}

async function createPortalMaterialRequest(session, args = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  return withTransaction((client) => materialRequestWith(client, session, args), options);
}

async function assignPortalMaterialRequest(session, { materialRequestId, assigneeUserId = null, requestId = null } = {}, options = {}) {
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!uuid.test(String(materialRequestId || "")) || (assigneeUserId !== null && !uuid.test(String(assigneeUserId))))
    throw portalError("VALIDATION_FAILED", 400, "请选择材料计划与负责人");
  return withTransaction(async (client) => {
    const row = (await client.query(
      `SELECT r.project_id, r.payload, p.status FROM portal_project_records r
       JOIN portal_annual_projects p ON p.id = r.project_id AND p.tenant_id = r.tenant_id
       JOIN tenants t ON t.id = r.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
       JOIN tenant_memberships m ON m.tenant_id = r.tenant_id AND m.user_id = $3
         AND m.is_active AND m.archived_at IS NULL AND m.roles && ARRAY['customer_admin','customer_owner']::text[]
       JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE r.id = $1 AND r.tenant_id = $2 AND r.kind = 'material_request'
         AND p.status IN ('SETUP_DRAFT','ACTIVE') FOR UPDATE OF r`,
      [materialRequestId, session.tenantId, session.userId],
    )).rows[0];
    if (!row) throw portalError("RESOURCE_NOT_FOUND", 404, "材料计划不存在或当前账号无权分配");
    if (!row.payload.facilityId) throw portalError("VALIDATION_FAILED", 400, "跨设施材料由项目协调人管理，请选择单设施材料");
    if (assigneeUserId && !(await client.query(
      `SELECT 1 FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
       WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
         AND 'customer_contrib' = ANY(m.roles)`, [session.tenantId, assigneeUserId],
    )).rowCount) throw portalError("RESOURCE_NOT_FOUND", 404, "请选择本企业启用的数据贡献者");
    const previous = row.payload.assigneeUserId || null;
    if (previous === assigneeUserId) return { materialRequestId, assigneeUserId, changed: false };
    await client.query(
      `UPDATE portal_project_records SET payload = CASE WHEN $3::uuid IS NULL THEN payload - 'assigneeUserId'
         ELSE jsonb_set(payload, '{assigneeUserId}', to_jsonb($3::text), true) END
       WHERE id = $1 AND tenant_id = $2`, [materialRequestId, session.tenantId, assigneeUserId],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.material_request.assign','portal_project_record',$4,$5::jsonb)`,
      [session.tenantId, session.userId, session.email, materialRequestId,
        JSON.stringify({ projectId: row.project_id, previous, assigneeUserId, requestId })],
    );
    return { materialRequestId, assigneeUserId, changed: true };
  }, options);
}

// Shared with filing, inside the caller's transaction.
async function materialRequestWith(client, session, { projectId, facilityId, quarter, dataItemCode = "NATURAL_GAS_NM3", annualPeriod = false, requestId = null } = {}) {
  // Unfiled and scope documents belong to the project, not to a facility.
  if (dataItem(dataItemCode)?.projectLevel) return inboxRequestWith(client, session, { projectId, dataItemCode, requestId });
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || "")) || !/^[0-9a-f-]{36}$/i.test(String(facilityId || ""))) {
    throw portalError("VALIDATION_FAILED", 400, "请选择当前项目的生产设施");
  }
  if (!dataItem(dataItemCode)) throw portalError("VALIDATION_FAILED", 400, "资料类型不正确");
  const annual = Boolean(dataItem(dataItemCode).annual || annualPeriod);
  const periodQuarter = annual ? 1 : Number(quarter);
  if (!Number.isInteger(periodQuarter) || periodQuarter < 1 || periodQuarter > 4) throw portalError("VALIDATION_FAILED", 400, "请选择 Q1 至 Q4");
  {
    const project = (await client.query(
      `SELECT p.service_year FROM portal_annual_projects p
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
       JOIN tenants t ON t.id = p.tenant_id JOIN users u ON u.id = m.user_id
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
         AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $4::text[] FOR UPDATE OF p`,
      [projectId, session.tenantId, session.userId, ["customer_admin", "customer_owner"]],
    )).rows[0];
    if (!project) throw portalError("RESOURCE_NOT_FOUND", 404, "项目不存在或不可编辑");
    const facility = (await client.query(
      `SELECT payload->>'name' AS name FROM portal_project_records
       WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND kind = 'facility'`,
      [facilityId, session.tenantId, projectId],
    )).rows[0];
    if (!facility) throw portalError("RESOURCE_NOT_FOUND", 404, "设施不属于当前项目");
    const linked = (await client.query(
      `SELECT 1 FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2
       AND kind = 'production_link' AND payload->>'facilityId' = $3 LIMIT 1`,
      [session.tenantId, projectId, facilityId],
    )).rows[0];
    // Scope documents come before products and links; everything else needs a link.
    if (!linked && !dataItem(dataItemCode).scope) throw portalError("VALIDATION_FAILED", 400, "请先建立设施与产品的生产关系");
    const period = annual ? `${project.service_year}` : `${project.service_year}-Q${periodQuarter}`;
    const payload = {
      facilityId, period, dataItemCode, status: "DRAFT",
      title: `${facility.name} · ${period} ${dataItem(dataItemCode).title}`,
    };
    const inserted = (await client.query(
      `INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by)
       VALUES ($1, $2, 'material_request', $3::jsonb, $4) ON CONFLICT DO NOTHING
       RETURNING id, project_id, kind, payload, created_at`,
      [session.tenantId, projectId, JSON.stringify(payload), session.userId],
    )).rows[0];
    const row = inserted || (await client.query(
      `SELECT id, project_id, kind, payload, created_at FROM portal_project_records
       WHERE tenant_id = $1 AND project_id = $2 AND kind = 'material_request'
         AND payload->>'facilityId' = $3 AND payload->>'period' = $4 AND payload->>'dataItemCode' = $5`,
      [session.tenantId, projectId, facilityId, period, dataItemCode],
    )).rows[0];
    if (inserted) await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.material_request.draft.create', 'portal_project_record', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, row.id, JSON.stringify({ projectId, facilityId, period, dataItemCode, requestId })],
    );
    return { record: { id: row.id, projectId: row.project_id, kind: row.kind, ...row.payload, createdAt: row.created_at }, created: Boolean(inserted) };
  }
}

// The year's single project-level plan of an item (unfiled or scope documents).
// Contributors may upload unfiled documents, so they may create that plan.
// Items one document may report for the whole year and for several facilities at once:
// a ledger with a sheet per facility, a bill for half a year.
const YEAR_SPAN_ITEMS = new Set(["PRODUCTION_T", "PRECURSOR_T", ...FUEL_ITEMS]);

// The plan of such documents: the year, one facility or several (facilityId null).
async function yearRequestWith(client, session, { projectId, facilityId = null, dataItemCode, requestId = null }) {
  if (!YEAR_SPAN_ITEMS.has(dataItemCode)) throw portalError("VALIDATION_FAILED", 400, "这类资料须按季度归类");
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || "")) || (facilityId !== null && !/^[0-9a-f-]{36}$/i.test(String(facilityId)))) throw portalError("VALIDATION_FAILED", 400, "项目或设施不正确");
  const project = (await client.query(
    `SELECT p.service_year FROM portal_annual_projects p
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
     JOIN tenants t ON t.id = p.tenant_id JOIN users u ON u.id = m.user_id
     WHERE p.id = $1 AND p.tenant_id = $2 AND p.status = 'SETUP_DRAFT' AND NOT t.is_demo AND t.archived_at IS NULL
       AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL AND m.roles && $4::text[] FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId, ["customer_admin", "customer_owner"]],
  )).rows[0];
  if (!project) throw portalError("RESOURCE_NOT_FOUND", 404, "项目不存在或不可编辑");
  const facility = facilityId ? (await client.query(
    "SELECT payload->>'name' AS name FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND kind = 'facility'", [facilityId, session.tenantId, projectId],
  )).rows[0] : null;
  if (facilityId && !facility) throw portalError("RESOURCE_NOT_FOUND", 404, "设施不属于当前项目");
  const existing = (await client.query(
    `SELECT id, project_id, kind, payload, created_at FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'material_request'
       AND payload->>'span' = 'YEAR' AND payload->>'dataItemCode' = $3 AND payload->>'facilityId' IS NOT DISTINCT FROM $4`,
    [session.tenantId, projectId, dataItemCode, facilityId],
  )).rows[0];
  const period = `${project.service_year}`;
  const row = existing || (await client.query(
    `INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by) VALUES ($1, $2, 'material_request', $3::jsonb, $4) RETURNING id, project_id, kind, payload, created_at`,
    [session.tenantId, projectId, JSON.stringify({ facilityId, period, span: "YEAR", dataItemCode, status: "DRAFT", title: `${facility?.name || "多个设施"} · ${period} 全年${dataItem(dataItemCode).title}` }), session.userId],
  )).rows[0];
  if (!existing) await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
     VALUES ($1, $2, $3, 'portal.material_request.draft.create', 'portal_project_record', $4, $5::jsonb)`,
    [session.tenantId, session.userId, session.email, row.id, JSON.stringify({ projectId, period, span: "YEAR", facilityId, dataItemCode, requestId })],
  );
  return { record: { id: row.id, projectId: row.project_id, kind: row.kind, ...row.payload, createdAt: row.created_at }, created: !existing };
}

async function inboxRequestWith(client, session, { projectId, dataItemCode = "UNFILED_DOCUMENTS", requestId = null }) {
  const roles = ["customer_admin", "customer_owner"];
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || ""))) throw portalError("VALIDATION_FAILED", 400, "项目标识不正确");
  const project = (await client.query(
    `SELECT p.service_year FROM portal_annual_projects p
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
     JOIN tenants t ON t.id = p.tenant_id JOIN users u ON u.id = m.user_id
     WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
       AND NOT t.is_demo AND t.archived_at IS NULL
       AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
       AND m.roles && $4::text[] FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId, roles],
  )).rows[0];
  if (!project) throw portalError("RESOURCE_NOT_FOUND", 404, "项目不存在或不可编辑");
  const existing = (await client.query(
    `SELECT id, project_id, kind, payload, created_at FROM portal_project_records
     WHERE tenant_id = $1 AND project_id = $2 AND kind = 'material_request' AND payload->>'dataItemCode' = $3 AND payload->>'facilityId' IS NULL`,
    [session.tenantId, projectId, dataItemCode],
  )).rows[0];
  const period = `${project.service_year}`;
  const row = existing || (await client.query(
    `INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by)
     VALUES ($1, $2, 'material_request', $3::jsonb, $4) RETURNING id, project_id, kind, payload, created_at`,
    [session.tenantId, projectId, JSON.stringify({ facilityId: null, period, dataItemCode, status: "DRAFT", title: `${period} ${dataItem(dataItemCode).title}` }), session.userId],
  )).rows[0];
  if (!existing) await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
     VALUES ($1, $2, $3, 'portal.material_request.draft.create', 'portal_project_record', $4, $5::jsonb)`,
    [session.tenantId, session.userId, session.email, row.id, JSON.stringify({ projectId, period, dataItemCode, requestId })],
  );
  return { record: { id: row.id, projectId: row.project_id, kind: row.kind, ...row.payload, createdAt: row.created_at }, created: !existing };
}

async function createPortalProductBatch(session, { projectId, cnCodes, changeReason = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(projectId || ""))) throw portalError("VALIDATION_FAILED", 400, "项目标识不正确");
  if (!Array.isArray(cnCodes) || cnCodes.length < 1 || cnCodes.length > 50) throw portalError("VALIDATION_FAILED", 400, "每次请选择 1 至 50 个 CN 码");
  const codes = [...new Set(cnCodes.map((code) => String(code || "").trim()))];
  if (codes.some((code) => !cnCatalogByCode.has(code))) throw portalError("VALIDATION_FAILED", 400, "包含目录中不存在的 CN 码");
  return withTransaction(async (client) => {
    const allowed = (await client.query(
      `SELECT p.status FROM portal_annual_projects p
       JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
       JOIN tenants t ON t.id = p.tenant_id JOIN users u ON u.id = m.user_id
       WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
         AND (to_jsonb(p)->>'sealed_at') IS NULL
         AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $4::text[] FOR UPDATE OF p`,
      [projectId, session.tenantId, session.userId, ["customer_admin", "customer_owner"]],
    )).rows[0];
    if (!allowed) throw portalError("FORBIDDEN_ROLE", 403, "当前账号不能编辑此项目");
    changeReason = scopeChangeReason(allowed.status, changeReason);
    const existing = new Set((await client.query(
      `SELECT payload->>'cnCode' AS cn_code FROM portal_project_records
       WHERE tenant_id = $1 AND project_id = $2 AND kind = 'product'`,
      [session.tenantId, projectId],
    )).rows.map((row) => row.cn_code));
    const created = [];
    for (const code of codes) {
      if (existing.has(code)) continue;
      const catalogItem = cnCatalogByCode.get(code);
      const payload = { name: catalogItem.zh || catalogItem.description, cnCode: code };
      const row = (await client.query(
        `INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by)
         VALUES ($1, $2, 'product', $3::jsonb, $4) RETURNING id, project_id, kind, payload, created_at`,
        [session.tenantId, projectId, JSON.stringify(payload), session.userId],
      )).rows[0];
      await registerMaster(client, { id: row.id, tenantId: session.tenantId, projectId, kind: "product", payload, userId: session.userId });
      created.push({ id: row.id, projectId: row.project_id, kind: row.kind, ...row.payload, createdAt: row.created_at });
    }
    if (created.length) await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.project.products.add', 'portal_annual_project', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, projectId, JSON.stringify({ cnCodes: created.map((record) => record.cnCode), changeReason, requestId })],
    );
    return { created, skippedCodes: codes.filter((code) => existing.has(code)) };
  }, options);
}

async function renamePortalTenant(session, { tenantName, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  const name = String(tenantName || "").trim();
  if (name.length < 2 || name.length > 120) throw portalError("VALIDATION_FAILED", 400, "企业名称须为 2 至 120 个字符");
  return withTransaction(async (client) => {
    const authority = (await client.query(
      `SELECT t.name FROM tenants t JOIN tenant_memberships m ON m.tenant_id = t.id
       JOIN users u ON u.id = m.user_id
       WHERE t.id = $1 AND m.user_id = $2 AND NOT t.is_demo AND t.archived_at IS NULL
         AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
         AND m.roles && $3::text[] FOR UPDATE OF t`,
      [session.tenantId, session.userId, ["customer_admin", "customer_owner"]],
    )).rows[0];
    if (!authority) throw portalError("FORBIDDEN_ROLE", 403, "当前账号不能修改企业名称");
    if (authority.name !== name) {
      await client.query(`UPDATE tenants SET name = $1 WHERE id = $2`, [name, session.tenantId]);
      await client.query(
        `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
         VALUES ($1, $2, $3, 'portal.tenant.rename', 'tenant', $4, $5::jsonb)`,
        [session.tenantId, session.userId, session.email, session.tenantId, JSON.stringify({ previousName: authority.name, nextName: name, requestId })],
      );
    }
    return { name };
  }, options);
}

async function updatePortalProjectRecord(session, { recordId, kind, record, changeReason = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(recordId || ""))) throw portalError("VALIDATION_FAILED", 400, "记录标识不正确");
  validatedRecord(kind, record);
  return withTransaction((client) => updateRecordWith(client, session, { recordId, kind, record, changeReason, requestId }), options);
}

async function removePortalProductRecord(session, { recordId, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f-]{36}$/i.test(String(recordId || ""))) throw portalError("VALIDATION_FAILED", 400, "产品标识不正确");
  try {
    return await withTransaction(async (client) => {
      const found = (await client.query(
        `SELECT project_id FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND kind = 'product'`,
        [recordId, session.tenantId],
      )).rows[0];
      if (!found) throw portalError("RESOURCE_NOT_FOUND", 404, "产品不存在");
      const allowed = (await client.query(
        `SELECT 1 FROM portal_annual_projects p
         JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
         JOIN tenants t ON t.id = p.tenant_id
         JOIN users u ON u.id = m.user_id
         WHERE p.id = $1 AND p.tenant_id = $2 AND p.status = 'SETUP_DRAFT'
           AND NOT t.is_demo AND t.archived_at IS NULL
           AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
           AND m.roles && ARRAY['customer_admin','customer_owner']::text[] FOR UPDATE OF p`,
        [found.project_id, session.tenantId, session.userId],
      )).rows[0];
      if (!allowed) throw portalError("FORBIDDEN_ROLE", 403, "只有可编辑的年度草稿能删除产品");
      const record = (await client.query(
        `SELECT payload FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND kind = 'product' FOR UPDATE`,
        [recordId, session.tenantId, found.project_id],
      )).rows[0];
      if (!record) throw portalError("RESOURCE_NOT_FOUND", 404, "产品不存在");
      const linked = (await client.query(
        `SELECT 1 FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2
         AND kind = 'production_link' AND payload->>'productId' = $3 LIMIT 1`,
        [session.tenantId, found.project_id, recordId],
      )).rowCount > 0;
      if (linked) return { removed: false, reason: "该产品已关联生产设施，请先处理生产关系。" };
      const used = (await client.query(
        `SELECT 1 FROM activity_facts f
         JOIN portal_project_records facility ON facility.id = f.facility_record_id
         WHERE f.tenant_id = $1 AND facility.project_id = $2
           AND (f.product_record_id = $3 OR f.product_master_id =
             (SELECT master_id FROM project_master_links WHERE record_id = $3 AND tenant_id = $1)) LIMIT 1`,
        [session.tenantId, found.project_id, recordId],
      )).rowCount > 0;
      if (used) return { removed: false, reason: "该产品已有生产或排放数据，暂不能删除。" };
      const confirmed = (await client.query(`SELECT 1 FROM scope_confirmations WHERE project_id = $1 LIMIT 1`,
        [found.project_id])).rowCount > 0;
      if (confirmed) return { removed: false, reason: "年度范围已确认，暂不能直接删除产品。" };
      await client.query(`DELETE FROM project_master_links WHERE record_id = $1 AND tenant_id = $2 AND project_id = $3`,
        [recordId, session.tenantId, found.project_id]);
      await client.query(`DELETE FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND kind = 'product'`,
        [recordId, session.tenantId, found.project_id]);
      await client.query(
        `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
         VALUES ($1, $2, $3, 'portal.project.record.remove', 'portal_project_record', $4, $5::jsonb)`,
        [session.tenantId, session.userId, session.email, recordId,
          JSON.stringify({ projectId: found.project_id, kind: "product", name: record.payload.name, cnCode: record.payload.cnCode, requestId })],
      );
      return { removed: true, recordId };
    }, options);
  } catch (error) {
    if (error?.code === "23503") return { removed: false, reason: "该产品已有收资、核算或其他业务记录，暂不能删除。" };
    throw error;
  }
}

async function updateRecordWith(client, session, { recordId, kind, record, changeReason = null, requestId = null, editor = "customer", expectedProjectId = null }) {
  let payload = validatedRecord(kind, record);
  {
    const found = (await client.query(
      "SELECT project_id FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND kind = $3",
      [recordId, session.tenantId, kind],
    )).rows[0];
    if (!found || (expectedProjectId && found.project_id !== expectedProjectId)) throw portalError("RESOURCE_NOT_FOUND", 404, "记录不存在或无法修改");
    // Lock the project before the record, matching adoption and the annual seal.
    // The seal trigger also reads this row, so the reverse order can deadlock.
    const project = (await client.query("SELECT status, to_jsonb(portal_annual_projects)->>'sealed_at' AS sealed_at FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [found.project_id])).rows[0];
    if (!project || !["SETUP_DRAFT", "ACTIVE"].includes(project.status) || project.sealed_at) throw portalError("FORBIDDEN_ROLE", 403, "当前年度已封存或不能修改");
    changeReason = scopeChangeReason(project.status, changeReason);
    if (editor === "expert" && (!(["product", "facility", "production_link"].includes(kind)) || !changeReason || changeReason.length < 10))
      throw portalError("VALIDATION_FAILED", 400, "专家修订须说明原因（10–500 字）");
    const before = (await client.query("SELECT payload FROM portal_project_records WHERE id = $1 FOR UPDATE", [recordId])).rows[0]?.payload;
    if (!before) throw portalError("RESOURCE_NOT_FOUND", 404, "记录不存在或无法修改");
    if (kind === "product") {
      // Serialises sibling checks with product creation, which locks the same row.
      const current = (await client.query("SELECT payload FROM portal_project_records WHERE id = $1 FOR UPDATE", [recordId])).rows[0].payload;
      // Forms that do not show variants must not erase them.
      payload = validatedRecord(kind, { ...record, variant: record?.variant ?? current.variant, precursors: record?.precursors ?? current.precursors, origin: record?.origin ?? current.origin });
      if (payload.origin === "RESALE" && (await client.query(
        "SELECT 1 FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'production_link' AND payload->>'productId' = $3 LIMIT 1", [session.tenantId, found.project_id, recordId],
      )).rowCount) throw portalError("VALIDATION_FAILED", 400, "该产品已关联生产设施，不能改为外购转售");
      await checkProductVariant(client, session, found.project_id, payload, recordId);
    }
    if (kind === "facility") {
      const current = (await client.query(
        `SELECT r.payload, p.service_year, EXISTS (SELECT 1 FROM activity_facts f WHERE f.tenant_id = r.tenant_id AND f.facility_record_id = r.id AND f.data_item_code = ANY($3::text[]) AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)) AS fuel
         FROM portal_project_records r JOIN portal_annual_projects p ON p.id = r.project_id WHERE r.id = $1 AND r.tenant_id = $2 AND r.kind = 'facility' FOR UPDATE OF r`,
        [recordId, session.tenantId, FUEL_ITEMS],
      )).rows[0];
      if (!current) throw portalError("RESOURCE_NOT_FOUND", 404, "记录不存在或无法修改");
      const statement = record?.noFuel;
      if (![undefined, null, true, false].includes(statement)) throw portalError("VALIDATION_FAILED", 400, "燃料声明不正确");
      if (statement === true && current.fuel) throw portalError("VALIDATION_FAILED", 400, "该设施已有燃料数据，不能声明无燃料");
      const noFuelYear = statement === true ? current.service_year : statement === false ? null : current.payload.noFuelYear ?? null;
      payload = { ...payload, ...(noFuelYear ? { noFuelYear } : {}) };
    }
    if (kind === "production_link") {
      const existing = (await client.query(
        `SELECT project_id, payload FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND kind = $3 FOR UPDATE`,
        [recordId, session.tenantId, kind],
      )).rows[0];
      if (!existing) throw portalError("RESOURCE_NOT_FOUND", 404, "记录不存在或无法修改");
      // The statement is about this product at this facility; another pair must state its own.
      if (record?.outsourced === undefined && existing.payload.outsourced && existing.payload.productId === payload.productId && existing.payload.facilityId === payload.facilityId) {
        payload = { ...payload, outsourced: existing.payload.outsourced };
      }
      await validateProductionLinkReferences(client, session, existing.project_id, payload);
      const duplicate = (await client.query(
        `SELECT 1 FROM portal_project_records
         WHERE tenant_id = $1 AND project_id = $2 AND kind = 'production_link' AND id <> $3
           AND payload->>'productId' = $4 AND payload->>'facilityId' = $5`,
        [session.tenantId, existing.project_id, recordId, payload.productId, payload.facilityId],
      )).rows[0];
      if (duplicate) throw portalError("VALIDATION_FAILED", 400, "该产品与设施的关系已存在");
    }
    const row = (await client.query(
      `UPDATE portal_project_records r SET payload = $4::jsonb
       FROM portal_annual_projects p, tenants t, users u
       WHERE r.id = $1 AND r.tenant_id = $2 AND r.project_id = p.id
         AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE')
         AND (to_jsonb(p)->>'sealed_at') IS NULL
         AND r.kind = $3
         AND t.id = $2 AND NOT t.is_demo AND t.archived_at IS NULL
         AND u.id = $5 AND u.is_active AND u.archived_at IS NULL
         AND ${editor === "expert" ? `EXISTS (SELECT 1 FROM service_assignments a WHERE a.tenant_id = $2 AND a.project_id = r.project_id
           AND a.staff_user_id = $5 AND a.role = 'EXPERT' AND a.revoked_at IS NULL)` : `EXISTS (SELECT 1 FROM tenant_memberships m
           WHERE m.tenant_id = $2 AND m.user_id = $5 AND m.is_active AND m.archived_at IS NULL AND m.roles && $6::text[])`}
       RETURNING r.id, r.project_id, r.kind, r.payload, r.created_at`,
      editor === "expert" ? [recordId, session.tenantId, kind, JSON.stringify(payload), session.userId]
        : [recordId, session.tenantId, kind, JSON.stringify(payload), session.userId, ["customer_admin", "customer_owner"]],
    )).rows[0];
    if (!row) throw portalError("RESOURCE_NOT_FOUND", 404, "记录不存在或无法修改");
    // Expert revisions belong to this year until the enterprise confirms them; do not silently revise the reusable master.
    if (editor !== "expert") await reviseMaster(client, { id: row.id, tenantId: session.tenantId, projectId: row.project_id, kind, payload, userId: session.userId });
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, $6, 'portal_project_record', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, row.id, JSON.stringify({ projectId: row.project_id, kind, changeReason, before, after: payload, requestId }),
        editor === "expert" ? "portal.expert.scope.record.update" : "portal.project.record.update"],
    );
    return { id: row.id, projectId: row.project_id, kind: row.kind, ...row.payload, createdAt: row.created_at };
  }
}

async function assertProjectEditor(client, session, projectId, allowActive = false) {
  const allowed = (await client.query(
    `SELECT p.status FROM portal_annual_projects p
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
     JOIN tenants t ON t.id = p.tenant_id JOIN users u ON u.id = m.user_id
     WHERE p.id = $1 AND p.tenant_id = $2 AND p.status ${allowActive ? "IN ('SETUP_DRAFT', 'ACTIVE')" : "= 'SETUP_DRAFT'"}
       AND (to_jsonb(p)->>'sealed_at') IS NULL
       AND NOT t.is_demo AND t.archived_at IS NULL
       AND m.is_active AND m.archived_at IS NULL AND u.is_active AND u.archived_at IS NULL
       AND m.roles && $4::text[] FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId, ["customer_admin", "customer_owner"]],
  )).rows[0];
  if (!allowed) throw portalError("FORBIDDEN_ROLE", 403, "当前账号不能编辑此项目");
  return allowed.status;
}

// Brings existing products and facilities into another annual project. Only the
// master data is reused: no materials, evidence, usage or production links.
async function reusePortalMasters(session, { projectId, masterIds, changeReason = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  const ids = Array.isArray(masterIds) ? [...new Set(masterIds.map((id) => String(id).toLowerCase()))] : [];
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(projectId || "")) || !ids.length || ids.length > 50
    || ids.some((id) => !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))) throw portalError("VALIDATION_FAILED", 400, "请选择要加入的主档");
  return withTransaction(async (client) => {
    changeReason = scopeChangeReason(await assertProjectEditor(client, session, projectId, true), changeReason);
    const masters = await latestMasterVersions(client, session.tenantId, ids);
    if (masters.length !== ids.length) throw portalError("RESOURCE_NOT_FOUND", 404, "主档不存在");
    const linked = new Set((await client.query(
      "SELECT master_id FROM project_master_links WHERE tenant_id = $1 AND project_id = $2", [session.tenantId, projectId],
    )).rows.map((row) => row.master_id));
    const created = [];
    const conflicts = [];
    for (const master of masters.filter((item) => !linked.has(item.id))) {
      const payload = validatedRecord(master.kind, master.payload);
      if (master.kind === "product") {
        // One indistinct same-CN product must not stop the others.
        try { await checkProductVariant(client, session, projectId, payload); }
        catch (error) { if (error.code !== "VALIDATION_FAILED") throw error; conflicts.push(master.id); continue; }
      }
      const row = (await client.query(
        `INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by)
         VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id`,
        [session.tenantId, projectId, master.kind, JSON.stringify(payload), session.userId],
      )).rows[0];
      await linkMaster(client, { id: row.id, tenantId: session.tenantId, projectId }, master.id, master.version_id);
      created.push({ recordId: row.id, masterId: master.id, versionId: master.version_id });
    }
    if (created.length) await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.project.masters.reuse', 'portal_annual_project', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, projectId, JSON.stringify({ created, changeReason, requestId })],
    );
    return { created, skipped: ids.filter((id) => linked.has(id)), conflicts };
  }, options);
}

// A new year starts from the year before: its products and facilities (latest master
// versions), production links, precursors and outsourcing become this year's draft scope,
// confirmed again by name. Usage, plans and statements stay with their year.
async function carryOverScope(session, { projectId, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  const found = await withClient(async (client) => {
    await assertProjectEditor(client, session, projectId);
    const project = (await client.query("SELECT service_year FROM portal_annual_projects WHERE id = $1 AND tenant_id = $2", [projectId, session.tenantId])).rows[0];
    const previous = (await client.query(
      "SELECT id, service_year FROM portal_annual_projects WHERE tenant_id = $1 AND service_year < $2 ORDER BY service_year DESC LIMIT 1", [session.tenantId, project.service_year],
    )).rows[0];
    const started = (await client.query("SELECT 1 FROM portal_project_records WHERE project_id = $1 AND kind IN ('product', 'facility', 'production_link') LIMIT 1", [projectId])).rowCount;
    if (!previous || started) return null;
    const masters = (await client.query(
      `SELECT l.record_id, l.master_id FROM project_master_links l JOIN portal_project_records r ON r.id = l.record_id AND r.kind IN ('product', 'facility')
       WHERE l.tenant_id = $1 AND l.project_id = $2`, [session.tenantId, previous.id],
    )).rows;
    const links = (await client.query("SELECT payload FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'production_link'", [session.tenantId, previous.id])).rows;
    return { previous, masters, links };
  }, options);
  if (!found?.masters.length) return { carried: false };
  const reused = await reusePortalMasters(session, { projectId, masterIds: found.masters.map((row) => row.master_id), requestId }, options);
  const byMaster = new Map(reused.created.map((item) => [item.masterId, item.recordId]));
  const recordFor = new Map(found.masters.map((row) => [row.record_id, byMaster.get(row.master_id)]));
  return withTransaction(async (client) => {
    let copied = 0;
    for (const { payload } of found.links) {
      const productId = recordFor.get(payload.productId);
      const facilityId = recordFor.get(payload.facilityId);
      if (!productId || !facilityId) continue;
      await client.query(
        `INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by) VALUES ($1, $2, 'production_link', $3::jsonb, $4)`,
        [session.tenantId, projectId, JSON.stringify({ ...payload, productId, facilityId }), session.userId],
      );
      copied += 1;
    }
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.project.scope.carry_over', 'portal_annual_project', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, projectId, JSON.stringify({ fromYear: found.previous.service_year, records: reused.created.length, links: copied, conflicts: reused.conflicts, requestId })],
    );
    return { carried: true, fromYear: found.previous.service_year, records: reused.created.length, links: copied };
  }, options);
}

async function adoptPortalMasterVersion(session, { recordId, versionId, changeReason = null, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (![recordId, versionId].every((id) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(id || "")))) throw portalError("VALIDATION_FAILED", 400, "主档版本不正确");
  return withTransaction(async (client) => {
    const link = (await client.query(
      "SELECT project_id, master_id, version_id FROM project_master_links WHERE record_id = $1 AND tenant_id = $2",
      [recordId, session.tenantId],
    )).rows[0];
    if (!link) throw portalError("RESOURCE_NOT_FOUND", 404, "记录不存在");
    changeReason = scopeChangeReason(await assertProjectEditor(client, session, link.project_id, true), changeReason);
    // Same lock order as updatePortalProjectRecord: record, then master.
    await client.query("SELECT 1 FROM portal_project_records WHERE id = $1 AND tenant_id = $2 FOR UPDATE", [recordId, session.tenantId]);
    const [latest] = await latestMasterVersions(client, session.tenantId, [link.master_id]);
    // The version the user looked at must still be the latest one.
    if (latest.version_id !== String(versionId).toLowerCase()) throw portalError("REVISION_CONFLICT", 409, "主档已有更新版本");
    const payload = validatedRecord(latest.kind, latest.payload);
    if (latest.kind === "product") await checkProductVariant(client, session, link.project_id, payload, recordId);
    await client.query("UPDATE portal_project_records SET payload = $3::jsonb WHERE id = $1 AND tenant_id = $2", [recordId, session.tenantId, JSON.stringify(payload)]);
    await client.query("UPDATE project_master_links SET version_id = $2, linked_at = now() WHERE record_id = $1", [recordId, latest.version_id]);
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.project.master.adopt', 'portal_project_record', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, recordId,
        JSON.stringify({ masterId: link.master_id, from: link.version_id, to: latest.version_id, changeReason, requestId })],
    );
    return { recordId, versionId: latest.version_id, revision: latest.revision };
  }, options);
}

const SUGGESTIONS_PER_HOUR = 20;

// Reserves one model call: authority and the hourly limit are checked under the
// tenant lock, and the audit row is the counter. The route text is not stored.
async function reservePrecursorSuggestion(session, { recordId, allowedTenants, requestId = null } = {}, options = {}) {
  if (!session?.userId || !session.tenantId) throw portalError("AUTH_REQUIRED", 401, "请先登录");
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(String(recordId || ""))) throw portalError("VALIDATION_FAILED", 400, "产品标识不正确");
  return withTransaction(async (client) => {
    const tenant = (await client.query(
      "SELECT slug, agent_enabled FROM tenants WHERE id = $1 AND NOT is_demo AND archived_at IS NULL FOR UPDATE", [session.tenantId],
    )).rows[0];
    if (!tenant || !(tenant.agent_enabled || allowedTenants?.includes(tenant.slug))) throw portalError("DEPENDENCY_UNAVAILABLE", 503, "前体推算未开通");
    const product = (await client.query(
      `SELECT r.project_id, r.payload->>'cnCode' AS cn_code, p.service_year FROM portal_project_records r
       JOIN portal_annual_projects p ON p.id = r.project_id AND p.tenant_id = r.tenant_id
       WHERE r.id = $1 AND r.tenant_id = $2 AND r.kind = 'product'`,
      [recordId, session.tenantId],
    )).rows[0];
    if (!product) throw portalError("RESOURCE_NOT_FOUND", 404, "产品不存在");
    await assertProjectEditor(client, session, product.project_id, true);
    const { rows: [{ used }] } = await client.query(
      `SELECT count(*)::int AS used FROM audit_events WHERE tenant_id = $1 AND action = 'portal.precursor.suggest' AND created_at > now() - interval '1 hour'`,
      [session.tenantId],
    );
    if (used >= SUGGESTIONS_PER_HOUR) throw Object.assign(portalError("RATE_LIMITED", 429, "推算次数过多"), { retryAfterSeconds: 3600 });
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1, $2, $3, 'portal.precursor.suggest', 'portal_project_record', $4, $5::jsonb)`,
      [session.tenantId, session.userId, session.email, recordId, JSON.stringify({ cnCode: product.cn_code, requestId })],
    );
    return { cnCode: product.cn_code, year: product.service_year };
  }, options);
}

module.exports = { yearRequestWith, YEAR_SPAN_ITEMS, carryOverScope, voidPortalEvidence, materialRequestWith, createRecordWith, updateRecordWith, validatedRecord, reservePrecursorSuggestion, reusePortalMasters, adoptPortalMasterVersion, CUSTOMER_ROLES, isScopedContributor, provisionPortalAccount, authenticatePortal, resolvePortalSession, revokePortalSession, portalWorkspace, createPortalAnnualProject, createPortalProjectRecord, createPortalMaterialRequest, assignPortalMaterialRequest, createPortalProductBatch, renamePortalTenant, updatePortalProjectRecord, removePortalProductRecord, reservePortalEvidence, setPortalEvidenceStatus, getPortalEvidence, getPortalEvidencePreview, claimEvidenceScanJob, finishEvidenceScanJob, requeueEvidenceScanJob };
