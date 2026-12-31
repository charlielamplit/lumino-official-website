"use strict";

const { withTransaction } = require("./pool");
const { scopeContent } = require("./scope-repository");
const { assignment, reviewerAssignment } = require("./review-repository");
const { annexReadiness } = require("../monitoring-plan-annex.js");
const { numbers, translationProgress, translationSha, appendixTranslationRows, appendixDeliveryProgress } = require("../monitoring-plan-bilingual.js");
const { translationConfig, translationPrompt, validateSuggestion, appendixTranslationPrompt, validateAppendixSuggestion } = require("../monitoring-plan-translation-agent.js");

const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

async function bilingualState(client, tenantId, planId) {
  if (!planId || !(await client.query("SELECT to_regclass('monitoring_plan_bilingual') IS NOT NULL AS ready")).rows[0].ready) return null;
  const row = (await client.query(
    `SELECT b.*, mp.content AS source_content, pu.name AS prepared_by_name, ru.name AS reviewed_by_name
     FROM monitoring_plan_bilingual b JOIN users pu ON pu.id = b.prepared_by
     JOIN monitoring_plans mp ON mp.id = b.plan_id AND mp.tenant_id = b.tenant_id
     LEFT JOIN users ru ON ru.id = b.reviewed_by
     WHERE b.tenant_id = $1 AND b.plan_id = $2 ORDER BY b.prepared_at DESC, b.id DESC LIMIT 1`, [tenantId, planId],
  )).rows[0];
  return row && { id: row.id, planId: row.plan_id, sourceContentSha256: row.source_content_sha256,
    translations: row.translations, suggestions: row.suggestions, translationSha256: row.translation_sha256, status: row.status,
    progress: translationProgress(row.translations), appendixProgress: appendixDeliveryProgress(row.translations, row.source_content),
    appendixRows: appendixTranslationRows(row.source_content),
    preparedBy: row.prepared_by_name, preparedAt: row.prepared_at,
    submittedAt: row.submitted_at, reviewedBy: row.reviewed_by_name, reviewedAt: row.reviewed_at,
    reviewNote: row.review_note };
}

async function sourcePlan(client, tenantId, projectId) {
  const plan = (await client.query(
    `SELECT id, status, content, content_sha256, scope_sha256 FROM monitoring_plans
     WHERE tenant_id = $1 AND project_id = $2 AND status IN ('SIGNED', 'PUBLISHED', 'CHANGES_REQUESTED')
     ORDER BY revision DESC LIMIT 1`,
    [tenantId, projectId],
  )).rows[0];
  if (!plan || plan.status !== "SIGNED" || plan.content.languageWorkflow !== "ZH_FIRST" || annexReadiness(plan.content).missing.length)
    throw fail("VALIDATION_FAILED", 400, "请先完成并签收中文版监测计划");
  if ((await scopeContent(client, tenantId, projectId)).sha256 !== plan.scope_sha256)
    throw fail("CONFLICT", 409, "年度范围已变化，须先修订中文版监测计划");
  return plan;
}

const audit = (client, tenantId, actor, action, planId, payload) => client.query(
  `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
   VALUES ($1, $2, $3, $4, 'monitoring_plan', $5, $6::jsonb)`,
  [tenantId, actor.userId, actor.email || null, action, planId, JSON.stringify(payload)],
);

async function startMonitoringPlanBilingual(expert, { projectId, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    await client.query("SELECT id FROM monitoring_plans WHERE id = $1 FOR UPDATE", [plan.id]);
    const previous = (await client.query(
      `SELECT * FROM monitoring_plan_bilingual WHERE tenant_id = $1 AND plan_id = $2
       ORDER BY prepared_at DESC, id DESC LIMIT 1`, [found.tenant_id, plan.id],
    )).rows[0];
    const appendixProgress = previous && appendixDeliveryProgress(previous.translations, plan.content);
    if (previous && (previous.status !== "APPROVED"
      || (appendixProgress.total > 0 && !appendixProgress.missing.length)))
      return { id: previous.id, created: false };
    const translations = previous?.status === "APPROVED" ? previous.translations : {};
    const inserted = (await client.query(
      `INSERT INTO monitoring_plan_bilingual (tenant_id, project_id, plan_id, source_content_sha256, prepared_by, translations)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING id`,
      [found.tenant_id, projectId, plan.id, plan.content_sha256, expert.userId, JSON.stringify(translations)],
    )).rows[0];
    await audit(client, found.tenant_id, expert, previous ? "portal.monitoring_plan.translation.complete_appendices" : "portal.monitoring_plan.translation.start", plan.id,
      { projectId, bilingualId: inserted.id, previousId: previous?.id || null, sourceSha256: plan.content_sha256, requestId });
    return { id: inserted.id, created: true };
  }, options);
}

async function updateMonitoringPlanTranslation(expert, { projectId, number, englishText, englishBasis, requestId = null } = {}, options = {}) {
  const text = String(englishText ?? "").trim();
  const basis = String(englishBasis ?? "").trim();
  if (!numbers.includes(Number(number)) || text.length > 6000 || basis.length > 2000)
    throw fail("VALIDATION_FAILED", 400, "请选择有效章节；英文正文不超过 6000 字，依据不超过 2000 字");
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    const row = (await client.query(
      `SELECT * FROM monitoring_plan_bilingual WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3
       ORDER BY prepared_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!row || row.status !== "DRAFT" || row.prepared_by !== expert.userId || row.source_content_sha256 !== plan.content_sha256)
      throw fail("CONFLICT", 409, "译稿不可编辑，请刷新并检查当前中文来源版本");
    const before = row.translations[String(number)] || {};
    const translations = { ...row.translations, [String(number)]: { englishText: text, englishBasis: basis } };
    await client.query("UPDATE monitoring_plan_bilingual SET translations = $2::jsonb, translation_sha256 = NULL WHERE id = $1",
      [row.id, JSON.stringify(translations)]);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.translation.edit", plan.id,
      { projectId, bilingualId: row.id, key: `A.5-${number}`, before,
        after: { englishText: text, englishBasis: basis }, requestId });
    return { id: row.id, progress: translationProgress(translations) };
  }, options);
}

async function updateMonitoringPlanAppendixTranslation(expert, { projectId, key, englishTitle, englishText, requestId = null } = {}, options = {}) {
  const title = String(englishTitle ?? "").trim();
  const text = String(englishText ?? "").trim();
  if (title.length > 300 || text.length > 6000) throw fail("VALIDATION_FAILED", 400, "英文标题或内容过长");
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    if (!appendixTranslationRows(plan.content).some((row) => row.key === key))
      throw fail("VALIDATION_FAILED", 400, "请选择当前中文计划中的附表条目");
    const row = (await client.query(
      `SELECT * FROM monitoring_plan_bilingual WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3
       ORDER BY prepared_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!row || row.status !== "DRAFT" || row.prepared_by !== expert.userId || row.source_content_sha256 !== plan.content_sha256)
      throw fail("CONFLICT", 409, "译稿不可编辑，请刷新并检查当前中文来源版本");
    const before = row.translations.appendices?.[key] || {};
    const translations = { ...row.translations, appendices: { ...row.translations.appendices,
      [key]: { englishTitle: title, englishText: text } } };
    await client.query("UPDATE monitoring_plan_bilingual SET translations = $2::jsonb, translation_sha256 = NULL WHERE id = $1",
      [row.id, JSON.stringify(translations)]);
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.translation.appendix.edit", plan.id,
      { projectId, bilingualId: row.id, key, before, after: translations.appendices[key], requestId });
    return { id: row.id, appendixProgress: appendixDeliveryProgress(translations, plan.content) };
  }, options);
}

async function suggestMonitoringPlanTranslation(expert, { projectId, number, requestId = null } = {}, options = {}) {
  if (!numbers.includes(Number(number))) throw fail("VALIDATION_FAILED", 400, "请选择有效章节");
  const config = options.config || translationConfig();
  const { createModelExtractor } = require("../energy-extraction.js");
  const source = await withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const enabled = (await client.query("SELECT agent_enabled FROM tenants WHERE id = $1", [found.tenant_id])).rows[0]?.agent_enabled;
    if (!enabled) throw fail("CAPABILITY_FORBIDDEN", 403, "企业尚未启用 Agent");
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    const row = (await client.query(
      `SELECT id, status, prepared_by, source_content_sha256 FROM monitoring_plan_bilingual
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 ORDER BY prepared_at DESC, id DESC LIMIT 1`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!row || row.status !== "DRAFT" || row.prepared_by !== expert.userId || row.source_content_sha256 !== plan.content_sha256)
      throw fail("CONFLICT", 409, "请先建立当前中文版本对应的英文译稿");
    const chapter = plan.content.sections.find((section) => section.id === "annex")?.items.find((item) => item.number === Number(number));
    if (!chapter) throw fail("VALIDATION_FAILED", 400, "中文计划章节不存在");
    return { tenantId: found.tenant_id, planId: plan.id, sourceSha256: plan.content_sha256, chapter };
  }, options);
  const answer = await createModelExtractor(config, options.fetchImpl).locate([], () => translationPrompt(source.chapter));
  const suggestion = validateSuggestion(answer.payload);
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    const row = (await client.query(
      `SELECT * FROM monitoring_plan_bilingual WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3
       ORDER BY prepared_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!row || row.status !== "DRAFT" || row.prepared_by !== expert.userId || plan.id !== source.planId
      || plan.content_sha256 !== source.sourceSha256 || row.source_content_sha256 !== source.sourceSha256)
      throw fail("CONFLICT", 409, "生成期间中文来源已变化，请重新起草译文候选");
    const suggestions = { ...row.suggestions, [String(number)]: { ...suggestion,
      provider: config.provider, model: config.model, generatedAt: new Date().toISOString() } };
    await client.query("UPDATE monitoring_plan_bilingual SET suggestions = $2::jsonb WHERE id = $1",
      [row.id, JSON.stringify(suggestions)]);
    await audit(client, source.tenantId, expert, "portal.monitoring_plan.translation.suggest", plan.id,
      { projectId, bilingualId: row.id, key: `A.5-${number}`, sourceSha256: source.sourceSha256,
        provider: config.provider, model: config.model, usage: answer.usage || null, requestId });
    return { status: "CANDIDATE_READY", number: Number(number), usage: answer.usage || null };
  }, options);
}

async function suggestMonitoringPlanAppendixTranslation(expert, { projectId, key, requestId = null } = {}, options = {}) {
  const config = options.config || translationConfig();
  const { createModelExtractor } = require("../energy-extraction.js");
  const source = await withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const enabled = (await client.query("SELECT agent_enabled FROM tenants WHERE id = $1", [found.tenant_id])).rows[0]?.agent_enabled;
    if (!enabled) throw fail("CAPABILITY_FORBIDDEN", 403, "企业尚未启用 Agent");
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    const bilingual = (await client.query(
      `SELECT id, status, prepared_by, source_content_sha256 FROM monitoring_plan_bilingual
       WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3
       ORDER BY prepared_at DESC, id DESC LIMIT 1`, [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!bilingual || bilingual.status !== "DRAFT" || bilingual.prepared_by !== expert.userId
      || bilingual.source_content_sha256 !== plan.content_sha256)
      throw fail("CONFLICT", 409, "请先建立当前中文版本对应的英文译稿");
    const row = appendixTranslationRows(plan.content).find((item) => item.key === key);
    if (!row) throw fail("VALIDATION_FAILED", 400, "中文计划中没有这一附表条目");
    return { tenantId: found.tenant_id, planId: plan.id, sourceSha256: plan.content_sha256, row };
  }, options);
  const answer = await createModelExtractor(config, options.fetchImpl).locate([], () => appendixTranslationPrompt(source.row));
  const suggestion = validateAppendixSuggestion(answer.payload);
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    const bilingual = (await client.query(
      `SELECT * FROM monitoring_plan_bilingual WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3
       ORDER BY prepared_at DESC, id DESC LIMIT 1 FOR UPDATE`, [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!bilingual || bilingual.status !== "DRAFT" || bilingual.prepared_by !== expert.userId
      || plan.id !== source.planId || plan.content_sha256 !== source.sourceSha256
      || bilingual.source_content_sha256 !== source.sourceSha256
      || !appendixTranslationRows(plan.content).some((item) => item.key === key))
      throw fail("CONFLICT", 409, "生成期间中文来源已变化，请重新生成附表候选");
    const suggestions = { ...bilingual.suggestions, appendices: { ...bilingual.suggestions.appendices,
      [key]: { ...suggestion, provider: config.provider, model: config.model, generatedAt: new Date().toISOString() } } };
    await client.query("UPDATE monitoring_plan_bilingual SET suggestions = $2::jsonb WHERE id = $1",
      [bilingual.id, JSON.stringify(suggestions)]);
    await audit(client, source.tenantId, expert, "portal.monitoring_plan.translation.appendix.suggest", plan.id,
      { projectId, bilingualId: bilingual.id, key, sourceSha256: source.sourceSha256,
        provider: config.provider, model: config.model, usage: answer.usage || null, requestId });
    return { status: "CANDIDATE_READY", key, usage: answer.usage || null };
  }, options);
}

async function submitMonitoringPlanBilingual(expert, { projectId, requestId = null } = {}, options = {}) {
  return withTransaction(async (client) => {
    const found = await assignment(client, expert, projectId);
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    const row = (await client.query(
      `SELECT * FROM monitoring_plan_bilingual WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3
       ORDER BY prepared_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!row || row.status !== "DRAFT" || row.prepared_by !== expert.userId || row.source_content_sha256 !== plan.content_sha256)
      throw fail("CONFLICT", 409, "当前译稿不可提交");
    const progress = translationProgress(row.translations);
    if (progress.missing.length) throw fail("VALIDATION_FAILED", 400, `还有 ${progress.missing.length} 章英文译文待审改`);
    const appendices = appendixDeliveryProgress(row.translations, plan.content);
    if (!appendices.total || appendices.missing.length) throw fail("VALIDATION_FAILED", 400,
      `还有 ${appendices.missing.length} 项附表英文译文待审改`);
    const digest = translationSha(plan.content_sha256, row.translations);
    await client.query(
      `UPDATE monitoring_plan_bilingual SET status = 'IN_REVIEW', translation_sha256 = $2,
       submitted_at = now(), review_note = NULL WHERE id = $1`, [row.id, digest],
    );
    await audit(client, found.tenant_id, expert, "portal.monitoring_plan.translation.submit", plan.id,
      { projectId, bilingualId: row.id, sourceSha256: plan.content_sha256, translationSha256: digest, requestId });
    return { id: row.id, status: "IN_REVIEW", translationSha256: digest };
  }, options);
}

async function reviewMonitoringPlanBilingual(reviewer, { projectId, expectedSha256, decision, note, requestId = null } = {}, options = {}) {
  const reviewNote = String(note ?? "").trim();
  if (!["APPROVED", "RETURNED"].includes(decision) || reviewNote.length > 2000 || (decision === "RETURNED" && reviewNote.length < 5))
    throw fail("VALIDATION_FAILED", 400, "请选择复核结论；退回时请写明至少 5 字原因");
  return withTransaction(async (client) => {
    const found = await reviewerAssignment(client, reviewer, projectId);
    const plan = await sourcePlan(client, found.tenant_id, projectId);
    const row = (await client.query(
      `SELECT * FROM monitoring_plan_bilingual WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3
       ORDER BY prepared_at DESC, id DESC LIMIT 1 FOR UPDATE`,
      [found.tenant_id, projectId, plan.id],
    )).rows[0];
    if (!row || row.status !== "IN_REVIEW" || row.translation_sha256 !== expectedSha256
      || row.source_content_sha256 !== plan.content_sha256 || row.prepared_by === reviewer.userId
      || translationProgress(row.translations).missing.length
      || !appendixDeliveryProgress(row.translations, plan.content).total
      || appendixDeliveryProgress(row.translations, plan.content).missing.length
      || translationSha(plan.content_sha256, row.translations) !== row.translation_sha256)
      throw fail("CONFLICT", 409, "译稿或来源版本已变化，或复核人不是独立人员；请刷新核对");
    await client.query(
      `UPDATE monitoring_plan_bilingual SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4,
       translation_sha256 = $5 WHERE id = $1`,
      [row.id, decision === "APPROVED" ? "APPROVED" : "DRAFT", reviewer.userId, reviewNote || null,
        decision === "APPROVED" ? row.translation_sha256 : null],
    );
    await audit(client, found.tenant_id, reviewer,
      decision === "APPROVED" ? "portal.monitoring_plan.translation.approve" : "portal.monitoring_plan.translation.return",
      plan.id, { projectId, bilingualId: row.id, translationSha256: row.translation_sha256, note: reviewNote, requestId });
    return { id: row.id, status: decision === "APPROVED" ? "APPROVED" : "DRAFT" };
  }, options);
}

module.exports = { bilingualState, startMonitoringPlanBilingual, updateMonitoringPlanTranslation, updateMonitoringPlanAppendixTranslation,
  suggestMonitoringPlanTranslation, suggestMonitoringPlanAppendixTranslation, submitMonitoringPlanBilingual, reviewMonitoringPlanBilingual };
