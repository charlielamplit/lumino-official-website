import { platformDb } from "./_lib/platform-db.js";
import { createRequestId, sendSuccess, sendError, sendDomainError } from "./_lib/platform-api-response.js";
import { evidenceConfigured } from "./_lib/portal-evidence-config.js";
import { createCosEvidenceStore } from "./_lib/portal-evidence-cos.js";
import { getCalculatorLookup } from "./_lib/cbam-lookup.js";
import { precursorSuggestConfig, suggestForProduct } from "./_lib/precursor-suggestions.js";
import energyExtraction from "../packages/platform/energy-extraction.js";
import monitoringPlanAgent from "../packages/platform/monitoring-plan-agent.js";
import monitoringPlanAgentJob from "../packages/platform/monitoring-plan-agent-job.js";
import cbamEstimate from "../packages/platform/cbam-estimate.js";
import { askTenantAgent } from "./_lib/tenant-agent-ask.js";
import { askExpertAgent, cleanChecks, EXPERT_TASKS, rulesAnswer } from "./_lib/expert-agent-ask.js";
import { handleImporterPacket } from "./_lib/importer-packet-handler.js";
import { handleExternalVerifier } from "./_lib/verifier-handler.js";
import progressDomain from "../packages/agent/domain/cbam-progress.js";

// Each estimate next to the EU default value for the same goods (the cost scenarios).
async function withScenarios(states) {
  if (!states.some((state) => state.estimate)) return states;
  const lookup = await getCalculatorLookup();
  return states.map((state) => ({ ...state, scenarios: state.estimate ? cbamEstimate.defaultComparison(state.estimate, lookup) : null }));
}

// Whether the Agent reads this tenant's documents; the page says so when it does not.
function agentExtraction(session) {
  try { const config = energyExtraction.modelConfig(); return !session.isDemo && (session.agentEnabled || config.tenants.includes(session.tenantSlug)); } catch { return false; }
}

// filename* carries the full name; the plain name is for clients that ignore it.
function sendFile(response, { bytes, filename, asciiName = "cbam-deliverable.xlsx", contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }) {
  response.statusCode = 200;
  response.setHeader("Content-Type", contentType);
  response.setHeader("Content-Disposition", `attachment; filename="${asciiName.replace(/[^A-Za-z0-9._-]/g, "")}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  response.setHeader("Cache-Control", "no-store");
  response.end(bytes);
}

function bearerToken(request) {
  const header = String(request.headers?.authorization || "");
  return /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(header)?.[1] || null;
}

// What an enterprise member sees: the page and the Agent read exactly this.
async function customerWorkspace(session) {
  const evidenceUpload = evidenceConfigured();
  const suggest = precursorSuggestConfig();
  const scoped = platformDb.isScopedContributor(session);
  const judgements = await platformDb.portalExpertJudgements(session);
  const workspace = {
      ...await platformDb.portalWorkspace(session, { includeEvidence: evidenceUpload }),
      ...judgements,
      annualArchive: scoped ? { ready: false, seals: [] } : await platformDb.portalAnnualArchive(session),
      quarterExportPacks: scoped ? [] : await platformDb.listQuarterExportPacks(session),
      quarterPacketShares: scoped ? [] : await platformDb.listQuarterPacketShares(session),
      quarterPacketReceiptClaims: scoped ? [] : await platformDb.listQuarterPacketReceiptClaims(session),
      quarterPacketReceipts: scoped ? [] : await platformDb.listImporterPacketReceipts(session),
      shipmentProduction: scoped ? [] : await platformDb.listShipmentProduction(session),
      shipmentEmissions: scoped ? [] : await platformDb.listShipmentEmissions(session),
      usage: await platformDb.portalUsage(session),
      masters: scoped ? [] : await platformDb.portalMasters(session),
      cbam: scoped ? [] : await withScenarios(await platformDb.portalCbam(session)),
      scope: scoped ? { candidates: [], states: [] } : { candidates: await platformDb.listScopeCandidates(session), states: await platformDb.portalScope(session) },
      scopeChanges: scoped ? [] : await platformDb.portalScopeChangeLog(session),
      filing: { candidates: scoped ? [] : await platformDb.listFilingCandidates(session) },
      agentLog: scoped ? [] : await platformDb.portalAgentLog(session),
      verification: scoped ? [] : await platformDb.portalVerification(session),
      deadlineNotifications: await platformDb.portalDeadlineNotifications(session),
      monitoringPlan: scoped ? [] : await platformDb.portalMonitoringPlan(session),
      monitoringDataEvidence: scoped ? [] : await platformDb.portalMonitoringDataEvidence(session),
      monitoringBusinessBalances: scoped ? [] : await platformDb.portalMonitoringBusinessBalances(session),
      capabilities: { evidenceUpload, agentExtraction: !scoped && agentExtraction(session), agentReads: agentExtraction(session), agentAsk: !scoped && agentExtraction(session), precursorSuggest: !scoped && suggest.enabled && !session.isDemo && (session.agentEnabled || suggest.tenants.includes(session.tenantSlug)) },
  };
  if (scoped) {
    // Read the full tenant state only inside the server so the same progress
    // rules apply to every role. The response gets a strict text-only summary.
    const summarySession = { ...session, roles: ["customer_owner"] };
    const full = await customerWorkspace(summarySession);
    workspace.enterpriseProgress = full.projects.map((project) => {
      const progress = progressDomain.cbamProgress(full, project.id);
      return { projectId: project.id, phaseTitle: progress.next?.phaseTitle || progress.phases.current?.title || "全年完成",
        nextTitle: progress.next?.title || "系统内的步骤已完成", nextWho: progress.next?.who || null,
        phasesDone: progress.phases.done, phasesTotal: progress.phases.list.length };
    });
  }
  return workspace;
}

export default async function handler(request, response) {
  const requestId = createRequestId(request);
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
  if (process.env.PORTAL_AUTH_ENABLED !== "1") return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
  try {
    platformDb.assertPostgresMode();
    if (request.query?.external === "importer") return await handleImporterPacket(request, response, requestId);
    if (request.query?.external === "verifier") return await handleExternalVerifier(request, response, requestId);
    const token = bearerToken(request);
    // Lumino experts: only projects assigned to them, read-only apart from the review.
    if (request.query?.as === "expert") {
      const staff = await platformDb.resolveExpertSession(token);
      if (!staff) return sendError(response, "AUTH_REQUIRED", { requestId });
      if (request.method === "GET" && request.query?.export === "deliverable") {
        return sendFile(response, await platformDb.cbamDeliverable(staff, { projectId: request.query?.projectId, asExpert: true, requestId }));
      }
      if (request.method === "GET" && request.query?.export === "monitoring_plan") {
        return sendFile(response, await platformDb.monitoringPlanFile(staff, { projectId: request.query?.projectId, asExpert: true,
          format: request.query?.format || "summary" }, { readEvidence: async (key) => (await createCosEvidenceStore()).get(key) }));
      }
      if (request.method === "GET" && request.query?.export === "verification") {
        return sendFile(response, await platformDb.verificationPackage(staff, { projectId: request.query?.projectId, asExpert: true, requestId }));
      }
      if (request.method === "GET") {
        const projectId = request.query?.projectId;
        return sendSuccess(response, projectId ? { ...await platformDb.expertProject(staff, projectId, { assignmentRole: request.query?.assignmentRole }), ...await platformDb.expertJudgements(staff, projectId), verification: await platformDb.projectVerification(staff, projectId),
          capabilities: { evidenceUpload: evidenceConfigured() },
          monitoringPlan: await platformDb.expertMonitoringPlan(staff, projectId, { assignmentRole: request.query?.assignmentRole }),
          businessBalances: await platformDb.expertMonitoringBusinessBalances(staff, projectId) }
          : { projects: await platformDb.listExpertProjects(staff) }, { requestId });
      }
      // #244: the expert's Agent. Same access as the review page; the model only where the
      // enterprise agreed to it (its Agent switch), otherwise the three tasks by rule.
      if (request.method === "POST" && request.body?.operation === "ask_expert_agent") {
        const body = request.body || {};
        const question = String(body.question || "").trim();
        if (!EXPERT_TASKS.includes(body.task) || question.length > 500 || (body.task === "ask" && !question)) return sendError(response, "VALIDATION_FAILED", { requestId });
        const d = { ...await platformDb.expertProject(staff, body.projectId, { assignmentRole: body.assignmentRole }),
          ...await platformDb.expertJudgements(staff, body.projectId), monitoringPlan: await platformDb.expertMonitoringPlan(staff, body.projectId) };
        const checks = cleanChecks(body.checks);
        const tenant = (await platformDb.withClient((client) => client.query(
          `SELECT t.id, t.slug, t.agent_enabled FROM portal_annual_projects p JOIN tenants t ON t.id = p.tenant_id WHERE p.id = $1`, [body.projectId]))).rows[0];
        const model = energyExtraction.agentReadingStatus({ slug: tenant.slug, enabled: tenant.agent_enabled }).effective;
        await platformDb.withClient((client) => client.query(
          `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
           VALUES ($1, $2, $3, 'portal.expert.agent.ask', 'portal_annual_project', $4, $5::jsonb)`,
          [tenant.id, staff.userId, staff.email || null, body.projectId, JSON.stringify({ task: body.task, mode: model ? "model" : "rules_only", requestId })]));
        if (!model) return sendSuccess(response, { mode: "rules_only", answer: rulesAnswer(body.task, d, checks)
          || "这家企业没有开启 Agent，自由提问需要模型；可以用上面的三个按钮按规则整理。" }, { requestId });
        // A model that fails or times out leaves the expert with the rule answer, said as such.
        try {
          return sendSuccess(response, { mode: "model", ...await askExpertAgent({ d, checks, task: body.task, question }) }, { requestId });
        } catch (error) {
          console.error("[expert-agent] model unavailable", { requestId, code: error?.code || error?.name || "unknown" });
          return sendSuccess(response, { mode: "rules_fallback", answer: rulesAnswer(body.task, d, checks) || "模型暂时不可用，请稍后再问。" }, { requestId });
        }
      }
      if (request.method === "PATCH" && request.body?.operation === "review_estimate") {
        const result = await platformDb.reviewEstimate(staff, { projectId: request.body?.projectId, snapshotId: request.body?.snapshotId,
          estimateSha256: request.body?.estimateSha256, decision: request.body?.decision, comment: request.body?.comment ?? null,
          samePersonReason: request.body?.samePersonReason ?? null, requestId });
        return sendSuccess(response, result, { requestId, httpStatus: 201 });
      }
      if (request.method === "PATCH" && request.body?.operation === "revise_expert_scope_record") {
        const body = request.body;
        return sendSuccess(response, await platformDb.reviseExpertScopeRecord(staff, { projectId: body.projectId, recordId: body.recordId,
          kind: body.kind, record: body.record, changeReason: body.changeReason, expectedScopeSha256: body.expectedScopeSha256, requestId }), { requestId });
      }
      if (request.method === "PATCH" && request.body?.operation === "generate_plan_agent_topic") {
        if (!evidenceConfigured()) return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
        const body = request.body;
        const job = await platformDb.enqueueMonitoringPlanAgentTopic(staff, { projectId: body.projectId, topicNumber: body.topicNumber, requestId });
        if (job.status !== "QUEUED") return sendSuccess(response, { job, generation: null }, { requestId });
        const extractor = energyExtraction.createModelExtractor(monitoringPlanAgent.config());
        const generation = await monitoringPlanAgentJob.processMonitoringPlanAgentJob(platformDb,
          await createCosEvidenceStore(), extractor, { jobId: job.id });
        return sendSuccess(response, { job, generation }, { requestId });
      }
      if (request.method === "PATCH") {
        const body = request.body || {};
        const projectId = body.projectId;
        const result = body.operation === "ask_for_material" ? await platformDb.askForMaterial(staff, { projectId, materialRequestId: body.materialRequestId, question: body.question, requestId })
          : body.operation === "issue_verifier_invite" ? await platformDb.issueVerifierInvite(staff, { projectId,
            caseId: body.caseId, email: body.email, requestId })
          : body.operation === "close_material_question" ? await platformDb.closeMaterialQuestion(staff, { projectId, questionId: body.questionId, text: body.text, requestId })
          : body.operation === "review_plan_agent_job" ? await platformDb.reviewMonitoringPlanAgentJob(staff, { projectId, jobId: body.jobId,
            decision: body.decision, note: body.note, requestId })
          : body.operation === "propose_default_path" ? await platformDb.proposeDefaultPath(staff, { projectId, snapshotId: body.snapshotId,
            estimateSha256: body.estimateSha256, productRecordId: body.productRecordId, facilityRecordId: body.facilityRecordId,
            precursorIndex: body.precursorIndex, reason: body.reason, requestId })
          : body.operation === "review_default_path" ? await platformDb.reviewDefaultPath(staff, { projectId, proposalId: body.proposalId,
            decision: body.decision, note: body.note, samePersonReason: body.samePersonReason, requestId })
          : body.operation === "open_verification" ? await platformDb.openVerification(staff, { projectId, verifier: body.verifier, requestId })
          : body.operation === "add_finding" ? await platformDb.addFinding(staff, { projectId, ref: body.ref, text: body.text, severity: body.severity, bindingId: body.bindingId || null, requestId })
            : ["respond_finding", "close_finding"].includes(body.operation) ? await platformDb.recordFindingEvent(staff, { projectId, findingId: body.findingId,
              kind: body.operation === "close_finding" ? "CLOSED" : "RESPONSE", text: body.text, asExpert: true, requestId })
              : body.operation === "close_verification" ? await platformDb.closeVerification(staff, { projectId, conclusion: body.conclusion, reportRef: body.reportRef, reportDate: body.reportDate, requestId })
                  : body.operation === "review_business_balance" ? await platformDb.reviewMonitoringBusinessBalance(staff, {
                    projectId, balanceKey: body.balanceKey, sourceHash: body.sourceHash, explanationId: body.explanationId,
                    decision: body.decision, note: body.note, requestId })
                  : body.operation === "draft_plan" ? await platformDb.draftMonitoringPlan(staff, { projectId, requestId })
                  : body.operation === "withdraw_plan" ? await platformDb.withdrawMonitoringPlan(staff, {
                    projectId, planId: body.planId, expectedSha256: body.expectedSha256, requestId })
                  : body.operation === "prepare_plan_sources" ? await platformDb.prepareMonitoringPlanSourceManifest(staff, { projectId, requestId })
                  : body.operation === "stage_plan_candidates" ? await platformDb.stageMonitoringPlanCandidates(staff, { projectId, requestId })
                  : body.operation === "start_plan_bilingual" ? await platformDb.startMonitoringPlanBilingual(staff, { projectId, requestId })
                  : body.operation === "suggest_plan_translation" ? await platformDb.suggestMonitoringPlanTranslation(staff, {
                    projectId, number: body.number, requestId })
                  : body.operation === "suggest_plan_appendix_translation" ? await platformDb.suggestMonitoringPlanAppendixTranslation(staff, {
                    projectId, key: body.key, requestId })
                  : body.operation === "update_plan_translation" ? await platformDb.updateMonitoringPlanTranslation(staff, {
                    projectId, number: body.number, englishText: body.englishText, englishBasis: body.englishBasis, requestId })
                  : body.operation === "update_plan_appendix_translation" ? await platformDb.updateMonitoringPlanAppendixTranslation(staff, {
                    projectId, key: body.key, englishTitle: body.englishTitle, englishText: body.englishText, requestId })
                  : body.operation === "submit_plan_bilingual" ? await platformDb.submitMonitoringPlanBilingual(staff, { projectId, requestId })
                  : body.operation === "review_plan_bilingual" ? await platformDb.reviewMonitoringPlanBilingual(staff, {
                    projectId, expectedSha256: body.expectedSha256, decision: body.decision, note: body.note, requestId })
                  : body.operation === "enqueue_plan_agent_topic" ? await platformDb.enqueueMonitoringPlanAgentTopic(staff, { projectId, topicNumber: body.topicNumber, requestId })
                  : body.operation === "prepare_estimate" ? await platformDb.prepareEstimate(staff, { projectId, snapshotId: body.snapshotId,
                    estimateSha256: body.estimateSha256, requestId })
                  : body.operation === "update_plan_item" ? await platformDb.updateMonitoringPlanItem(staff, { projectId, key: body.key, method: body.method, owner: body.owner, frequency: body.frequency, note: body.note, source: body.source, check: body.check, requestId })
                    : body.operation === "update_plan_annex" ? await platformDb.updateMonitoringPlanAnnex(staff, { projectId, number: body.number,
                      applicability: body.applicability, chineseText: body.chineseText, englishText: body.englishText, basis: body.basis,
                      evidence: body.evidence, diagramEvidenceId: body.diagramEvidenceId, accept: body.accept === true, requestId })
                    : body.operation === "update_plan_control" ? await platformDb.updateMonitoringPlanControl(staff, { projectId, key: body.key,
                      applicability: body.applicability, procedure: body.procedure, frequency: body.frequency,
                      ownerRole: body.ownerRole, record: body.record, reason: body.reason, requestId })
                    : body.operation === "update_plan_ledger" ? await platformDb.updateMonitoringPlanLedger(staff, {
                      projectId, key: body.key, fields: body.fields, requestId })
                    : body.operation === "link_plan_paragraph" ? await platformDb.linkMonitoringPlanParagraph(staff, {
                      projectId, number: body.number, paragraphIndex: body.paragraphIndex,
                      candidateIds: body.candidateIds, requestId })
                    : body.operation === "confirm_plan_unit" ? await platformDb.confirmMonitoringPlanUnit(staff, {
                      projectId, kind: body.kind, key: body.key, requestId })
                    : body.operation === "publish_plan" ? await platformDb.publishMonitoringPlan(staff, { projectId, requestId })
                      : body.operation === "review_plan" ? await platformDb.reviewMonitoringPlan(staff, { projectId, planId: body.planId,
                        expectedSha256: body.expectedSha256, decision: body.decision, note: body.note, requestId })
                      : body.operation === "comment_plan" ? await platformDb.commentMonitoringPlan(staff, { projectId, section: body.section, text: body.text, asExpert: true, requestId })
                        : body.operation === "propose_fuel_factor" ? await platformDb.proposeFuelFactor(staff, { projectId, dataItemCode: body.dataItemCode, ncv: body.ncv, ef: body.ef, source: body.source, requestId })
                          : body.operation === "review_fuel_factor" ? await platformDb.reviewFuelFactor(staff, { projectId, proposalId: body.proposalId,
                            decision: body.decision, note: body.note, samePersonReason: body.samePersonReason, requestId })
                          : null;
        if (result) return sendSuccess(response, result, { requestId });
      }
      return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
    }
    // Lumino operations: every customer and project, onboarding and expert assignment.
    if (request.query?.as === "ops") {
      const staff = await platformDb.resolveOpsSession(token);
      if (!staff) return sendError(response, "AUTH_REQUIRED", { requestId });
      if (request.method === "GET" && request.query?.view === "advisor") return sendSuccess(response, await platformDb.advisorSummary(staff), { requestId });
      // Platform administration (admin role; checked again in each repository call).
      if (request.method === "GET" && request.query?.view === "staff") return sendSuccess(response, { staff: await platformDb.listStaff(staff) }, { requestId });
      if (request.method === "GET" && request.query?.view === "tenants") return sendSuccess(response, { tenants: (await platformDb.listTenants(staff)).map(({ slug, ...row }) => ({ ...row,
        agentReading: energyExtraction.agentReadingStatus({ slug, enabled: row.agentEnabled }) })) }, { requestId });
      if (request.method === "GET" && request.query?.view === "system") return sendSuccess(response, await platformDb.systemStatus(staff), { requestId });
      if (request.method === "GET" && request.query?.view === "audit") {
        const q = request.query;
        return sendSuccess(response, { events: await platformDb.auditLog(staff, { tenantId: q.tenantId || null, actor: q.actor || "", action: q.action || "", from: q.from || null, to: q.to || null }) }, { requestId });
      }
      // A read-only look at one enterprise, as its administrator sees it; the visit is recorded.
      if (request.method === "GET" && request.query?.view === "support") {
        const target = await platformDb.supportSession(staff, { tenantId: request.query?.tenantId, requestId });
        return sendSuccess(response, {
          tenant: { tenantId: target.tenantId, name: target.tenantName, agentEnabled: target.agentEnabled, suspended: target.suspended,
            agentReading: energyExtraction.agentReadingStatus({ slug: target.tenantSlug, enabled: target.agentEnabled }) },
          workspace: {
            ...await platformDb.portalWorkspace(target, { includeEvidence: true }),
            usage: await platformDb.portalUsage(target),
            cbam: await withScenarios(await platformDb.portalCbam(target)),
            scope: { candidates: await platformDb.listScopeCandidates(target), states: await platformDb.portalScope(target) },
            filing: { candidates: await platformDb.listFilingCandidates(target) },
            agentLog: await platformDb.portalAgentLog(target),
            verification: await platformDb.portalVerification(target),
            monitoringPlan: await platformDb.portalMonitoringPlan(target),
          },
          members: await platformDb.supportMembers(staff, { tenantId: target.tenantId }),
          activity: await platformDb.auditLog(staff, { tenantId: target.tenantId, limit: 40 }),
        }, { requestId });
      }
      if (request.method === "GET") return sendSuccess(response, await platformDb.listCustomers(staff), { requestId });
      const body = request.body || {};
      const result = request.method !== "PATCH" ? null
        : body.operation === "create_customer" ? await platformDb.createCustomer(staff, { tenantName: body.tenantName, adminEmail: body.adminEmail, adminName: body.adminName, leadId: body.leadId || null, requestId })
          : body.operation === "reissue_admin_link" ? await platformDb.reissueAdminLink(staff, { tenantId: body.tenantId, userId: body.userId, requestId })
            : body.operation === "set_project_expert" ? await platformDb.setProjectExpert(staff, { projectId: body.projectId, expertUserId: body.expertUserId || null, requestId })
              : body.operation === "set_project_reviewer" ? await platformDb.setProjectReviewer(staff, { projectId: body.projectId, reviewerUserId: body.reviewerUserId || null, requestId })
              : body.operation === "set_expert_active" ? await platformDb.setExpertActive(staff, { userId: body.userId, active: body.active, requestId })
                : body.operation === "create_staff" ? await platformDb.createStaff(staff, { email: body.email, name: body.name, roles: body.roles, requestId })
                  : body.operation === "set_staff_roles" ? await platformDb.setStaffRoles(staff, { userId: body.userId, roles: body.roles, requestId })
                    : body.operation === "set_staff_active" ? await platformDb.setStaffActive(staff, { userId: body.userId, active: body.active, requestId })
                      : body.operation === "reissue_staff_link" ? await platformDb.reissueStaffLink(staff, { userId: body.userId, requestId })
                        : body.operation === "set_tenant_active" ? await platformDb.setTenantActive(staff, { tenantId: body.tenantId, active: body.active, requestId })
                          : body.operation === "set_tenant_agent" ? await platformDb.setTenantAgent(staff, { tenantId: body.tenantId, enabled: body.enabled, requestId })
                            : body.operation === "retry_job" ? await platformDb.retryJob(staff, { stage: body.stage, jobId: body.jobId, requestId })
                            : body.operation === "replace_tenant_admin" ? await platformDb.replaceTenantAdmin(staff, { tenantId: body.tenantId, email: body.email, name: body.name, disableUserId: body.disableUserId || null, requestId })
                              : null;
      if (result) return sendSuccess(response, result, { requestId });
      return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
    }
    const session = await platformDb.resolvePortalSession(token);
    if (!session) return sendError(response, "AUTH_REQUIRED", { requestId });
    if (request.method === "GET" && request.query?.export === "annual_seal") {
      return sendFile(response, await platformDb.annualSealedPackage(session, { sealId: request.query?.sealId, requestId }));
    }
    if (request.method === "PATCH" && request.body?.operation === "seal_annual_project") {
      return sendSuccess(response, await platformDb.sealAnnualProject(session, { projectId: request.body?.projectId, requestId }), { requestId });
    }
    if (request.method === "PATCH" && request.body?.operation === "begin_annual_correction") {
      return sendSuccess(response, await platformDb.beginAnnualCorrection(session, { projectId: request.body?.projectId,
        reason: request.body?.reason, requestId }), { requestId });
    }
    if (platformDb.isScopedContributor(session) && request.method === "POST" && request.body?.operation === "ask_agent")
      return sendError(response, "CAPABILITY_FORBIDDEN", { requestId });
    // The Agent answers with the model only where the enterprise's Agent switch is on (the same
    // consent as reading its files); otherwise the page answers by rule.
    if (request.method === "POST" && request.body?.operation === "ask_agent") {
      const question = String(request.body?.question || "").trim();
      if (!question || question.length > 500) return sendError(response, "VALIDATION_FAILED", { requestId });
      if (!agentExtraction(session)) return sendSuccess(response, { mode: "rules_only" }, { requestId });
      const result = await askTenantAgent({ data: await customerWorkspace(session), projectId: request.body?.projectId || null, question,
        history: Array.isArray(request.body?.history) ? request.body.history : [] });
      return sendSuccess(response, { mode: "model", ...result }, { requestId });
    }
    if (request.method === "GET" && request.query?.view === "members") {
      return sendSuccess(response, { members: await platformDb.listMembers(session) }, { requestId });
    }
    if (request.method === "PATCH" && ["invite_member", "reissue_member_link", "set_member_active"].includes(request.body?.operation)) {
      const body = request.body;
      const result = body.operation === "invite_member" ? await platformDb.inviteMember(session, { email: body.email, name: body.name, role: body.role, requestId })
        : body.operation === "reissue_member_link" ? await platformDb.reissueMemberLink(session, { userId: body.userId, requestId })
          : await platformDb.setMemberActive(session, { userId: body.userId, active: body.active, requestId });
      return sendSuccess(response, result, { requestId, httpStatus: body.operation === "invite_member" ? 201 : 200 });
    }
    if (request.method === "GET" && request.query?.export === "deliverable") {
      return sendFile(response, await platformDb.cbamDeliverable(session, { projectId: request.query?.projectId, requestId }));
    }
    if (request.method === "GET" && request.query?.export === "monitoring_plan") {
      return sendFile(response, await platformDb.monitoringPlanFile(session, { projectId: request.query?.projectId,
        format: request.query?.format || "summary" }, { readEvidence: async (key) => (await createCosEvidenceStore()).get(key) }));
    }
    if (request.method === "GET" && request.query?.export === "quarter_export_pack") {
      return sendFile(response, await platformDb.quarterExportPackFile(session, { versionId: request.query?.versionId, requestId }));
    }
    if (request.method === "GET" && request.query?.export === "verification") {
      return sendFile(response, await platformDb.verificationPackage(session, { projectId: request.query?.projectId, requestId }));
    }
    if (request.method === "DELETE") {
      await platformDb.revokePortalSession(token);
      return sendSuccess(response, { revoked: true }, { requestId });
    }
    if (request.method === "POST") {
      const project = await platformDb.createPortalAnnualProject(session, {
        serviceYear: request.body?.serviceYear,
        confirmedTenantName: request.body?.confirmedTenantName,
        requestId,
      });
      // A later year starts from the scope of the year before, as a draft to confirm.
      const carried = project.created ? await platformDb.carryOverScope(session, { projectId: project.id, requestId }) : null;
      if (project.created) await platformDb.carryOverExpert(session, { projectId: project.id });
      return sendSuccess(response, { project, carried }, { requestId, httpStatus: project.created ? 201 : 200 });
    }
    if (request.method === "PUT") {
      if (request.body?.operation === "create_material_request") {
        const result = await platformDb.createPortalMaterialRequest(session, {
          projectId: request.body?.projectId,
          facilityId: request.body?.facilityId,
          quarter: request.body?.quarter,
          dataItemCode: request.body?.dataItemCode ?? "NATURAL_GAS_NM3",
          requestId,
        });
        return sendSuccess(response, result, { requestId, httpStatus: result.created ? 201 : 200 });
      }
      if (request.body?.operation === "suggest_precursors") {
        const config = precursorSuggestConfig();
        if (!config.enabled) return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
        const productionRoute = String(request.body?.productionRoute ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
        const product = await platformDb.reservePrecursorSuggestion(session, { recordId: request.body?.recordId, allowedTenants: config.tenants, requestId });
        let result;
        try { result = await suggestForProduct({ ...product, productionRoute }); }
        catch (error) {
          console.error("[portal-precursors] suggestion failed", { requestId, name: error?.name || "Error" });
          return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
        }
        return sendSuccess(response, { ...result, proposalOnly: true }, { requestId });
      }
      if (request.body?.operation === "bind_cbam_usage") {
        const result = await platformDb.bindCbamUsage(session, {
          projectId: request.body?.projectId,
          factId: request.body?.factId,
          factVersionId: request.body?.factVersionId,
          replacesBindingId: request.body?.replacesBindingId ?? null,
          requestId,
        });
        return sendSuccess(response, result, { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "create_cbam_snapshot") {
        const result = await platformDb.createCbamSnapshot(session, { projectId: request.body?.projectId, requestId });
        return sendSuccess(response, result, { requestId, httpStatus: result.created ? 201 : 200 });
      }
      if (request.body?.operation === "accept_period_mismatch") {
        return sendSuccess(response, await platformDb.acceptPeriodMismatch(session, { projectId: request.body?.projectId, reason: request.body?.reason, requestId }), { requestId });
      }
      if (request.body?.operation === "create_cbam_estimate") {
        const result = await platformDb.createCbamEstimate(session, { snapshotId: request.body?.snapshotId, lookup: await getCalculatorLookup(), requestId });
        return sendSuccess(response, result, { requestId, httpStatus: result.created ? 201 : 200 });
      }
      if (request.body?.operation === "reuse_masters") {
        const result = await platformDb.reusePortalMasters(session, {
          projectId: request.body?.projectId,
          masterIds: request.body?.masterIds,
          changeReason: request.body?.changeReason,
          requestId,
        });
        return sendSuccess(response, result, { requestId, httpStatus: result.created.length ? 201 : 200 });
      }
      if (request.body?.operation === "enter_usage") {
        const result = await platformDb.enterManualUsage(session, {
          evidenceId: request.body?.evidenceId,
          value: request.body?.value,
          unit: request.body?.unit,
          periodStart: request.body?.periodStart,
          periodEnd: request.body?.periodEnd,
          sourceNote: request.body?.sourceNote,
          facilityId: request.body?.facilityId || null,
          productRecordId: request.body?.productRecordId || null,
          outputBasis: request.body?.outputBasis || null,
          precursor: request.body?.precursor ?? null,
          documentRef: request.body?.documentRef || null,
          documentType: request.body?.documentType || null,
          outsourcedStep: request.body?.outsourcedStep ?? null,
          allocation: request.body?.allocation ?? null,
          requestId,
        });
        return sendSuccess(response, result, { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "add_products") {
        const result = await platformDb.createPortalProductBatch(session, {
          projectId: request.body?.projectId,
          cnCodes: request.body?.cnCodes,
          changeReason: request.body?.changeReason,
          requestId,
        });
        return sendSuccess(response, result, { requestId, httpStatus: 201 });
      }
      const record = await platformDb.createPortalProjectRecord(session, {
        projectId: request.body?.projectId,
        kind: request.body?.kind,
        record: request.body?.record,
        changeReason: request.body?.changeReason,
        requestId,
      });
      return sendSuccess(response, { record }, { requestId, httpStatus: 201 });
    }
    if (request.method === "PATCH") {
      if (request.body?.operation === "answer_material_question") {
        return sendSuccess(response, await platformDb.answerMaterialQuestion(session, { projectId: request.body?.projectId,
          questionId: request.body?.questionId, text: request.body?.text, evidenceId: request.body?.evidenceId || null, requestId }), { requestId });
      }
      if (request.body?.operation === "rename_tenant") {
        const tenant = await platformDb.renamePortalTenant(session, { tenantName: request.body?.tenantName, requestId });
        return sendSuccess(response, { tenant }, { requestId });
      }
      if (request.body?.operation === "update_record") {
        const record = await platformDb.updatePortalProjectRecord(session, {
          recordId: request.body?.recordId,
          kind: request.body?.kind,
          record: request.body?.record,
          changeReason: request.body?.changeReason,
          requestId,
        });
        return sendSuccess(response, { record }, { requestId });
      }
      if (request.body?.operation === "remove_product") {
        return sendSuccess(response, await platformDb.removePortalProductRecord(session, {
          recordId: request.body?.recordId, requestId,
        }), { requestId });
      }
      if (request.body?.operation === "withdraw_cbam_binding") {
        const result = await platformDb.withdrawCbamBinding(session, { bindingId: request.body?.bindingId, requestId });
        return sendSuccess(response, result, { requestId });
      }
      if (request.body?.operation === "adopt_master") {
        const result = await platformDb.adoptPortalMasterVersion(session, {
          recordId: request.body?.recordId,
          versionId: request.body?.versionId,
          changeReason: request.body?.changeReason,
          requestId,
        });
        return sendSuccess(response, result, { requestId });
      }
      if (request.body?.operation === "comment_plan") {
        return sendSuccess(response, await platformDb.commentMonitoringPlan(session, { projectId: request.body?.projectId, section: request.body?.section, text: request.body?.text, requestId }), { requestId });
      }
      if (request.body?.operation === "request_plan_revision") {
        return sendSuccess(response, await platformDb.commentMonitoringPlan(session, { projectId: request.body?.projectId,
          section: request.body?.section, text: request.body?.text, revisionRequest: true,
          expectedSha256: request.body?.expectedSha256, requestId }), { requestId });
      }
      if (request.body?.operation === "link_control_evidence") {
        const body = request.body;
        return sendSuccess(response, await platformDb.registerMonitoringControlEvidence(session, {
          projectId: body.projectId, planId: body.planId, controlKey: body.controlKey,
          assetId: body.assetId, assetVersionId: body.assetVersionId, recordType: body.recordType, periodStart: body.periodStart,
          periodEnd: body.periodEnd, subject: body.subject, ownerRole: body.ownerRole, requestId,
        }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "link_plan_data_evidence") {
        const body = request.body;
        return sendSuccess(response, await platformDb.registerMonitoringDataEvidence(session, {
          projectId: body.projectId, planId: body.planId, itemKey: body.itemKey,
          assetId: body.assetId, assetVersionId: body.assetVersionId, recordType: body.recordType,
          periodStart: body.periodStart, periodEnd: body.periodEnd, sourceLocator: body.sourceLocator,
          note: body.note, requestId,
        }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "void_plan_data_evidence") {
        const body = request.body;
        return sendSuccess(response, await platformDb.voidMonitoringDataEvidence(session, {
          projectId: body.projectId, linkId: body.linkId, reason: body.reason, requestId,
        }), { requestId });
      }
      if (request.body?.operation === "record_plan_business_value") {
        const body = request.body;
        return sendSuccess(response, await platformDb.recordMonitoringBusinessValue(session, {
          projectId: body.projectId, linkId: body.linkId, subjectKey: body.subjectKey, batchRef: body.batchRef,
          occurredOn: body.occurredOn, quantityT: body.quantityT, sourceLocator: body.sourceLocator,
          candidateId: body.candidateId,
          recordKey: body.recordKey, expectedValueId: body.expectedValueId,
          correctionReason: body.correctionReason, requestId,
        }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "explain_business_balance") {
        const body = request.body;
        return sendSuccess(response, await platformDb.explainMonitoringBusinessBalance(session, {
          projectId: body.projectId, balanceKey: body.balanceKey, sourceHash: body.sourceHash,
          note: body.note, requestId,
        }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "record_control_finding") {
        const body = request.body;
        return sendSuccess(response, await platformDb.registerMonitoringControlFinding(session, {
          projectId: body.projectId, planId: body.planId, controlKey: body.controlKey,
          facilityRecordId: body.facilityRecordId, productRecordId: body.productRecordId, dataItemCode: body.dataItemCode,
          precursorKey: body.precursorKey, stepKey: body.stepKey,
          periodStart: body.periodStart, periodEnd: body.periodEnd, sourceKind: body.sourceKind,
          sourceId: body.sourceId, description: body.description, requestId,
        }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "resolve_control_finding") {
        const body = request.body;
        return sendSuccess(response, await platformDb.resolveMonitoringControlFinding(session, {
          projectId: body.projectId, findingId: body.findingId, outcome: body.outcome,
          factVersionId: body.factVersionId, actionTaken: body.actionTaken,
          verificationNote: body.verificationNote, samePersonReason: body.samePersonReason, requestId,
        }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "void_evidence") {
        return sendSuccess(response, await platformDb.voidPortalEvidence(session, { evidenceId: request.body?.evidenceId, reason: request.body?.reason, requestId }), { requestId });
      }
      if (request.body?.operation === "record_dispatch") {
        return sendSuccess(response, await platformDb.recordDispatch(session, { projectId: request.body?.projectId, importer: request.body?.importer,
          sentOn: request.body?.sentOn, note: request.body?.note ?? null, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "add_importer") {
        return sendSuccess(response, await platformDb.addImporter(session, { projectId: request.body?.projectId,
          name: request.body?.name, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "create_quarter_export_pack") {
        return sendSuccess(response, await platformDb.createQuarterExportPack(session, {
          projectId: request.body?.projectId, importerId: request.body?.importerId,
          quarter: request.body?.quarter, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "record_quarter_packet_share") {
        return sendSuccess(response, await platformDb.recordQuarterPacketShare(session, {
          projectId: request.body?.projectId, importerId: request.body?.importerId,
          quarter: request.body?.quarter, versionId: request.body?.versionId,
          recipient: request.body?.recipient, recipientContact: request.body?.recipientContact,
          channel: request.body?.channel, deliveryRef: request.body?.deliveryRef,
          sharedAt: request.body?.sharedAt, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "record_quarter_packet_receipt_claim") {
        return sendSuccess(response, await platformDb.recordQuarterPacketReceiptClaim(session, {
          projectId: request.body?.projectId, shareId: request.body?.shareId,
          evidenceId: request.body?.evidenceId, sourceLocator: request.body?.sourceLocator,
          sourceQuote: request.body?.sourceQuote,
          receivedAt: request.body?.receivedAt, receivedBy: request.body?.receivedBy,
          requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "assign_material_request") {
        return sendSuccess(response, await platformDb.assignPortalMaterialRequest(session, {
          materialRequestId: request.body?.materialRequestId,
          assigneeUserId: request.body?.assigneeUserId || null, requestId }), { requestId });
      }
      if (request.body?.operation === "issue_importer_packet_link") {
        return sendSuccess(response, await platformDb.issueImporterPacketLink(session, {
          shareId: request.body?.shareId, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "assign_shipment_production") {
        return sendSuccess(response, await platformDb.assignShipmentProduction(session, {
          shipmentId: request.body?.shipmentId, facilityId: request.body?.facilityId,
          expectedRevision: request.body?.expectedRevision, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "assign_shipment_reporting_period") {
        return sendSuccess(response, await platformDb.assignShipmentReportingPeriod(session, {
          shipmentId: request.body?.shipmentId, productionOn: request.body?.productionOn,
          evidenceId: request.body?.evidenceId, sourceLocator: request.body?.sourceLocator,
          sourceQuote: request.body?.sourceQuote, batchRef: request.body?.batchRef,
          traceabilityNote: request.body?.traceabilityNote,
          expectedRevision: request.body?.expectedRevision, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "confirm_shipment_emission") {
        return sendSuccess(response, await platformDb.confirmShipmentEmission(session, {
          shipmentId: request.body?.shipmentId, applicabilityNote: request.body?.applicabilityNote,
          expectedRevision: request.body?.expectedRevision, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "add_export_shipment") {
        return sendSuccess(response, await platformDb.addExportShipment(session, { projectId: request.body?.projectId,
          productId: request.body?.productId, importerId: request.body?.importerId, shippedOn: request.body?.shippedOn,
          quantityT: request.body?.quantityT, sourceRef: request.body?.sourceRef, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "void_export_shipment") {
        return sendSuccess(response, await platformDb.voidExportShipment(session, { shipmentId: request.body?.shipmentId,
          reason: request.body?.reason, requestId }), { requestId });
      }
      if (request.body?.operation === "request_shipment_source_read") {
        return sendSuccess(response, await platformDb.requestShipmentSourceRead(session, { evidenceId: request.body?.evidenceId,
          agentOn: agentExtraction(session), requestId }), { requestId });
      }
      if (request.body?.operation === "review_shipment_evidence") {
        return sendSuccess(response, await platformDb.reviewShipmentEvidence(session, { shipmentId: request.body?.shipmentId,
          evidenceId: request.body?.evidenceId, sourceLocator: request.body?.sourceLocator,
          observedRef: request.body?.observedRef, observedCnCode: request.body?.observedCnCode,
          observedQuantity: request.body?.observedQuantity, observedUnit: request.body?.observedUnit,
          confirmCnMapping: request.body?.confirmCnMapping,
          candidateId: request.body?.candidateId, expectedRevision: request.body?.expectedRevision,
          requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "reject_shipment_source_candidate") {
        return sendSuccess(response, await platformDb.rejectShipmentSourceCandidate(session, {
          candidateId: request.body?.candidateId, expectedRevision: request.body?.expectedRevision,
          reason: request.body?.reason, requestId }), { requestId });
      }
      if (request.body?.operation === "save_product_scope") {
        return sendSuccess(response, await platformDb.saveProductScopeStatement(session, { projectId: request.body?.projectId,
          decision: request.body?.decision, productId: request.body?.productId, name: request.body?.name,
          cnCode: request.body?.cnCode, reason: request.body?.reason,
          statementId: request.body?.statementId, requestId }), { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "void_product_scope") {
        return sendSuccess(response, await platformDb.voidProductScopeStatement(session, { statementId: request.body?.statementId,
          reason: request.body?.reason, requestId }), { requestId });
      }
      if (request.body?.operation === "approve_deliverable") {
        return sendSuccess(response, await platformDb.approveDeliverable(session, { projectId: request.body?.projectId, reviewId: request.body?.reviewId,
          note: request.body?.note ?? null, requestId }), { requestId });
      }
      if (request.body?.operation === "return_deliverable") {
        return sendSuccess(response, await platformDb.returnDeliverable(session, { projectId: request.body?.projectId, reviewId: request.body?.reviewId,
          reason: request.body?.reason, requestId }), { requestId });
      }
      if (request.body?.operation === "set_deadline") {
        return sendSuccess(response, await platformDb.setPortalDeadline(session, { projectId: request.body?.projectId,
          kind: request.body?.kind, targetId: request.body?.targetId, dueDate: request.body?.dueDate, requestId }), { requestId });
      }
      if (request.body?.operation === "read_deadline_notification") {
        return sendSuccess(response, await platformDb.readPortalDeadlineNotification(session,
          { id: request.body?.id, requestId }), { requestId });
      }
      if (request.body?.operation === "decide_plan") {
        return sendSuccess(response, await platformDb.decideMonitoringPlan(session, { projectId: request.body?.projectId, decision: request.body?.decision,
          expectedSha256: request.body?.expectedSha256, note: request.body?.note ?? null, requestId }), { requestId });
      }
      if (request.body?.operation === "respond_finding") {
        const result = await platformDb.recordFindingEvent(session, { projectId: request.body?.projectId, findingId: request.body?.findingId, kind: "RESPONSE", text: request.body?.text, requestId });
        return sendSuccess(response, result, { requestId });
      }
      if (request.body?.operation === "file_evidence") {
        const result = await platformDb.fileEvidence(session, {
          evidenceId: request.body?.evidenceId,
          candidateId: request.body?.candidateId || null,
          dataItemCode: request.body?.dataItemCode,
          documentType: request.body?.documentType,
          facilityId: request.body?.facilityId,
          quarter: request.body?.quarter,
          span: request.body?.span === "YEAR" ? "YEAR" : "QUARTER",
          requestId,
        });
        return sendSuccess(response, result, { requestId });
      }
      if (request.body?.operation === "confirm_scope") {
        const result = await platformDb.confirmScope(session, {
          projectId: request.body?.projectId,
          expectedSha256: request.body?.expectedSha256,
          note: request.body?.note ?? null,
          requestId,
        });
        return sendSuccess(response, result, { requestId, httpStatus: 201 });
      }
      if (request.body?.operation === "decide_scope_candidate") {
        const result = await platformDb.decideScopeCandidate(session, {
          candidateId: request.body?.candidateId,
          expectedRevision: request.body?.expectedRevision,
          decision: request.body?.decision,
          note: request.body?.note ?? null,
          choice: request.body?.choice ?? null,
          requestId,
        });
        return sendSuccess(response, result, { requestId });
      }
      // One file's values, checked against the original and confirmed at once (2026-12-15).
      if (request.body?.operation === "submit_file_values") {
        return sendSuccess(response, await platformDb.submitEvidenceValues(session, {
          evidenceId: request.body?.evidenceId, projectId: request.body?.projectId, rows: request.body?.rows,
          confirm: request.body?.confirm !== false, bind: request.body?.bind !== false,
          volumeReference: request.body?.volumeReference ?? null, outputBasis: request.body?.outputBasis ?? null,
          page: request.body?.page ?? null, requestId,
        }), { requestId });
      }
      if (request.body?.operation === "decide_candidate") {
        const result = await platformDb.decideExtractionCandidate(session, {
          candidateId: request.body?.candidateId,
          expectedRevision: request.body?.expectedRevision,
          decision: request.body?.decision,
          note: request.body?.note ?? null,
          replacesFactId: request.body?.replacesFactId ?? null,
          precursor: request.body?.precursor ?? null,
          productRecordId: request.body?.productRecordId || null,
          verification: request.body?.verification ?? null,
          volumeReference: request.body?.volumeReference ?? null,
          edit: request.body?.edit ?? null,
          requestId,
        });
        return sendSuccess(response, result, { requestId });
      }
      if (request.body?.operation === "correct_confirmed_fact") {
        return sendSuccess(response, await platformDb.correctConfirmedFact(session, {
          projectId: request.body?.projectId, factId: request.body?.factId, versionId: request.body?.versionId,
          value: request.body?.value, unit: request.body?.unit, periodStart: request.body?.periodStart,
          periodEnd: request.body?.periodEnd, reason: request.body?.reason, requestId,
        }), { requestId });
      }
      if (request.body?.operation === "void_confirmed_fact") {
        return sendSuccess(response, await platformDb.voidConfirmedFact(session, {
          projectId: request.body?.projectId, factId: request.body?.factId, versionId: request.body?.versionId,
          reason: request.body?.reason, requestId,
        }), { requestId });
      }
      return sendError(response, "VALIDATION_FAILED", { requestId });
    }
    return sendSuccess(response, await customerWorkspace(session), { requestId });
  } catch (error) {
    return sendDomainError(response, error, { requestId });
  }
}
