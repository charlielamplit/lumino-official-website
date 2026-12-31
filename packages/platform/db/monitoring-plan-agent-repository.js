"use strict";

const { withClient, withTransaction } = require("./pool.js");
const { assignment } = require("./review-repository.js");
const { scopeContent } = require("./scope-repository.js");
const { monitoringPlanSourceRows } = require("./monitoring-plan-repository.js");
const { sourceManifestMatches } = require("../monitoring-plan-source-inventory.js");
const agent = require("../monitoring-plan-agent.js");

const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

async function currentInput(client, plan, saved) {
  if (plan.status !== "DRAFT") return false;
  const scope = await scopeContent(client, plan.tenant_id, plan.project_id);
  if (scope.sha256 !== plan.scope_sha256) return false;
  const rows = await monitoringPlanSourceRows(client, plan.tenant_id, plan.project_id);
  return sourceManifestMatches(saved, { tenantId: plan.tenant_id, projectId: plan.project_id, planId: plan.id,
    revision: plan.revision, scopeSha256: plan.scope_sha256, rows });
}

async function enqueueMonitoringPlanAgentTopic(expert, { projectId, topicNumber, requestId = null } = {}, options = {}) {
  if (!agent.TOPICS.has(Number(topicNumber))) throw fail("VALIDATION_FAILED", 400, "请选择可整理的计划章节");
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const tenant = (await client.query(
      `SELECT t.agent_enabled, p.sealed_at FROM tenants t JOIN portal_annual_projects p ON p.tenant_id = t.id
       WHERE p.id = $1 AND t.id = $2 AND NOT t.is_demo AND t.archived_at IS NULL`, [projectId, found.tenant_id],
    )).rows[0];
    if (!tenant?.agent_enabled) throw fail("CAPABILITY_FORBIDDEN", 403, "企业尚未授权 Agent 处理项目资料");
    if (tenant.sealed_at) throw fail("REVISION_CONFLICT", 409, "年度已封存，不能生成新的候选");
    let model;
    try { model = agent.config(options.env || process.env); }
    catch { throw fail("DEPENDENCY_UNAVAILABLE", 503, "监测计划 Agent 服务当前不可用"); }
    const plan = (await client.query(
      "SELECT * FROM monitoring_plans WHERE tenant_id = $1 AND project_id = $2 AND status = 'DRAFT' FOR UPDATE",
      [found.tenant_id, projectId],
    )).rows[0];
    if (!plan) throw fail("VALIDATION_FAILED", 400, "请先建立监测计划草稿");
    const saved = (await client.query(
      `SELECT id, manifest_sha256, manifest FROM monitoring_plan_source_manifests
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 ORDER BY prepared_at DESC, id DESC LIMIT 1`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!saved || !(await currentInput(client, plan, saved))) throw fail("REVISION_CONFLICT", 409, "原件输入清单未固定或已过期，请先重新固定");
    if (!saved.manifest.evidence?.length) throw fail("VALIDATION_FAILED", 400, "当前清单没有可读解析件");
    const inserted = (await client.query(
      `INSERT INTO monitoring_plan_agent_jobs
       (tenant_id, project_id, plan_id, source_manifest_id, topic_number, prompt_version, provider, model, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id, status`,
      [found.tenant_id, projectId, plan.id, saved.id, Number(topicNumber), agent.VERSION, model.provider, model.model, expert.userId],
    )).rows[0];
    const job = inserted || (await client.query(
      `SELECT id, status FROM monitoring_plan_agent_jobs WHERE source_manifest_id = $1 AND topic_number = $2
       AND prompt_version = $3 AND provider = $4 AND model = $5
       AND status IN ('QUEUED','RUNNING','SUCCEEDED','NEEDS_SOURCE_REVIEW') ORDER BY created_at DESC LIMIT 1`,
      [saved.id, Number(topicNumber), agent.VERSION, model.provider, model.model],
    )).rows[0];
    if (inserted) await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.monitoring_plan.agent.enqueue','monitoring_plan',$4,$5::jsonb)`,
      [found.tenant_id, expert.userId, expert.email || null, plan.id,
        JSON.stringify({ projectId, jobId: job.id, topicNumber: Number(topicNumber), manifestSha256: saved.manifest_sha256, requestId })],
    );
    return { id: job.id, status: job.status, created: Boolean(inserted) };
  }, options);
}

async function reviewMonitoringPlanAgentJob(expert, { projectId, jobId, decision, note = null, requestId = null } = {}, options = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(jobId || "")) || !["ACCEPTED", "DISCARDED"].includes(decision))
    throw fail("VALIDATION_FAILED", 400, "请选择要审查的候选和处理结果");
  const reason = String(note || "").replace(/\s+/g, " ").trim();
  if (reason.length > 500 || (decision === "DISCARDED" && reason.length < 2)) throw fail("VALIDATION_FAILED", 400, "舍弃候选时请说明原因（2–500 字）");
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const row = (await client.query(
      `SELECT j.id, j.status, m.status AS plan_status, m.id AS plan_id, m.tenant_id, m.project_id, m.revision,
              m.scope_sha256, m.content, s.manifest_sha256, s.manifest
       FROM monitoring_plan_agent_jobs j JOIN monitoring_plans m ON m.id = j.plan_id
       JOIN monitoring_plan_source_manifests s ON s.id = j.source_manifest_id
       WHERE j.id = $1 AND j.project_id = $2 AND j.tenant_id = $3 FOR UPDATE OF j`, [jobId, projectId, found.tenant_id],
    )).rows[0];
    if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "候选不存在或不属于当前项目");
    if (row.status !== "SUCCEEDED" || !(await currentInput(client, { id: row.plan_id, tenant_id: row.tenant_id, project_id: row.project_id,
      revision: row.revision, scope_sha256: row.scope_sha256, content: row.content, status: row.plan_status }, row)))
      throw fail("REVISION_CONFLICT", 409, "候选来源或计划已变化，请刷新并重新生成");
    const event = (await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,$2,$3,'portal.monitoring_plan.agent.review','monitoring_plan_agent_job',$4,$5::jsonb) RETURNING created_at`,
      [found.tenant_id, expert.userId, expert.email || null, jobId, JSON.stringify({ projectId, decision, note: reason || null, requestId })],
    )).rows[0];
    return { jobId, decision, note: reason || null, reviewedAt: event.created_at };
  }, options);
}

async function claimMonitoringPlanAgentJob(model, options = {}) {
  return withTransaction(async (client) => {
    await client.query(
      `UPDATE monitoring_plan_agent_jobs SET status = 'FAILED', error_code = 'LEASE_EXPIRED', lease_until = NULL,
         finished_at = now(), updated_at = now()
       WHERE status = 'RUNNING' AND lease_until < now()
         AND EXISTS (SELECT 1 FROM portal_annual_projects p WHERE p.id = project_id AND p.sealed_at IS NULL)`,
    );
    const row = (await client.query(
      `SELECT j.*, m.revision, m.scope_sha256, m.content, m.status AS plan_status,
              s.manifest_sha256, s.manifest
       FROM monitoring_plan_agent_jobs j JOIN monitoring_plans m ON m.id = j.plan_id
       JOIN monitoring_plan_source_manifests s ON s.id = j.source_manifest_id
       JOIN portal_annual_projects p ON p.id = j.project_id AND p.sealed_at IS NULL
       JOIN tenants t ON t.id = j.tenant_id AND t.agent_enabled AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE j.status = 'QUEUED' AND j.provider = $1 AND j.model = $2
         AND ($3::uuid IS NULL OR j.id = $3)
       ORDER BY j.created_at, j.id FOR UPDATE OF j SKIP LOCKED LIMIT 1`,
      [model.provider, model.model, options.jobId || null],
    )).rows[0];
    if (!row) return null;
    const plan = { id: row.plan_id, tenant_id: row.tenant_id, project_id: row.project_id,
      revision: row.revision, scope_sha256: row.scope_sha256, content: row.content, status: row.plan_status };
    if (!(await currentInput(client, plan, row))) {
      await client.query("UPDATE monitoring_plan_agent_jobs SET status = 'STALE', error_code = 'SOURCE_CHANGED', finished_at = now(), updated_at = now() WHERE id = $1", [row.id]);
      return { id: row.id, status: "STALE" };
    }
    const sources = [];
    for (const ref of row.manifest.evidence) {
      const source = (await client.query(
        `SELECT d.object_key, d.sha256 FROM evidence_derivatives d
         JOIN portal_evidence e ON e.id = d.evidence_id AND e.tenant_id = d.tenant_id
         JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.tenant_id = e.tenant_id
           AND scan.stage = 'SCAN' AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
         WHERE e.tenant_id = $1 AND e.project_id = $2 AND e.id = $3 AND e.sha256 = $4 AND e.status = 'STORED'
           AND d.id = $5 AND d.sha256 = $6 AND d.source_sha256 = e.sha256
           AND NOT EXISTS (SELECT 1 FROM evidence_voids v WHERE v.tenant_id = e.tenant_id AND v.evidence_id = e.id)
           AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.tenant_id = e.tenant_id AND newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')`,
        [row.tenant_id, row.project_id, ref.evidenceId, ref.evidenceSha256, ref.derivativeId, ref.derivativeSha256],
      )).rows[0];
      if (!source) {
        await client.query("UPDATE monitoring_plan_agent_jobs SET status = 'STALE', error_code = 'SOURCE_CHANGED', finished_at = now(), updated_at = now() WHERE id = $1", [row.id]);
        return { id: row.id, status: "STALE" };
      }
      sources.push({ ...ref, objectKey: source.object_key });
    }
    const updated = (await client.query(
      `UPDATE monitoring_plan_agent_jobs SET status = 'RUNNING', attempts = attempts + 1,
         lease_until = now() + interval '5 minutes', updated_at = now()
       WHERE id = $1 RETURNING attempts`, [row.id],
    )).rows[0];
    const scope = await scopeContent(client, row.tenant_id, row.project_id);
    return { id: row.id, status: "RUNNING", attempt: updated.attempts, topicNumber: row.topic_number,
      sources, manifestSha256: row.manifest_sha256, scopeContent: scope.content, planContent: row.content };
  }, options);
}

async function monitoringPlanAgentJobCurrent(jobId, attempt, options = {}) {
  const check = async (client) => {
    const row = (await client.query(
      `SELECT j.*, m.revision, m.scope_sha256, m.content, m.status AS plan_status, s.manifest_sha256, s.manifest
       FROM monitoring_plan_agent_jobs j JOIN monitoring_plans m ON m.id = j.plan_id
       JOIN monitoring_plan_source_manifests s ON s.id = j.source_manifest_id
       JOIN portal_annual_projects p ON p.id = j.project_id AND p.sealed_at IS NULL
       JOIN tenants t ON t.id = j.tenant_id AND t.agent_enabled AND NOT t.is_demo AND t.archived_at IS NULL
       WHERE j.id = $1 AND j.attempts = $2 AND j.status = 'RUNNING' AND j.lease_until >= now()`,
      [jobId, attempt],
    )).rows[0];
    return Boolean(row && await currentInput(client, { id: row.plan_id, tenant_id: row.tenant_id, project_id: row.project_id,
      revision: row.revision, scope_sha256: row.scope_sha256, content: row.content, status: row.plan_status }, row));
  };
  return options.client ? check(options.client) : withClient(check, options);
}

async function finishMonitoringPlanAgentJob({ jobId, attempt, status, errorCode = null, items = [], questions = [], draftSuggestion = null, sourceLineCount = 0, usage = null }, options = {}) {
  return withTransaction(async (client) => {
    const row = (await client.query("SELECT * FROM monitoring_plan_agent_jobs WHERE id = $1 FOR UPDATE", [jobId])).rows[0];
    if (!row || row.status !== "RUNNING" || row.attempts !== attempt || !row.lease_until || row.lease_until < new Date()) return false;
    if ((await client.query("SELECT sealed_at FROM portal_annual_projects WHERE id = $1", [row.project_id])).rows[0]?.sealed_at) return false;
    const current = await monitoringPlanAgentJobCurrent(jobId, attempt, { client });
    const finalStatus = current ? status : "STALE";
    const finalError = current ? errorCode : "SOURCE_CHANGED";
    if (!current && items.length) items = [];
    if (!current) draftSuggestion = null;
    if (!["SUCCEEDED", "NEEDS_SOURCE_REVIEW", "FAILED", "STALE"].includes(finalStatus)) throw fail("VALIDATION_FAILED", 400, "任务结果状态不正确");
    const manifest = (await client.query("SELECT manifest FROM monitoring_plan_source_manifests WHERE id = $1", [row.source_manifest_id])).rows[0].manifest;
    const allowed = new Set(manifest.evidence.map((ref) => `${ref.evidenceId}:${ref.derivativeId}`));
    if (items.some((item) => !allowed.has(`${item.evidenceId}:${item.derivativeId}`))) throw fail("VALIDATION_FAILED", 400, "候选引用不属于本次输入清单");
    for (const item of items) await client.query(
      `INSERT INTO monitoring_plan_agent_candidates
       (tenant_id, project_id, plan_id, job_id, topic_number, fact, quote, evidence_id, derivative_id, source_ref, locator)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
      [row.tenant_id, row.project_id, row.plan_id, jobId, row.topic_number, item.fact, item.quote,
        item.evidenceId, item.derivativeId, item.sourceRef, JSON.stringify(item.locator)],
    );
    await client.query(
      `UPDATE monitoring_plan_agent_jobs SET status = $2, error_code = $3, questions = $4::jsonb,
         source_line_count = $5, usage = $6::jsonb, draft_suggestion = $7::jsonb, lease_until = NULL, finished_at = now(), updated_at = now()
       WHERE id = $1`,
      [jobId, finalStatus, finalError, JSON.stringify(questions), sourceLineCount, usage ? JSON.stringify(usage) : null,
        draftSuggestion ? JSON.stringify(draftSuggestion) : null],
    );
    await client.query(
      `INSERT INTO audit_events (tenant_id, action, entity_type, entity_id, payload)
       VALUES ($1,'portal.monitoring_plan.agent.finish','monitoring_plan',$2,$3::jsonb)`,
      [row.tenant_id, row.plan_id, JSON.stringify({ jobId, status: finalStatus, errorCode: finalError, candidates: items.length })],
    );
    return true;
  }, options);
}

module.exports = { enqueueMonitoringPlanAgentTopic, reviewMonitoringPlanAgentJob, claimMonitoringPlanAgentJob, monitoringPlanAgentJobCurrent, finishMonitoringPlanAgentJob };
