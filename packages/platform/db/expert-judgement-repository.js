"use strict";

const { withClient, withTransaction } = require("./pool");
const { assignment, reviewerAssignment, samePersonReason } = require("./review-repository");
const { portalCbam } = require("./service-binding-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });
const clean = (value, min, max, message) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length < min || text.length > max) throw fail("VALIDATION_FAILED", 400, message);
  return text;
};
const audit = (client, tenantId, actor, action, entityType, entityId, payload) => client.query(
  `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
   VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
  [tenantId, actor.userId, actor.email || null, action, entityType, entityId, JSON.stringify(payload)],
);
const schemaReady = async (client) => (await client.query(
  `SELECT to_regclass('expert_material_questions') IS NOT NULL
      AND to_regclass('expert_material_events') IS NOT NULL
      AND to_regclass('cbam_default_path_proposals') IS NOT NULL
      AND to_regclass('cbam_default_path_reviews') IS NOT NULL AS ready`,
)).rows[0].ready;
const requireSchema = async (client) => {
  if (!await schemaReady(client)) throw fail("DEPENDENCY_UNAVAILABLE", 503, "专家逐项判断的数据表尚未就绪");
};

async function customer(client, session, projectId, roles) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(projectId || ""))) throw fail("VALIDATION_FAILED", 400, "项目标识不正确");
  const row = (await client.query(
    `SELECT p.tenant_id, m.roles FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     JOIN tenant_memberships m ON m.tenant_id = p.tenant_id AND m.user_id = $3
       AND m.is_active AND m.archived_at IS NULL AND m.roles && $4::text[]
     JOIN users u ON u.id = m.user_id AND u.is_active AND u.archived_at IS NULL
     WHERE p.id = $1 AND p.tenant_id = $2`,
    [projectId, session.tenantId, session.userId, roles],
  )).rows[0];
  if (!row) throw fail("RESOURCE_NOT_FOUND", 404, "项目不存在或当前账号无权处理");
  return row;
}

async function questionRows(client, tenantId, projectId) {
  const rows = (await client.query(
    `SELECT q.id, q.project_id, q.material_request_id, q.question, q.opened_name, q.created_at,
            r.payload->>'title' AS material_title, r.payload->>'facilityId' AS facility_id,
            r.payload->>'dataItemCode' AS data_item_code, r.payload->>'assigneeUserId' AS assignee_user_id
     FROM expert_material_questions q JOIN portal_project_records r ON r.id = q.material_request_id AND r.tenant_id = q.tenant_id
     WHERE q.tenant_id = $1 AND q.project_id = $2 ORDER BY q.created_at DESC, q.id DESC`, [tenantId, projectId],
  )).rows;
  if (!rows.length) return [];
  const events = (await client.query(
    `SELECT e.question_id, e.kind, e.text, e.evidence_id, e.actor_name, e.created_at
     FROM expert_material_events e JOIN expert_material_questions q ON q.id = e.question_id
     WHERE q.tenant_id = $1 AND q.project_id = $2 ORDER BY e.created_at, e.id`, [tenantId, projectId],
  )).rows;
  return rows.map((row) => {
    const history = events.filter((event) => event.question_id === row.id).map((event) => ({ kind: event.kind, text: event.text,
      evidenceId: event.evidence_id, actor: event.actor_name, at: event.created_at }));
    return { id: row.id, projectId: row.project_id, materialRequestId: row.material_request_id, materialTitle: row.material_title,
      facilityId: row.facility_id, dataItemCode: row.data_item_code, assigneeUserId: row.assignee_user_id,
      question: row.question, openedBy: row.opened_name, openedAt: row.created_at,
      status: history.some((event) => event.kind === "CLOSED") ? "CLOSED" : history.some((event) => event.kind === "ANSWER") ? "ANSWERED" : "OPEN",
      history };
  });
}

async function defaultPathRows(client, tenantId, projectId) {
  return (await client.query(
    `SELECT p.id, p.project_id, p.snapshot_id, p.estimate_sha256, p.product_record_id, p.facility_record_id,
            p.precursor_index, p.product_name, p.precursor_cn_code, p.precursor_supplier, p.reason,
            p.proposer_name, p.proposed_by, p.created_at, r.decision, r.note, r.reviewer_name,
            r.same_person_reason, r.created_at AS reviewed_at
     FROM cbam_default_path_proposals p LEFT JOIN cbam_default_path_reviews r ON r.proposal_id = p.id
     WHERE p.tenant_id = $1 AND p.project_id = $2 ORDER BY p.created_at DESC, p.id DESC`, [tenantId, projectId],
  )).rows.map((row) => ({ id: row.id, projectId: row.project_id, snapshotId: row.snapshot_id,
    estimateSha256: row.estimate_sha256, productRecordId: row.product_record_id, facilityRecordId: row.facility_record_id,
    precursorIndex: row.precursor_index, productName: row.product_name, precursorCnCode: row.precursor_cn_code,
    precursorSupplier: row.precursor_supplier, reason: row.reason, proposedBy: row.proposer_name, proposedAt: row.created_at,
    decision: row.decision || null, note: row.note || null, reviewedBy: row.reviewer_name || null,
    reviewedAt: row.reviewed_at || null, independentReview: row.decision ? !row.same_person_reason : null }));
}

async function expertJudgements(staff, projectId, options = {}) {
  return withClient(async (client) => {
    const found = await assignment(client, staff, projectId).catch(async (error) => {
      if (error.code !== "RESOURCE_NOT_FOUND" && error.code !== "CAPABILITY_FORBIDDEN") throw error;
      return reviewerAssignment(client, staff, projectId);
    });
    if (!await schemaReady(client)) return { materialRequests: [], questions: [], defaultPaths: [], judgementsReady: false };
    const materialRequests = (await client.query(
      `SELECT id, payload->>'title' AS title, payload->>'dataItemCode' AS data_item_code
       FROM portal_project_records WHERE tenant_id = $1 AND project_id = $2 AND kind = 'material_request'
         AND payload->>'dataItemCode' <> 'UNFILED_DOCUMENTS' ORDER BY payload->>'title'`, [found.tenant_id, projectId],
    )).rows.map((row) => ({ id: row.id, title: row.title, dataItemCode: row.data_item_code }));
    return { materialRequests, questions: await questionRows(client, found.tenant_id, projectId),
      defaultPaths: await defaultPathRows(client, found.tenant_id, projectId), judgementsReady: true };
  }, options);
}

async function portalExpertJudgements(session, options = {}) {
  if (!session?.userId || !session.tenantId || session.isDemo) return { questions: [], defaultPaths: [] };
  return withClient(async (client) => {
    if (!await schemaReady(client)) return { questions: [], defaultPaths: [], judgementsReady: false };
    const projects = (await client.query("SELECT id FROM portal_annual_projects WHERE tenant_id = $1", [session.tenantId])).rows;
    const questions = [];
    const defaultPaths = [];
    for (const project of projects) {
      const member = await customer(client, session, project.id, ["customer_admin", "customer_owner", "customer_approver", "customer_contrib"]);
      questions.push(...(await questionRows(client, session.tenantId, project.id)).filter((item) =>
        member.roles.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role)) || item.assigneeUserId === session.userId));
      if (member.roles.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role)))
        defaultPaths.push(...await defaultPathRows(client, session.tenantId, project.id));
    }
    return { questions, defaultPaths, judgementsReady: true };
  }, options);
}

async function askForMaterial(staff, { projectId, materialRequestId, question, requestId = null } = {}, options = {}) {
  const text = clean(question, 2, 2000, "请说明所需资料和用途（2–2000 字）");
  if (!UUID.test(String(materialRequestId || ""))) throw fail("VALIDATION_FAILED", 400, "请选择具体材料计划");
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    await requireSchema(client);
    const material = (await client.query(
      `SELECT 1 FROM portal_project_records WHERE id = $1 AND tenant_id = $2 AND project_id = $3
         AND kind = 'material_request' AND payload->>'dataItemCode' <> 'UNFILED_DOCUMENTS'`,
      [materialRequestId, found.tenant_id, projectId],
    )).rows[0];
    if (!material) throw fail("RESOURCE_NOT_FOUND", 404, "材料计划不属于该项目");
    const row = (await client.query(
      `INSERT INTO expert_material_questions (tenant_id, project_id, material_request_id, question, opened_by, opened_name)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [found.tenant_id, projectId, materialRequestId, text, staff.userId, staff.name || staff.email],
    )).rows[0];
    await audit(client, found.tenant_id, staff, "portal.expert.material.ask", "expert_material_question", row.id, { projectId, materialRequestId, requestId });
    return { id: row.id };
  }, options);
}

async function answerMaterialQuestion(session, { projectId, questionId, text, evidenceId = null, requestId = null } = {}, options = {}) {
  const reply = clean(text, 2, 2000, "请填写回复（2–2000 字）");
  if (!UUID.test(String(questionId || "")) || (evidenceId && !UUID.test(String(evidenceId)))) throw fail("VALIDATION_FAILED", 400, "问题或文件标识不正确");
  return withTransaction(async (client) => {
    const member = await customer(client, session, projectId, ["customer_admin", "customer_owner", "customer_contrib"]);
    await requireSchema(client);
    const question = (await client.query(
      `SELECT q.material_request_id, q.question, r.payload->>'assigneeUserId' AS assignee_user_id
       FROM expert_material_questions q JOIN portal_project_records r ON r.id = q.material_request_id AND r.tenant_id = q.tenant_id
       WHERE q.id = $1 AND q.tenant_id = $2 AND q.project_id = $3 FOR UPDATE OF q`, [questionId, member.tenant_id, projectId],
    )).rows[0];
    if (!question || !member.roles.some((role) => ["customer_admin", "customer_owner"].includes(role)) && question.assignee_user_id !== session.userId)
      throw fail("RESOURCE_NOT_FOUND", 404, "问题不存在或不属于你");
    if ((await client.query("SELECT 1 FROM expert_material_events WHERE question_id = $1 AND kind = 'CLOSED'", [questionId])).rowCount)
      throw fail("CONFLICT", 409, "问题已关闭");
    const projectEvidence = question.question.startsWith("【监测计划·第")
      && member.roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    if (evidenceId && !(await client.query(
      `SELECT 1 FROM portal_evidence e JOIN evidence_processing_jobs scan ON scan.evidence_id = e.id AND scan.stage = 'SCAN'
         AND scan.status = 'CLEAN' AND scan.source_sha256 = e.sha256
       WHERE e.id = $1 AND e.tenant_id = $2 AND e.status = 'STORED'
         AND (e.material_request_id = $3 OR ($4::boolean AND e.project_id = $5))
         AND NOT EXISTS (SELECT 1 FROM portal_evidence newer WHERE newer.supersedes_evidence_id = e.id AND newer.status = 'STORED')
         AND NOT EXISTS (SELECT 1 FROM evidence_voids voided WHERE voided.evidence_id = e.id)`,
      [evidenceId, member.tenant_id, question.material_request_id, projectEvidence, projectId],
    )).rowCount) throw fail("RESOURCE_NOT_FOUND", 404, "请选择本项目已通过安全检查的当前原件");
    const row = (await client.query(
      `INSERT INTO expert_material_events (tenant_id, question_id, kind, text, evidence_id, actor_user_id, actor_name)
       VALUES ($1,$2,'ANSWER',$3,$4,$5,$6) RETURNING id`,
      [member.tenant_id, questionId, reply, evidenceId, session.userId, session.name || session.email],
    )).rows[0];
    await audit(client, member.tenant_id, session, "portal.expert.material.answer", "expert_material_event", row.id, { projectId, questionId, evidenceId, requestId });
    return { id: row.id };
  }, options);
}

async function closeMaterialQuestion(staff, { projectId, questionId, text, requestId = null } = {}, options = {}) {
  const note = clean(text, 2, 2000, "请写明这一项的处理结论");
  if (!UUID.test(String(questionId || ""))) throw fail("VALIDATION_FAILED", 400, "问题标识不正确");
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    await requireSchema(client);
    const question = (await client.query(
      "SELECT id FROM expert_material_questions WHERE id = $1 AND tenant_id = $2 AND project_id = $3 FOR UPDATE", [questionId, found.tenant_id, projectId],
    )).rows[0];
    if (!question) throw fail("RESOURCE_NOT_FOUND", 404, "问题不属于该项目");
    const events = (await client.query("SELECT kind FROM expert_material_events WHERE question_id = $1", [questionId])).rows;
    if (!events.some((item) => item.kind === "ANSWER") || events.some((item) => item.kind === "CLOSED")) throw fail("CONFLICT", 409, "客户尚未回复或问题已关闭");
    const row = (await client.query(
      `INSERT INTO expert_material_events (tenant_id, question_id, kind, text, actor_user_id, actor_name)
       VALUES ($1,$2,'CLOSED',$3,$4,$5) RETURNING id`,
      [found.tenant_id, questionId, note, staff.userId, staff.name || staff.email],
    )).rows[0];
    await audit(client, found.tenant_id, staff, "portal.expert.material.close", "expert_material_event", row.id, { projectId, questionId, requestId });
    return { id: row.id };
  }, options);
}

const defaultLine = (state, productRecordId, facilityRecordId, precursorIndex) => state?.estimate?.products.find((item) =>
  item.productRecordId === productRecordId && item.facilityRecordId === facilityRecordId)?.precursors?.[precursorIndex];

async function proposeDefaultPath(staff, { projectId, snapshotId, estimateSha256, productRecordId, facilityRecordId, precursorIndex, reason, requestId = null } = {}, options = {}) {
  const note = clean(reason, 10, 2000, "请说明为何使用欧盟默认值（10–2000 字）");
  if (![snapshotId, productRecordId, facilityRecordId].every((id) => UUID.test(String(id || ""))) || !/^[0-9a-f]{64}$/.test(String(estimateSha256 || ""))
    || !Number.isInteger(precursorIndex) || precursorIndex < 0) throw fail("VALIDATION_FAILED", 400, "测算或前体标识不正确");
  return withTransaction(async (client) => {
    const found = await assignment(client, staff, projectId);
    await requireSchema(client);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const state = (await portalCbam({ userId: staff.userId, tenantId: found.tenant_id, isDemo: false })).find((item) => item.projectId === projectId);
    if (!state?.snapshots?.[0]?.current || state.snapshots[0].id !== snapshotId || state.estimate?.sha256 !== estimateSha256)
      throw fail("CONFLICT", 409, "快照或测算已变化，请刷新后重新判断");
    const product = state.estimate.products.find((item) => item.productRecordId === productRecordId && item.facilityRecordId === facilityRecordId);
    const line = defaultLine(state, productRecordId, facilityRecordId, precursorIndex);
    if (!line || line.source !== "EU_DEFAULT" || line.value === null) throw fail("VALIDATION_FAILED", 400, "这一项当前没有可使用的欧盟默认值");
    const previous = (await client.query(
      `SELECT p.id, r.decision FROM cbam_default_path_proposals p LEFT JOIN cbam_default_path_reviews r ON r.proposal_id = p.id
       WHERE p.project_id = $1 AND p.snapshot_id = $2 AND p.estimate_sha256 = $3 AND p.product_record_id = $4
         AND p.facility_record_id = $5 AND p.precursor_index = $6 ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
      [projectId, snapshotId, estimateSha256, productRecordId, facilityRecordId, precursorIndex],
    )).rows[0];
    if (previous && previous.decision !== "RETURNED") throw fail("CONFLICT", 409, "这一项已提交复核或已获通过");
    const row = (await client.query(
      `INSERT INTO cbam_default_path_proposals (tenant_id, project_id, snapshot_id, estimate_sha256, product_record_id,
         facility_record_id, precursor_index, product_name, precursor_cn_code, precursor_supplier, reason, proposed_by, proposer_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [found.tenant_id, projectId, snapshotId, estimateSha256, productRecordId, facilityRecordId, precursorIndex,
        product.name, line.cnCode, line.supplier || "未填供应商", note, staff.userId, staff.name || staff.email],
    )).rows[0];
    await audit(client, found.tenant_id, staff, "portal.cbam.default_path.propose", "cbam_default_path_proposal", row.id,
      { projectId, snapshotId, estimateSha256, productRecordId, facilityRecordId, precursorIndex, requestId });
    return { id: row.id };
  }, options);
}

async function reviewDefaultPath(staff, { projectId, proposalId, decision, note = null, samePersonReason: reason = null, requestId = null } = {}, options = {}) {
  if (!UUID.test(String(proposalId || "")) || !["APPROVED", "RETURNED"].includes(decision)) throw fail("VALIDATION_FAILED", 400, "默认值决定或复核结论不正确");
  const comment = clean(note ?? "", decision === "RETURNED" ? 2 : 0, 2000, "退回时请写明意见");
  return withTransaction(async (client) => {
    const found = await reviewerAssignment(client, staff, projectId);
    await requireSchema(client);
    await client.query("SELECT 1 FROM portal_annual_projects WHERE id = $1 FOR UPDATE", [projectId]);
    const proposal = (await client.query(
      `SELECT * FROM cbam_default_path_proposals WHERE id = $1 AND tenant_id = $2 AND project_id = $3`,
      [proposalId, found.tenant_id, projectId],
    )).rows[0];
    if (!proposal) throw fail("RESOURCE_NOT_FOUND", 404, "默认值决定不属于该项目");
    const state = (await portalCbam({ userId: staff.userId, tenantId: found.tenant_id, isDemo: false })).find((item) => item.projectId === projectId);
    const line = defaultLine(state, proposal.product_record_id, proposal.facility_record_id, proposal.precursor_index);
    if (!state?.snapshots?.[0]?.current || state.snapshots[0].id !== proposal.snapshot_id || state.estimate?.sha256 !== proposal.estimate_sha256
      || !line || line.source !== "EU_DEFAULT" || line.cnCode !== proposal.precursor_cn_code || (line.supplier || "未填供应商") !== proposal.precursor_supplier)
      throw fail("CONFLICT", 409, "这份判断对应的测算或前体已变化");
    const latest = (await client.query(
      `SELECT id FROM cbam_default_path_proposals WHERE project_id = $1 AND snapshot_id = $2 AND estimate_sha256 = $3
         AND product_record_id = $4 AND facility_record_id = $5 AND precursor_index = $6 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [projectId, proposal.snapshot_id, proposal.estimate_sha256, proposal.product_record_id, proposal.facility_record_id, proposal.precursor_index],
    )).rows[0];
    if (latest.id !== proposalId || (await client.query("SELECT 1 FROM cbam_default_path_reviews WHERE proposal_id = $1", [proposalId])).rowCount)
      throw fail("CONFLICT", 409, "这一项已有更新的判断或复核结论");
    const soloReason = samePersonReason(staff, { id: proposal.proposed_by }, reason);
    const row = (await client.query(
      `INSERT INTO cbam_default_path_reviews (tenant_id, proposal_id, decision, note, reviewer_user_id, reviewer_name, same_person_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [found.tenant_id, proposalId, decision, comment || null, staff.userId, staff.name || staff.email, soloReason],
    )).rows[0];
    await audit(client, found.tenant_id, staff, "portal.cbam.default_path.review", "cbam_default_path_review", row.id,
      { projectId, proposalId, decision, requestId });
    return { id: row.id };
  }, options);
}

module.exports = { expertJudgements, portalExpertJudgements, askForMaterial, answerMaterialQuestion, closeMaterialQuestion,
  proposeDefaultPath, reviewDefaultPath, defaultPathRows };
