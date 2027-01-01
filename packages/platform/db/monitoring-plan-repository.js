"use strict";

const crypto = require("node:crypto");
const { withClient, withTransaction } = require("./pool");
const { scopeContent, scopeState } = require("./scope-repository");
const { assignment, reviewerAssignment, assignedStaffProject } = require("./review-repository");
const { materialRequestWith } = require("./portal-repository");
const { draftPlan, editItem, editControl, controlComplete, controlProposal } = require("../monitoring-plan.js");
const { editAnnexItem, setAnnexParagraphCandidates, annexReadiness } = require("../monitoring-plan-annex.js");
const { dataItem } = require("../data-items.js");
const { precursorKey } = require("../product-variants.js");
const { stepKey } = require("../outsourced-steps.js");
const { monitoringPlanWorkbook } = require("../monitoring-plan-file.js");
const { monitoringPlanDocument } = require("../monitoring-plan-document.js");
const { ledgerFormDrafts } = require("../monitoring-plan-ledger-forms.js");
const { expertReviewReadiness, chapterReviewStatus, confirmPlanUnit, acceptCompletePlanOnSubmit, editLedgerForm } = require("../monitoring-plan-review.js");
const { processFlowDraft, withFlowProposal } = require("../monitoring-plan-flow.js");
const { bilingualState } = require("./monitoring-plan-bilingual-repository.js");
const { translationProgress, translationSha, appendixDeliveryProgress } = require("../monitoring-plan-bilingual.js");
const { sourceInventory, sourceManifest, sourceManifestMatches } = require("../monitoring-plan-source-inventory.js");
const planAgent = require("../monitoring-plan-agent.js");
const { planTemplateSuggestions } = require("../monitoring-plan-template.js");

const EDIT_ROLES = ["customer_admin", "customer_owner"];
const VIEW_ROLES = ["customer_admin", "customer_owner", "customer_approver", "customer_contrib"];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function fail(code, httpStatus, message) {
  return Object.assign(new Error(message), { code, httpStatus });
}
const submissionBlocked = (message) => Object.assign(fail("VALIDATION_FAILED", 400, message), { publicDetail: message });

const sha = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function customerAccess(client, session, projectId, roles) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "项目标识不正确");
  const row = (await client.query(
    `SELECT p.tenant_id, p.service_year, p.sealed_at FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3 AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
     WHERE p.id = $1 AND p.tenant_id = $2`, [projectId, session.tenantId, session.userId, roles],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号不能处理");
  return row;
}

async function planState(client, tenantId, projectId) {
  if (!(await client.query("SELECT to_regclass('monitoring_plans') IS NOT NULL AS ready")).rows[0].ready) return null;
  const rows = (await client.query(
    `SELECT m.*, pu.name AS prepared_by_name, pb.name AS published_by_name, du.name AS decided_by_name FROM monitoring_plans m
     JOIN users pu ON pu.id = m.prepared_by LEFT JOIN users pb ON pb.id = m.published_by LEFT JOIN users du ON du.id = m.decided_by
     WHERE m.tenant_id = $1 AND m.project_id = $2 ORDER BY m.revision DESC LIMIT 10`, [tenantId, projectId],
  )).rows;
  if (!rows.length) return { latest: null, published: null, signed: null, revisions: [], revisionRequests: [], events: [], scopeSha256: (await scopeContent(client, tenantId, projectId)).sha256 };
  const { sha256: scopeSha256, content: currentScope } = await scopeContent(client, tenantId, projectId);
  const view = (row, withComments) => row && ({ id: row.id, revision: row.revision, status: row.status, content: row.content, contentSha256: row.content_sha256,
    ledgerFormDrafts: ledgerFormDrafts(row.content),
    expertReviewReadiness: expertReviewReadiness(row.content),
    chapterReview: Object.fromEntries((row.content?.sections?.find((section) => section.id === "annex")?.items || [])
      .filter((item) => item.number !== 1).map((item) => [item.number, chapterReviewStatus(row.content, item.number)])),
    processFlowDraft: row.scope_sha256 === scopeSha256 ? processFlowDraft(currentScope) : [],
    annexReadiness: annexReadiness(row.content),
    preparedBy: row.prepared_by_name, preparedAt: row.prepared_at, publishedBy: row.published_by_name, publishedAt: row.published_at, decidedBy: row.decided_by_name,
    decidedAt: row.decided_at, decisionNote: row.decision_note, current: row.scope_sha256 === scopeSha256, comments: withComments,
    reviewDecision: row.review_decision || null, independentReview: row.review_decision ? !row.same_person_reason : null,
    samePersonReason: row.same_person_reason || null, reviewedBy: row.reviewer_name || null });
  const published = rows.find((row) => ["PUBLISHED", "CHANGES_REQUESTED", "SIGNED"].includes(row.status));
  const reviewRows = (await client.query(
    `SELECT r.plan_id, r.content_sha256, r.decision AS review_decision, r.reviewer_name, r.same_person_reason
     FROM monitoring_plan_reviews r WHERE r.project_id = $1 ORDER BY r.created_at DESC`, [projectId],
  )).rows;
  const reviewByPlan = new Map();
  for (const row of reviewRows) if (!reviewByPlan.has(row.plan_id)) reviewByPlan.set(row.plan_id, row);
  for (const row of rows) {
    const review = reviewByPlan.get(row.id);
    if (review?.content_sha256 === row.content_sha256) Object.assign(row, review);
  }
  const comments = published ? (await client.query(
    "SELECT section, text, kind, author_name, author_side, created_at FROM monitoring_plan_comments WHERE plan_id = $1 ORDER BY created_at, id", [published.id],
  )).rows.map((row) => ({ section: row.section, text: row.text, kind: row.kind, author: row.author_name, side: row.author_side, at: row.created_at })) : [];
  const revisionRequests = (await client.query(
    `SELECT m.revision, c.section, c.text, c.author_name, c.created_at
     FROM monitoring_plan_comments c JOIN monitoring_plans m ON m.id = c.plan_id AND m.tenant_id = c.tenant_id
     WHERE m.tenant_id = $1 AND m.project_id = $2 AND c.kind = 'REVISION_REQUEST'
     ORDER BY c.created_at DESC, c.id DESC LIMIT 100`, [tenantId, projectId],
  )).rows.map((row) => ({ revision: row.revision, section: row.section, text: row.text, author: row.author_name, at: row.created_at }));
  const events = (await client.query(
    `SELECT a.entity_id, a.action, a.payload, a.created_at, coalesce(u.name, a.actor_email_snapshot, '系统') AS actor
     FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.tenant_id = $1 AND a.entity_type = 'monitoring_plan' AND a.entity_id = ANY($2::text[])
     ORDER BY a.created_at DESC, a.id DESC LIMIT 100`, [tenantId, rows.map((row) => row.id)],
  )).rows.map((row) => ({ planId: row.entity_id, action: row.action, actor: row.actor, at: row.created_at,
    key: row.payload?.key || null, before: row.payload?.before || null, after: row.payload?.after || null }));
  const signed = rows.find((row) => row.status === "SIGNED");
  return { latest: view(rows[0], rows[0] === published ? comments : []), published: view(published, comments), signed: view(signed, []),
    bilingual: await bilingualState(client, tenantId, signed?.id),
    revisions: rows.map((row) => ({ id: row.id, revision: row.revision, status: row.status, preparedBy: row.prepared_by_name, preparedAt: row.prepared_at,
      reviewedBy: row.reviewer_name || null, publishedAt: row.published_at, decidedBy: row.decided_by_name, decidedAt: row.decided_at, current: row.scope_sha256 === scopeSha256 })),
    revisionRequests, events, scopeSha256 };
}

// Customers can read the working text and a read-only projection of current
// drafting candidates; neither can be signed or downloaded as a deliverable.
async function portalMonitoringPlan(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return [];
  return withClient(async (client) => {
    const projects = (await client.query(
      `SELECT p.id, m.roles FROM portal_annual_projects p JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $2 AND m.is_active AND m.archived_at IS NULL
       WHERE p.tenant_id = $1`, [session.tenantId, session.userId],
    )).rows;
    const out = [];
    for (const project of projects) {
      const state = await planState(client, session.tenantId, project.id);
      const evidenceLinks = (await client.query(
        `SELECT link.id, link.plan_id, link.control_key, link.asset_id, link.asset_version_id, link.record_type,
                link.period_start::text, link.period_end::text, link.subject, link.owner_role, link.registered_at,
                e.filename, e.sha256, e.id AS evidence_id, e.supersedes_evidence_id,
                u.name AS registered_by_name,
                EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = link.tenant_id
                  AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') AS replaced
         FROM monitoring_control_evidence link
         JOIN enterprise_assets a ON a.id = link.asset_id AND a.tenant_id = link.tenant_id
         JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = link.tenant_id
         JOIN users u ON u.id = link.registered_by
         WHERE link.tenant_id = $1 AND link.project_id = $2 ORDER BY link.registered_at DESC, link.id DESC`,
        [session.tenantId, project.id],
      )).rows.map((row) => ({ id: row.id, planId: row.plan_id, controlKey: row.control_key,
        assetId: row.asset_id, assetVersionId: row.asset_version_id, recordType: row.record_type, evidenceId: row.evidence_id,
        periodStart: row.period_start, periodEnd: row.period_end, subject: row.subject, ownerRole: row.owner_role,
        registeredAt: row.registered_at, registeredBy: row.registered_by_name, filename: row.filename,
        sha256: row.sha256, replaced: row.replaced }));
      const findings = (await client.query(
        `SELECT r.id, r.plan_id, r.control_key, r.facility_record_id, r.product_record_id, r.data_item_code,
                coalesce(r.precursor_key, candidate.precursor_key, original_fact.precursor_key) AS precursor_key,
                coalesce(r.step_key, candidate.step_key, original_fact.step_key) AS step_key,
                r.period_start::text, r.period_end::text, r.source_kind, r.candidate_id,
                r.fact_version_id, r.evidence_id, r.description, r.registered_at,
                p.revision AS plan_revision, r.registered_by AS registered_by_user_id, u.name AS registered_by_name,
                original.fact_id AS source_fact_id, original.revision AS original_revision,
                coalesce(original.value::text, candidate.raw_value) AS original_value,
                coalesce(original.unit, candidate.raw_unit) AS original_unit,
                old_user.name AS original_confirmed_by,
                latest.id AS latest_version_id, latest.revision AS latest_revision,
                latest.value::text AS latest_value, latest.unit AS latest_unit,
                new_user.name AS latest_confirmed_by, e.filename,
                resolution.id AS resolution_id, resolution.outcome, resolution.action_taken,
                resolution.verification_note, resolution.same_person_reason,
                resolution.resolved_fact_version_id, resolution.verified_at,
                verifier.name AS verified_by_name, fixed.value::text AS resolved_value, fixed.unit AS resolved_unit,
                fixed_user.name AS resolved_confirmed_by, post_resolution.id AS post_resolution_version_id,
                resolved_void.fact_id AS resolved_void_fact_id, original_void.fact_id AS original_void_fact_id
         FROM monitoring_control_findings r
         JOIN monitoring_plans p ON p.id = r.plan_id AND p.tenant_id = r.tenant_id
         JOIN users u ON u.id = r.registered_by
         LEFT JOIN extraction_candidates candidate ON candidate.id = r.candidate_id AND candidate.tenant_id = r.tenant_id
         LEFT JOIN activity_fact_versions original ON original.id = r.fact_version_id AND original.tenant_id = r.tenant_id
         LEFT JOIN activity_facts original_fact ON original_fact.id = original.fact_id AND original_fact.tenant_id = r.tenant_id
         LEFT JOIN users old_user ON old_user.id = original.confirmed_by
         LEFT JOIN activity_fact_versions applied ON applied.candidate_id = r.candidate_id AND applied.tenant_id = r.tenant_id
         LEFT JOIN LATERAL (SELECT v.* FROM activity_fact_versions v
           WHERE v.fact_id = coalesce(original.fact_id, applied.fact_id) AND v.tenant_id = r.tenant_id ORDER BY v.revision DESC LIMIT 1) latest ON true
         LEFT JOIN users new_user ON new_user.id = latest.confirmed_by
         LEFT JOIN monitoring_control_finding_resolutions resolution ON resolution.finding_id = r.id AND resolution.tenant_id = r.tenant_id
         LEFT JOIN users verifier ON verifier.id = resolution.verified_by
         LEFT JOIN activity_fact_versions fixed ON fixed.id = resolution.resolved_fact_version_id AND fixed.tenant_id = r.tenant_id
         LEFT JOIN users fixed_user ON fixed_user.id = fixed.confirmed_by
         LEFT JOIN activity_fact_voids resolved_void ON resolved_void.fact_id = fixed.fact_id
         LEFT JOIN activity_fact_voids original_void ON original_void.fact_id = original.fact_id
         LEFT JOIN LATERAL (SELECT v.id FROM activity_fact_versions v WHERE v.fact_id = fixed.fact_id
           AND v.tenant_id = r.tenant_id ORDER BY v.revision DESC LIMIT 1) post_resolution ON true
         LEFT JOIN portal_evidence e ON e.id = r.evidence_id AND e.tenant_id = r.tenant_id
         WHERE r.tenant_id = $1 AND r.project_id = $2 ORDER BY r.registered_at DESC, r.id DESC`,
        [session.tenantId, project.id],
      )).rows.map((row) => ({ id: row.id, planId: row.plan_id, planRevision: row.plan_revision, controlKey: row.control_key,
        facilityRecordId: row.facility_record_id, productRecordId: row.product_record_id, dataItemCode: row.data_item_code,
        precursorKey: row.precursor_key, stepKey: row.step_key, periodStart: row.period_start,
        periodEnd: row.period_end, sourceKind: row.source_kind, candidateId: row.candidate_id,
        factVersionId: row.fact_version_id, evidenceId: row.evidence_id, filename: row.filename,
        description: row.description, registeredBy: row.registered_by_name, registeredByUserId: row.registered_by_user_id, registeredAt: row.registered_at,
        sourceFactId: row.source_fact_id, originalRevision: row.original_revision,
        originalValue: row.original_value, originalUnit: row.original_unit, originalConfirmedBy: row.original_confirmed_by,
        latestVersionId: row.latest_version_id, latestRevision: row.latest_revision,
        latestValue: row.latest_value, latestUnit: row.latest_unit, latestConfirmedBy: row.latest_confirmed_by,
        resolution: row.resolution_id ? { id: row.resolution_id, outcome: row.outcome, actionTaken: row.action_taken,
          verificationNote: row.verification_note, samePersonReason: row.same_person_reason,
          resolvedFactVersionId: row.resolved_fact_version_id, resolvedValue: row.resolved_value,
          resolvedUnit: row.resolved_unit, resolvedConfirmedBy: row.resolved_confirmed_by,
          verifiedBy: row.verified_by_name, verifiedAt: row.verified_at,
          current: row.outcome === "VOIDED" ? Boolean(row.original_void_fact_id)
            : row.outcome === "UNCHANGED" ? row.fact_version_id === row.latest_version_id && !row.original_void_fact_id
              : row.resolved_fact_version_id === row.post_resolution_version_id && !row.resolved_void_fact_id } : null }));
      const canPreview = project.roles.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
      const working = canPreview && ["DRAFT", "IN_REVIEW"].includes(state?.latest?.status) ? state.latest : null;
      const preview = working && { id: working.id, revision: working.revision, status: working.status, current: working.current,
        content: { ...working.content, sections: working.content.sections.map((section) => section.id === "annex"
          ? { ...section, items: section.items.map(({ paragraphCandidateIds, ...item }) => item) } : section) },
        annexReadiness: working.annexReadiness, expertReviewReadiness: working.expertReviewReadiness,
        ledgerFormDrafts: working.ledgerFormDrafts, processFlowDraft: working.processFlowDraft,
        preparedBy: working.preparedBy, reviewedBy: working.reviewedBy, comments: [] };
      let candidatePreviews = [];
      if (preview && working.current && working.content.languageWorkflow === "ZH_FIRST") {
        const scope = await scopeContent(client, session.tenantId, project.id);
        if (working.status === "DRAFT") candidatePreviews = planTemplateSuggestions(scope.content, working.content)
          .map(({ number, chineseText }) => ({ number, chineseText, source: "TEMPLATE", facts: [] }));
        const jobsReady = (await client.query("SELECT to_regclass('monitoring_plan_agent_jobs') IS NOT NULL AS ready")).rows[0].ready;
        if (jobsReady) {
          const latestInput = (await client.query(
            `SELECT id, manifest_sha256, manifest FROM monitoring_plan_source_manifests
             WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 ORDER BY prepared_at DESC, id DESC LIMIT 1`,
            [session.tenantId, project.id, working.id],
          )).rows[0];
          const currentInput = latestInput && sourceManifestMatches(latestInput, { tenantId: session.tenantId, projectId: project.id,
            planId: working.id, revision: working.revision, scopeSha256: state.scopeSha256,
            rows: await monitoringPlanSourceRows(client, session.tenantId, project.id) });
          if (currentInput) {
            const jobs = (await client.query(
              `SELECT j.topic_number, j.draft_suggestion, sources.facts, sources.candidates
               FROM monitoring_plan_agent_jobs j
               LEFT JOIN LATERAL (SELECT array_agg(DISTINCT concat_ws(' · ', e.filename, c.source_ref)) AS facts,
                   jsonb_agg(jsonb_build_object('id', c.id, 'filename', e.filename, 'sourceRef', c.source_ref)) AS candidates
                 FROM monitoring_plan_agent_candidates c JOIN portal_evidence e ON e.id = c.evidence_id
                 WHERE c.job_id = j.id) sources ON true
               LEFT JOIN LATERAL (SELECT a.payload FROM audit_events a
                 WHERE a.entity_type = 'monitoring_plan_agent_job' AND a.entity_id = j.id::text
                   AND a.action = 'portal.monitoring_plan.agent.review'
                 ORDER BY a.created_at DESC, a.id DESC LIMIT 1) review ON true
               WHERE j.tenant_id = $1 AND j.project_id = $2 AND j.plan_id = $3 AND j.source_manifest_id = $4
                 AND j.status IN ('SUCCEEDED','NEEDS_SOURCE_REVIEW')
                 AND j.draft_suggestion->>'chineseText' <> ''
                 AND coalesce(review.payload->>'decision', '') <> 'DISCARDED'
               ORDER BY j.created_at DESC, j.id DESC LIMIT 100`,
              [session.tenantId, project.id, working.id, latestInput.id],
            )).rows;
            if (working.status === "DRAFT") {
              const seen = new Set();
              const generated = jobs.filter((job) => !seen.has(job.topic_number) && seen.add(job.topic_number))
                .map((job) => ({ number: job.topic_number, chineseText: job.draft_suggestion.chineseText,
                  source: job.draft_suggestion.kind === "TEMPLATE_ONLY" ? "TEMPLATE" : "ASSISTED",
                  basis: job.draft_suggestion.basis || "", facts: job.facts || [] }));
              const generatedNumbers = new Set(generated.map((item) => item.number));
              candidatePreviews = [...generated, ...candidatePreviews.filter((item) => !generatedNumbers.has(item.number))];
            }
            const flow = jobs.find((job) => job.topic_number === 4 && Array.isArray(job.draft_suggestion?.flowRoutes));
            if (flow) preview.processFlowDraft = withFlowProposal(preview.processFlowDraft,
              flow.draft_suggestion.flowRoutes, flow.candidates || []);
          }
        }
      }
      const visible = (state?.revisions || []).filter((row) => ["PUBLISHED", "CHANGES_REQUESTED", "SIGNED"].includes(row.status));
      const listed = preview ? [state.revisions.find((row) => row.id === preview.id), ...visible].filter(Boolean) : visible;
      out.push({ projectId: project.id, preview, candidatePreviews, published: state?.published || null, signed: state?.signed || null,
        bilingual: state?.bilingual?.status === "APPROVED" && state?.signed?.current
          && appendixDeliveryProgress(state.bilingual.translations, state.signed.content).total > 0
          && !appendixDeliveryProgress(state.bilingual.translations, state.signed.content).missing.length
          ? { ...state.bilingual, suggestions: undefined } : null,
        revisions: listed, revisionRequests: state?.revisionRequests || [],
        events: (state?.events || []).filter((event) => visible.some((row) => row.id === event.planId)
          && (!event.action.includes(".translation.") || (state?.bilingual?.status === "APPROVED"
            && appendixDeliveryProgress(state.bilingual.translations, state.signed.content).total > 0
            && !appendixDeliveryProgress(state.bilingual.translations, state.signed.content).missing.length
            && state?.signed?.current && event.planId === state.bilingual.planId))),
        drafting: state?.latest?.status === "DRAFT", reviewing: state?.latest?.status === "IN_REVIEW", evidenceLinks, findings });
    }
    return out;
  }, options);
}

async function registerMonitoringControlFinding(session, { projectId, planId, controlKey, facilityRecordId, productRecordId = null,
  dataItemCode, precursorKey: requestedPrecursorKey = null, stepKey: requestedStepKey = null,
  periodStart, periodEnd, sourceKind, sourceId = null, description, requestId = null } = {}, options = {}) {
  if (![projectId, planId, facilityRecordId].every((value) => UUID.test(String(value || "")))
    || (productRecordId !== null && !UUID.test(String(productRecordId)))
    || !["GAP", "CANDIDATE", "FACT_VERSION"].includes(sourceKind)
    || (sourceKind !== "GAP" && !UUID.test(String(sourceId || "")))
    || (sourceKind === "GAP" && sourceId)) throw fail("VALIDATION_FAILED", 400, "复核来源不正确");
  const start = String(periodStart || "");
  const end = String(periodEnd || "");
  const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  const note = String(description || "").replace(/\s+/g, " ").trim();
  if (!validDate(start) || !validDate(end) || end < start || note.length < 8 || note.length > 1000 || !dataItem(dataItemCode))
    throw fail("VALIDATION_FAILED", 400, "请填写异常或缺口的期间、数据项和具体问题（至少 8 字）");
  const precursorContext = ["PRECURSOR_T", "PRECURSOR_SEE"].includes(dataItemCode);
  const stepContext = dataItemCode === "OUTSOURCED_GAS_NM3";
  if (precursorContext !== Boolean(requestedPrecursorKey) || stepContext !== Boolean(requestedStepKey)
    || (requestedPrecursorKey && (typeof requestedPrecursorKey !== "string" || requestedPrecursorKey.length > 500))
    || (requestedStepKey && (typeof requestedStepKey !== "string" || requestedStepKey.length > 300)))
    throw fail("VALIDATION_FAILED", 400, "请选择该数据行对应的前体或外协工序");
  return withTransaction(async (client) => {
    const found = await customerAccess(client, session, projectId, EDIT_ROLES);
    const project = (await client.query("SELECT sealed_at FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId])).rows[0];
    if (project?.sealed_at) throw fail("CONFLICT", 409, "年度已封存，请先创建更正修订");
    if (start.slice(0, 4) !== String(found.service_year) || end.slice(0, 4) !== String(found.service_year))
      throw fail("VALIDATION_FAILED", 400, "期间须属于本年度");
    const plan = (await client.query(
      "SELECT content, scope_sha256 FROM monitoring_plans WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND status = 'SIGNED'",
      [planId, found.tenant_id, projectId],
    )).rows[0];
    if (!plan || (await scopeContent(client, found.tenant_id, projectId)).sha256 !== plan.scope_sha256)
      throw fail("CONFLICT", 409, "监测计划未签收或年度范围已变化，请刷新后再登记");
    const control = plan.content.sections.find((section) => section.id === "controls")?.items.find((item) => item.key === controlKey);
    if (!control || control.facilityId !== facilityRecordId || !["REVIEW", "CORRECTION"].includes(control.code)
      || control.applicability !== "APPLICABLE" || !control.reviewed || !controlComplete(control))
      throw fail("VALIDATION_FAILED", 400, "请选择本设施已签收且适用的内部复核或纠正控制项");
    const facility = (await client.query(
      "SELECT 1 FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND kind = 'facility'",
      [facilityRecordId, found.tenant_id, projectId],
    )).rowCount;
    if (!facility) throw fail("RESOURCE_NOT_FOUND", 404, "设施不属于本项目");
    if (productRecordId && !(await client.query(
      `SELECT 1 FROM portal_project_records link
       WHERE link.tenant_id = $1 AND link.project_id = $2 AND link.kind = 'production_link'
         AND link.payload->>'facilityId' = $3::text AND link.payload->>'productId' = $4::text`,
      [found.tenant_id, projectId, facilityRecordId, productRecordId],
    )).rowCount) throw fail("RESOURCE_NOT_FOUND", 404, "产品不属于该设施的生产范围");
    if (precursorContext || stepContext) {
      const links = (await client.query(
        `SELECT link.payload AS link, product.payload AS product FROM portal_project_records link
         JOIN portal_project_records product ON product.id = (link.payload->>'productId')::uuid
           AND product.tenant_id = link.tenant_id AND product.project_id = link.project_id AND product.kind = 'product'
         WHERE link.tenant_id = $1 AND link.project_id = $2 AND link.kind = 'production_link'
           AND link.payload->>'facilityId' = $3::text`,
        [found.tenant_id, projectId, facilityRecordId],
      )).rows;
      const allowed = precursorContext
        ? links.some(({ link, product }) => (!productRecordId || link.productId === productRecordId)
          && (product.precursors || []).some((row) => precursorKey(row) === requestedPrecursorKey))
        : links.some(({ link }) => link.productId === productRecordId
          && (link.outsourced || []).some((row) => stepKey(row) === requestedStepKey));
      if (!allowed) throw fail("RESOURCE_NOT_FOUND", 404, "前体或外协工序不属于该设施的生产范围");
    }
    let candidateId = null;
    let factVersionId = null;
    let evidenceId = null;
    if (sourceKind === "CANDIDATE") {
      const source = (await client.query(
        `SELECT c.id, c.evidence_id FROM extraction_candidates c
         JOIN portal_evidence e ON e.id = c.evidence_id AND e.tenant_id = c.tenant_id
         WHERE c.id = $1 AND c.tenant_id = $2 AND c.project_id = $3 AND c.facility_record_id = $4
           AND c.data_item_code = $5 AND c.product_record_id IS NOT DISTINCT FROM $8::uuid
           AND c.precursor_key IS NOT DISTINCT FROM $9::text AND c.step_key IS NOT DISTINCT FROM $10::text
           AND c.period_start <= $7::date AND c.period_end >= $6::date`,
        [sourceId, found.tenant_id, projectId, facilityRecordId, dataItemCode, start, end, productRecordId,
          requestedPrecursorKey, requestedStepKey],
      )).rows[0];
      if (!source) throw fail("RESOURCE_NOT_FOUND", 404, "待核对数值不属于该设施、数据项或期间");
      candidateId = source.id;
      evidenceId = source.evidence_id;
    }
    if (sourceKind === "FACT_VERSION") {
      const source = (await client.query(
        `SELECT v.id, v.evidence_id FROM activity_fact_versions v
         JOIN activity_facts f ON f.id = v.fact_id AND f.tenant_id = v.tenant_id
         JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
         WHERE v.id = $1 AND v.tenant_id = $2 AND e.project_id = $3 AND f.facility_record_id = $4
           AND f.data_item_code = $5 AND f.product_record_id IS NOT DISTINCT FROM $8::uuid
           AND f.precursor_key IS NOT DISTINCT FROM $9::text AND f.step_key IS NOT DISTINCT FROM $10::text
           AND v.period_start <= $7::date AND v.period_end >= $6::date`,
        [sourceId, found.tenant_id, projectId, facilityRecordId, dataItemCode, start, end, productRecordId,
          requestedPrecursorKey, requestedStepKey],
      )).rows[0];
      if (!source) throw fail("RESOURCE_NOT_FOUND", 404, "已确认数值不属于该设施、数据项或期间");
      factVersionId = source.id;
      evidenceId = source.evidence_id;
    }
    const row = (await client.query(
      `INSERT INTO monitoring_control_findings (tenant_id, project_id, plan_id, control_key, facility_record_id,
         product_record_id, data_item_code, precursor_key, step_key, period_start, period_end, source_kind, candidate_id, fact_version_id, evidence_id,
         description, registered_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,$12,$13,$14,$15,$16,$17) RETURNING id`,
      [found.tenant_id, projectId, planId, controlKey, facilityRecordId, productRecordId, dataItemCode,
        requestedPrecursorKey, requestedStepKey, start, end, sourceKind, candidateId, factVersionId, evidenceId, note, session.userId],
    )).rows[0];
    await audit(client, found.tenant_id, session, "portal.monitoring_plan.control.finding", planId,
      { projectId, controlKey, findingId: row.id, facilityRecordId, productRecordId, dataItemCode,
        precursorKey: requestedPrecursorKey, stepKey: requestedStepKey, sourceKind, sourceId, evidenceId, requestId });
    return { id: row.id, planId, controlKey, sourceKind, evidenceId };
  }, options);
}

async function resolveMonitoringControlFinding(session, { projectId, findingId, outcome, factVersionId = null,
  actionTaken, verificationNote, samePersonReason = null, requestId = null } = {}, options = {}) {
  if (![projectId, findingId].every((value) => UUID.test(String(value || "")))
    || !["CORRECTED", "FILLED", "CONFIRMED", "UNCHANGED", "VOIDED"].includes(outcome)
    || (!["UNCHANGED", "VOIDED"].includes(outcome) && !UUID.test(String(factVersionId || "")))
    || (["UNCHANGED", "VOIDED"].includes(outcome) && factVersionId)) throw fail("VALIDATION_FAILED", 400, "复核结论或数值版本不正确");
  const clean = (value, max) => String(value || "").replace(/\s+/g, " ").trim().slice(0, max + 1);
  const action = clean(actionTaken, 1000);
  const verification = clean(verificationNote, 1000);
  const solo = clean(samePersonReason, 500);
  if (action.length < 8 || action.length > 1000 || verification.length < 8 || verification.length > 1000)
    throw fail("VALIDATION_FAILED", 400, "请写明实际处理动作与核对方法（各至少 8 字）");
  return withTransaction(async (client) => {
    const found = await customerAccess(client, session, projectId, EDIT_ROLES);
    const project = (await client.query("SELECT sealed_at FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId])).rows[0];
    if (project?.sealed_at) throw fail("CONFLICT", 409, "年度已封存，请先创建更正修订");
    const finding = (await client.query(
      `SELECT r.*, r.period_start::text AS start_text, r.period_end::text AS end_text, p.scope_sha256,
              coalesce(r.precursor_key, candidate.precursor_key, original_fact.precursor_key) AS source_precursor_key,
              coalesce(r.step_key, candidate.step_key, original_fact.step_key) AS source_step_key
       FROM monitoring_control_findings r
       JOIN monitoring_plans p ON p.id = r.plan_id AND p.tenant_id = r.tenant_id AND p.status = 'SIGNED'
       LEFT JOIN extraction_candidates candidate ON candidate.id = r.candidate_id AND candidate.tenant_id = r.tenant_id
       LEFT JOIN activity_fact_versions original ON original.id = r.fact_version_id AND original.tenant_id = r.tenant_id
       LEFT JOIN activity_facts original_fact ON original_fact.id = original.fact_id AND original_fact.tenant_id = r.tenant_id
       WHERE r.id = $1 AND r.tenant_id = $2 AND r.project_id = $3 FOR UPDATE OF r`,
      [findingId, found.tenant_id, projectId],
    )).rows[0];
    if (!finding) throw fail("RESOURCE_NOT_FOUND", 404, "异常记录不存在或其计划未签收");
    if ((await scopeContent(client, found.tenant_id, projectId)).sha256 !== finding.scope_sha256)
      throw fail("CONFLICT", 409, "年度范围已变化，请先修订监测计划再处理");
    if ((await client.query("SELECT 1 FROM monitoring_control_finding_resolutions WHERE finding_id = $1", [findingId])).rowCount)
      throw fail("REVISION_CONFLICT", 409, "该问题已经具名处理，记录不可改写");
    if (finding.registered_by === session.userId && solo.length < 8)
      throw fail("VALIDATION_FAILED", 400, "由登记人自行核对时，请说明不能由另一人复核的原因");
    if (finding.registered_by !== session.userId && solo)
      throw fail("VALIDATION_FAILED", 400, "只有同一人登记和核对时才需要填写原因");
    const expected = { GAP: "FILLED", CANDIDATE: "CONFIRMED", FACT_VERSION: "CORRECTED" }[finding.source_kind];
    if (outcome !== expected && !(finding.source_kind === "FACT_VERSION" && ["UNCHANGED", "VOIDED"].includes(outcome)))
      throw fail("VALIDATION_FAILED", 400, "处理结论与问题来源不匹配");
    let version = null;
    if (outcome === "VOIDED") {
      const voided = (await client.query(
        `SELECT gone.fact_id FROM activity_fact_voids gone JOIN activity_fact_versions original ON original.fact_id = gone.fact_id
         WHERE original.id = $1 AND gone.tenant_id = $2 AND gone.project_id = $3 AND gone.voided_at >= $4`,
        [finding.fact_version_id, found.tenant_id, projectId, finding.registered_at],
      )).rows[0];
      if (!voided) throw fail("RESOURCE_NOT_FOUND", 404, "原数值尚未作废，不能登记作废结论");
    } else if (outcome !== "UNCHANGED") {
      version = (await client.query(
        `SELECT v.id, v.revision, v.candidate_id, v.fact_id, v.period_start::text, v.period_end::text, v.confirmed_at,
                f.facility_record_id, f.product_record_id, f.data_item_code, f.precursor_key, f.step_key, e.project_id
         FROM activity_fact_versions v
         JOIN activity_facts f ON f.id = v.fact_id AND f.tenant_id = v.tenant_id
         JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
         WHERE v.id = $1 AND v.tenant_id = $2 AND e.status = 'STORED'
           AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
           AND NOT EXISTS (SELECT 1 FROM evidence_voids voided WHERE voided.evidence_id = e.id)`, [factVersionId, found.tenant_id],
      )).rows[0];
      if (!version || version.project_id !== projectId || version.facility_record_id !== finding.facility_record_id
        || version.product_record_id !== finding.product_record_id || version.data_item_code !== finding.data_item_code
        || version.precursor_key !== finding.source_precursor_key || version.step_key !== finding.source_step_key
        || version.period_start > finding.start_text || version.period_end < finding.end_text
        || new Date(version.confirmed_at) < new Date(finding.registered_at))
        throw fail("RESOURCE_NOT_FOUND", 404, "处理数值未完整覆盖该问题，或不属于该设施和产品");
      if (outcome === "CONFIRMED" && version.candidate_id !== finding.candidate_id)
        throw fail("VALIDATION_FAILED", 400, "请选择由原待确认读数形成的数值版本");
      if (outcome === "CORRECTED") {
        const original = (await client.query("SELECT fact_id, revision FROM activity_fact_versions WHERE id = $1 AND tenant_id = $2",
          [finding.fact_version_id, found.tenant_id])).rows[0];
        if (!original || version.fact_id !== original.fact_id || version.revision <= original.revision)
          throw fail("VALIDATION_FAILED", 400, "请选择同一数值的更正版本");
      }
    } else {
      const original = (await client.query(
        `SELECT v.id FROM activity_fact_versions v JOIN portal_evidence e ON e.id = v.evidence_id AND e.tenant_id = v.tenant_id
         WHERE v.id = $1 AND v.tenant_id = $2 AND e.status = 'STORED'
           AND NOT EXISTS (SELECT 1 FROM activity_fact_versions newer WHERE newer.fact_id = v.fact_id AND newer.revision > v.revision)
           AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
           AND NOT EXISTS (SELECT 1 FROM evidence_voids voided WHERE voided.evidence_id = e.id)`,
        [finding.fact_version_id, found.tenant_id],
      )).rows[0];
      if (!original) throw fail("CONFLICT", 409, "原数值或原件已有更正，不能按无需修改处理");
    }
    const row = (await client.query(
      `INSERT INTO monitoring_control_finding_resolutions (tenant_id, project_id, finding_id, outcome,
         resolved_fact_version_id, action_taken, verification_note, same_person_reason, verified_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [found.tenant_id, projectId, findingId, outcome, version?.id || null, action, verification,
        finding.registered_by === session.userId ? solo : null, session.userId],
    )).rows[0];
    await audit(client, found.tenant_id, session, "portal.monitoring_plan.control.finding.resolve", finding.plan_id,
      { projectId, findingId, resolutionId: row.id, outcome, factVersionId: version?.id || null, requestId });
    return { id: row.id, findingId, outcome, factVersionId: version?.id || null };
  }, options);
}

async function registerMonitoringControlEvidence(session, { projectId, planId, controlKey, assetId, assetVersionId, recordType,
  periodStart, periodEnd, subject, ownerRole, requestId = null } = {}, options = {}) {
  if (![planId, assetId, assetVersionId].every((value) => UUID.test(String(value || "")))) throw fail("VALIDATION_FAILED", 400, "计划或原件标识不正确");
  if (!["CALIBRATION_CERTIFICATE", "INTERNAL_REVIEW", "OUTSOURCED_CONTROL", "IT_CONTROL", "CORRECTION_RECORD", "OTHER"].includes(recordType)) {
    throw fail("VALIDATION_FAILED", 400, "请选择控制记录类别");
  }
  const start = String(periodStart || "");
  const end = String(periodEnd || "");
  const cleanSubject = String(subject || "").replace(/\s+/g, " ").trim();
  const cleanRole = String(ownerRole || "").replace(/\s+/g, " ").trim();
  const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!validDate(start) || !validDate(end) || end < start
    || cleanSubject.length < 2 || cleanSubject.length > 200 || cleanRole.length < 2 || cleanRole.length > 120) {
    throw fail("VALIDATION_FAILED", 400, "请填写记录覆盖期间、设备或流程及责任岗位");
  }
  return withTransaction(async (client) => {
    const found = await customerAccess(client, session, projectId, EDIT_ROLES);
    const project = (await client.query("SELECT sealed_at FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId])).rows[0];
    if (project?.sealed_at) throw fail("CONFLICT", 409, "年度已封存，请先创建更正修订");
    const plan = (await client.query(
      "SELECT id, content, scope_sha256 FROM monitoring_plans WHERE id = $1 AND tenant_id = $2 AND project_id = $3 AND status = 'SIGNED'",
      [planId, found.tenant_id, projectId],
    )).rows[0];
    if (!plan || (await scopeContent(client, found.tenant_id, projectId)).sha256 !== plan.scope_sha256) {
      throw fail("CONFLICT", 409, "监测计划未签收或年度范围已变化，请刷新后再关联");
    }
    const control = plan.content.sections.find((section) => section.id === "controls")?.items.find((item) => item.key === controlKey);
    if (!control || control.applicability !== "APPLICABLE" || !control.reviewed || !controlComplete(control)) {
      throw fail("VALIDATION_FAILED", 400, "请选择已签收且适用的控制项");
    }
    const asset = (await client.query(
      `SELECT a.id, a.source_evidence_id FROM enterprise_assets a
       JOIN enterprise_asset_versions v ON v.asset_id = a.id AND v.tenant_id = a.tenant_id AND v.id = $4
       JOIN portal_evidence e ON e.id = a.source_evidence_id AND e.tenant_id = a.tenant_id AND e.status = 'STORED'
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN' AND scan.status = 'CLEAN'
       WHERE a.id = $1 AND a.tenant_id = $2 AND a.project_id = $3
         AND v.revision = (SELECT max(revision) FROM enterprise_asset_versions WHERE asset_id = a.id)
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = a.tenant_id
           AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
         AND NOT EXISTS (SELECT 1 FROM evidence_voids voided WHERE voided.tenant_id = a.tenant_id AND voided.evidence_id = e.id)`,
      [assetId, found.tenant_id, projectId, assetVersionId],
    )).rows[0];
    if (!asset) throw fail("RESOURCE_NOT_FOUND", 404, "原件不属于本项目，或其安全检查、版本状态已变化");
    const row = (await client.query(
      `INSERT INTO monitoring_control_evidence (tenant_id, project_id, plan_id, control_key, asset_id,
         asset_version_id, record_type, period_start, period_end, subject, owner_role, registered_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9::date,$10,$11,$12)
       ON CONFLICT (plan_id, control_key, asset_version_id) DO NOTHING RETURNING id`,
      [found.tenant_id, projectId, planId, controlKey, assetId, assetVersionId, recordType, start, end, cleanSubject, cleanRole, session.userId],
    )).rows[0];
    if (!row) throw fail("REVISION_CONFLICT", 409, "这个文件版本已关联该控制项；若有新记录，请上传新文件版本");
    await audit(client, found.tenant_id, session, "portal.monitoring_plan.control.evidence", planId,
      { projectId, controlKey, assetId, assetVersionId, recordType, evidenceId: asset.source_evidence_id, linkId: row.id, requestId });
    return { id: row.id, planId, controlKey, assetId, assetVersionId, recordType };
  }, options);
}

async function monitoringPlanSourceRows(client, tenantId, projectId, limit = null) {
  return (await client.query(
    `SELECT e.id, e.filename, e.declared_document_type, e.sha256,
            uploader.name AS expert_uploaded_by_name,
            r.payload->>'dataItemCode' AS data_item_code,
            scan.status AS scan_status, scan.source_sha256 AS scan_sha256,
            parse.status AS parse_status, derivative.id AS derivative_id, derivative.sha256 AS derivative_sha256,
            derivative.source_sha256 AS derivative_source_sha256,
            EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = e.tenant_id
              AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED') AS replaced,
            EXISTS (SELECT 1 FROM evidence_voids v WHERE v.tenant_id = e.tenant_id AND v.evidence_id = e.id) AS voided
     FROM portal_evidence e
     JOIN portal_project_records r ON r.id = e.material_request_id AND r.tenant_id = e.tenant_id AND r.project_id = e.project_id
     LEFT JOIN users uploader ON uploader.id = e.expert_uploaded_by
     LEFT JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id AND scan.stage = 'SCAN'
     LEFT JOIN LATERAL (SELECT status FROM evidence_parse_jobs p WHERE p.tenant_id = e.tenant_id
       AND p.evidence_id = e.id ORDER BY p.created_at DESC, p.id DESC LIMIT 1) parse ON true
     LEFT JOIN LATERAL (SELECT id, sha256, source_sha256 FROM evidence_derivatives d WHERE d.tenant_id = e.tenant_id
       AND d.evidence_id = e.id ORDER BY d.created_at DESC, d.id DESC LIMIT 1) derivative ON true
     WHERE e.tenant_id = $1 AND e.project_id = $2 AND e.status = 'STORED'
     ORDER BY e.created_at DESC, e.id DESC LIMIT $3`, [tenantId, projectId, limit || 2147483647],
  )).rows;
}

const expertMonitoringPlan = (expert, projectId, options = {}) => withClient(async (client) => {
  const found = options.assignmentRole === "EXPERT" ? await assignment(client, expert, projectId)
    : options.assignmentRole === "REVIEWER" ? await reviewerAssignment(client, expert, projectId)
      : await assignedStaffProject(client, expert, projectId);
  const state = await planState(client, found.tenant_id, projectId);
  const templateSuggestions = ["EXPERT", "REVIEWER"].includes(found.assignment_role) && state?.latest?.status === "DRAFT" && state.latest.current
    && state.latest.content.languageWorkflow === "ZH_FIRST"
    ? planTemplateSuggestions((await scopeContent(client, found.tenant_id, projectId)).content, state.latest.content) : [];
  const agentEnabled = (await client.query("SELECT agent_enabled FROM tenants WHERE id = $1", [found.tenant_id])).rows[0]?.agent_enabled === true;
  let agentAvailable = false;
  try { planAgent.config(); agentAvailable = true; } catch { /* server switch or provider is unavailable */ }
  const sourceRows = await monitoringPlanSourceRows(client, found.tenant_id, projectId, 201);
  const manifestReady = (await client.query("SELECT to_regclass('monitoring_plan_source_manifests') IS NOT NULL AS ready")).rows[0].ready;
  const latestInput = manifestReady && state?.latest ? (await client.query(
    `SELECT id, manifest_sha256, manifest, prepared_at FROM monitoring_plan_source_manifests
     WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 ORDER BY prepared_at DESC, id DESC LIMIT 1`,
    [found.tenant_id, projectId, state.latest.id],
  )).rows[0] : null;
  const inputCurrent = latestInput && state.latest.current &&
    sourceManifestMatches(latestInput, { tenantId: found.tenant_id, projectId, planId: state.latest.id,
      revision: state.latest.revision, scopeSha256: state.scopeSha256,
      rows: await monitoringPlanSourceRows(client, found.tenant_id, projectId) });
  const diagrams = (await client.query(
    `SELECT e.id, e.filename, e.sha256 FROM portal_evidence e
     JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
     WHERE e.tenant_id = $1 AND e.project_id = $2 AND e.status = 'STORED'
       AND e.media_type IN ('image/png','image/jpeg')
       AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = e.tenant_id AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
       AND NOT EXISTS (SELECT 1 FROM evidence_voids v WHERE v.tenant_id = e.tenant_id AND v.evidence_id = e.id)
     ORDER BY e.created_at DESC LIMIT 100`, [found.tenant_id, projectId],
  )).rows.map((row) => ({ id: row.id, filename: row.filename, sha256: row.sha256 }));
  const jobsReady = (await client.query("SELECT to_regclass('monitoring_plan_agent_jobs') IS NOT NULL AS ready")).rows[0].ready;
  const fetchedJobs = jobsReady && ["EXPERT", "REVIEWER"].includes(found.assignment_role) && state?.latest ? (await client.query(
    `SELECT j.id, j.topic_number, j.status, j.error_code, j.questions, j.source_line_count, j.created_at, j.finished_at,
            s.manifest_sha256,
            j.provider, j.model, j.draft_suggestion, review.payload AS review, review.reviewed_at, review.reviewer,
            coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'fact', c.fact, 'quote', c.quote,
              'evidenceId', c.evidence_id, 'sourceRef', c.source_ref, 'locator', c.locator, 'filename', e.filename)
              ORDER BY c.created_at, c.id) FILTER (WHERE c.id IS NOT NULL), '[]'::jsonb) AS candidates
     FROM monitoring_plan_agent_jobs j JOIN monitoring_plan_source_manifests s ON s.id = j.source_manifest_id
     LEFT JOIN monitoring_plan_agent_candidates c ON c.job_id = j.id
     LEFT JOIN portal_evidence e ON e.id = c.evidence_id
     LEFT JOIN LATERAL (SELECT a.payload, a.created_at AS reviewed_at, u.name AS reviewer FROM audit_events a
       LEFT JOIN users u ON u.id = a.actor_user_id WHERE a.entity_type = 'monitoring_plan_agent_job' AND a.entity_id = j.id::text
       AND a.action = 'portal.monitoring_plan.agent.review' ORDER BY a.created_at DESC, a.id DESC LIMIT 1) review ON true
     WHERE j.tenant_id = $1 AND j.project_id = $2 AND j.plan_id = $3
       AND NOT (j.provider = 'codex-session' AND j.prompt_version = 'codex-assisted-review-1')
     GROUP BY j.id, s.manifest_sha256, review.payload, review.reviewed_at, review.reviewer ORDER BY j.created_at DESC, j.id DESC LIMIT 100`,
    [found.tenant_id, projectId, state.latest.id],
  )).rows.map((row) => ({ id: row.id, topicNumber: row.topic_number, status: row.status, errorCode: row.error_code,
    provider: row.provider, model: row.model, draftSuggestion: row.draft_suggestion,
    current: Boolean(inputCurrent && row.manifest_sha256 === latestInput.manifest_sha256),
    review: row.review ? { decision: row.review.decision, note: row.review.note, reviewedAt: row.reviewed_at, reviewer: row.reviewer } : null,
    questions: row.questions, sourceLineCount: row.source_line_count, createdAt: row.created_at, finishedAt: row.finished_at,
    candidates: row.candidates })) : [];
  const agentJobs = found.assignment_role === "EXPERT" ? fetchedJobs : [];
  const reviewerSuggestions = found.assignment_role === "REVIEWER" && state.latest?.status === "DRAFT" ? fetchedJobs.filter((job) => job.status === "SUCCEEDED"
    && job.current && job.review?.decision !== "DISCARDED" && job.draftSuggestion?.chineseText).map((job) => ({
    number: job.topicNumber, chineseText: job.draftSuggestion.chineseText, basis: job.draftSuggestion.basis,
    source: "ASSISTED", current: true, facts: (job.candidates || []).map((candidate) => `${candidate.filename} · ${candidate.sourceRef}`), candidates: [] })) : [];
  let flow = inputCurrent && fetchedJobs.find((job) => job.current && job.topicNumber === 4
    && job.review?.decision !== "DISCARDED" && Array.isArray(job.draftSuggestion?.flowRoutes));
  if (inputCurrent && !flow && found.assignment_role === "REVIEWER") {
    const row = (await client.query(`SELECT j.draft_suggestion,
        coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'filename', e.filename, 'sourceRef', c.source_ref))
          FILTER (WHERE c.id IS NOT NULL), '[]'::jsonb) AS candidates
      FROM monitoring_plan_agent_jobs j
      LEFT JOIN monitoring_plan_agent_candidates c ON c.job_id = j.id
      LEFT JOIN portal_evidence e ON e.id = c.evidence_id
      LEFT JOIN LATERAL (SELECT a.payload FROM audit_events a WHERE a.entity_type = 'monitoring_plan_agent_job'
        AND a.entity_id = j.id::text AND a.action = 'portal.monitoring_plan.agent.review'
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) review ON true
      WHERE j.source_manifest_id = $1 AND j.topic_number = 4 AND j.status = 'SUCCEEDED'
        AND j.draft_suggestion ? 'flowRoutes' AND coalesce(review.payload->>'decision', '') <> 'DISCARDED'
      GROUP BY j.id ORDER BY j.created_at DESC, j.id DESC LIMIT 1`, [latestInput.id])).rows[0];
    if (row) flow = { draftSuggestion: row.draft_suggestion, candidates: row.candidates };
  }
  if (flow) state.latest.processFlowDraft = withFlowProposal(state.latest.processFlowDraft,
    flow.draftSuggestion.flowRoutes, flow.candidates);
  return { ...state, agentEnabled, agentAvailable, agentJobs, reviewerSuggestions, templateSuggestions, diagramFiles: diagrams, sourceInventory: sourceInventory(sourceRows.slice(0, 200)), sourceInventoryTruncated: sourceRows.length > 200,
    sourceManifest: latestInput && { id: latestInput.id, sha256: latestInput.manifest_sha256, preparedAt: latestInput.prepared_at,
      readableCount: latestInput.manifest.evidence?.length || 0, unreadableCount: latestInput.manifest.unreadable?.length || 0,
      current: Boolean(inputCurrent) } };
}, options);

async function monitoringPlanFile(actor, { projectId, asExpert = false, format = "summary" } = {}, options = {}) {
  return withClient(async (client) => {
    const project = asExpert ? await assignedStaffProject(client, actor, projectId)
      : await customerAccess(client, actor, projectId, VIEW_ROLES.filter((role) => role !== "customer_contrib"));
    const state = await planState(client, project.tenant_id, projectId);
    if (!state?.published) throw fail("RESOURCE_NOT_FOUND", 404, "尚无已发布的监测计划");
    if (format === "summary") return monitoringPlanWorkbook(state.published, project.service_year);
    if (!["formal", "english", "bilingual"].includes(format)) throw fail("VALIDATION_FAILED", 400, "计划文件格式不正确");
    if (state.published.status !== "SIGNED" || state.published.current === false || annexReadiness(state.published.content).missing.length)
      throw fail("VALIDATION_FAILED", 400, "正式计划尚未完成、签收，或年度范围已有变化");
    const bilingual = format === "english" || format === "bilingual" ? state.bilingual : null;
    if (bilingual || format === "english" || format === "bilingual") {
      if (state.published.content.languageWorkflow !== "ZH_FIRST"
      || bilingual?.status !== "APPROVED" || bilingual.planId !== state.published.id
      || bilingual.sourceContentSha256 !== state.published.contentSha256
      || translationProgress(bilingual.translations).missing.length
      || !appendixDeliveryProgress(bilingual.translations, state.published.content).total
      || appendixDeliveryProgress(bilingual.translations, state.published.content).missing.length
      || translationSha(bilingual.sourceContentSha256, bilingual.translations) !== bilingual.translationSha256)
        throw fail("VALIDATION_FAILED", 400, "英文译稿的章节或附表尚未完成独立复核，或中文来源版本已变化");
    }
    const tenant = (await client.query("SELECT name FROM tenants WHERE id = $1", [project.tenant_id])).rows[0];
    const item13 = state.published.content.sections.find((section) => section.id === "annex").items.find((item) => item.number === 13);
    const diagram = (await client.query(
      `SELECT e.object_key, e.filename, e.sha256, e.media_type FROM portal_evidence e
       JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.project_id = $3 AND e.status = 'STORED'
         AND e.media_type IN ('image/png','image/jpeg')
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
         AND NOT EXISTS (SELECT 1 FROM evidence_voids v WHERE v.tenant_id = e.tenant_id AND v.evidence_id = e.id)`,
      [item13.diagramEvidenceId, project.tenant_id, projectId],
    )).rows[0];
    if (!diagram || !options.readEvidence) throw fail("DEPENDENCY_UNAVAILABLE", 503, "受控边界图原件暂不可用，不能生成正式计划");
    const diagramBytes = await options.readEvidence(diagram.object_key);
    if (crypto.createHash("sha256").update(diagramBytes).digest("hex") !== diagram.sha256)
      throw fail("CONFLICT", 409, "边界图原件校验失败，不能生成正式计划");
    return monitoringPlanDocument(state.published, project.service_year, tenant?.name || "Operator",
      { ...diagram, bytes: diagramBytes }, bilingual, format === "english");
  }, options);
}

const audit = (client, tenantId, actor, action, entityId, payload) => client.query(
  `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload) VALUES ($1, $2, $3, $4, 'monitoring_plan', $5, $6::jsonb)`,
  [tenantId, actor.userId, actor.email || null, action, entityId, JSON.stringify(payload)],
);

// A draft needs a confirmed, current scope. An existing draft is returned unchanged.
async function draftMonitoringPlan(expert, { projectId, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const scope = await scopeState(client, found.tenant_id, projectId);
    if (!scope.confirmation?.current) throw fail("VALIDATION_FAILED", 400, "客户确认年度范围后才能起草监测计划");
    const existing = (await client.query("SELECT id, revision FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT'", [projectId])).rows[0];
    if (existing) return { id: existing.id, revision: existing.revision, created: false };
    const { content } = await scopeContent(client, found.tenant_id, projectId);
    const fuels = new Map((await client.query(
      "SELECT id, payload->>'noFuelYear' AS no_fuel FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'facility'", [found.tenant_id, projectId],
    )).rows.map((row) => [row.id, row.no_fuel]));
    const previous = (await client.query("SELECT revision, status, content, scope_sha256 FROM monitoring_plans WHERE project_id = $1 ORDER BY revision DESC LIMIT 1", [projectId])).rows[0];
    if (previous?.status === "IN_REVIEW") throw fail("CONFLICT", 409, "当前计划正在独立复核，请先撤回再修订");
    const plan = draftPlan({ ...content, facilities: content.facilities.map((item) => ({ ...item, noFuelYear: fuels.get(item.id) || null })) },
      { year: found.service_year, previous: previous?.content || null, scopeChanged: previous && previous.scope_sha256 !== scope.sha256 });
    const row = (await client.query(
      `INSERT INTO monitoring_plans (tenant_id, project_id, revision, scope_sha256, content, prepared_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id, revision`,
      [found.tenant_id, projectId, (previous?.revision || 0) + 1, scope.sha256, JSON.stringify(plan), expert.userId],
    )).rows[0];
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.draft", row.id, { projectId, revision: row.revision, requestId });
    return { id: row.id, revision: row.revision, created: true };
  }, options);
}

async function withdrawMonitoringPlan(expert, { projectId, planId, expectedSha256, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const previous = (await client.query(
      "SELECT id, revision, status, content, content_sha256, scope_sha256, prepared_by FROM monitoring_plans WHERE project_id = $1 ORDER BY revision DESC LIMIT 1 FOR UPDATE", [projectId],
    )).rows[0];
    if (!previous || previous.id !== planId || previous.status !== "IN_REVIEW" || previous.content_sha256 !== expectedSha256)
      throw fail("CONFLICT", 409, "当前待复核计划已变化，请刷新后重试");
    if (previous.prepared_by !== expert.userId) throw fail("CAPABILITY_FORBIDDEN", 403, "只有本版提交专家可以撤回并修订");
    const scope = await scopeState(client, found.tenant_id, projectId);
    if (!scope.confirmation?.current) throw fail("VALIDATION_FAILED", 400, "请先确认年度范围，再修订监测计划");
    const { content } = await scopeContent(client, found.tenant_id, projectId);
    const fuels = new Map((await client.query(
      "SELECT id, payload->>'noFuelYear' AS no_fuel FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'facility'", [found.tenant_id, projectId],
    )).rows.map((row) => [row.id, row.no_fuel]));
    const plan = draftPlan({ ...content, facilities: content.facilities.map((item) => ({ ...item, noFuelYear: fuels.get(item.id) || null })) },
      { year: found.service_year, previous: previous.content, scopeChanged: previous.scope_sha256 !== scope.sha256 });
    await client.query("UPDATE monitoring_plans SET status = 'WITHDRAWN' WHERE id = $1", [previous.id]);
    const draft = (await client.query(
      `INSERT INTO monitoring_plans (tenant_id, project_id, revision, scope_sha256, content, prepared_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id, revision`,
      [found.tenant_id, projectId, previous.revision + 1, scope.sha256, JSON.stringify(plan), expert.userId],
    )).rows[0];
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.withdraw_review", previous.id,
      { projectId, revision: previous.revision, sha256: previous.content_sha256, nextRevision: draft.revision, requestId });
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.draft", draft.id,
      { projectId, revision: draft.revision, fromRevision: previous.revision, requestId });
    return { id: draft.id, revision: draft.revision, withdrawnPlanId: previous.id, status: "DRAFT" };
  }, options);
}

async function prepareMonitoringPlanSourceManifest(expert, { projectId, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const tenant = (await client.query("SELECT agent_enabled FROM tenants WHERE id = $1 AND NOT is_demo AND archived_at IS NULL", [found.tenant_id])).rows[0];
    if (!tenant?.agent_enabled) throw fail("CAPABILITY_FORBIDDEN", 403, "企业尚未授权 Agent 处理项目资料");
    const plan = (await client.query(
      "SELECT id, revision, scope_sha256, content FROM monitoring_plans WHERE tenant_id = $1 AND project_id = $2 AND status = 'DRAFT' FOR UPDATE",
      [found.tenant_id, projectId],
    )).rows[0];
    if (!plan) throw fail("VALIDATION_FAILED", 400, "请先建立正在编制的监测计划草稿");
    const scope = await scopeState(client, found.tenant_id, projectId);
    if (!scope.confirmation?.current || scope.sha256 !== plan.scope_sha256)
      throw fail("REVISION_CONFLICT", 409, "年度范围已变化，请先核对并建立对应的计划版本");
    const rows = await monitoringPlanSourceRows(client, found.tenant_id, projectId);
    const { manifest, sha256 } = sourceManifest({ tenantId: found.tenant_id, projectId, planId: plan.id,
      revision: plan.revision, scopeSha256: plan.scope_sha256, planContentSha256: sha(plan.content), rows });
    if (!manifest.evidence.length) throw fail("VALIDATION_FAILED", 400, "暂无通过安全检查且与原件版本一致的解析件，请先核对原件处理状态");
    const previous = (await client.query(
      `SELECT id, manifest_sha256, manifest FROM monitoring_plan_source_manifests
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 ORDER BY prepared_at DESC, id DESC LIMIT 1`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (sourceManifestMatches(previous, { tenantId: found.tenant_id, projectId, planId: plan.id,
      revision: plan.revision, scopeSha256: plan.scope_sha256, rows })) {
      return { id: previous.id, sha256: previous.manifest_sha256,
        readableCount: previous.manifest.evidence.length, unreadableCount: previous.manifest.unreadable.length,
        created: false, agentRunStarted: false };
    }
    const inserted = (await client.query(
      `INSERT INTO monitoring_plan_source_manifests
       (tenant_id, project_id, plan_id, manifest_sha256, manifest, prepared_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       ON CONFLICT (plan_id, manifest_sha256) DO NOTHING RETURNING id`,
      [found.tenant_id, projectId, plan.id, sha256, JSON.stringify(manifest), expert.userId],
    )).rows[0];
    const id = inserted?.id || (await client.query(
      "SELECT id FROM monitoring_plan_source_manifests WHERE plan_id = $1 AND manifest_sha256 = $2",
      [plan.id, sha256],
    )).rows[0].id;
    if (inserted) await audit(client, found.tenant_id, expert, "portal.monitoring_plan.sources.prepared", plan.id,
      { projectId, manifestId: id, manifestSha256: sha256, readableCount: manifest.evidence.length, unreadableCount: manifest.unreadable.length, requestId });
    return { id, sha256, readableCount: manifest.evidence.length, unreadableCount: manifest.unreadable.length, created: Boolean(inserted), agentRunStarted: false };
  }, options);
}

async function updateMonitoringPlanItem(expert, { projectId, key, method, owner, frequency, note, source, check, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const draft = (await client.query("SELECT id, content FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    const before = draft.content.sections.find((section) => section.id === "data")?.items.find((item) => item.key === key);
    const oldFields = before && { method: before.method, owner: before.owner, frequency: before.frequency, note: before.note, source: before.source || "", check: before.check || "" };
    const content = editItem(draft.content, String(key || ""), { method, owner, frequency, note, source, check });
    if (!content) throw fail("RESOURCE_NOT_FOUND", 404, "计划中没有这一项");
    await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1", [draft.id, JSON.stringify(content)]);
    const after = content.sections.find((section) => section.id === "data").items.find((item) => item.key === key);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.edit", draft.id, { projectId, key, before: oldFields,
      after: { method: after.method, owner: after.owner, frequency: after.frequency, note: after.note, source: after.source || "", check: after.check || "" }, requestId });
    return { id: draft.id };
  }, options);
}

async function updateMonitoringPlanControl(expert, { projectId, key, applicability, procedure, frequency, ownerRole, record, reason, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const draft = (await client.query("SELECT id, content FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    const original = draft.content.sections.find((section) => section.id === "controls")?.items.find((item) => item.key === key);
    const oldFields = original && { applicability: original.applicability, procedure: original.procedure, frequency: original.frequency,
      ownerRole: original.ownerRole, record: original.record, reason: original.reason };
    const control = editControl(draft.content, String(key || ""), { applicability, procedure, frequency, ownerRole, record, reason });
    if (!control) throw fail("VALIDATION_FAILED", 400, "控制项或适用性不正确");
    await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1", [draft.id, JSON.stringify(draft.content)]);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.control.edit", draft.id,
      { projectId, key, applicability: control.applicability, reviewed: control.reviewed, before: oldFields,
        after: { applicability: control.applicability, procedure: control.procedure, frequency: control.frequency,
          ownerRole: control.ownerRole, record: control.record, reason: control.reason }, requestId });
    return { id: draft.id, key, reviewed: control.reviewed };
  }, options);
}

async function updateMonitoringPlanAnnex(expert, { projectId, number, applicability, chineseText, englishText, basis, evidence, diagramEvidenceId,
  accept = false, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const draft = (await client.query("SELECT id, content FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    const original = draft.content.sections.find((section) => section.id === "annex")?.items.find((item) => item.number === Number(number));
    if (!original) throw fail("RESOURCE_NOT_FOUND", 404, "正式计划中没有这一项");
    const before = { applicability: original.applicability, chineseText: original.chineseText, englishText: original.englishText, basis: original.basis,
      evidence: original.evidence, diagramEvidenceId: original.diagramEvidenceId };
    const item = editAnnexItem(draft.content, number, { applicability,
      ...(draft.content.languageWorkflow === "ZH_FIRST" ? { chineseText } : { englishText }), basis, evidence, diagramEvidenceId });
    if (!item) throw fail("VALIDATION_FAILED", 400, "此项的适用性或内容不正确");
    if (item.number === 13 && item.diagramEvidenceId) {
      const valid = (await client.query(
        `SELECT 1 FROM portal_evidence e JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
           AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
         WHERE e.id = $1 AND e.tenant_id = $2 AND e.project_id = $3 AND e.status = 'STORED'
           AND e.media_type IN ('image/png','image/jpeg')
           AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
           AND NOT EXISTS (SELECT 1 FROM evidence_voids v WHERE v.tenant_id = e.tenant_id AND v.evidence_id = e.id)`,
        [item.diagramEvidenceId, found.tenant_id, projectId],
      )).rowCount;
      if (!valid) throw fail("RESOURCE_NOT_FOUND", 404, "请选择本项目已安全检查且未失效的边界图原件");
    }
    const review = accept ? chapterReviewStatus(draft.content, item.number) : null;
    const accepted = Boolean(review?.canAccept && confirmPlanUnit(draft.content, "chapter", String(item.number)));
    await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1", [draft.id, JSON.stringify(draft.content)]);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.annex.edit", draft.id,
      { projectId, key: `A.5-${item.number}`, before, after: { applicability: item.applicability,
        chineseText: item.chineseText, englishText: item.englishText,
        basis: item.basis, evidence: item.evidence, diagramEvidenceId: item.diagramEvidenceId }, requestId });
    if (accepted) await audit(client, found.tenant_id, expert, "portal.monitoring_plan.chapter.accept", draft.id,
      { projectId, kind: "chapter", key: String(item.number), confirmed: true,
        count: expertReviewReadiness(draft.content).done,
        related: item.number === 7 ? ["data", "ledgers"] : item.number === 22 ? ["controls"] : [], requestId });
    return { id: draft.id, number: item.number, accepted, blockers: accept && !accepted ? review?.blockers || [] : [],
      readiness: annexReadiness(draft.content) };
  }, options);
}

async function linkMonitoringPlanParagraph(expert, { projectId, number, paragraphIndex, candidateIds = [], requestId = null } = {}, options = {}) {
  if (!Array.isArray(candidateIds) || candidateIds.length > 20 || candidateIds.some((id) => !UUID.test(String(id))))
    throw fail("VALIDATION_FAILED", 400, "原件线索标识不正确");
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const draft = (await client.query("SELECT id, content FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    const valid = candidateIds.length ? (await client.query(
      `SELECT c.id FROM monitoring_plan_agent_candidates c JOIN monitoring_plan_agent_jobs j ON j.id = c.job_id
       WHERE c.id = ANY($1::uuid[]) AND j.tenant_id = $2 AND j.project_id = $3 AND j.plan_id = $4
         AND j.topic_number = $5 AND j.status = 'SUCCEEDED'`,
      [candidateIds, found.tenant_id, projectId, draft.id, Number(number)],
    )).rowCount : 0;
    if (valid !== candidateIds.length) throw fail("RESOURCE_NOT_FOUND", 404, "线索不属于本版章节，请刷新后重试");
    const item = setAnnexParagraphCandidates(draft.content, number, Number(paragraphIndex), candidateIds);
    if (!item) throw fail("VALIDATION_FAILED", 400, "正文段落或线索选择不正确");
    await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1", [draft.id, JSON.stringify(draft.content)]);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.paragraph.link", draft.id,
      { projectId, number: item.number, paragraphIndex: Number(paragraphIndex), candidateIds, requestId });
    return { id: draft.id, number: item.number, paragraphIndex: Number(paragraphIndex), candidateIds };
  }, options);
}

async function updateMonitoringPlanLedger(expert, { projectId, key, fields, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const draft = (await client.query("SELECT id, content FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    const before = draft.content.ledgerFormReviews?.[key] || null;
    const edited = editLedgerForm(draft.content, String(key || ""), fields);
    if (!edited) throw fail("VALIDATION_FAILED", 400, "请填写 3–40 个不重复的台账字段，每行一个");
    await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1", [draft.id, JSON.stringify(draft.content)]);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.ledger.edit", draft.id,
      { projectId, key, before, after: edited, requestId });
    return { id: draft.id, key };
  }, options);
}

async function confirmMonitoringPlanUnit(expert, { projectId, kind, key, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const draft = (await client.query("SELECT id, content FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    const confirmed = confirmPlanUnit(draft.content, String(kind || ""), String(key || ""));
    if (!confirmed) throw fail("VALIDATION_FAILED", 400, kind === "chapter"
      ? "本章正文、判断依据、证据或关联的数据方法、台账、设施控制仍有缺项，请补齐后再认可本章"
      : "本项仍缺实际来源、核对依据或必要的前置确认，不能标记专家已确认");
    await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1", [draft.id, JSON.stringify(draft.content)]);
    const readiness = expertReviewReadiness(draft.content);
    await audit(client, found.tenant_id, expert, kind === "chapter" ? "portal.monitoring_plan.chapter.accept" : "portal.monitoring_plan.unit.confirm", draft.id,
      { projectId, kind, key, confirmed: true, count: readiness.done, related: kind === "chapter" && Number(key) === 7 ? ["data", "ledgers"] : kind === "chapter" && Number(key) === 22 ? ["controls"] : [], requestId });
    return { id: draft.id, kind, key, readiness };
  }, options);
}

async function stageCurrentAgentChapters(client, tenantId, projectId, draft, { includeUnresolved = false } = {}) {
  if (draft.content.languageWorkflow !== "ZH_FIRST") return [];
  const ready = (await client.query("SELECT to_regclass('monitoring_plan_agent_jobs') IS NOT NULL AS ready")).rows[0].ready;
  if (!ready) return [];
  const latest = (await client.query(
    `SELECT id, manifest_sha256, manifest FROM monitoring_plan_source_manifests
     WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 ORDER BY prepared_at DESC, id DESC LIMIT 1`,
    [tenantId, projectId, draft.id],
  )).rows[0];
  if (!latest) return [];
  if (!sourceManifestMatches(latest, { tenantId, projectId, planId: draft.id, revision: draft.revision,
    scopeSha256: draft.scope_sha256, rows: await monitoringPlanSourceRows(client, tenantId, projectId) })) return [];
  const readable = new Set(latest.manifest.evidence.map((row) => row.evidenceId));
  const jobs = (await client.query(
    `SELECT j.id, j.topic_number, j.draft_suggestion, j.questions,
       coalesce(jsonb_agg(DISTINCT jsonb_build_object('evidenceId', c.evidence_id,
         'filename', e.filename, 'sourceRef', c.source_ref)) FILTER (WHERE c.id IS NOT NULL), '[]'::jsonb) AS sources
     FROM monitoring_plan_agent_jobs j
     LEFT JOIN monitoring_plan_agent_candidates c ON c.job_id = j.id
     LEFT JOIN portal_evidence e ON e.id = c.evidence_id
     LEFT JOIN LATERAL (SELECT a.payload FROM audit_events a
       WHERE a.entity_type = 'monitoring_plan_agent_job' AND a.entity_id = j.id::text
         AND a.action = 'portal.monitoring_plan.agent.review'
       ORDER BY a.created_at DESC, a.id DESC LIMIT 1) review ON true
     WHERE j.tenant_id = $1 AND j.project_id = $2 AND j.plan_id = $3 AND j.source_manifest_id = $4
       AND j.status IN ('SUCCEEDED','NEEDS_SOURCE_REVIEW') AND coalesce(review.payload->>'decision', '') <> 'DISCARDED'
     GROUP BY j.id ORDER BY j.created_at DESC, j.id DESC`,
    [tenantId, projectId, draft.id, latest.id],
  )).rows;
  const adopted = [];
  const seen = new Set();
  for (const job of jobs) {
    if (seen.has(job.topic_number)) continue;
    seen.add(job.topic_number);
    const chapter = draft.content.sections.find((section) => section.id === "annex")?.items.find((row) => row.number === job.topic_number);
    const body = String(job.draft_suggestion?.chineseText || "").trim();
    const basis = String(chapter?.basis || job.draft_suggestion?.basis || "").trim();
    const sources = job.sources || [];
    const kind = job.draft_suggestion?.kind;
    const sourced = ["SOURCE_BACKED_DRAFT", "REVIEW_DRAFT"].includes(kind);
    if (!chapter || chapter.chineseText || chapter.confirmed || body.length < 40 || basis.length < 5
      || (sourced && (!sources.length || sources.some((row) => !readable.has(row.evidenceId))))) continue;
    if (!includeUnresolved && (chapter.applicability === "UNDECIDED" || kind !== "SOURCE_BACKED_DRAFT"
      || job.questions?.length || /\[\[|待核|待专家|待补/.test(`${body} ${basis}`))) continue;
    if (includeUnresolved && !sourced && kind !== "TEMPLATE_ONLY") continue;
    const questions = Array.isArray(job.questions) ? job.questions.filter(Boolean) : [];
    const pending = includeUnresolved && (kind === "TEMPLATE_ONLY" || questions.length || /\[\[|待核|待专家|待补/.test(`${body} ${basis}`));
    const notes = questions.length ? questions.map((question) => `[[待核：${String(question).slice(0, 250)}]]`).join("\n")
      : "[[待核：请核对本章适用性、实际做法和原件，再决定是否可用于正式计划。]]";
    const chineseText = pending && !body.includes("[[") ? `${notes}\n${body}` : body;
    const evidence = chapter.evidence || (sourced ? sources.map((row) => `${row.filename} · ${row.sourceRef} · ${row.evidenceId}`).join("；").slice(0, 1000) : "");
    editAnnexItem(draft.content, chapter.number, { applicability: includeUnresolved && !chapter.conditional ? "APPLICABLE" : chapter.applicability,
      chineseText, basis, evidence });
    adopted.push({ number: chapter.number, jobId: job.id });
  }
  return adopted;
}

async function stageMonitoringPlanCandidates(expert, { projectId, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const draft = (await client.query("SELECT id, revision, content, scope_sha256 FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    if ((await scopeContent(client, found.tenant_id, projectId)).sha256 !== draft.scope_sha256)
      throw fail("CONFLICT", 409, "年度范围已有改动，请重新起草");
    const staged = await stageCurrentAgentChapters(client, found.tenant_id, projectId, draft, { includeUnresolved: true });
    const normalized = [];
    for (const chapter of draft.content.sections.find((section) => section.id === "annex")?.items || []) {
      if (chapter.number === 1 || chapter.conditional || chapter.applicability !== "UNDECIDED"
        || !String(chapter.chineseText || "").startsWith("[[待核：")) continue;
      editAnnexItem(draft.content, chapter.number, { applicability: "APPLICABLE" });
      normalized.push(chapter.number);
    }
    const controls = draft.content.sections.find((section) => section.id === "controls")?.items || [];
    const stagedControls = [];
    for (const control of controls) {
      if (control.reviewed || control.confirmed || control.applicability !== "UNDECIDED"
        || control.procedure || control.frequency || control.ownerRole || control.record || control.reason) continue;
      editControl(draft.content, control.key, controlProposal(draft.content, control));
      stagedControls.push(control.key);
    }
    if (staged.length || stagedControls.length || normalized.length) {
      await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1", [draft.id, JSON.stringify(draft.content)]);
      await audit(client, found.tenant_id, expert, "portal.monitoring_plan.candidates.stage", draft.id,
        { projectId, revision: draft.revision, staged, stagedControls, normalized, requestId });
    }
    return { id: draft.id, staged, stagedControls, normalized, readiness: annexReadiness(draft.content) };
  }, options);
}

async function publishMonitoringPlan(expert, { projectId, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const draft = (await client.query("SELECT id, revision, content, scope_sha256 FROM monitoring_plans WHERE project_id = $1 AND status = 'DRAFT' FOR UPDATE", [projectId])).rows[0];
    if (!draft) throw fail("VALIDATION_FAILED", 400, "没有正在起草的监测计划");
    if ((await scopeContent(client, found.tenant_id, projectId)).sha256 !== draft.scope_sha256) throw fail("CONFLICT", 409, "年度范围已有改动，请重新起草");
    if (Number(draft.content.version) >= 2) {
      const controls = draft.content.sections.find((section) => section.id === "controls")?.items || [];
      const facilities = new Set((draft.content.sections.find((section) => section.id === "data")?.items || []).map((item) => item.facilityId).filter(Boolean));
      const incomplete = controls.filter((control) => !controlComplete(control));
      if (controls.length !== facilities.size * 8 || incomplete.length) {
        const saved = incomplete.filter((control) => control.procedure).length;
        throw submissionBlocked(`控制体系 ${incomplete.length} 项待核${saved ? `（其中 ${saved} 项已有待核建议）` : ""}：请在第 22 章核实实际适用性、程序、频次、岗位和留痕，或说明不适用原因`);
      }
    }
    if (Number(draft.content.version) >= 3) {
      draft.adoptedAgentChapters = await stageCurrentAgentChapters(client, found.tenant_id, projectId, draft);
      const review = acceptCompletePlanOnSubmit(draft.content);
      const readiness = annexReadiness(draft.content);
      if (readiness.missing.length) throw submissionBlocked(
        `正式计划尚有 ${readiness.missing.length} 项待编制：${readiness.missing.slice(0, 3).map((item) => item.label).join("、")}`);
      if (review.blockedChapters.length || review.readiness.done !== review.readiness.total) throw submissionBlocked(
        `仍有 ${review.blockedChapters.length} 章不能随整份计划确认：${review.blockedChapters.slice(0, 3)
          .map((item) => `${String(item.number).padStart(2, "0")} ${item.blockers.join("、")}`).join("；")}`);
      draft.acceptedChapters = review.acceptedChapters;
      draft.acceptedControls = review.acceptedControls;
    }
    if ((await client.query("SELECT to_regclass('expert_material_questions') IS NOT NULL AS ready")).rows[0].ready) {
      const pending = (await client.query(
        `SELECT count(*)::int AS count FROM expert_material_questions q
         WHERE q.tenant_id = $1 AND q.project_id = $2 AND q.question LIKE $3
           AND NOT EXISTS (SELECT 1 FROM expert_material_events e WHERE e.question_id = q.id AND e.kind = 'CLOSED')`,
        [found.tenant_id, projectId, `【监测计划·第${draft.revision}版·%`],
      )).rows[0].count;
      if (pending) throw submissionBlocked(`监测计划还有 ${pending} 项已发送的企业核实问题未记录处理结论`);
    }
    await client.query("UPDATE monitoring_plans SET status = 'IN_REVIEW', content = $2::jsonb, content_sha256 = $3, prepared_by = $4, prepared_at = now() WHERE id = $1",
      [draft.id, JSON.stringify(draft.content), sha(draft.content), expert.userId]);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.submit_review", draft.id,
      { projectId, revision: draft.revision, acceptedChapters: draft.acceptedChapters || [], acceptedControls: draft.acceptedControls || [],
        adoptedAgentChapters: draft.adoptedAgentChapters || [], requestId });
    return { id: draft.id, revision: draft.revision, status: "IN_REVIEW" };
  }, options);
}

async function reviewMonitoringPlan(staff, { projectId, planId, expectedSha256, decision, note = null, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(planId || "")) || !/^[0-9a-f]{64}$/.test(String(expectedSha256 || "")) || !["APPROVED", "RETURNED"].includes(decision))
    throw fail("VALIDATION_FAILED", 400, "监测计划复核参数不正确");
  const remark = String(note ?? "").replace(/\s+/g, " ").trim();
  if (remark.length > 2000 || (decision === "RETURNED" && remark.length < 2)) throw fail("VALIDATION_FAILED", 400, "退回时请写明意见");
  return withTransaction(async (client) => {
    const found = await reviewerAssignment(client, staff, projectId);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const plan = (await client.query(
      "SELECT id, revision, content_sha256, scope_sha256, prepared_by FROM monitoring_plans WHERE id = $1 AND project_id = $2 AND status = 'IN_REVIEW' FOR UPDATE", [planId, projectId],
    )).rows[0];
    if (!plan || plan.content_sha256 !== expectedSha256) throw fail("CONFLICT", 409, "监测计划已有更新，请刷新后再复核");
    if ((await scopeContent(client, found.tenant_id, projectId)).sha256 !== plan.scope_sha256) throw fail("CONFLICT", 409, "年度范围已有改动，请重新起草");
    const preparer = (await client.query("SELECT id, name, email FROM users WHERE id = $1", [plan.prepared_by])).rows[0];
    if (staff.userId === preparer.id) throw fail("CAPABILITY_FORBIDDEN", 403, "监测计划须由不同人员独立复核");
    const row = (await client.query(
      `INSERT INTO monitoring_plan_reviews (tenant_id, project_id, plan_id, content_sha256, decision, note, reviewer_user_id, reviewer_name, preparer_user_id, preparer_name, same_person_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [found.tenant_id, projectId, planId, expectedSha256, decision, remark || null, staff.userId, staff.name || staff.email,
        preparer.id, preparer.name || preparer.email, null],
    )).rows[0];
    await client.query(
      `UPDATE monitoring_plans SET status = $2, published_by = CASE WHEN $2 = 'PUBLISHED' THEN $3::uuid ELSE published_by END,
       published_at = CASE WHEN $2 = 'PUBLISHED' THEN now() ELSE published_at END WHERE id = $1`,
      [planId, decision === "APPROVED" ? "PUBLISHED" : "DRAFT", staff.userId],
    );
    await audit(client, found.tenant_id, staff, decision === "APPROVED" ? "portal.monitoring_plan.review.approve" : "portal.monitoring_plan.review.return", planId,
      { projectId, reviewId: row.id, independent: true, requestId });
    return { id: row.id, planId, status: decision === "APPROVED" ? "PUBLISHED" : "DRAFT" };
  }, options);
}

async function commentMonitoringPlan(actor, { projectId, section, text, asExpert = false, revisionRequest = false,
  expectedSha256 = null, requestId = null } = {}, options = {}) {
  const body = String(text ?? "").replace(/\s+/g, " ").trim();
  const part = String(section ?? "").trim().slice(0, 60) || "全文";
  if (body.length < 2 || body.length > 2000) throw fail("VALIDATION_FAILED", 400, "请填写批注");
  return withTransaction(async (client) => {
    const found = asExpert ? await assignment(client, actor, projectId)
      : await customerAccess(client, actor, projectId, revisionRequest ? EDIT_ROLES : VIEW_ROLES);
    if (revisionRequest && (asExpert || found.sealed_at)) throw fail("VALIDATION_FAILED", 400, "已封存项目不能申请修订监测计划");
    const plan = (await client.query("SELECT id, status, content_sha256 FROM monitoring_plans WHERE project_id = $1 AND status NOT IN ('DRAFT', 'WITHDRAWN') ORDER BY revision DESC LIMIT 1 FOR UPDATE", [projectId])).rows[0];
    if (!plan || plan.status !== (revisionRequest ? "SIGNED" : "PUBLISHED")) throw fail("VALIDATION_FAILED", 400,
      revisionRequest ? "当前没有可申请修订的已签收计划" : "只能对待签收的监测计划批注");
    if (revisionRequest && plan.content_sha256 !== expectedSha256) throw fail("CONFLICT", 409, "计划版本已变化，请刷新后重新申请");
    const name = (await client.query("SELECT name FROM users WHERE id = $1", [actor.userId])).rows[0]?.name || actor.email;
    await client.query(
      `INSERT INTO monitoring_plan_comments (tenant_id, plan_id, section, text, author_user_id, author_name, author_side, kind) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [found.tenant_id, plan.id, part, body, actor.userId, name, asExpert ? "LUMINO" : "CUSTOMER", revisionRequest ? "REVISION_REQUEST" : "COMMENT"],
    );
    await audit(client, found.tenant_id, actor, revisionRequest ? "portal.monitoring_plan.request_revision" : "portal.monitoring_plan.comment", plan.id,
      { projectId, section: part, requestId });
    return { planId: plan.id };
  }, options);
}

// Which quarters of the service year have begun; past years need all four.
function quartersSoFar(year, now = new Date()) {
  if (now.getUTCFullYear() > Number(year)) return 4;
  if (now.getUTCFullYear() < Number(year)) return 1;
  return Math.floor(now.getUTCMonth() / 3) + 1;
}

// The customer signs what they saw, or asks for changes. Signing creates the material
// plans the signed revision lists, with the same rules as the material plan form.
async function decideMonitoringPlan(session, { projectId, decision, expectedSha256, note = null, requestId = null } = {}, options = {}) {
  if (!["sign", "request_changes"].includes(decision) || !/^[0-9a-f]{64}$/.test(String(expectedSha256 || ""))) throw fail("VALIDATION_FAILED", 400, "签收决定不正确");
  const remark = String(note ?? "").replace(/\s+/g, " ").trim();
  if (remark.length > 1000 || (decision === "request_changes" && remark.length < 2)) throw fail("VALIDATION_FAILED", 400, "要求修改时请写明原因");
  return withTransaction(async (client) => {
    const found = await customerAccess(client, session, projectId, EDIT_ROLES);
    const plan = (await client.query(
      "SELECT id, revision, status, content, content_sha256, scope_sha256 FROM monitoring_plans WHERE project_id = $1 AND status NOT IN ('DRAFT', 'WITHDRAWN') ORDER BY revision DESC LIMIT 1 FOR UPDATE", [projectId],
    )).rows[0];
    if (!plan || plan.status !== "PUBLISHED") throw fail("VALIDATION_FAILED", 400, "没有待签收的监测计划");
    if (plan.content_sha256 !== expectedSha256) throw fail("CONFLICT", 409, "监测计划已更新，请刷新后重新审阅");
    if (decision === "sign" && (await scopeContent(client, found.tenant_id, projectId)).sha256 !== plan.scope_sha256) throw fail("CONFLICT", 409, "年度范围已有改动，请等待 Lumino 修订监测计划");
    await client.query("UPDATE monitoring_plans SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1",
      [plan.id, decision === "sign" ? "SIGNED" : "CHANGES_REQUESTED", session.userId, remark || null]);
    let created = 0;
    if (decision === "sign") {
      const quarters = quartersSoFar(found.service_year);
      for (const item of plan.content.sections.find((section) => section.id === "data").items.filter((row) => row.request && row.dataItemCode)) {
        const annual = dataItem(item.dataItemCode)?.annual || item.frequency === "ANNUAL";
        for (let quarter = 1; quarter <= (annual ? 1 : quarters); quarter += 1) {
          const result = await materialRequestWith(client, session, { projectId, facilityId: item.facilityId, quarter,
            dataItemCode: item.dataItemCode, annualPeriod: annual, requestId });
          if (result.created) created += 1;
        }
      }
    }
    await audit(client, found.tenant_id, session, decision === "sign" ? "portal.monitoring_plan.sign" : "portal.monitoring_plan.request_changes", plan.id,
      { projectId, revision: plan.revision, sha256: plan.content_sha256, createdRequests: created, requestId });
    return { id: plan.id, status: decision === "sign" ? "SIGNED" : "CHANGES_REQUESTED", createdRequests: created };
  }, options);
}

module.exports = { portalMonitoringPlan, expertMonitoringPlan, monitoringPlanFile, draftMonitoringPlan, withdrawMonitoringPlan, prepareMonitoringPlanSourceManifest, monitoringPlanSourceRows, updateMonitoringPlanItem, updateMonitoringPlanControl, updateMonitoringPlanAnnex, linkMonitoringPlanParagraph, updateMonitoringPlanLedger, confirmMonitoringPlanUnit, registerMonitoringControlEvidence, registerMonitoringControlFinding, resolveMonitoringControlFinding, stageMonitoringPlanCandidates, publishMonitoringPlan, reviewMonitoringPlan, commentMonitoringPlan, decideMonitoringPlan, quartersSoFar };
