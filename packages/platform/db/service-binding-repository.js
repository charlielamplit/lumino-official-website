"use strict";

const { FACTOR_ITEMS } = require("../fuel-factors.js");

const crypto = require("node:crypto");
const { FUEL_ITEMS, dataItem } = require("../data-items.js");
const { allocationProblems, stepKey, stepStatus } = require("../outsourced-steps.js");
const { declaredPrecursors, precursorKey } = require("../product-variants.js");
const { ENGINE_VERSION, estimate } = require("../cbam-estimate.js");
const { scopeContent } = require("./scope-repository.js");
const { withClient, withTransaction } = require("./pool");

const SERVICE = "CBAM";
const ROLES = ["customer_admin", "customer_owner"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}

function requireInput(session, ids) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (ids.some((id) => !UUID.test(String(id || "")))) throw fail("VALIDATION_FAILED", 400, "标识不正确");
}

// The project row is the lock that serialises binding and snapshot changes.
async function lockProject(client, session, projectId) {
  const project = (await client.query(
    `SELECT p.id, p.service_year, p.revision, to_jsonb(p)->>'sealed_at' AS sealed_at, m.roles FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL
     JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
     WHERE p.id = $1 AND p.tenant_id = $2 AND p.status IN ('SETUP_DRAFT', 'ACTIVE') FOR UPDATE OF p`,
    [projectId, session.tenantId, session.userId],
  )).rows[0];
  if (!project) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在");
  if (!project.roles.some((role) => ROLES.includes(role))) throw fail("CAPABILITY_FORBIDDEN", 403, "当前角色不能确认服务使用");
  if (project.sealed_at) throw fail("P2370", 409, "年度已封存，请先开启更正版本");
  return project;
}

async function latestAnnualSeal(client, projectId) {
  if (!(await client.query("SELECT to_regclass('annual_project_seals') IS NOT NULL AS ready")).rows[0].ready) return null;
  return (await client.query("SELECT revision, snapshot_id FROM annual_project_seals WHERE project_id = $1 ORDER BY revision DESC LIMIT 1", [projectId])).rows[0] || null;
}

async function audit(client, session, action, entity, id, payload) {
  await client.query(
    `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [session.tenantId, session.userId, session.email, action, entity, id, JSON.stringify(payload)],
  );
}

async function withdraw(client, session, bindingId) {
  await client.query(
    "UPDATE service_asset_bindings SET status = 'WITHDRAWN', withdrawn_by = $2, withdrawn_at = now() WHERE id = $1",
    [bindingId, session.userId],
  );
}

async function bindCbamUsage(session, { projectId, factId, factVersionId, replacesBindingId = null, requestId = null } = {}, options = {}) {
  requireInput(session, [projectId, factId, factVersionId, ...(replacesBindingId === null ? [] : [replacesBindingId])]);
  return withTransaction(async (client) => {
    const project = await lockProject(client, session, projectId);
    // FOR UPDATE keeps a correction from adding a version while this one is bound.
    const fact = (await client.query(
      `SELECT f.id, f.facility_record_id, f.product_record_id, f.data_item_code, f.output_basis, f.precursor_key FROM activity_facts f
       JOIN portal_project_records r ON r.id = f.facility_record_id AND r.tenant_id = f.tenant_id AND r.project_id = $3
       WHERE f.id = $1 AND f.tenant_id = $2
         AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)
       FOR UPDATE OF f`,
      [factId, session.tenantId, projectId],
    )).rows[0];
    if (!fact) throw fail("RESOURCE_NOT_FOUND", 404, "用量不属于该年度项目");
    const latest = (await client.query(
      `SELECT id, revision, verification_evidence_id,
              EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = verification_evidence_id AND newer.status = 'STORED') AS verification_outdated,
              period_start >= make_date($2, 1, 1) AND period_end <= make_date($2, 12, 31) AS in_year
       FROM activity_fact_versions WHERE fact_id = $1 ORDER BY revision DESC LIMIT 1`,
      [fact.id, project.service_year],
    )).rows[0];
    if (latest.id !== String(factVersionId).toLowerCase()) throw fail("REVISION_CONFLICT", 409, "用量已有新版本");
    if (!latest.in_year) throw fail("VALIDATION_FAILED", 400, "用量期间不在项目年度内");
    if (dataItem(fact.data_item_code).verified && (!latest.verification_evidence_id || latest.verification_outdated)) throw fail("VALIDATION_FAILED", 400, "没有有效的第三方核查报告，不能用于核算");
    const linked = await client.query(
      `SELECT p.id, p.payload->'precursors' AS precursors FROM portal_project_records k
       JOIN portal_project_records p ON p.id::text = k.payload->>'productId' AND p.tenant_id = k.tenant_id
       WHERE k.tenant_id = $1 AND k.project_id = $2 AND k.kind = 'production_link' AND k.payload->>'facilityId' = $3
         AND ($4::text IS NULL OR k.payload->>'productId' = $4)`,
      [session.tenantId, projectId, fact.facility_record_id, fact.product_record_id],
    );
    if (!linked.rowCount) throw fail("VALIDATION_FAILED", 400, "该设施尚未关联出口产品");
    if (fact.precursor_key && !declaredPrecursors(linked.rows).some((entry) => entry.key === fact.precursor_key)) throw fail("VALIDATION_FAILED", 400, "该前体已不在产品的前体清单中");
    const active = (await client.query(
      "SELECT id, fact_version_id FROM service_asset_bindings WHERE service_id = $1 AND project_id = $2 AND fact_id = $3 AND status = 'ACTIVE'",
      [SERVICE, projectId, fact.id],
    )).rows[0];
    if ((active?.id || null) !== (replacesBindingId === null ? null : String(replacesBindingId).toLowerCase())
      || active?.fact_version_id === latest.id) throw fail("REVISION_CONFLICT", 409, "该用量的使用状态已变化");
    if (active) await withdraw(client, session, active.id);
    const binding = (await client.query(
      `INSERT INTO service_asset_bindings (tenant_id, service_id, project_id, fact_id, fact_version_id, usage_purpose, replaces_binding_id, confirmed_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [session.tenantId, SERVICE, projectId, fact.id, latest.id, dataItem(fact.data_item_code).purpose(fact.output_basis), active?.id || null, session.userId],
    )).rows[0];
    await audit(client, session, "portal.cbam.binding.confirm", "service_asset_binding", binding.id,
      { projectId, factId: fact.id, factVersionId: latest.id, replacesBindingId: active?.id || null, requestId });
    return { bindingId: binding.id, factVersionId: latest.id, revision: latest.revision };
  }, options);
}

async function withdrawCbamBinding(session, { bindingId, requestId = null } = {}, options = {}) {
  requireInput(session, [bindingId]);
  return withTransaction(async (client) => {
    const found = (await client.query("SELECT project_id FROM service_asset_bindings WHERE id = $1 AND tenant_id = $2", [bindingId, session.tenantId])).rows[0];
    if (!found) throw fail("RESOURCE_NOT_FOUND", 404, "使用记录不存在");
    await lockProject(client, session, found.project_id);
    const { status } = (await client.query("SELECT status FROM service_asset_bindings WHERE id = $1", [bindingId])).rows[0];
    if (status !== "ACTIVE") throw fail("REVISION_CONFLICT", 409, "该使用记录已移除");
    await withdraw(client, session, bindingId);
    await audit(client, session, "portal.cbam.binding.withdraw", "service_asset_binding", bindingId, { requestId });
    return { bindingId, status: "WITHDRAWN" };
  }, options);
}

const days = (start, end) => Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;

// Everything a calculation may depend on, in a stable order. No timestamps or
// binding ids, so an unchanged input set always hashes the same.
async function buildInputs(client, tenantId, project, { lock = false } = {}) {
  let inputs = (await client.query(
    `SELECT b.id AS binding_id, f.id AS fact_id, v.id AS version_id, v.revision, f.facility_record_id, f.product_record_id, f.output_basis, f.precursor, f.precursor_key, f.document_ref, f.step_key, v.source_locators->'allocation' AS allocation,
            EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id::text = v.source_locators->'allocation'->>'evidenceId' AND newer.status = 'STORED') AS allocation_outdated, v.volume_reference, v.verifier, v.verification_ref, v.verification_evidence_id, v.verification_evidence_sha256,
            EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = v.verification_evidence_id AND newer.status = 'STORED') AS verification_outdated, v.facility_master_version_id, v.product_master_version_id,
            f.data_item_code, b.usage_purpose, trim_scale(v.value)::text AS value, v.unit, v.raw_value, v.raw_unit,
            v.period_start::text AS period_start, v.period_end::text AS period_end, v.evidence_id, v.evidence_sha256,
            (SELECT max(revision) FROM activity_fact_versions WHERE fact_id = f.id) AS latest_revision,
            EXISTS (SELECT 1 FROM portal_project_records l WHERE l.tenant_id = b.tenant_id AND l.project_id = b.project_id
                    AND l.kind = 'production_link' AND l.payload->>'facilityId' = f.facility_record_id::text
                    AND (f.product_record_id IS NULL OR l.payload->>'productId' = f.product_record_id::text)) AS linked
     FROM service_asset_bindings b
     JOIN activity_facts f ON f.id = b.fact_id AND f.tenant_id = b.tenant_id
     JOIN activity_fact_versions v ON v.id = b.fact_version_id
     WHERE b.tenant_id = $1 AND b.project_id = $2 AND b.service_id = $3 AND b.status = 'ACTIVE'
     ORDER BY f.id ${lock ? "FOR UPDATE OF f" : ""}`,
    [tenantId, project.id, SERVICE],
  )).rows;
  const records = (await client.query(
    `SELECT r.id, r.kind, r.payload, l.master_id, l.version_id FROM portal_project_records r
     LEFT JOIN project_master_links l ON l.record_id = r.id
     WHERE r.tenant_id = $1 AND r.project_id = $2 ORDER BY r.id`,
    [tenantId, project.id],
  )).rows;
  const actualProducts = new Set(records.filter((row) => row.kind === "product" && row.payload.cbamMethod !== "EU_DEFAULT").map((row) => row.id));
  const actualFacilities = new Set(records.filter((row) => row.kind === "production_link" && actualProducts.has(row.payload.productId)).map((row) => row.payload.facilityId));
  // A method change to finished-good defaults withdraws these facts from this
  // calculation without mutating the historical binding or its audit trail.
  inputs = inputs.filter((row) => actualFacilities.has(row.facility_record_id) && (!row.product_record_id || actualProducts.has(row.product_record_id)));
  const fuelled = new Set((await client.query(
    "SELECT DISTINCT f.facility_record_id AS id FROM activity_facts f JOIN portal_project_records r ON r.id = f.facility_record_id WHERE f.tenant_id = $1 AND r.project_id = $2 AND f.data_item_code = ANY($3::text[]) AND NOT EXISTS (SELECT 1 FROM activity_fact_voids gone WHERE gone.fact_id = f.id)",
    [tenantId, project.id, FUEL_ITEMS],
  )).rows.map((row) => row.id));
  const of = (kind) => records.filter((row) => row.kind === kind);
  const productsAt = (facilityId, productId) => of("product").filter((product) => actualProducts.has(product.id) && of("production_link").some((link) => link.payload.facilityId === facilityId && link.payload.productId === product.id))
    .filter((product) => !productId || product.id === productId).map((row) => ({ id: row.id, precursors: row.payload.precursors || [] }));
  // A precursor taken off the product list no longer belongs to this calculation.
  for (const row of inputs) if (row.precursor_key) row.linked &&= declaredPrecursors(productsAt(row.facility_record_id, row.product_record_id)).some((entry) => entry.key === row.precursor_key);
  for (const row of inputs) if (row.step_key) row.linked &&= of("production_link").some((link) => link.payload.facilityId === row.facility_record_id && link.payload.productId === row.product_record_id
    && (link.payload.outsourced || []).some((step) => stepKey(step) === row.step_key && stepStatus(step) === "COUNTED"));
  // Sums per basis; bought, received and issued are never added together.
  const precursorTotals = (await client.query(
    `SELECT f.facility_record_id, f.product_record_id, f.precursor_key, f.output_basis, trim_scale(sum(v.value))::text AS total, count(*)::int AS documents
     FROM service_asset_bindings b JOIN activity_facts f ON f.id = b.fact_id AND f.tenant_id = b.tenant_id JOIN activity_fact_versions v ON v.id = b.fact_version_id
     WHERE b.tenant_id = $1 AND b.project_id = $2 AND b.service_id = $3 AND b.status = 'ACTIVE' AND f.precursor_key IS NOT NULL
     GROUP BY 1, 2, 3, 4`,
    [tenantId, project.id, SERVICE],
  )).rows;
  const precursorUse = [...actualFacilities].sort().flatMap((facilityId) => {
    const declared = declaredPrecursors(productsAt(facilityId));
    const total = (key, basis, productId = null) => precursorTotals.find((row) => row.facility_record_id === facilityId && row.precursor_key === key && row.output_basis === basis && row.product_record_id === productId);
    const line = (entry, row, basis, productRecordId) => ({ facilityRecordId: facilityId, productRecordId, precursor: entry.precursor, basis, total: row?.total || null, unit: "t", documents: row?.documents || 0 });
    const supplied = [...new Map(declared.filter((entry) => entry.precursor.sourcing === "PURCHASED").map((entry) => [entry.key, entry])).values()]
      .flatMap((entry) => ["PURCHASED_QUANTITY", "RECEIVED_QUANTITY"].map((basis) => line(entry, total(entry.key, basis), basis, null)));
    return [...supplied, ...declared.map((entry) => line(entry, total(entry.key, "ISSUED_QUANTITY", entry.productRecordId), "ISSUED_QUANTITY", entry.productRecordId))];
  });
  // Issued is the best measure of use, then received, then bought. The choice is
  // shown beside the others; different measures are never blended.
  const precursorQuantity = [...new Set(precursorUse.map((line) => `${line.facilityRecordId}|${precursorKey(line.precursor)}`))].map((id) => {
    const lines = precursorUse.filter((line) => `${line.facilityRecordId}|${precursorKey(line.precursor)}` === id);
    const rank = ["ISSUED_QUANTITY", "RECEIVED_QUANTITY", "PURCHASED_QUANTITY"];
    const basis = rank.find((name) => lines.some((line) => line.basis === name && line.total)) || null;
    const { facilityRecordId, precursor } = lines[0];
    const makers = lines.filter((line) => line.basis === "ISSUED_QUANTITY");
    // Facility totals say nothing about which product used how much.
    return { facilityRecordId, precursor, basis, unit: "t", needsAllocation: Boolean(basis) && basis !== "ISSUED_QUANTITY" && makers.length > 1,
      missingProducts: basis === "ISSUED_QUANTITY" ? makers.filter((line) => !line.total).map((line) => line.productRecordId) : [],
      totals: rank.map((name) => ({ basis: name, values: lines.filter((line) => line.basis === name && line.total).map((line) => ({ productRecordId: line.productRecordId, total: line.total })) })).filter((item) => item.values.length) };
  });
  // Every bought precursor needs a verified supplier value; absence is stated, never filled in.
  const supplierEmissions = precursorUse.filter((line) => line.basis === "PURCHASED_QUANTITY").map(({ facilityRecordId, precursor }) => {
    const values = (basis) => inputs.filter((row) => row.data_item_code === "PRECURSOR_SEE" && row.output_basis === basis && row.facility_record_id === facilityRecordId && row.precursor_key === precursorKey(precursor))
      .map((row) => ({ value: row.value, unit: row.unit, periodStart: row.period_start, periodEnd: row.period_end, factVersionId: row.version_id, documentRef: row.document_ref, reportSha256: row.verification_evidence_sha256 }));
    return { facilityRecordId, precursor, values: values("DIRECT_SEE"), allocations: values("EMBEDDED_ALLOCATION") };
  });
  // One coverage line per requested facility and item; production also per product made there.
  const series = [...new Map(of("material_request").flatMap((row) => {
    const { facilityId, dataItemCode } = row.payload;
    if (dataItem(dataItemCode)?.perPrecursor || dataItem(dataItemCode)?.perStep) return []; // documents, not days
    if (!facilityId || !actualFacilities.has(facilityId)) return []; // defaults have no installation activity coverage
    // A facility that declared no fuel this year has no fuel days to cover.
    if (dataItem(dataItemCode)?.purpose() === "FUEL_CONSUMPTION" && of("facility").some((row) => row.id === facilityId && String(row.payload.noFuelYear) === String(project.service_year))) return [];
    const products = !dataItem(dataItemCode)?.perProduct() ? [null]
      : [...new Set(of("production_link").filter((link) => link.payload.facilityId === facilityId && actualProducts.has(link.payload.productId)).map((link) => link.payload.productId))].sort();
    return products.map((productRecordId) => [`${facilityId}|${dataItemCode}|${productRecordId}`, { facilityRecordId: facilityId, dataItemCode, productRecordId }]);
  })).entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, value]) => value);
  const daysInYear = days(`${project.service_year}-01-01`, `${project.service_year}-12-31`);
  const content = {
    schemaVersion: 10, serviceId: SERVICE, projectId: project.id, serviceYear: project.service_year,
    scope: {
      products: of("product").map((row) => ({ recordId: row.id, masterId: row.master_id, masterVersionId: row.version_id, name: row.payload.name, cnCode: row.payload.cnCode,
        variant: row.payload.variant || null, origin: row.payload.origin || "OWN", precursors: row.payload.precursors || [],
        ...(row.payload.cbamMethod ? { cbamMethod: row.payload.cbamMethod } : {}), ...(row.payload.country ? { country: row.payload.country } : {}),
        ...(row.payload.quantityTonnes ? { quantityTonnes: row.payload.quantityTonnes } : {}) })),
      facilities: of("facility").map((row) => ({ recordId: row.id, masterId: row.master_id, masterVersionId: row.version_id, name: row.payload.name, location: row.payload.location, noFuelYear: row.payload.noFuelYear || null, fuelRecorded: fuelled.has(row.id) })),
      productionLinks: of("production_link").map((row) => ({ recordId: row.id, productId: row.payload.productId, facilityId: row.payload.facilityId, processSummary: row.payload.processSummary || "", outsourced: row.payload.outsourced || null })),
    },
    inputs: inputs.map((row) => ({ factId: row.fact_id, factVersionId: row.version_id, factRevision: row.revision,
      facilityRecordId: row.facility_record_id, facilityMasterVersionId: row.facility_master_version_id,
      productRecordId: row.product_record_id, productMasterVersionId: row.product_master_version_id, outputBasis: row.output_basis, precursor: row.precursor || null, documentRef: row.document_ref || null,
      verification: row.verifier ? { verifier: row.verifier, reportNo: row.verification_ref, evidenceId: row.verification_evidence_id, evidenceSha256: row.verification_evidence_sha256 } : null,
      stepKey: row.step_key || null, allocation: row.allocation || null, volumeReference: row.volume_reference || null,
      dataItemCode: row.data_item_code, usagePurpose: row.usage_purpose, value: row.value, unit: row.unit, rawValue: row.raw_value, rawUnit: row.raw_unit,
      periodStart: row.period_start, periodEnd: row.period_end, evidenceId: row.evidence_id, evidenceSha256: row.evidence_sha256 })),
    precursorUse,
    precursorQuantity,
    supplierEmissions,
    coverage: series.map((line) => ({ ...line, daysInYear,
      coveredDays: inputs.filter((item) => item.facility_record_id === line.facilityRecordId && item.data_item_code === line.dataItemCode
        && item.product_record_id === line.productRecordId).reduce((sum, item) => sum + days(item.period_start, item.period_end), 0) })),
  };
  // The signed plan is part of the frozen calculation context. A later plan
  // revision changes the input hash and makes earlier snapshots stale.
  if ((await client.query("SELECT to_regclass('monitoring_plans') IS NOT NULL AS ready")).rows[0].ready) {
    const plan = (await client.query(
      `SELECT id, revision, content_sha256, scope_sha256, content FROM monitoring_plans
       WHERE tenant_id = $1 AND project_id = $2 AND status = 'SIGNED' ORDER BY revision DESC LIMIT 1`,
      [tenantId, project.id],
    )).rows[0];
    const currentScope = plan ? await scopeContent(client, tenantId, project.id) : null;
    // Legacy test fixtures and old placeholder rows may carry a SIGNED status
    // with empty content. Only a real structured plan can be pinned as a rule set.
    if (plan && plan.scope_sha256 === currentScope.sha256 && Array.isArray(plan.content?.sections)) {
      content.monitoringPlan = { id: plan.id, revision: plan.revision, sha256: plan.content_sha256 };
    }
  }
  // Reasons a calculation must not run on these inputs yet.
  const blockers = [];
  const bases = new Map();
  for (const row of inputs.filter((item) => item.data_item_code === "PRODUCTION_T")) {
    const key = `${row.facility_record_id}|${row.product_record_id}`;
    bases.set(key, (bases.get(key) || new Set()).add(row.output_basis));
  }
  if ([...bases.values()].some((set) => set.size > 1)) blockers.push("MIXED_OUTPUT_BASIS");
  if (inputs.some((row) => row.data_item_code === "PRECURSOR_SEE" && (!row.verification_evidence_id || row.verification_outdated))) blockers.push("VERIFICATION_OUTDATED");
  if (supplierEmissions.flatMap(({ values, allocations }) => [values, allocations]).some((list) => list.some((one, i) => list.some((two, j) => j > i && one.periodStart <= two.periodEnd && two.periodStart <= one.periodEnd)))) blockers.push("OVERLAPPING_SUPPLIER_VALUES");
  if (inputs.some((row) => row.allocation_outdated)) blockers.push("ALLOCATION_OUTDATED");
  blockers.push(...new Set(allocationProblems(content.inputs).map((item) => item.code)));
  const perCn = new Map();
  for (const item of content.scope.products) perCn.set(item.cnCode, (perCn.get(item.cnCode) || 0) + 1);
  const used = new Set(inputs.map((row) => row.product_record_id).filter(Boolean));
  if (content.scope.products.some((item) => used.has(item.recordId) && perCn.get(item.cnCode) > 1 && !item.precursors.length)) blockers.push("VARIANT_WITHOUT_PRECURSORS");
  // Production and precursor data of a product should cover the same quarters; otherwise
  // the embedded emissions per tonne divide one period's precursors by another's output.
  const year = String(project.service_year);
  const quartersOf = (rows) => [...new Set(rows.flatMap((row) => {
    const start = row.period_start < `${year}-01-01` ? `${year}-01-01` : row.period_start;
    const end = row.period_end > `${year}-12-31` ? `${year}-12-31` : row.period_end;
    const found = [];
    for (let quarter = Math.ceil(Number(start.slice(5, 7)) / 3); quarter <= Math.ceil(Number(end.slice(5, 7)) / 3); quarter += 1) found.push(`Q${quarter}`);
    return found;
  }))].sort();
  const periodMismatches = [];
  for (const key of new Set(inputs.filter((row) => row.data_item_code === "PRODUCTION_T").map((row) => `${row.facility_record_id}|${row.product_record_id}`))) {
    const [facilityRecordId, productRecordId] = key.split("|");
    if (!(of("product").find((row) => row.id === productRecordId)?.payload.precursors || []).length) continue;
    const production = quartersOf(inputs.filter((row) => row.data_item_code === "PRODUCTION_T" && row.facility_record_id === facilityRecordId && row.product_record_id === productRecordId));
    const precursor = quartersOf(inputs.filter((row) => row.data_item_code === "PRECURSOR_T" && row.facility_record_id === facilityRecordId && (!row.product_record_id || row.product_record_id === productRecordId)));
    // No precursor data at all is reported as missing by the estimate; a partial overlap is not.
    if (precursor.length && production.join() !== precursor.join()) periodMismatches.push({ facilityRecordId, productRecordId, production, precursor });
  }
  const mismatchSha256 = periodMismatches.length ? crypto.createHash("sha256").update(JSON.stringify(periodMismatches)).digest("hex") : null;
  const exception = mismatchSha256 && (await client.query("SELECT to_regclass('cbam_period_exceptions') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
    "SELECT reason, creator_name FROM cbam_period_exceptions WHERE project_id = $1 AND mismatch_sha256 = $2", [project.id, mismatchSha256],
  )).rows[0] : null;
  // An accepted mismatch is locked with its reason; otherwise it blocks.
  if (exception) content.periodException = { mismatches: periodMismatches, reason: exception.reason, acceptedBy: exception.creator_name };
  else if (periodMismatches.length) blockers.push("PERIOD_MISMATCH");
  // Emission factors of the fuels and outsourced gas used, as set by the Lumino expert.
  const factorItems = [...new Set(inputs.map((row) => row.data_item_code).filter((code) => FACTOR_ITEMS.includes(code)))].sort();
  const factorRows = factorItems.length && (await client.query("SELECT to_regclass('cbam_fuel_factors') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
    `SELECT DISTINCT ON (data_item_code) data_item_code, trim_scale(ncv_gj)::text AS ncv, trim_scale(ef_t_per_gj)::text AS ef, source, approver_name
     FROM cbam_fuel_factors WHERE project_id = $1 AND data_item_code = ANY($2::text[]) ORDER BY data_item_code, created_at DESC, id DESC`, [project.id, factorItems],
  )).rows : [];
  if (factorItems.length) content.fuelFactors = Object.fromEntries(factorRows.map((row) => [row.data_item_code, { ncv: row.ncv, ef: row.ef, source: row.source, approvedBy: row.approver_name }]));
  const missingFactors = factorItems.filter((code) => !content.fuelFactors?.[code]);
  const text = JSON.stringify(content);
  return { inputs, content, text, blockers, periodMismatches, mismatchSha256, missingFactors, sha256: crypto.createHash("sha256").update(text).digest("hex"),
    stale: inputs.some((row) => row.revision !== row.latest_revision), unlinked: inputs.some((row) => !row.linked) };
}

async function createCbamSnapshot(session, { projectId, requestId = null } = {}, options = {}) {
  requireInput(session, [projectId]);
  return withTransaction(async (client) => {
    const project = await lockProject(client, session, projectId);
    await buildInputs(client, session.tenantId, project, { lock: true });
    // Read again: a correction may have committed while the fact locks were awaited.
    const built = await buildInputs(client, session.tenantId, project);
    if (built.content.scope.products.some((item) => item.cbamMethod)) {
      const { sha256 } = await scopeContent(client, session.tenantId, project.id);
      const confirmed = (await client.query("SELECT content_sha256 FROM scope_confirmations WHERE tenant_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1", [session.tenantId, project.id])).rows[0];
      if (confirmed?.content_sha256 !== sha256) throw fail("VALIDATION_FAILED", 400, "请先具名确认当前核算方法、原产国及申报数量");
    }
    if (!built.inputs.length && !built.content.scope.products.some((item) => item.cbamMethod === "EU_DEFAULT")) throw fail("VALIDATION_FAILED", 400, "请先选择要使用的用量");
    if (built.unlinked) throw fail("VALIDATION_FAILED", 400, "有用量的设施已不再关联出口产品");
    if (built.blockers.includes("MIXED_OUTPUT_BASIS")) throw fail("VALIDATION_FAILED", 400, "同一产品混用了不同产量口径");
    if (built.blockers.includes("VERIFICATION_OUTDATED")) throw fail("VALIDATION_FAILED", 400, "供应商声明的核查报告已被更正，请重新确认");
    if (built.blockers.includes("ALLOCATION_OUTDATED")) throw fail("VALIDATION_FAILED", 400, "外协分摊依据的用能记录已被更正，请重新录入");
    if (built.blockers.includes("OUTSOURCED_TOTALS_DIFFER")) throw fail("VALIDATION_FAILED", 400, "同一外协账单的期间、总量或分摊依据不一致，请核对");
    if (built.blockers.includes("OUTSOURCED_OVER_ALLOCATED")) throw fail("VALIDATION_FAILED", 400, "各产品分摊量合计超过外协厂总量，请核对");
    if (built.blockers.includes("OVERLAPPING_SUPPLIER_VALUES")) throw fail("VALIDATION_FAILED", 400, "同一前体有多个期间重叠的供应商数值，请只保留一个");
    if (built.blockers.includes("PERIOD_MISMATCH")) throw fail("VALIDATION_FAILED", 400, "前体与产量覆盖的季度不一致，请补齐或写明原因后再锁定");
    if (built.blockers.length) throw fail("VALIDATION_FAILED", 400, "同 CN 码的产品须分别列出前体");
    if (built.stale) throw fail("REVISION_CONFLICT", 409, "有用量已更正，请先改用新版本或移除");
    const latest = (await client.query(
      "SELECT id, revision, content_sha256 FROM service_input_snapshots WHERE service_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1",
      [SERVICE, project.id],
    )).rows[0];
    if (latest?.content_sha256 === built.sha256) {
      const seal = await latestAnnualSeal(client, project.id);
      if (seal && project.revision > seal.revision && seal.snapshot_id === latest.id)
        throw fail("VALIDATION_FAILED", 400, "更正版本需要先修改数据，再锁定新的输入快照");
      return { snapshotId: latest.id, revision: latest.revision, created: false };
    }
    const snapshot = (await client.query(
      `INSERT INTO service_input_snapshots (tenant_id, service_id, project_id, revision, content, content_sha256, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, revision`,
      [session.tenantId, SERVICE, project.id, (latest?.revision || 0) + 1, built.text, built.sha256, session.userId],
    )).rows[0];
    for (const item of built.inputs) await client.query(
      "INSERT INTO service_input_snapshot_items (snapshot_id, tenant_id, binding_id, fact_id, fact_version_id) VALUES ($1, $2, $3, $4, $5)",
      [snapshot.id, session.tenantId, item.binding_id, item.fact_id, item.version_id],
    );
    await audit(client, session, "portal.cbam.snapshot.create", "service_input_snapshot", snapshot.id,
      { projectId: project.id, revision: snapshot.revision, sha256: built.sha256, inputs: built.inputs.length, requestId });
    return { snapshotId: snapshot.id, revision: snapshot.revision, created: true };
  }, options);
}

// A named editor accepts the current period mismatch with a reason; any change to the
// data makes a new mismatch that needs its own reason.
async function acceptPeriodMismatch(session, { projectId, reason, requestId = null } = {}, options = {}) {
  requireInput(session, [projectId]);
  const why = String(reason ?? "").replace(/\s+/g, " ").trim();
  if (why.length < 2 || why.length > 500) throw fail("VALIDATION_FAILED", 400, "请写明原因");
  return withTransaction(async (client) => {
    const project = await lockProject(client, session, projectId);
    const built = await buildInputs(client, session.tenantId, project);
    if (!built.mismatchSha256) throw fail("VALIDATION_FAILED", 400, "前体与产量的期间一致，无需说明");
    const name = (await client.query("SELECT coalesce(name, email) AS name FROM users WHERE id = $1", [session.userId])).rows[0].name;
    await client.query(
      `INSERT INTO cbam_period_exceptions (tenant_id, project_id, mismatch_sha256, reason, created_by, creator_name) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (project_id, mismatch_sha256) DO NOTHING`,
      [session.tenantId, project.id, built.mismatchSha256, why, session.userId, name],
    );
    await audit(client, session, "portal.cbam.period_mismatch.accept", "portal_annual_project", project.id, { mismatches: built.periodMismatches, reason: why, requestId });
    return { accepted: true };
  }, options);
}

// lookup carries the published tables; it is passed in so that this layer stays data-only.
async function createCbamEstimate(session, { snapshotId, lookup, requestId = null } = {}, options = {}) {
  requireInput(session, [snapshotId]);
  return withTransaction(async (client) => {
    const found = (await client.query("SELECT project_id FROM service_input_snapshots WHERE id = $1 AND tenant_id = $2", [snapshotId, session.tenantId])).rows[0];
    if (!found) throw fail("RESOURCE_NOT_FOUND", 404, "快照不存在");
    const project = await lockProject(client, session, found.project_id);
    const snapshot = (await client.query(
      "SELECT id, content, content_sha256, revision FROM service_input_snapshots WHERE service_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1", [SERVICE, project.id],
    )).rows[0];
    if (snapshot.id !== String(snapshotId).toLowerCase()) throw fail("REVISION_CONFLICT", 409, "已有更新的快照");
    const live = await buildInputs(client, session.tenantId, project);
    if (live.sha256 !== snapshot.content_sha256 || live.stale) throw fail("REVISION_CONFLICT", 409, "核算方法或数据已变化，请重新锁定输入快照");
    const seal = await latestAnnualSeal(client, project.id);
    if (seal && project.revision > seal.revision && seal.snapshot_id === snapshot.id)
      throw fail("REVISION_CONFLICT", 409, "更正版本须修改数据并重新锁定快照");
    if (crypto.createHash("sha256").update(snapshot.content).digest("hex") !== snapshot.content_sha256) throw fail("DEPENDENCY_UNAVAILABLE", 503, "快照校验失败");
    const text = JSON.stringify({ snapshotSha256: snapshot.content_sha256, dataPack: lookup.dataPack, ...estimate(JSON.parse(snapshot.content), lookup) });
    const sha256 = crypto.createHash("sha256").update(text).digest("hex");
    const row = (await client.query(
      `INSERT INTO cbam_estimates (tenant_id, snapshot_id, engine_version, data_pack, content, content_sha256, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (snapshot_id, engine_version, content_sha256) DO NOTHING RETURNING id`,
      [session.tenantId, snapshot.id, ENGINE_VERSION, lookup.dataPack, text, sha256, session.userId],
    )).rows[0];
    if (row) await audit(client, session, "portal.cbam.estimate.create", "cbam_estimate", row.id, { projectId: project.id, snapshotId: snapshot.id, sha256, dataPack: lookup.dataPack, requestId });
    return { created: Boolean(row), sha256 };
  }, options);
}

async function portalCbam(session, options = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (session.isDemo) return [];
  const read = async (client) => {
    if (!(await client.query("SELECT to_regclass('service_input_snapshots') IS NOT NULL AS ready")).rows[0].ready) return [];
    const projects = (await client.query("SELECT id, service_year, revision FROM portal_annual_projects WHERE tenant_id = $1 ORDER BY service_year DESC", [session.tenantId])).rows;
    const result = [];
    for (const project of projects) {
      const built = await buildInputs(client, session.tenantId, project);
      const explicitMethod = built.content.scope.products.some((item) => item.cbamMethod);
      let methodConfirmed = true;
      if (explicitMethod) {
        const { sha256 } = await scopeContent(client, session.tenantId, project.id);
        const confirmed = (await client.query("SELECT content_sha256 FROM scope_confirmations WHERE tenant_id = $1 AND project_id = $2 ORDER BY revision DESC LIMIT 1", [session.tenantId, project.id])).rows[0];
        methodConfirmed = confirmed?.content_sha256 === sha256;
      }
      const snapshots = (await client.query(
        `SELECT s.id, s.revision, s.content, s.content_sha256, s.created_at, u.name AS created_by
         FROM service_input_snapshots s JOIN users u ON u.id = s.created_by
         WHERE s.tenant_id = $1 AND s.project_id = $2 AND s.service_id = $3 ORDER BY s.revision DESC LIMIT 10`,
        [session.tenantId, project.id, SERVICE],
      )).rows;
      const annualSeal = await latestAnnualSeal(client, project.id);
      const correctionNeedsSnapshot = Boolean(annualSeal && project.revision > annualSeal.revision && annualSeal.snapshot_id === snapshots[0]?.id);
      const snapshotInputCurrent = Boolean(snapshots[0] && snapshots[0].content_sha256 === built.sha256 && !built.stale && !correctionNeedsSnapshot);
      const estimates = snapshots.length && (await client.query("SELECT to_regclass('cbam_estimates') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
        `SELECT e.id, e.content, e.content_sha256, e.created_at, u.name AS created_by FROM cbam_estimates e JOIN users u ON u.id = e.created_by
         WHERE e.tenant_id = $1 AND e.snapshot_id = $2 ORDER BY e.created_at DESC, e.id DESC LIMIT 1`, [session.tenantId, snapshots[0].id],
      )).rows : [];
      // Earlier estimates, newest first: every run stays on record.
      const history = snapshots.length && (await client.query("SELECT to_regclass('cbam_estimates') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
        `SELECT e.content_sha256, e.created_at, u.name AS created_by, s.revision FROM cbam_estimates e JOIN users u ON u.id = e.created_by
         JOIN service_input_snapshots s ON s.id = e.snapshot_id WHERE e.tenant_id = $1 AND s.project_id = $2 ORDER BY e.created_at DESC, e.id DESC LIMIT 10`, [session.tenantId, project.id],
      )).rows : [];
      // The latest expert review, and whether it still covers the latest snapshot and estimate.
      const review = (await client.query("SELECT to_regclass('cbam_reviews') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
        `SELECT id, decision, comment, reviewer_name, preparer_name, same_person_reason, created_at, snapshot_id, estimate_sha256 FROM cbam_reviews
         WHERE tenant_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1`, [session.tenantId, project.id],
      )).rows[0] : null;
      const preparation = snapshots[0] && estimates[0] ? (await client.query(
        `SELECT id, prepared_by, preparer_name, created_at FROM cbam_estimate_preparations
         WHERE tenant_id = $1 AND project_id = $2 AND snapshot_id = $3 AND estimate_sha256 = $4 LIMIT 1`,
        [session.tenantId, project.id, snapshots[0].id, estimates[0].content_sha256],
      )).rows[0] : null;
      // The enterprise approver's release of the signed version to the importer.
      const approval = review && (await client.query("SELECT to_regclass('deliverable_approvals') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
        "SELECT id, review_id, approver_name, note, created_at FROM deliverable_approvals WHERE tenant_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1", [session.tenantId, project.id],
      )).rows[0] : null;
      const approvalReturn = review && (await client.query("SELECT to_regclass('deliverable_returns') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
        "SELECT id, review_id, returner_name, reason, created_at FROM deliverable_returns WHERE tenant_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1", [session.tenantId, project.id],
      )).rows[0] : null;
      // Where the approved version went: importer and day, as the coordinator recorded them.
      const dispatches = approval && (await client.query("SELECT to_regclass('deliverable_dispatches') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
        "SELECT importer, sent_on::text AS sent_on, note, recorder_name, created_at FROM deliverable_dispatches WHERE tenant_id = $1 AND approval_id = $2 ORDER BY sent_on, created_at",
        [session.tenantId, approval.id],
      )).rows : [];
      // Who may approve: approvers and owners, or the administrator where there are none.
      const approvers = (await client.query(
        `SELECT count(*)::int AS n FROM tenant_memberships m JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
         WHERE m.tenant_id = $1 AND m.is_active AND m.archived_at IS NULL AND m.roles && ARRAY['customer_approver', 'customer_owner']::text[]`, [session.tenantId],
      )).rows[0].n;
      // Whether a Lumino expert has been assigned to the project.
      const expert = (await client.query("SELECT to_regclass('service_assignments') IS NOT NULL AS ready")).rows[0].ready ? (await client.query(
        `SELECT u.name FROM service_assignments a JOIN users u ON u.id = a.staff_user_id WHERE a.project_id = $1 AND a.role = 'EXPERT' AND a.revoked_at IS NULL ORDER BY a.created_at LIMIT 1`, [project.id],
      )).rows[0]?.name || null : null;
      const assignedReviewer = (await client.query(
        `SELECT u.name FROM service_assignments a JOIN users u ON u.id = a.staff_user_id
         WHERE a.project_id = $1 AND a.role = 'REVIEWER' AND a.revoked_at IS NULL ORDER BY a.created_at DESC LIMIT 1`, [project.id],
      )).rows[0]?.name || null;
      result.push({
        expert,
        assignedReviewer,
        approvalRoles: approvers ? ["customer_approver", "customer_owner"] : ["customer_approver", "customer_owner", "customer_admin"],
        approval: approval ? { id: approval.id, approvedBy: approval.approver_name, note: approval.note, createdAt: approval.created_at, current: snapshotInputCurrent && approval.review_id === review.id,
          dispatches: dispatches.map((row) => ({ importer: row.importer, sentOn: row.sent_on, note: row.note, recordedBy: row.recorder_name, createdAt: row.created_at })) } : null,
        approvalReturn: approvalReturn ? { id: approvalReturn.id, reviewId: approvalReturn.review_id, returnedBy: approvalReturn.returner_name,
          reason: approvalReturn.reason, createdAt: approvalReturn.created_at, current: snapshotInputCurrent && approvalReturn.review_id === review.id } : null,
        review: review ? { id: review.id, decision: review.decision, comment: review.comment, reviewer: review.reviewer_name,
          preparer: review.preparer_name || null, independentReview: review.preparer_name ? !review.same_person_reason : null,
          samePersonReason: review.same_person_reason || null, createdAt: review.created_at,
          current: Boolean(snapshotInputCurrent && snapshots[0] && estimates[0] && review.snapshot_id === snapshots[0].id && review.estimate_sha256 === estimates[0].content_sha256) } : null,
        estimatePreparation: preparation ? { id: preparation.id, preparedBy: preparation.preparer_name, preparedAt: preparation.created_at } : null,
        estimateHistory: history.map((row) => ({ sha256: row.content_sha256, createdAt: row.created_at, createdBy: row.created_by, snapshotRevision: row.revision })),
        estimate: estimates[0] ? { ...JSON.parse(estimates[0].content), id: estimates[0].id,
          sha256: estimates[0].content_sha256, createdAt: estimates[0].created_at, createdBy: estimates[0].created_by } : null,
        projectId: project.id,
        ready: (built.inputs.length > 0 || built.content.scope.products.some((item) => item.cbamMethod === "EU_DEFAULT")) && !built.stale && !built.unlinked && !built.blockers.length && methodConfirmed,
        methodConfirmationRequired: explicitMethod && !methodConfirmed,
        blockers: built.blockers,
        periodMismatches: built.periodMismatches,
        fuelFactors: built.content.fuelFactors || {},
        missingFactors: built.missingFactors,
        periodException: built.content.periodException || null,
        precursorUse: built.content.precursorUse,
        precursorQuantity: built.content.precursorQuantity,
        supplierEmissions: built.content.supplierEmissions,
        coverage: built.content.coverage,
        bindings: built.inputs.map((row) => ({ id: row.binding_id, factId: row.fact_id, factVersionId: row.version_id, revision: row.revision,
          latestRevision: row.latest_revision, linked: row.linked, facilityRecordId: row.facility_record_id, productRecordId: row.product_record_id, dataItemCode: row.data_item_code, outputBasis: row.output_basis, precursor: row.precursor || null, stepKey: row.step_key || null, documentRef: row.document_ref || null, rawValue: row.raw_value, rawUnit: row.raw_unit,
          value: row.value, unit: row.unit, periodStart: row.period_start, periodEnd: row.period_end })),
        snapshots: snapshots.map((row) => {
          const content = JSON.parse(row.content);
          return { id: row.id, revision: row.revision, sha256: row.content_sha256, createdAt: row.created_at, createdBy: row.created_by,
            current: !correctionNeedsSnapshot && row.content_sha256 === built.sha256 && !built.stale, inputs: content.inputs,
            monitoringPlan: content.monitoringPlan || null, coverage: content.coverage, periodException: content.periodException || null };
        }),
      });
    }
    return result;
  };
  return options.client ? read(options.client) : withClient(read, options);
}

module.exports = { createCbamEstimate, bindCbamUsage, withdrawCbamBinding, createCbamSnapshot, portalCbam, acceptPeriodMismatch };
