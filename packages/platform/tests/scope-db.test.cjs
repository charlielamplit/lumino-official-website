const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { Client } = require("pg");

// Extraction workers claim jobs globally, so this file owns a database of its own.
const suffix = crypto.randomBytes(4).toString("hex");
const dbName = `lumino_scope_${suffix}`;
const baseUrl = process.env.DATABASE_URL;
const db = require("../db/index.js");
const { processParseJob } = require("../evidence-parse-job.js");
const { processExtractionJob } = require("../extraction-job.js");

const password = `Scope-${suffix}-2026!`;
const objects = new Map();
const store = { put: async (key, bytes) => { objects.set(key, Buffer.from(bytes)); }, get: async (key) => objects.get(key) };
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==", "base64");
const query = async (sql, values) => (await db.withClient((client) => client.query(sql, values))).rows;

async function admin(sql) {
  const client = new Client({ connectionString: baseUrl });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}

// Synthetic only: an export declaration, an outsourcing order and a bill of materials.
const DOC = [
  "出口货物报关单 2026-03-12 境内发货人 合成企业",
  "商品编号 7210490000 商品名称 热镀锌钢板 数量 180 吨 最终目的国 德国 境外收货人 NordWerk GmbH",
  "商品编号 7308909000 商品名称 钢结构支架 数量 50 吨 最终目的国 越南",
  "外发加工单 外协厂 丁镀锌厂 工序 热浸镀锌 产品 钢结构支架",
  "物料清单 钢结构支架 材料 热轧钢板 Q235 供应商 贸易商甲",
].join("\n");
const ITEMS = [
  { kind: "PRODUCT", name: "热镀锌钢板", nameRef: "L2", nameQuote: "商品名称 热镀锌钢板", code: "7210490000", codeRef: "L2", codeQuote: "商品编号 7210490000",
    destinationRef: "L2", destinationQuote: "最终目的国 德国", importerRef: "L2", importerQuote: "境外收货人 NordWerk GmbH" },
  { kind: "PRODUCT", name: "钢结构支架", nameRef: "L3", nameQuote: "商品名称 钢结构支架", code: "7308909000", codeRef: "L3", codeQuote: "商品编号 7308909000",
    destinationRef: "L3", destinationQuote: "最终目的国 越南" },
  { kind: "OUTSOURCED", name: "热浸镀锌", nameRef: "L4", nameQuote: "工序 热浸镀锌", contractorRef: "L4", contractorQuote: "丁镀锌厂", productRef: "L4", productQuote: "产品 钢结构支架" },
  { kind: "PRECURSOR", name: "热轧钢板 Q235", nameRef: "L5", nameQuote: "材料 热轧钢板 Q235", supplierRef: "L5", supplierQuote: "贸易商甲", productRef: "L5", productQuote: "钢结构支架" },
];
const extractor = (slug, respond, version = "scope-1") => ({ version, provider: "stub", model: "stub", tenants: [slug],
  locate: async (segments) => ({ payload: await respond(segments), usage: null }) });

async function tenant(slug) {
  const account = await db.provisionPortalAccount({ email: `${slug}-${suffix}@example.com`, password, name: "协调人", tenantSlug: `${slug}-${suffix}`, tenantName: slug });
  const session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const facility = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility", record: { name: "一厂", location: "上海" } });
  // No product and no production link yet: scope documents come first.
  const requestId = (await db.createPortalMaterialRequest(session, { projectId: project.id, facilityId: facility.id, dataItemCode: "SCOPE_DOCUMENTS" })).record.id;
  return { session, project, facility, requestId, slug: account.tenant.slug };
}

// Each upload is a distinct file: the same content twice is refused (trailing newlines are ignored when read).
let uploads = 0;
const unique = (content) => (typeof content === "string" ? `${content}${"\n".repeat(++uploads)}` : content);
async function upload(who, content = DOC, declared = "CUSTOMS_EXPORT") {
  const bytes = Buffer.from(unique(content));
  const reserved = await db.reservePortalEvidence(who.session, { materialRequestId: who.requestId, filename: "scope.txt",
    mediaType: "text/plain; charset=utf-8", byteLength: bytes.length, sha256: sha(bytes), declaredDocumentType: declared });
  objects.set(reserved.objectKey, bytes);
  await db.setPortalEvidenceStatus(who.session, reserved.id, "STORED");
  const job = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status: "CLEAN" });
  assert.equal((await processParseJob(db, store)).status, "SUCCEEDED");
  return reserved;
}

async function uploadBoundaryDiagram(who) {
  const reserved = await db.reservePortalEvidence(who.session, { materialRequestId: who.requestId,
    filename: "controlled-boundary.png", mediaType: "image/png", byteLength: tinyPng.length, sha256: sha(tinyPng) });
  objects.set(reserved.objectKey, tinyPng);
  await db.setPortalEvidenceStatus(who.session, reserved.id, "STORED");
  const job = await db.claimEvidenceScanJob();
  await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status: "CLEAN" });
  // Drain this diagram's parse job so later document fixtures claim their own jobs.
  await processParseJob(db, store);
  return reserved.id;
}

async function propose(who, items = ITEMS) {
  const file = await upload(who);
  const result = await processExtractionJob(db, store, extractor(who.slug, () => ({ items })));
  assert.equal(result.status, "SUCCEEDED", result.errorCode);
  return (await db.listScopeCandidates(who.session)).filter((item) => item.evidenceId === file.id);
}

const decide = (who, candidate, decision, extra = {}) => db.decideScopeCandidate(who.session, { candidateId: candidate.id, expectedRevision: candidate.revision, decision, ...extra });
const records = async (who, kind) => (await db.portalWorkspace(who.session)).records.filter((record) => record.kind === kind);

test.before(async () => {
  await admin(`CREATE DATABASE "${dbName}"`);
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
  process.env.LEADS_STORE = "postgres";
  await db.migrate();
});

test.after(async () => {
  await db.closePool();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
});

test("scope documents become candidates with quoted sources and catalogue codes", async () => {
  const who = await tenant("read");
  const candidates = await propose(who);
  const byName = new Map(candidates.map((item) => [item.proposal.name, item]));
  const galvanized = byName.get("热镀锌钢板");
  assert.equal(galvanized.kind, "PRODUCT");
  assert.equal(galvanized.proposal.suggestedCn, "72104900");
  assert.equal(galvanized.proposal.importer, "境外收货人 NordWerk GmbH");
  assert.deepEqual(galvanized.flags, []);
  assert.equal(galvanized.sourceLocators.code.quote, "商品编号 7210490000");
  const bracket = byName.get("钢结构支架");
  // Three catalogue codes share 730890; the person chooses, and Viet Nam is not the EU.
  assert.deepEqual(bracket.proposal.cnOptions, ["73089051", "73089059", "73089098"]);
  assert.equal(bracket.proposal.suggestedCn, null);
  assert.deepEqual(bracket.flags, ["NOT_EU_DESTINATION"]);
  assert.equal(byName.get("热浸镀锌").proposal.step, "GALVANIZING");
  assert.equal(byName.get("热轧钢板 Q235").proposal.supplier, "贸易商甲");
  assert.deepEqual(await records(who, "product"), []);
});

test("accepting writes through the form rules; a decided candidate cannot be decided again", async () => {
  const who = await tenant("accept");
  const candidates = await propose(who);
  const find = (name) => candidates.find((item) => item.proposal.name === name);
  await assert.rejects(decide(who, find("热镀锌钢板"), "accept", { choice: { cnCode: "99999999" } }), { code: "VALIDATION_FAILED" });
  const accepted = await decide(who, find("热镀锌钢板"), "accept", { choice: { cnCode: "72104900" } });
  assert.equal(accepted.record.cnCode, "72104900");
  await assert.rejects(decide(who, find("热镀锌钢板"), "reject"), { code: "CONFLICT" });
  const bracket = (await decide(who, find("钢结构支架"), "accept", { choice: { cnCode: "73089098" } })).record;

  // A precursor goes onto a chosen product; an outsourced step needs a production link.
  await decide(who, find("热轧钢板 Q235"), "accept", { choice: { productRecordId: bracket.id, cnCode: "72085120", supplier: "贸易商甲", country: "中国" } });
  assert.equal((await records(who, "product")).find((item) => item.id === bracket.id).precursors[0].supplier, "贸易商甲");
  await assert.rejects(decide(who, find("热浸镀锌"), "accept", { choice: { linkId: bracket.id } }), { code: "RESOURCE_NOT_FOUND" });
  const link = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: bracket.id, facilityId: who.facility.id } });
  await decide(who, find("热浸镀锌"), "accept", { choice: { linkId: link.id, energy: "NATURAL_GAS" } });
  assert.deepEqual((await records(who, "production_link"))[0].outsourced, [{ step: "GALVANIZING", contractor: "丁镀锌厂", energy: "NATURAL_GAS" }]);

  const listed = await db.listScopeCandidates(who.session);
  assert.ok(listed.every((item) => item.status === "ACCEPTED" && item.decidedBy === "协调人" && item.appliedRecordId));
  const audit = await query("SELECT action FROM audit_events WHERE entity_type = 'scope_candidate' AND tenant_id = $1", [who.session.tenantId]);
  assert.equal(audit.filter((row) => row.action === "portal.scope.candidate.accept").length, 4);
});

test("only editors decide, and other tenants see nothing", async () => {
  const who = await tenant("roles");
  const [candidate] = await propose(who);
  const email = `contrib-${suffix}@example.com`;
  const account = await db.provisionPortalAccount({ email, password, name: "资料员", tenantSlug: `tmp-${suffix}`, tenantName: "临时" });
  await query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3)", [who.session.tenantId, account.user.id, ["customer_contrib"]]);
  await assert.rejects(decide({ session: { ...who.session, userId: account.user.id, email } }, candidate, "reject"), { code: "RESOURCE_NOT_FOUND" });
  const stranger = await tenant("stranger");
  assert.deepEqual(await db.listScopeCandidates(stranger.session), []);
  await assert.rejects(decide(stranger, candidate, "reject"), { code: "RESOURCE_NOT_FOUND" });
  const rejected = await decide(who, candidate, "reject", { note: "转口贸易，不是本厂生产" });
  assert.equal(rejected.status, "REJECTED");
});

test("an unquoted answer is left for a person, and scope files never carry quantities", async () => {
  const who = await tenant("strict");
  const file = await upload(who);
  const forged = [{ ...ITEMS[0], codeQuote: "商品编号 7210490099", code: "7210490099" }];
  const result = await processExtractionJob(db, store, extractor(who.slug, () => ({ items: forged })));
  assert.deepEqual([result.status, result.errorCode], ["NEEDS_MANUAL_REVIEW", "SOURCE_MISMATCH"]);
  assert.deepEqual(await db.listScopeCandidates(who.session), []);
  await assert.rejects(db.enterManualUsage(who.session, { evidenceId: file.id, value: "180", unit: "t", periodStart: "2026-03-12", periodEnd: "2026-03-12", sourceNote: "第 2 行" }),
    { code: "RESOURCE_NOT_FOUND" });
});

test("a new reading replaces open candidates, but a decided file is not read again", async () => {
  const who = await tenant("again");
  const [first] = await propose(who);
  const rerun = await processExtractionJob(db, store, extractor(who.slug, () => ({ items: ITEMS }), "scope-2"));
  assert.equal(rerun.status, "SUCCEEDED");
  const listed = await db.listScopeCandidates(who.session);
  assert.equal(listed.length, ITEMS.length);
  assert.ok(!listed.some((item) => item.id === first.id));
  await decide(who, listed[0], "reject");
  assert.equal(await processExtractionJob(db, store, extractor(who.slug, () => ({ items: ITEMS }), "scope-3")), null);
});

test("the scope is confirmed by name, only when complete, and again after any change", async () => {
  const who = await tenant("confirm");
  const state = async () => (await db.portalScope(who.session)).find((item) => item.projectId === who.project.id);
  const confirm = (extra = {}) => db.confirmScope(who.session, { projectId: who.project.id, ...extra });
  const candidates = await propose(who);
  let current = await state();
  assert.deepEqual(current.blockers.map((item) => item.code), ["NO_PRODUCTS", "CANDIDATES_OPEN"]);
  await assert.rejects(confirm({ expectedSha256: current.sha256 }), { code: "VALIDATION_FAILED" });

  const find = (name) => candidates.find((item) => item.proposal.name === name);
  const product = (await decide(who, find("热镀锌钢板"), "accept", { choice: { cnCode: "72104900" } })).record;
  for (const name of ["钢结构支架", "热浸镀锌", "热轧钢板 Q235"]) await decide(who, find(name), "reject");
  current = await state();
  assert.deepEqual(current.blockers.map((item) => item.code), ["PRODUCT_UNLINKED", "PRECURSORS_MISSING"]);

  await db.updatePortalProjectRecord(who.session, { recordId: product.id, kind: "product",
    record: { name: product.name, cnCode: product.cnCode, precursors: [{ cnCode: "72085120", sourcing: "PURCHASED", supplier: "贸易商甲", country: "中国" }] } });
  const link = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: product.id, facilityId: who.facility.id } });
  assert.deepEqual((await state()).blockers.map((item) => item.code), ["OUTSOURCING_UNDECLARED"]);
  await db.updatePortalProjectRecord(who.session, { recordId: link.id, kind: "production_link", record: { productId: product.id, facilityId: who.facility.id, outsourced: [] } });
  current = await state();
  assert.deepEqual([current.blockers, current.confirmation], [[], null]);

  // A contributor cannot confirm; a stale view is refused; the confirmer is recorded.
  const email = `confirm-contrib-${suffix}@example.com`;
  const account = await db.provisionPortalAccount({ email, password, name: "资料员", tenantSlug: `tmp2-${suffix}`, tenantName: "临时" });
  await query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3)", [who.session.tenantId, account.user.id, ["customer_contrib"]]);
  await assert.rejects(db.confirmScope({ ...who.session, userId: account.user.id, email }, { projectId: who.project.id, expectedSha256: current.sha256 }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(confirm({ expectedSha256: "0".repeat(64) }), { code: "CONFLICT" });
  assert.equal((await confirm({ expectedSha256: current.sha256, note: "按 2026 年报关单核对" })).revision, 1);
  assert.deepEqual(await state().then((item) => [item.confirmation.revision, item.confirmation.confirmedBy, item.confirmation.current]), [1, "协调人", true]);
  await assert.rejects(confirm({ expectedSha256: current.sha256 }), { code: "CONFLICT" });

  // Any change to the scope makes the confirmation outdated until it is confirmed again.
  await db.updatePortalProjectRecord(who.session, { recordId: link.id, kind: "production_link", record: { productId: product.id, facilityId: who.facility.id,
    outsourced: [{ step: "GALVANIZING", contractor: "丁镀锌厂", energy: "NATURAL_GAS" }] } });
  current = await state();
  assert.equal(current.confirmation.current, false);
  assert.equal((await confirm({ expectedSha256: current.sha256 })).revision, 2);
  const stored = await query("SELECT content FROM scope_confirmations WHERE project_id = $1 ORDER BY revision", [who.project.id]);
  assert.deepEqual(stored.map((row) => row.content.links[0].outsourced.length), [0, 1]);
  assert.equal((await query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'portal.scope.confirm' AND tenant_id = $1", [who.session.tenantId]))[0].n, 2);
});

test("monitoring plan: drafted from the confirmed scope, published, signed by the customer, and signing creates material plans", async () => {
  const who = await tenant("plan");
  const product = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "product",
    record: { name: "热镀锌钢板", cnCode: "72104900", precursors: [
      { cnCode: "72085120", sourcing: "PURCHASED", supplier: "贸易商甲", country: "中国" },
      { cnCode: "72085120", sourcing: "PURCHASED", supplier: "贸易商乙", country: "中国" }] } });
  const link = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link", record: { productId: product.id, facilityId: who.facility.id } });
  await db.updatePortalProjectRecord(who.session, { recordId: link.id, kind: "production_link", record: { productId: product.id, facilityId: who.facility.id,
    outsourced: [{ step: "GALVANIZING", contractor: "丁镀锌厂", energy: "NATURAL_GAS" }] } });
  const scopeNow = async () => (await db.portalScope(who.session)).find((item) => item.projectId === who.project.id);
  const staffPassword = `Plan-${suffix}-2026!`;
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `plan-${suffix}@lumino.tech:${staffPassword}:expert:林一帆,review-plan-${suffix}@lumino.tech:${staffPassword}:reviewer:复核员`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
  const expert = await db.resolveExpertSession((await db.authenticateStaff({ email: `plan-${suffix}@lumino.tech`, password: staffPassword })).token);
  const reviewer = await db.resolveExpertSession((await db.authenticateStaff({ email: `review-plan-${suffix}@lumino.tech`, password: staffPassword })).token);
  await db.assignExpert({ staffEmail: `plan-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  const projectId = who.project.id;
  await query(`INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by)
    SELECT tenant_id, id, $2, 'REVIEWER', '测试' FROM portal_annual_projects WHERE id = $1`, [projectId, reviewer.userId]);
  const customerView = async () => (await db.portalMonitoringPlan(who.session)).find((item) => item.projectId === projectId);
  const confirmControls = async () => {
    const controls = (await db.expertMonitoringPlan(expert, projectId)).latest.content.sections.find((section) => section.id === "controls").items;
    assert.equal(controls.length, 8, "one facility has the eight control categories");
    for (const control of controls) {
      const saved = await db.updateMonitoringPlanControl(expert, { projectId, key: control.key, applicability: "APPLICABLE",
        procedure: `按本厂流程核对${control.title}及异常记录`, frequency: "按实际程序及异常触发", ownerRole: "企业数据管理员",
        record: `${control.title}台账及原始证据` });
      assert.equal(saved.reviewed, true);
    }
  };
  const confirmAnnex = async (diagramEvidenceId, skipped = []) => {
    const annex = (await db.expertMonitoringPlan(expert, projectId)).latest.content.sections.find((section) => section.id === "annex").items;
    assert.equal(annex.length, 22);
    for (const item of annex.filter((row) => row.number !== 1 && !skipped.includes(row.number))) {
      await db.updateMonitoringPlanAnnex(expert, { projectId, number: item.number,
        applicability: item.conditional ? "NOT_APPLICABLE" : "APPLICABLE",
        chineseText: "企业与复核人员已核对本项目实际监测方法、数据来源、生产边界和原始记录，并确认本章适用性。",
        basis: "Site-specific reviewed decision", evidence: "Original record E-01",
        diagramEvidenceId: item.number === 13 ? diagramEvidenceId : "" });
    }
  };
  const confirmDataMethods = async () => {
    const methods = (await db.expertMonitoringPlan(expert, projectId)).latest.content.sections.find((section) => section.id === "data").items;
    for (const item of methods) {
      await db.updateMonitoringPlanItem(expert, { projectId, key: item.key,
        owner: item.owner || "数据管理员", source: item.source || `${item.title}原始台账`,
        check: item.check || "按期间与对应原件交叉核对差异" });
    }
  };
  // No plan before the scope is confirmed.
  await assert.rejects(db.draftMonitoringPlan(expert, { projectId }), { code: "VALIDATION_FAILED" });
  const reviewerWithoutPlan = await db.expertMonitoringPlan(reviewer, projectId);
  assert.equal(reviewerWithoutPlan.latest, null);
  assert.deepEqual(reviewerWithoutPlan.reviewerSuggestions, []);
  await db.confirmScope(who.session, { projectId, expectedSha256: (await scopeNow()).sha256 });
  assert.equal((await db.draftMonitoringPlan(expert, { projectId })).created, true);
  assert.equal((await db.draftMonitoringPlan(expert, { projectId })).created, false);
  const expertDraft = await db.expertMonitoringPlan(expert, projectId);
  assert.equal(expertDraft.templateSuggestions.length, 21);
  assert.match(expertDraft.templateSuggestions.find((item) => item.number === 14).facts.join(" "), /贸易商甲/);
  let plan = expertDraft.latest;
  assert.equal(plan.chapterReview[2].canAccept, false);
  assert.match(plan.chapterReview[2].blockers.join("；"), /保存中文正式正文/);
  const customerDraft = await customerView();
  assert.equal(customerDraft.published, null);
  assert.equal(customerDraft.preview.status, "DRAFT");
  assert.equal(customerDraft.preview.content.sections.find((section) => section.id === "annex").items[1].paragraphCandidateIds, undefined);
  assert.equal(customerDraft.preview.templateSuggestions, undefined);
  assert.equal(customerDraft.candidatePreviews.length, 21, "customer can read clearly labelled Chinese templates before formal chapters exist");
  assert.equal(customerDraft.candidatePreviews.find((item) => item.number === 4).source, "TEMPLATE");
  const savedRoles = (await query("SELECT roles FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2",
    [who.session.tenantId, who.session.userId]))[0].roles;
  await query("UPDATE tenant_memberships SET roles = ARRAY['customer_contrib'] WHERE tenant_id = $1 AND user_id = $2",
    [who.session.tenantId, who.session.userId]);
  try {
    assert.equal((await customerView()).preview, null, "scoped contributors do not receive the working draft");
    assert.deepEqual((await customerView()).candidatePreviews, [], "scoped contributors do not receive draft candidates");
  }
  finally { await query("UPDATE tenant_memberships SET roles = $3::text[] WHERE tenant_id = $1 AND user_id = $2",
    [who.session.tenantId, who.session.userId, savedRoles]); }
  const items = plan.content.sections.find((section) => section.id === "data").items;
  for (const code of ["OUTSOURCED_MOVEMENT", "OUTSOURCED_GAS_NM3", "RAW_RECEIPT", "PRECURSOR_T", "RAW_BALANCE",
    "PRODUCTION_T", "FINISHED_MOVEMENT", "PRECURSOR_SEE", "ELECTRICITY_FLOW"]) assert.ok(items.some((item) => item.dataItemCode === code), code);
  assert.ok(items.filter((item) => ["RAW_RECEIPT", "RAW_BALANCE", "FINISHED_MOVEMENT", "OUTSOURCED_MOVEMENT", "ELECTRICITY_FLOW"].includes(item.dataItemCode))
    .every((item) => item.request === true), "source and reconciliation originals need collection tasks distinct from quantity requests");
  assert.equal(plan.content.version, 3);
  await assert.rejects(db.publishMonitoringPlan(expert, { projectId }), { code: "VALIDATION_FAILED", message: /控制体系/ });
  assert.equal((await customerView()).preview.status, "DRAFT", "saved work remains visible as a read-only working draft");

  const submissionSource = await upload(who);
  await query("UPDATE tenants SET agent_enabled = true WHERE id = $1", [who.session.tenantId]);
  const manifest = await db.prepareMonitoringPlanSourceManifest(expert, { projectId });
  const agentJob = (await query(`INSERT INTO monitoring_plan_agent_jobs
    (tenant_id, project_id, plan_id, source_manifest_id, topic_number, prompt_version, provider, model, status, created_by, draft_suggestion)
    VALUES ($1,$2,$3,$4,2,'test-review-1','stub','stub','SUCCEEDED',$5,
      '{"kind":"ASSISTED","chineseText":"依据当前原件形成的装置与生产工艺中文初稿。","basis":"待专家核实"}'::jsonb) RETURNING id`,
  [who.session.tenantId, projectId, plan.id, manifest.id, expert.userId]))[0];
  const sourcedDraft = (await customerView()).candidatePreviews.find((item) => item.number === 2);
  assert.equal(sourcedDraft.source, "ASSISTED");
  assert.match(sourcedDraft.chineseText, /依据当前原件形成/);
  assert.equal(sourcedDraft.model, undefined, "customer projection excludes provider internals");
  await assert.rejects(db.reviewMonitoringPlanAgentJob(reviewer, { projectId, jobId: agentJob.id, decision: "ACCEPTED" }),
    { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(db.reviewMonitoringPlanAgentJob(expert, { projectId, jobId: agentJob.id, decision: "DISCARDED" }),
    { code: "VALIDATION_FAILED" });
  await db.reviewMonitoringPlanAgentJob(expert, { projectId, jobId: agentJob.id, decision: "ACCEPTED", note: "已核对来源" });
  assert.deepEqual((await db.expertMonitoringPlan(expert, projectId)).agentJobs[0].review.decision, "ACCEPTED");
  assert.equal((await db.expertMonitoringPlan(expert, projectId)).agentJobs[0].current, true);
  const reviewerPreview = await db.expertMonitoringPlan(reviewer, projectId);
  assert.equal(reviewerPreview.agentJobs.length, 0, "reviewer cannot access the preparer's raw Agent jobs");
  assert.match(reviewerPreview.reviewerSuggestions[0].chineseText, /依据当前原件形成/,
    "assigned reviewer can read the current draft candidate before formal submission");
  assert.deepEqual(reviewerPreview.reviewerSuggestions[0].candidates, [], "raw candidate quotes remain preparer-only");

  await query(`INSERT INTO monitoring_plan_agent_jobs
    (tenant_id, project_id, plan_id, source_manifest_id, topic_number, prompt_version, provider, model,
      status, questions, draft_suggestion, created_by)
    VALUES ($1,$2,$3,$4,5,'test-working-draft-1','stub','stub','NEEDS_SOURCE_REVIEW',$5::jsonb,$6::jsonb,$7)`,
  [who.session.tenantId, projectId, plan.id, manifest.id,
    JSON.stringify(["请核对是否存在非 CBAM 商品。"]),
    JSON.stringify({ kind: "TEMPLATE_ONLY", chineseText: "本项目当前登记了两条钢铁商品路线。企业仍需确认是否存在其他装置产出、采购转售及非 CBAM 商品，并提供完整清单和排除依据。", basis: "当前已确认商品范围；完整商品台账待核。" }), expert.userId]);
  const staged = await db.stageMonitoringPlanCandidates(expert, { projectId });
  assert.deepEqual(staged.staged.map((row) => row.number), [5]);
  assert.equal(staged.stagedControls.length, 8, "all blank facility controls are saved as proposals in one operation");
  const workingControls = (await db.expertMonitoringPlan(expert, projectId)).latest.content.sections
    .find((section) => section.id === "controls").items;
  assert.ok(workingControls.every((item) => item.applicability === "UNDECIDED" && !item.reviewed
    && item.procedure.includes("[[实际做法待企业核对]]")), "control proposals cannot become reviewed facts");
  await assert.rejects(db.publishMonitoringPlan(expert, { projectId }),
    { code: "VALIDATION_FAILED", message: /控制体系 8 项待核（其中 8 项已有待核建议）/ },
    "saved suggestions still block a submission that claims actual control procedures");
  const workingFive = (await db.expertMonitoringPlan(expert, projectId)).latest.content.sections
    .find((section) => section.id === "annex").items.find((item) => item.number === 5);
  assert.match(workingFive.chineseText, /\[\[待核：请核对是否存在非 CBAM 商品/);
  assert.equal(workingFive.evidence, "", "a template cannot invent source evidence");
  assert.match((await db.expertMonitoringPlan(expert, projectId)).latest.chapterReview[5].blockers.join("；"), /请核对是否存在非 CBAM 商品/);
  assert.equal((await db.stageMonitoringPlanCandidates(expert, { projectId })).staged.length, 0,
    "batch staging leaves an existing working draft untouched");
  assert.equal((await db.stageMonitoringPlanCandidates(expert, { projectId })).stagedControls.length, 0,
    "batch staging leaves existing control proposals untouched");

  const originalOwner = items.find((item) => item.dataItemCode === "PRODUCTION_T").owner;
  await db.updateMonitoringPlanItem(expert, { projectId, key: `${who.facility.id}|PRODUCTION_T`, owner: "生产部 · 李工", frequency: "ANNUAL",
    source: "生产系统逐批合格品记录", check: "与成品入库、出库及库存变化核对" });
  assert.equal((await db.expertMonitoringPlan(expert, projectId)).agentJobs[0].current, true,
    "editing an unrelated method does not invalidate fixed source evidence");
  assert.equal((await customerView()).candidatePreviews.find((item) => item.number === 2).source, "ASSISTED",
    "the source-backed candidate remains available after an unrelated plan edit");
  await confirmControls();
  await assert.rejects(db.publishMonitoringPlan(expert, { projectId }), { code: "VALIDATION_FAILED", message: /正式计划尚有/ });
  const diagramEvidenceId = await uploadBoundaryDiagram(who);
  await confirmDataMethods();
  const incompleteReview = await db.updateMonitoringPlanAnnex(expert, { projectId, number: 2, accept: true,
    chineseText: "已核对本项目设施和生产活动，按照年度范围记录设施、产品、工序及能源使用边界，原始记录由企业逐项核对。",
    basis: "已核对年度范围和生产记录", evidence: "" });
  assert.equal(incompleteReview.accepted, false, "one action saves a working draft without approving missing evidence");
  assert.match(incompleteReview.blockers.join("；"), /证据编号/);
  await confirmAnnex(diagramEvidenceId, [3]);
  const acceptedReview = await db.updateMonitoringPlanAnnex(expert, { projectId, number: 2, accept: true,
    chineseText: "企业与复核人员已核对本项目实际监测方法、数据来源、生产边界和原始记录，并确认本章适用性。",
    basis: "Site-specific reviewed decision", evidence: "Original record E-01" });
  assert.equal(acceptedReview.accepted, true, "a complete chapter is saved and approved in one action");
  assert.match((await customerView()).preview.content.sections.find((section) => section.id === "annex").items[1].chineseText,
    /企业与复核人员已核对/);
  const submissionManifest = await db.prepareMonitoringPlanSourceManifest(expert, { projectId });
  const submissionDerivative = (await query("SELECT id FROM evidence_derivatives WHERE evidence_id = $1 ORDER BY created_at DESC LIMIT 1",
    [submissionSource.id]))[0];
  const submissionJob = (await query(`INSERT INTO monitoring_plan_agent_jobs
    (tenant_id, project_id, plan_id, source_manifest_id, topic_number, prompt_version, provider, model,
      status, created_by, draft_suggestion)
    VALUES ($1,$2,$3,$4,3,'test-submit-1','stub','stub','SUCCEEDED',$5,$6::jsonb) RETURNING id`,
  [who.session.tenantId, projectId, plan.id, submissionManifest.id, expert.userId,
    JSON.stringify({ kind: "SOURCE_BACKED_DRAFT", chineseText: "本项目钢板产品的 CN 编码、生产设施和功能单位依据年度产品清单及生产记录分别登记，并按产品路线核对合格产量。",
      basis: "已核对年度产品清单和生产记录" })]))[0];
  await query(`INSERT INTO monitoring_plan_agent_candidates
    (tenant_id, project_id, plan_id, job_id, topic_number, fact, quote, evidence_id, derivative_id, source_ref, locator)
    VALUES ($1,$2,$3,$4,3,'产品记录对应年度范围','年度产品清单与生产记录已核对',$5,$6,'L1','{}'::jsonb)`,
  [who.session.tenantId, projectId, plan.id, submissionJob.id, submissionSource.id, submissionDerivative.id]);
  const verification = await db.askForMaterial(expert, { projectId, materialRequestId: who.requestId,
    question: `【监测计划·第${plan.revision}版·02章】请确认一厂主要设备与计量点。` });
  await assert.rejects(db.publishMonitoringPlan(expert, { projectId }), { code: "VALIDATION_FAILED", message: /企业核实问题/ });
  await db.answerMaterialQuestion(who.session, { projectId, questionId: verification.id, text: "已核对设备与计量点，详见范围原件。" });
  await assert.rejects(db.publishMonitoringPlan(expert, { projectId }), { code: "VALIDATION_FAILED", message: /企业核实问题/ });
  await db.closeMaterialQuestion(expert, { projectId, questionId: verification.id, text: "已核对企业答复与当前范围原件。" });
  await db.publishMonitoringPlan(expert, { projectId });
  let pending = (await db.expertMonitoringPlan(reviewer, projectId)).latest;
  assert.equal(pending.status, "IN_REVIEW");
  assert.equal(pending.expertReviewReadiness.done, pending.expertReviewReadiness.total,
    "one whole-plan submission confirms every complete chapter and its related methods, controls and ledgers");
  assert.match(pending.content.sections.find((section) => section.id === "annex").items.find((item) => item.number === 3).chineseText,
    /产品路线核对合格产量/, "a current source-backed candidate is adopted without a per-chapter save");
  const submissionAudit = (await query(`SELECT payload FROM audit_events WHERE entity_id = $1
    AND action = 'portal.monitoring_plan.submit_review' ORDER BY created_at DESC LIMIT 1`, [pending.id]))[0];
  assert.deepEqual(submissionAudit.payload.adoptedAgentChapters, [{ number: 3, jobId: submissionJob.id }]);
  assert.equal((await customerView()).preview.status, "IN_REVIEW");
  assert.equal((await customerView()).published, null, "unreviewed plans stay private");
  await assert.rejects(db.reviewMonitoringPlan(expert, { projectId, planId: pending.id, expectedSha256: pending.contentSha256,
    decision: "APPROVED" }), { code: "CAPABILITY_FORBIDDEN" });
  await query(`INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by)
    SELECT tenant_id, id, $2, 'REVIEWER', '测试' FROM portal_annual_projects WHERE id = $1`, [projectId, expert.userId]);
  const dualRolePreparer = { ...expert, roles: [...expert.roles, "reviewer"] };
  await assert.rejects(db.reviewMonitoringPlan(dualRolePreparer, { projectId, planId: pending.id,
    expectedSha256: pending.contentSha256, decision: "APPROVED", samePersonReason: "已说明兼任原因" }),
  { code: "CAPABILITY_FORBIDDEN", message: /不同人员独立复核/ });
  await assert.rejects(db.reviewMonitoringPlan(reviewer, { projectId, planId: pending.id, expectedSha256: pending.contentSha256,
    decision: "RETURNED" }), { code: "VALIDATION_FAILED" });
  await db.reviewMonitoringPlan(reviewer, { projectId, planId: pending.id, expectedSha256: pending.contentSha256,
    decision: "RETURNED", note: "补充产量方法的证据来源" });
  assert.equal((await customerView()).published, null, "returned plans do not reach the customer");
  // A reassigned preparer can resubmit a returned draft; the review must use
  // the submitter's identity, not the person who first created the draft.
  await query("UPDATE monitoring_plans SET prepared_by = $2 WHERE id = $1", [pending.id, reviewer.userId]);
  await db.updateMonitoringPlanItem(expert, { projectId, key: `${who.facility.id}|PRODUCTION_T`, note: "以生产台账为依据" });
  await db.publishMonitoringPlan(expert, { projectId });
  pending = (await db.expertMonitoringPlan(reviewer, projectId)).latest;
  assert.equal(pending.preparedBy, "林一帆");
  await db.reviewMonitoringPlan(reviewer, { projectId, planId: pending.id, expectedSha256: pending.contentSha256, decision: "APPROVED" });
  plan = (await customerView()).published;
  assert.equal(plan.status, "PUBLISHED");
  assert.equal((await customerView()).preview, null);
  const firstPublishedId = plan.id;
  assert.deepEqual([plan.reviewedBy, plan.independentReview], ["复核员", true]);
  await assert.rejects(query("UPDATE monitoring_plans SET content = '{}' WHERE id = $1", [plan.id]), /immutable/);
  const publicState = await customerView();
  assert.deepEqual(publicState.revisions.map((row) => row.revision), [1]);
  const [itemEdit] = await query(`SELECT payload FROM audit_events WHERE entity_id = $1
    AND action = 'portal.monitoring_plan.edit' AND payload->'after'->>'owner' = $2 LIMIT 1`,
  [plan.id, "生产部 · 李工"]);
  assert.ok(itemEdit, "the original expert edit remains in the full audit trail");
  assert.deepEqual([itemEdit.payload.before.owner, itemEdit.payload.after.owner], [originalOwner, "生产部 · 李工"]);
  assert.deepEqual([itemEdit.payload.after.source, itemEdit.payload.after.check], ["生产系统逐批合格品记录", "与成品入库、出库及库存变化核对"]);
  const workbook = await db.monitoringPlanFile(who.session, { projectId });
  assert.match(workbook.filename, /监测计划摘要-2026-第1版\.xlsx/);
  assert.equal(workbook.bytes.subarray(0, 4).toString("hex"), "504b0304");

  // Both sides comment; asking for changes needs a reason; the next draft keeps edits.
  await db.commentMonitoringPlan(who.session, { projectId, section: "4 · 供应商与前体", text: "贸易商甲可能不提供排放数据，有没有备选？" });
  await db.commentMonitoringPlan(expert, { projectId, section: "4 · 供应商与前体", text: "可以使用欧盟默认值，见第 5 节。", asExpert: true });
  await assert.rejects(db.decideMonitoringPlan(who.session, { projectId, decision: "request_changes", expectedSha256: plan.contentSha256 }), { code: "VALIDATION_FAILED" });
  await db.decideMonitoringPlan(who.session, { projectId, decision: "request_changes", expectedSha256: plan.contentSha256, note: "产量负责人改为生产部" });
  await assert.rejects(db.commentMonitoringPlan(who.session, { projectId, text: "已决定后不能再批注" }), { code: "VALIDATION_FAILED" });
  await db.draftMonitoringPlan(expert, { projectId });
  const kept = (await db.expertMonitoringPlan(expert, projectId)).latest.content.sections.find((section) => section.id === "data").items.find((item) => item.dataItemCode === "PRODUCTION_T");
  assert.deepEqual([kept.owner, kept.frequency, kept.source, kept.check],
    ["生产部 · 李工", "ANNUAL", "生产系统逐批合格品记录", "与成品入库、出库及库存变化核对"]);
  const reusedControl = (await db.expertMonitoringPlan(expert, projectId)).latest.content.sections.find((section) => section.id === "controls").items[0];
  assert.ok(reusedControl.procedure && !reusedControl.reviewed, "a revision carries the text but requires fresh review");
  await confirmControls();
  await confirmDataMethods();
  await confirmAnnex(diagramEvidenceId);
  await db.publishMonitoringPlan(expert, { projectId });
  pending = (await db.expertMonitoringPlan(reviewer, projectId)).latest;
  await db.reviewMonitoringPlan(reviewer, { projectId, planId: pending.id, expectedSha256: pending.contentSha256, decision: "APPROVED" });
  plan = (await customerView()).published;
  assert.equal(plan.revision, 2);

  // Only an editor signs, and only what they saw; signing creates the plans it lists.
  const email = `plan-contrib-${suffix}@example.com`;
  const account = await db.provisionPortalAccount({ email, password, name: "资料员", tenantSlug: `tmp3-${suffix}`, tenantName: "临时" });
  await query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3)", [who.session.tenantId, account.user.id, ["customer_contrib"]]);
  await assert.rejects(db.decideMonitoringPlan({ ...who.session, userId: account.user.id, email }, { projectId, decision: "sign", expectedSha256: plan.contentSha256 }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.decideMonitoringPlan(who.session, { projectId, decision: "sign", expectedSha256: "0".repeat(64) }), { code: "CONFLICT" });
  const signed = await db.decideMonitoringPlan(who.session, { projectId, decision: "sign", expectedSha256: plan.contentSha256 });
  const formal = await db.monitoringPlanFile(who.session, { projectId, format: "formal" }, { readEvidence: store.get });
  assert.match(formal.filename, /CBAM-Monitoring-Plan-2026-v2-zh-confirmed\.docx/);
  assert.equal(formal.bytes.subarray(0, 4).toString("hex"), "504b0304");
  await assert.rejects(db.monitoringPlanFile(who.session, { projectId, format: "bilingual" }, { readEvidence: store.get }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.startMonitoringPlanBilingual(reviewer, { projectId }), { code: "CAPABILITY_FORBIDDEN" });
  assert.equal((await db.startMonitoringPlanBilingual(expert, { projectId })).created, true);
  assert.equal((await db.startMonitoringPlanBilingual(expert, { projectId })).created, false);
  assert.equal((await db.expertMonitoringPlan(expert, projectId)).bilingual.progress.done, 0);
  assert.equal((await customerView()).bilingual, null, "unreviewed translation stays private");
  assert.equal((await customerView()).events.some((event) => event.action.includes(".translation.")), false);
  await query("UPDATE tenants SET agent_enabled = true WHERE id = $1", [who.session.tenantId]);
  let prompt = "";
  await db.suggestMonitoringPlanTranslation(expert, { projectId, number: 2 }, { config: {
    key: "test", base: "https://aiberm.com/v1", model: "test-model", provider: "aiberm.com", maxTokens: 2200 },
  fetchImpl: async (_url, init) => { prompt = JSON.parse(init.body).messages[0].content; return { ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ englishText: "This is a candidate English translation for chapter two based on the accepted Chinese text.",
      englishBasis: "Reviewed source basis from the signed chapter." }) } }], usage: { prompt_tokens: 111, completion_tokens: 42 } }) }; } });
  assert.match(prompt, /中文正文/);
  assert.doesNotMatch(prompt, /出口货物报关单 2026-03-12/);
  assert.equal((await db.expertMonitoringPlan(expert, projectId)).bilingual.suggestions["2"].model, "test-model");
  assert.equal((await customerView()).bilingual, null, "Agent candidate stays private");
  await assert.rejects(db.submitMonitoringPlanBilingual(expert, { projectId }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.updateMonitoringPlanTranslation(reviewer, { projectId, number: 2, englishText: "Wrong role" }), { code: "CAPABILITY_FORBIDDEN" });
  for (let number = 2; number <= 22; number += 1) await db.updateMonitoringPlanTranslation(expert, { projectId, number,
    englishText: `The confirmed Chinese source for chapter ${number} was compared with the original records and the applicable boundary.`,
    englishBasis: "Site-specific reviewed basis and evidence." });
  await assert.rejects(db.submitMonitoringPlanBilingual(expert, { projectId }),
    { code: "VALIDATION_FAILED", message: /附表/ }, "chapter translations alone cannot enter review");
  const legacyRow = (await query("SELECT id, translations FROM monitoring_plan_bilingual WHERE plan_id = $1", [plan.id]))[0];
  const legacySha = require("../monitoring-plan-bilingual.js").translationSha(plan.contentSha256, legacyRow.translations);
  await query(`UPDATE monitoring_plan_bilingual SET status = 'APPROVED', translation_sha256 = $2,
    reviewed_by = $3, reviewed_at = now() WHERE id = $1`, [legacyRow.id, legacySha, reviewer.userId]);
  assert.equal((await customerView()).bilingual, null, "historical chapter-only approval is not a deliverable");
  const completion = await db.startMonitoringPlanBilingual(expert, { projectId });
  assert.equal(completion.created, true, "legacy approval gets a new controlled completion draft");
  assert.notEqual(completion.id, legacyRow.id);
  assert.equal((await db.expertMonitoringPlan(expert, projectId)).bilingual.progress.done, 21,
    "reviewed chapter text is carried into the completion draft");
  assert.equal((await query("SELECT status FROM monitoring_plan_bilingual WHERE id = $1", [legacyRow.id]))[0].status,
    "APPROVED", "historical approval remains immutable");
  const appendixRows = require("../monitoring-plan-bilingual.js").appendixTranslationRows(plan.content);
  assert.ok(appendixRows.length > 0, "signed source includes reviewable appendices");
  let appendixPrompt = "";
  await db.suggestMonitoringPlanAppendixTranslation(expert, { projectId, key: appendixRows[0].key }, { config: {
    key: "test", base: "https://aiberm.com/v1", model: "test-model", provider: "aiberm.com", maxTokens: 2200 },
  fetchImpl: async (_url, init) => { appendixPrompt = JSON.parse(init.body).messages[0].content; return { ok: true, json: async () => ({
    choices: [{ message: { content: JSON.stringify({ englishTitle: "Reviewed source and method",
      englishText: "The accepted Chinese source describes the monitoring record and method for this item." }) } }],
    usage: { prompt_tokens: 40, completion_tokens: 24 } }) }; } });
  assert.match(appendixPrompt, /中文内容/);
  assert.equal((await db.expertMonitoringPlan(expert, projectId)).bilingual.suggestions.appendices[appendixRows[0].key].model,
    "test-model");
  assert.equal((await customerView()).bilingual, null, "appendix candidate remains preparer-only");
  for (const item of appendixRows) await db.updateMonitoringPlanAppendixTranslation(expert, { projectId, key: item.key,
    englishTitle: `Reviewed English title for ${item.key}`,
    englishText: "The signed Chinese source and the corresponding monitoring records were compared by the preparing expert." });
  const translation = await db.submitMonitoringPlanBilingual(expert, { projectId });
  await assert.rejects(db.updateMonitoringPlanTranslation(expert, { projectId, number: 2, englishText: "Changed after submission" }), { code: "CONFLICT" });
  await assert.rejects(db.reviewMonitoringPlanBilingual(expert, { projectId, expectedSha256: translation.translationSha256,
    decision: "APPROVED" }), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(db.reviewMonitoringPlanBilingual(reviewer, { projectId, expectedSha256: "0".repeat(64),
    decision: "APPROVED" }), { code: "CONFLICT" });
  await db.reviewMonitoringPlanBilingual(reviewer, { projectId, expectedSha256: translation.translationSha256,
    decision: "RETURNED", note: "请核对第 2 章术语" });
  assert.equal((await customerView()).bilingual, null);
  await db.updateMonitoringPlanTranslation(expert, { projectId, number: 2,
    englishText: "The second chapter follows the signed Chinese source and its verified installation boundary.",
    englishBasis: "Checked against the signed Chinese source." });
  const resubmitted = await db.submitMonitoringPlanBilingual(expert, { projectId });
  await db.reviewMonitoringPlanBilingual(reviewer, { projectId, expectedSha256: resubmitted.translationSha256,
    decision: "APPROVED", note: "逐章对照中文来源与证据编号" });
  const approved = (await db.expertMonitoringPlan(expert, projectId)).bilingual;
  assert.deepEqual([approved.status, approved.progress.done, approved.reviewedBy], ["APPROVED", 21, "复核员"]);
  assert.deepEqual([approved.appendixProgress.done, approved.appendixProgress.total], [appendixRows.length, appendixRows.length]);
  assert.equal((await customerView()).bilingual.status, "APPROVED", "customer sees reviewed complete translation");
  await assert.rejects(db.updateMonitoringPlanTranslation(expert, { projectId, number: 2, englishText: "Changed after approval" }), { code: "CONFLICT" });
  await assert.rejects(db.updateMonitoringPlanAppendixTranslation(expert, { projectId, key: appendixRows[0].key,
    englishTitle: "Changed after approval" }), { code: "CONFLICT" });
  const pairedFile = await db.monitoringPlanFile(who.session, { projectId, format: "bilingual" }, { readEvidence: store.get });
  const englishFile = await db.monitoringPlanFile(who.session, { projectId, format: "english" }, { readEvidence: store.get });
  assert.match(pairedFile.filename, /zh-en-reviewed\.docx$/);
  assert.match(englishFile.filename, /en-reviewed\.docx$/);
  assert.equal(englishFile.bytes.subarray(0, 4).toString("hex"), "504b0304");
  const quarters = db.quartersSoFar(2026);
  // Production annual by edit, precursor quarterly, supplier and contractor annual;
  // five supporting original-record packs are annual, while fuel creates none.
  assert.equal(signed.createdRequests, 1 + quarters + 1 + 1 + 5);
  const requests = (await records(who, "material_request")).map((item) => item.dataItemCode).filter((code) => code !== "SCOPE_DOCUMENTS");
  assert.deepEqual([...new Set(requests)].sort(), ["ELECTRICITY_FLOW", "FINISHED_MOVEMENT", "OUTSOURCED_GAS_NM3", "OUTSOURCED_MOVEMENT",
    "PRECURSOR_SEE", "PRECURSOR_T", "PRODUCTION_T", "RAW_BALANCE", "RAW_RECEIPT"]);
  assert.ok((await records(who, "material_request")).filter((item) => ["RAW_RECEIPT", "RAW_BALANCE", "FINISHED_MOVEMENT", "OUTSOURCED_MOVEMENT", "ELECTRICITY_FLOW"].includes(item.dataItemCode))
    .every((item) => item.period === "2026"), "batch and monthly originals are collected in annual packs, not treated as annual measurements");
  assert.equal((await records(who, "material_request")).find((item) => item.dataItemCode === "PRODUCTION_T").period, "2026",
    "the plan's annual frequency must create an annual request, not a Q1-only request");
  const view = await customerView();
  assert.deepEqual([view.signed.revision, view.signed.current, view.signed.decidedBy], [2, true, "协调人"]);
  assert.deepEqual(view.published.comments.length, 0, "comments belong to their revision");
  await assert.rejects(db.commentMonitoringPlan(who.session, { projectId, section: "数据与方法", text: "原料入库与领用需分开",
    revisionRequest: true, expectedSha256: "0".repeat(64) }), { code: "CONFLICT" });
  await db.commentMonitoringPlan(who.session, { projectId, section: "数据与方法", text: "原料入库与领用需分开",
    revisionRequest: true, expectedSha256: plan.contentSha256 });
  const revisionView = await customerView();
  assert.equal(revisionView.published.status, "SIGNED", "revision request must not rewrite the signed plan");
  assert.deepEqual([revisionView.published.comments[0].kind, revisionView.published.comments[0].text],
    ["REVISION_REQUEST", "原料入库与领用需分开"]);
  assert.deepEqual([revisionView.revisionRequests[0].revision, revisionView.revisionRequests[0].text],
    [2, "原料入库与领用需分开"]);
  assert.equal((await db.expertMonitoringPlan(expert, projectId)).published.comments[0].kind, "REVISION_REQUEST");
  await assert.rejects(db.commentMonitoringPlan({ ...who.session, userId: account.user.id, email }, { projectId,
    text: "无权申请修订", revisionRequest: true, expectedSha256: plan.contentSha256 }), { code: "RESOURCE_NOT_FOUND" });

  // An execution record is attached to one signed control and one immutable
  // asset version. A mere upload does not assert that its contents were verified.
  const controlKey = view.signed.content.sections.find((section) => section.id === "controls").items[0].key;
  const file = await upload(who, "设备 A 2026 年校准证书", "OTHER");
  const asset = (await db.portalWorkspace(who.session)).assets.find((item) => item.evidenceId === file.id);
  const entry = { projectId, planId: view.signed.id, controlKey, assetId: asset.id, assetVersionId: asset.versionId,
    recordType: "CALIBRATION_CERTIFICATE",
    periodStart: "2026-01-01", periodEnd: "2026-12-31", subject: "天然气流量计 A", ownerRole: "设备管理员" };
  await assert.rejects(db.registerMonitoringControlEvidence(who.session, { ...entry, recordType: "OTHER_VALUE" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.registerMonitoringControlEvidence(who.session, { ...entry, periodEnd: "2026-02-30" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.registerMonitoringControlEvidence({ ...who.session, userId: account.user.id, email }, entry), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.registerMonitoringControlEvidence(who.session, { ...entry, planId: firstPublishedId }), { code: "CONFLICT" });
  const registered = await db.registerMonitoringControlEvidence(who.session, entry);
  assert.equal(registered.assetVersionId, asset.versionId);
  await assert.rejects(db.registerMonitoringControlEvidence(who.session, entry), { code: "REVISION_CONFLICT" });
  const linked = (await customerView()).evidenceLinks;
  assert.deepEqual([linked.length, linked[0].planId, linked[0].controlKey, linked[0].recordType, linked[0].filename, linked[0].registeredBy],
    [1, view.signed.id, controlKey, "CALIBRATION_CERTIFICATE", "scope.txt", "协调人"]);
  await assert.rejects(query("UPDATE monitoring_control_evidence SET subject = '改写' WHERE id = $1", [registered.id]), /immutable/);

  const dataRequest = (await records(who, "material_request")).find((item) => item.dataItemCode === "PRODUCTION_T");
  const dataFile = await upload({ ...who, requestId: dataRequest.id },
    "原料批次 RAW-2026-01：期初库存 100 吨；实收入库 5 吨；退料 0 吨；领用 101.5 吨；报废 0 吨；期末库存 3 吨。", "OTHER");
  const dataAsset = (await db.portalWorkspace(who.session)).assets.find((item) => item.evidenceId === dataFile.id);
  const dataLink = { projectId, planId: view.signed.id, itemKey: `${who.facility.id}|RAW_BALANCE`,
    assetId: dataAsset.id, assetVersionId: dataAsset.versionId, recordType: "OPENING_STOCK",
    periodStart: "2026-01-01", periodEnd: "2026-01-31", sourceLocator: "库存表第 2 行" };
  await assert.rejects(db.registerMonitoringDataEvidence(who.session, { ...dataLink, recordType: "RECEIPT" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.registerMonitoringDataEvidence(who.session, { ...dataLink, periodEnd: "2026-02-30" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.registerMonitoringDataEvidence({ ...who.session, userId: account.user.id, email }, dataLink), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.registerMonitoringDataEvidence(who.session, { ...dataLink, planId: firstPublishedId }), { code: "CONFLICT" });
  const linkedData = await db.registerMonitoringDataEvidence(who.session, dataLink);
  await assert.rejects(db.registerMonitoringDataEvidence(who.session, dataLink), { code: "REVISION_CONFLICT" });
  const indexedData = (await db.portalMonitoringDataEvidence(who.session)).find((row) => row.id === linkedData.id);
  assert.deepEqual([indexedData.itemKey, indexedData.recordType, indexedData.evidenceId, indexedData.sourceLocator, indexedData.registeredBy],
    [dataLink.itemKey, "OPENING_STOCK", dataFile.id, "库存表第 2 行", "协调人"]);
  assert.deepEqual(await db.portalMonitoringDataEvidence({ ...who.session, userId: account.user.id, email }), []);
  await assert.rejects(query("UPDATE monitoring_data_evidence SET source_locator = '改写' WHERE id = $1", [linkedData.id]), /immutable/);
  const subjectKey = JSON.stringify(["72085120", "PURCHASED", "贸易商甲", "中国", ""]);
  const businessValue = { projectId, linkId: linkedData.id, subjectKey, batchRef: "RAW-2026-01",
    occurredOn: "2026-01-01", quantityT: "100.000000", sourceLocator: "库存表第 2 行" };
  await assert.rejects(db.recordMonitoringBusinessValue(who.session, { ...businessValue, occurredOn: "2026-02-01" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.recordMonitoringBusinessValue(who.session, { ...businessValue, subjectKey: crypto.randomUUID() }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.recordMonitoringBusinessValue({ ...who.session, userId: account.user.id, email }, businessValue), { code: "RESOURCE_NOT_FOUND" });
  const savedValue = await db.recordMonitoringBusinessValue(who.session, businessValue);
  assert.equal(savedValue.revision, 1);
  await assert.rejects(db.recordMonitoringBusinessValue(who.session, businessValue), { code: "REVISION_CONFLICT" });
  const firstBalance = (await db.portalMonitoringBusinessBalances(who.session)).find((row) => row.kind === "RAW");
  assert.deepEqual([firstBalance.status, firstBalance.events.OPENING_STOCK.quantityT, firstBalance.explanation],
    ["INCOMPLETE", "100.000000", null]);
  assert.deepEqual(await db.portalMonitoringBusinessBalances({ ...who.session, userId: account.user.id, email }), []);
  await assert.rejects(db.explainMonitoringBusinessBalance(who.session, { projectId, balanceKey: firstBalance.key,
    sourceHash: "0".repeat(64), note: "按期初库存台账核对，其他单据待收集" }), { code: "REVISION_CONFLICT" });
  const explanation = await db.explainMonitoringBusinessBalance(who.session, { projectId, balanceKey: firstBalance.key,
    sourceHash: firstBalance.sourceHash, note: "按期初库存台账核对，其他单据待收集" });
  assert.equal((await db.expertMonitoringBusinessBalances(expert, projectId))[0].explanation.id, explanation.id);
  assert.equal((await db.expertMonitoringBusinessBalances(reviewer, projectId))[0].explanation.id, explanation.id);
  const reviewInput = { projectId, balanceKey: firstBalance.key, sourceHash: firstBalance.sourceHash,
    explanationId: explanation.id, note: "其余流水缺失，企业需补齐单据后再核对" };
  await assert.rejects(db.reviewMonitoringBusinessBalance(reviewer, { ...reviewInput, decision: "RETURN" }), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(db.reviewMonitoringBusinessBalance(expert, { ...reviewInput, decision: "ACCEPT" }), { code: "VALIDATION_FAILED" });
  await db.reviewMonitoringBusinessBalance(expert, { ...reviewInput, decision: "RETURN" });
  assert.equal((await db.portalMonitoringBusinessBalances(who.session))[0].decision.stage, "EXPERT_RETURN");
  await assert.rejects(db.reviewMonitoringBusinessBalance(expert, { ...reviewInput, decision: "RETURN" }), { code: "REVISION_CONFLICT" });
  const correctedValue = await db.recordMonitoringBusinessValue(who.session, { ...businessValue, quantityT: "99.5",
    recordKey: savedValue.recordKey, expectedValueId: savedValue.id, correctionReason: "原表小数位录入错误，以签字库存表为准" });
  assert.equal(correctedValue.revision, 2);
  assert.equal((await db.portalMonitoringBusinessBalances(who.session))[0].explanation, null,
    "a corrected source invalidates the old explanation and expert decision");
  const valueHistory = (await db.portalMonitoringDataEvidence(who.session)).find((row) => row.id === linkedData.id).values
    .filter((row) => row.recordKey === savedValue.recordKey);
  assert.deepEqual(valueHistory.map((row) => [row.id, row.quantityT, row.revision]),
    [[correctedValue.id, "99.500000", 2], [savedValue.id, "100.000000", 1]]);
  await assert.rejects(query("UPDATE monitoring_business_values SET quantity_t = 0 WHERE id = $1", [savedValue.id]), /immutable/);
  const secondLine = await db.recordMonitoringBusinessValue(who.session, { ...businessValue,
    sourceLocator: "库存表第 3 行", quantityT: "0" });
  assert.notEqual(secondLine.recordKey, savedValue.recordKey);
  assert.equal((await db.portalMonitoringBusinessBalances(who.session))[0].events.OPENING_STOCK.sources.length, 2,
    "two rows in one original both remain in the batch balance");
  await assert.rejects(db.recordMonitoringBusinessValue(who.session, { ...businessValue,
    sourceLocator: "库存表第 3 行", quantityT: "0" }), { code: "REVISION_CONFLICT" });
  for (const [recordType, quantityT] of [["RECEIPT", "5"], ["RETURN", "0"], ["ISSUE", "101.5"], ["SCRAP", "0"], ["CLOSING_STOCK", "3"]]) {
    const movementLink = await db.registerMonitoringDataEvidence(who.session, { ...dataLink,
      itemKey: recordType === "RECEIPT" ? `${who.facility.id}|RAW_RECEIPT` : dataLink.itemKey,
      recordType, sourceLocator: `原料流水 ${recordType}` });
    await db.recordMonitoringBusinessValue(who.session, { ...businessValue, linkId: movementLink.id, quantityT });
  }
  const balanced = (await db.portalMonitoringBusinessBalances(who.session))[0];
  assert.deepEqual([balanced.status, balanced.differenceT, balanced.explanation], ["READY_FOR_REVIEW", "0.000000", null]);
  const balancedExplanation = await db.explainMonitoringBusinessBalance(who.session, { projectId,
    balanceKey: balanced.key, sourceHash: balanced.sourceHash, note: "已按同一批次核对入库、领用、退料及库存盘点记录" });
  await db.reviewMonitoringBusinessBalance(expert, { projectId, balanceKey: balanced.key,
    sourceHash: balanced.sourceHash, explanationId: balancedExplanation.id, decision: "ACCEPT",
    note: "已核对各原件位置和批次口径，数值差额为零" });
  assert.equal((await db.portalMonitoringBusinessBalances(who.session))[0].decision.stage, "EXPERT_ACCEPT");
  await assert.rejects(db.voidMonitoringDataEvidence(who.session, { projectId, linkId: linkedData.id, reason: "太短" }), { code: "VALIDATION_FAILED" });
  await db.voidMonitoringDataEvidence(who.session, { projectId, linkId: linkedData.id, reason: "此文件实际不是期初库存记录" });
  assert.equal((await db.portalMonitoringDataEvidence(who.session)).find((row) => row.id === linkedData.id).voidReason, "此文件实际不是期初库存记录");
  assert.equal((await db.portalMonitoringBusinessBalances(who.session))[0].decision, null,
    "withdrawing one original invalidates its approved balance");
  await assert.rejects(db.recordMonitoringBusinessValue(who.session, { ...businessValue,
    recordKey: savedValue.recordKey, expectedValueId: correctedValue.id,
    correctionReason: "旧关联原件已撤销，不能继续补记数量" }), { code: "CONFLICT" });
  await assert.rejects(db.voidMonitoringDataEvidence(who.session, { projectId, linkId: linkedData.id, reason: "再次撤销同一关联记录" }), { code: "REVISION_CONFLICT" });

  const reviewControl = view.signed.content.sections.find((section) => section.id === "controls").items.find((item) => item.code === "REVIEW");
  const finding = { projectId, planId: view.signed.id, controlKey: reviewControl.key,
    facilityRecordId: who.facility.id, productRecordId: product.id, dataItemCode: "PRODUCTION_T", periodStart: "2026-06-01", periodEnd: "2026-06-30",
    sourceKind: "GAP", description: "六月产量记录缺失，需要向生产部门索取原件并复核。" };
  await assert.rejects(db.registerMonitoringControlFinding(who.session, { ...finding, controlKey }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.registerMonitoringControlFinding(who.session, { ...finding, productRecordId: crypto.randomUUID() }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.registerMonitoringControlFinding(who.session, { ...finding, sourceKind: "FACT_VERSION", sourceId: crypto.randomUUID() }), { code: "RESOURCE_NOT_FOUND" });
  const noted = await db.registerMonitoringControlFinding(who.session, finding);
  const foundFinding = (await customerView()).findings.find((item) => item.id === noted.id);
  assert.deepEqual([foundFinding.planRevision, foundFinding.controlKey, foundFinding.productRecordId, foundFinding.sourceKind, foundFinding.description],
    [view.signed.revision, reviewControl.key, product.id, "GAP", finding.description]);
  await assert.rejects(query("UPDATE monitoring_control_findings SET description = '改写' WHERE id = $1", [noted.id]), /immutable/);
  const precursorKey = JSON.stringify(["72085120", "PURCHASED", "贸易商甲", "中国", ""]);
  const stepKey = JSON.stringify(["GALVANIZING", "丁镀锌厂"]);
  const scopedFinding = { ...finding, productRecordId: null, dataItemCode: "PRECURSOR_T", precursorKey,
    description: "六月前体领用单缺失，需核对对应供应商。" };
  await assert.rejects(db.registerMonitoringControlFinding(who.session, { ...scopedFinding, precursorKey: null }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.registerMonitoringControlFinding(who.session, { ...scopedFinding,
    precursorKey: JSON.stringify(["72085120", "PURCHASED", "其他供应商", "中国", ""]) }), { code: "RESOURCE_NOT_FOUND" });
  const precursorFinding = await db.registerMonitoringControlFinding(who.session, scopedFinding);
  const stepFinding = await db.registerMonitoringControlFinding(who.session, { ...finding,
    dataItemCode: "OUTSOURCED_GAS_NM3", stepKey, description: "六月外协用气单缺失，需向镀锌厂核对。" });
  const contexts = (await customerView()).findings.filter((item) => [precursorFinding.id, stepFinding.id].includes(item.id));
  assert.deepEqual(contexts.map((item) => [item.dataItemCode, item.precursorKey, item.stepKey]).sort(),
    [["OUTSOURCED_GAS_NM3", null, stepKey], ["PRECURSOR_T", precursorKey, null]]);
  // Both suppliers are in scope. A source belonging to one must not be filed
  // under the other supplier's ledger row or used to close its finding.
  const otherPrecursorKey = JSON.stringify(["72085120", "PURCHASED", "贸易商乙", "中国", ""]);
  who.requestId = (await records(who, "material_request")).find((item) => item.dataItemCode === "PRECURSOR_T" && item.period === "2026-Q2").id;
  const precursorFile = await upload(who, "2026-06 前体入库单 10 吨 贸易商甲", "GOODS_RECEIPT");
  const precursorCandidate = await db.enterManualUsage(who.session, { evidenceId: precursorFile.id, value: "10", unit: "t",
    periodStart: "2026-06-01", periodEnd: "2026-06-30", sourceNote: "原件第 1 行入库量",
    outputBasis: "RECEIVED_QUANTITY", precursor: { cnCode: "72085120", sourcing: "PURCHASED", supplier: "贸易商甲", country: "中国" },
    documentRef: "RK-2026-06-01" });
  const candidateFinding = { ...scopedFinding, sourceKind: "CANDIDATE", sourceId: precursorCandidate.candidateId };
  await assert.rejects(db.registerMonitoringControlFinding(who.session, { ...candidateFinding, precursorKey: otherPrecursorKey }),
    { code: "RESOURCE_NOT_FOUND" });
  await db.registerMonitoringControlFinding(who.session, candidateFinding);
  const issuedFile = await upload(who, "2026-06 前体领用单 8 吨 产品热镀锌钢板", "MATERIAL_ISSUE");
  const issuedCandidate = await db.enterManualUsage(who.session, { evidenceId: issuedFile.id, value: "8", unit: "t",
    periodStart: "2026-06-01", periodEnd: "2026-06-30", sourceNote: "原件第 1 行领用量", productRecordId: product.id,
    outputBasis: "ISSUED_QUANTITY", precursor: { cnCode: "72085120", sourcing: "PURCHASED", supplier: "贸易商甲", country: "中国" },
    documentRef: "LL-2026-06-01" });
  const issuedFinding = { ...candidateFinding, sourceId: issuedCandidate.candidateId, productRecordId: product.id };
  await assert.rejects(db.registerMonitoringControlFinding(who.session, { ...issuedFinding, productRecordId: null }),
    { code: "RESOURCE_NOT_FOUND" });
  await db.registerMonitoringControlFinding(who.session, issuedFinding);

  // A missing month closes only after a sourced number is confirmed and a named
  // reviewer records what they checked. The registrar must explain solo review.
  who.requestId = (await records(who, "material_request")).find((item) => item.dataItemCode === "PRODUCTION_T").id;
  const productionFile = await upload(who, "2026-06 合格产量 12 吨", "PRODUCTION_RECORD");
  const manual = await db.enterManualUsage(who.session, { evidenceId: productionFile.id, value: "12", unit: "t",
    periodStart: "2026-06-01", periodEnd: "2026-06-30", sourceNote: "原文第 1 行产量",
    productRecordId: product.id, outputBasis: "QUALIFIED_OUTPUT" });
  const confirmed = await db.decideExtractionCandidate(who.session, { candidateId: manual.candidateId,
    expectedRevision: manual.revision, decision: "confirm" });
  const resolution = { projectId, findingId: noted.id, outcome: "FILLED", factVersionId: confirmed.fact.versionId,
    actionTaken: "取得六月生产台账并补录产量", verificationNote: "逐项核对原件日期和合格产量" };
  await assert.rejects(db.resolveMonitoringControlFinding(who.session, resolution), { code: "VALIDATION_FAILED" });
  const closed = await db.resolveMonitoringControlFinding(who.session, { ...resolution, samePersonReason: "当前企业只有一名授权负责人复核" });
  assert.equal(closed.factVersionId, confirmed.fact.versionId);
  const resolved = (await customerView()).findings.find((item) => item.id === noted.id).resolution;
  assert.deepEqual([resolved.outcome, resolved.resolvedValue, resolved.verifiedBy], ["FILLED", "12", "协调人"]);
  await assert.rejects(db.resolveMonitoringControlFinding(who.session, { ...resolution, samePersonReason: "当前企业只有一名授权负责人复核" }), { code: "REVISION_CONFLICT" });
  await assert.rejects(query("UPDATE monitoring_control_finding_resolutions SET outcome = 'UNCHANGED' WHERE id = $1", [closed.id]), /immutable/);

  const correctionControl = view.signed.content.sections.find((section) => section.id === "controls").items.find((item) => item.code === "CORRECTION");
  const earlier = await db.registerMonitoringControlFinding(who.session, { ...finding, controlKey: correctionControl.key,
    sourceKind: "FACT_VERSION", sourceId: confirmed.fact.versionId, description: "六月产量与台账复核不一致，需更正原值。" });
  const correctedFile = await upload(who, "2026-06 更正后的合格产量 14 吨", "PRODUCTION_RECORD");
  const correctedCandidate = await db.enterManualUsage(who.session, { evidenceId: correctedFile.id, value: "14", unit: "t",
    periodStart: "2026-06-01", periodEnd: "2026-06-30", sourceNote: "更正台账第 1 行",
    productRecordId: product.id, outputBasis: "QUALIFIED_OUTPUT" });
  const correctedFact = await db.decideExtractionCandidate(who.session, { candidateId: correctedCandidate.candidateId,
    expectedRevision: correctedCandidate.revision, decision: "confirm", replacesFactId: confirmed.fact.id });
  await db.resolveMonitoringControlFinding(who.session, { projectId, findingId: earlier.id, outcome: "CORRECTED",
    factVersionId: correctedFact.fact.versionId, actionTaken: "使用更正后的生产台账重新确认", verificationNote: "核对原件与六月产量合计一致",
    samePersonReason: "当前企业只有一名授权负责人复核" });
  const trail = (await customerView()).findings.find((item) => item.id === earlier.id);
  assert.deepEqual([trail.originalValue, trail.latestValue, trail.resolution.outcome, trail.resolution.resolvedValue, trail.resolution.current],
    ["12", "14", "CORRECTED", "14", true]);
  const laterFile = await upload(who, "2026-06 后续修订合格产量 15 吨", "PRODUCTION_RECORD");
  const laterCandidate = await db.enterManualUsage(who.session, { evidenceId: laterFile.id, value: "15", unit: "t",
    periodStart: "2026-06-01", periodEnd: "2026-06-30", sourceNote: "后续台账第 1 行",
    productRecordId: product.id, outputBasis: "QUALIFIED_OUTPUT" });
  const laterFact = (await db.decideExtractionCandidate(who.session, { candidateId: laterCandidate.candidateId,
    expectedRevision: laterCandidate.revision, decision: "confirm", replacesFactId: confirmed.fact.id })).fact;
  assert.equal((await customerView()).findings.find((item) => item.id === earlier.id).resolution.current, false,
    "a later correction makes the recorded resolution require reassessment");
  const voidFinding = await db.registerMonitoringControlFinding(who.session, { ...finding, controlKey: correctionControl.key,
    sourceKind: "FACT_VERSION", sourceId: laterFact.versionId,
    description: "后续复核发现这份产量资料不属于本厂，应作废原确认值。" });
  await assert.rejects(db.resolveMonitoringControlFinding(who.session, { projectId, findingId: voidFinding.id, outcome: "VOIDED",
    actionTaken: "作废错误的产量确认数据", verificationNote: "核对原件所属设施与本厂不符",
    samePersonReason: "当前企业只有一名授权负责人复核" }), { code: "RESOURCE_NOT_FOUND" });
  await db.voidConfirmedFact(who.session, { projectId, factId: laterFact.id, versionId: laterFact.versionId,
    reason: "原件不是本厂产量资料" });
  const voidResolution = await db.resolveMonitoringControlFinding(who.session, { projectId, findingId: voidFinding.id, outcome: "VOIDED",
    actionTaken: "作废错误的产量确认数据", verificationNote: "核对原件所属设施与本厂不符",
    samePersonReason: "当前企业只有一名授权负责人复核" });
  assert.equal(voidResolution.outcome, "VOIDED");
  assert.equal((await customerView()).findings.find((item) => item.id === voidFinding.id).resolution.current, true);
  assert.equal((await customerView()).findings.find((item) => item.id === earlier.id).resolution.current, false,
    "an old correction resolution cannot remain current after the fact is voided");

  // A model reading of the same original remains a proposal until a customer
  // confirms a specific row. Its quote, facility, basis and amount must match.
  const productionAsset = (await db.portalWorkspace(who.session)).assets.find((item) => item.evidenceId === productionFile.id);
  const finishedLink = await db.registerMonitoringDataEvidence(who.session, {
    projectId, planId: view.signed.id, itemKey: `${who.facility.id}|FINISHED_MOVEMENT`,
    assetId: productionAsset.id, assetVersionId: productionAsset.versionId,
    recordType: "FINISHED_RECEIPT", periodStart: "2026-06-01", periodEnd: "2026-06-30",
    sourceLocator: "生产台账第 1 行",
  });
  const [derivative] = await query("SELECT id FROM evidence_derivatives WHERE evidence_id = $1 LIMIT 1", [productionFile.id]);
  const [modelJob] = await query(
    `INSERT INTO extraction_jobs (tenant_id, evidence_id, derivative_id, extractor_version, provider, model, status)
     VALUES ($1,$2,$3,'business-test-1','stub','test-model','SUCCEEDED') RETURNING id`,
    [who.session.tenantId, productionFile.id, derivative.id]);
  const [execution] = await query(
    "INSERT INTO extraction_executions (job_id, attempt, status) VALUES ($1,1,'SUCCEEDED') RETURNING id", [modelJob.id]);
  const [modelCandidate] = await query(
    `INSERT INTO extraction_candidates (tenant_id, evidence_id, job_id, execution_id, ordinal, project_id,
       material_request_id, facility_record_id, data_item_code, raw_value, raw_unit, value, unit,
       period_start, period_end, source_locators, product_record_id, output_basis)
     VALUES ($1,$2,$3,$4,1,$5,$6,$7,'PRODUCTION_T','12','吨',12,'t',
       '2026-06-01','2026-06-01',$8::jsonb,$9,'QUALIFIED_OUTPUT') RETURNING id`,
    [who.session.tenantId, productionFile.id, modelJob.id, execution.id, projectId, dataRequest.id,
      who.facility.id, JSON.stringify({ quantity: { ref: "L1", quote: "合格产量 12 吨" } }), product.id]);
  const suggested = (await db.portalMonitoringDataEvidence(who.session)).find((row) => row.id === finishedLink.id).candidates;
  assert.deepEqual(suggested.map((row) => [row.id, row.sourceLocator, row.quantityT]), [[modelCandidate.id, "L1", "12"]]);
  const modelValue = { projectId, linkId: finishedLink.id, candidateId: modelCandidate.id,
    subjectKey: product.id, batchRef: "FIN-2026-06", occurredOn: "2026-06-01",
    quantityT: "12", sourceLocator: "L1" };
  await assert.rejects(db.recordMonitoringBusinessValue(who.session, { ...modelValue, quantityT: "13" }),
    { code: "REVISION_CONFLICT" });
  await assert.rejects(db.recordMonitoringBusinessValue(who.session, { ...modelValue, sourceLocator: "L2" }),
    { code: "REVISION_CONFLICT" });
  const acceptedModelRow = await db.recordMonitoringBusinessValue(who.session, modelValue);
  assert.equal((await db.portalMonitoringDataEvidence(who.session)).find((row) => row.id === finishedLink.id)
    .values[0].sourceCandidateId, modelCandidate.id);
  assert.equal(acceptedModelRow.revision, 1);

  // A scope change makes the signed plan outdated.
  await db.updatePortalProjectRecord(who.session, { recordId: product.id, kind: "product", record: { ...product, name: "热镀锌钢板（卷）" } });
  assert.equal((await customerView()).signed.current, false);
  const allActions = (await query("SELECT action FROM audit_events WHERE tenant_id = $1 AND action LIKE 'portal.monitoring_plan.%' ORDER BY id", [who.session.tenantId])).map((row) => row.action);
  assert.equal(allActions.filter((action) => action === "portal.monitoring_plan.control.edit").length, 16);
  assert.equal(allActions.filter((action) => action === "portal.monitoring_plan.translation.edit").length, 22);
  assert.equal(allActions.filter((action) => action === "portal.monitoring_plan.translation.suggest").length, 1);
  assert.equal(allActions.filter((action) => action === "portal.monitoring_plan.translation.approve").length, 1);
  assert.equal(allActions.filter((action) => action === "portal.monitoring_plan.chapter.accept").length, 1,
    "only the chapter explicitly accepted in this test needs a separate approval action");
  const actions = allActions.filter((action) => !["portal.monitoring_plan.control.edit", "portal.monitoring_plan.control.evidence", "portal.monitoring_plan.annex.edit",
    "portal.monitoring_plan.edit", "portal.monitoring_plan.unit.confirm", "portal.monitoring_plan.chapter.accept"].includes(action)
    && !action.startsWith("portal.monitoring_plan.translation."));
  assert.deepEqual(actions, ["portal.monitoring_plan.draft", "portal.monitoring_plan.sources.prepared", "portal.monitoring_plan.agent.review", "portal.monitoring_plan.candidates.stage", "portal.monitoring_plan.sources.prepared", "portal.monitoring_plan.submit_review", "portal.monitoring_plan.review.return",
    "portal.monitoring_plan.submit_review", "portal.monitoring_plan.review.approve",
    "portal.monitoring_plan.comment", "portal.monitoring_plan.comment", "portal.monitoring_plan.request_changes", "portal.monitoring_plan.draft",
    "portal.monitoring_plan.submit_review", "portal.monitoring_plan.review.approve", "portal.monitoring_plan.sign", "portal.monitoring_plan.request_revision",
    "portal.monitoring_plan.data.evidence", "portal.monitoring_plan.business_value.confirm",
    "portal.monitoring_plan.business_balance.explain", "portal.monitoring_plan.business_balance.review",
    "portal.monitoring_plan.business_value.confirm", "portal.monitoring_plan.business_value.confirm",
    ...Array.from({ length: 5 }, () => ["portal.monitoring_plan.data.evidence", "portal.monitoring_plan.business_value.confirm"]).flat(),
    "portal.monitoring_plan.business_balance.explain", "portal.monitoring_plan.business_balance.review",
    "portal.monitoring_plan.data.evidence.void",
    "portal.monitoring_plan.control.finding", "portal.monitoring_plan.control.finding", "portal.monitoring_plan.control.finding",
    "portal.monitoring_plan.control.finding", "portal.monitoring_plan.control.finding",
    "portal.monitoring_plan.control.finding.resolve",
    "portal.monitoring_plan.control.finding", "portal.monitoring_plan.control.finding.resolve",
    "portal.monitoring_plan.control.finding", "portal.monitoring_plan.control.finding.resolve",
    "portal.monitoring_plan.data.evidence", "portal.monitoring_plan.business_value.confirm"]);

  await db.confirmScope(who.session, { projectId, expectedSha256: (await scopeNow()).sha256 });
  await db.draftMonitoringPlan(expert, { projectId });
  await confirmControls();
  await confirmDataMethods();
  await confirmAnnex(diagramEvidenceId);
  await db.publishMonitoringPlan(expert, { projectId });
  const submitted = (await db.expertMonitoringPlan(expert, projectId)).latest;
  assert.equal(submitted.status, "IN_REVIEW");
  await assert.rejects(db.draftMonitoringPlan(expert, { projectId }), { code: "CONFLICT" });
  await assert.rejects(db.withdrawMonitoringPlan(reviewer, { projectId, planId: submitted.id,
    expectedSha256: submitted.contentSha256 }), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(db.withdrawMonitoringPlan(expert, { projectId, planId: submitted.id,
    expectedSha256: "0".repeat(64) }), { code: "CONFLICT" });
  const withdrawn = await db.withdrawMonitoringPlan(expert, { projectId, planId: submitted.id,
    expectedSha256: submitted.contentSha256 });
  const next = (await db.expertMonitoringPlan(expert, projectId)).latest;
  assert.deepEqual([withdrawn.revision, next.status, next.id], [submitted.revision + 1, "DRAFT", withdrawn.id]);
  assert.equal((await query("SELECT status, content_sha256 FROM monitoring_plans WHERE id = $1", [submitted.id]))[0].content_sha256,
    submitted.contentSha256);
  assert.equal((await query("SELECT status FROM monitoring_plans WHERE id = $1", [submitted.id]))[0].status, "WITHDRAWN");
  assert.equal(next.content.sections.find((section) => section.id === "annex").items.find((item) => item.number === 2).chineseText,
    submitted.content.sections.find((section) => section.id === "annex").items.find((item) => item.number === 2).chineseText);
  assert.equal(next.content.sections.find((section) => section.id === "annex").items.find((item) => item.number === 2).confirmed, false);
  await assert.rejects(db.reviewMonitoringPlan(reviewer, { projectId, planId: submitted.id,
    expectedSha256: submitted.contentSha256, decision: "APPROVED" }), { code: "CONFLICT" });
  await assert.rejects(query("UPDATE monitoring_plans SET content = '{}' WHERE id = $1", [submitted.id]), /immutable/);
  const correction = next.content.sections.find((section) => section.id === "annex").items.find((item) => item.number === 2);
  await db.updateMonitoringPlanAnnex(expert, { projectId, number: 2, applicability: correction.applicability,
    chineseText: `${correction.chineseText}已校正文字。`, basis: correction.basis, evidence: correction.evidence });
  await db.publishMonitoringPlan(expert, { projectId });
  const correctedSubmission = (await db.expertMonitoringPlan(expert, projectId)).latest;
  assert.deepEqual([correctedSubmission.revision, correctedSubmission.status], [submitted.revision + 1, "IN_REVIEW"]);
  assert.match(correctedSubmission.content.sections.find((section) => section.id === "annex").items.find((item) => item.number === 2).chineseText,
    /已校正文字/);
});

test("assigned preparer can revise yearly scope with audit and stale-version protection, reviewer cannot", async () => {
  const who = await tenant("expert-scope");
  const product = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "product",
    record: { name: "热镀锌钢板", cnCode: "72104900", precursors: [{ cnCode: "72085120", sourcing: "PURCHASED", supplier: "甲钢厂", country: "中国" }] } });
  const link = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link",
    record: { productId: product.id, facilityId: who.facility.id, outsourced: [] } });
  const staffPassword = `ScopeEdit-${suffix}-2026!`;
  const previous = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `scope-edit-${suffix}@lumino.tech:${staffPassword}:expert:编制专家,scope-review-${suffix}@lumino.tech:${staffPassword}:reviewer:复核专家`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = previous;
  const expert = await db.resolveExpertSession((await db.authenticateStaff({ email: `scope-edit-${suffix}@lumino.tech`, password: staffPassword })).token);
  const reviewer = await db.resolveExpertSession((await db.authenticateStaff({ email: `scope-review-${suffix}@lumino.tech`, password: staffPassword })).token);
  await db.assignExpert({ staffEmail: `scope-edit-${suffix}@lumino.tech`, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
  await query(`INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by)
    SELECT tenant_id, id, $2, 'REVIEWER', '测试' FROM portal_annual_projects WHERE id = $1`, [who.project.id, reviewer.userId]);
  const initial = (await db.portalScope(who.session)).find((item) => item.projectId === who.project.id);
  await db.confirmScope(who.session, { projectId: who.project.id, expectedSha256: initial.sha256 });
  const changed = await db.reviseExpertScopeRecord(expert, { projectId: who.project.id, recordId: product.id, kind: "product",
    expectedScopeSha256: initial.sha256, changeReason: "核对产品原件后更正内部名称", record: { ...product, name: "热镀锌钢板 A" } });
  assert.equal(changed.record.name, "热镀锌钢板 A");
  assert.equal(changed.scope.confirmation.current, false, "enterprise must confirm the new scope");
  await assert.rejects(db.reviseExpertScopeRecord(expert, { projectId: who.project.id, recordId: product.id, kind: "product",
    expectedScopeSha256: initial.sha256, changeReason: "再次修改产品内部名称", record: { ...product, name: "旧版本误改" } }), { code: "CONFLICT" });
  await assert.rejects(db.reviseExpertScopeRecord(reviewer, { projectId: who.project.id, recordId: who.facility.id, kind: "facility",
    expectedScopeSha256: changed.scope.sha256, changeReason: "复核人不得修改企业范围", record: { name: "二厂", location: "上海" } }), { code: "CAPABILITY_FORBIDDEN" });
  const facility = await db.reviseExpertScopeRecord(expert, { projectId: who.project.id, recordId: who.facility.id, kind: "facility",
    expectedScopeSha256: changed.scope.sha256, changeReason: "按设施资料更正所在地", record: { name: "一厂", location: "佛山" } });
  await db.reviseExpertScopeRecord(expert, { projectId: who.project.id, recordId: link.id, kind: "production_link",
    expectedScopeSha256: facility.scope.sha256, changeReason: "按工艺流程补充本厂生产步骤", record: { productId: product.id, facilityId: who.facility.id,
      processSummary: "酸洗、冷轧、外协热镀锌", outsourced: [{ step: "GALVANIZING", contractor: "丁镀锌厂", energy: "NATURAL_GAS" }] } });
  const edits = await query("SELECT payload FROM audit_events WHERE action = 'portal.expert.scope.record.update' AND tenant_id = $1 ORDER BY id", [who.session.tenantId]);
  assert.equal(edits.length, 3);
  assert.equal(edits[0].payload.before.name, "热镀锌钢板");
  await upload(who);
  const expertDetail = await db.expertProject(expert, who.project.id, { assignmentRole: "EXPERT" });
  const reviewerDetail = await db.expertProject(reviewer, who.project.id, { assignmentRole: "REVIEWER" });
  assert.equal(expertDetail.scopeHistory.filter((item) => item.title.includes("修订")).length, 3);
  assert.equal(reviewerDetail.scopeHistory.filter((item) => item.title.includes("修订")).length, 3);
  assert.ok(expertDetail.scopeHistory.some((item) => item.title.includes("年度范围第 1 版确认") && item.state === "历史版本"));
  assert.ok(reviewerDetail.scopeHistory.some((item) => item.title.includes("原件 · scope.txt") && item.state === "文本已解析"));
  const customerHistory = await db.portalScopeChangeLog(who.session);
  assert.equal(customerHistory.filter((item) => item.action === "portal.expert.scope.record.update").length, 3);
});

test("assigned preparer uploads a plan source with staff attribution; reviewer cannot upload", async () => {
  const who = await tenant("expert-plan-source");
  const staffPassword = `PlanSource-${suffix}-2026!`;
  const previousStaff = process.env.STAFF_USERS;
  const previousAuth = process.env.PORTAL_AUTH_ENABLED;
  process.env.STAFF_USERS = `source-edit-${suffix}@lumino.tech:${staffPassword}:expert:王晨,source-review-${suffix}@lumino.tech:${staffPassword}:reviewer:刘洋`;
  process.env.PORTAL_AUTH_ENABLED = "1";
  try {
    await db.provisionStaffFromEnv();
    const expertLogin = await db.authenticateStaff({ email: `source-edit-${suffix}@lumino.tech`, password: staffPassword });
    const reviewerLogin = await db.authenticateStaff({ email: `source-review-${suffix}@lumino.tech`, password: staffPassword });
    const expert = await db.resolveExpertSession(expertLogin.token);
    const reviewer = await db.resolveExpertSession(reviewerLogin.token);
    await db.assignExpert({ staffEmail: expert.email, tenantSlug: who.slug, year: 2026, assignedBy: "测试" });
    await query(`INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by)
      SELECT tenant_id, id, $2, 'REVIEWER', '测试' FROM portal_annual_projects WHERE id = $1`, [who.project.id, reviewer.userId]);
    const { createPortalEvidenceHandler } = await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-evidence.js")).href);
    const handler = createPortalEvidenceHandler(() => store, () => true);
    const call = async (token, body) => {
      const response = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; },
        setHeader() { return this; }, end(value) { this.body = value; return this; } };
      await handler({ method: "POST", query: { as: "expert" }, headers: { authorization: `Bearer ${token}` }, body }, response);
      return response;
    };
    const bytes = Buffer.from("一厂计量设备清单 2026 年\n天然气总表 G-01，校准记录待客户确认\n", "utf8");
    const body = { projectId: who.project.id, materialRequestId: who.requestId,
      filename: "计量设备清单.txt", declaredDocumentType: "METER_RECORD", base64: bytes.toString("base64") };
    assert.equal((await call(reviewerLogin.token, body)).statusCode, 403);
    assert.equal((await call("invalid", body)).statusCode, 401);
    const uploaded = await call(expertLogin.token, body);
    assert.equal(uploaded.statusCode, 201, uploaded.body);
    const evidence = JSON.parse(uploaded.body).data.evidence;
    assert.equal(evidence.scanStatus, "QUEUED");
    const [actor] = await query(`SELECT e.created_by, e.expert_uploaded_by, a.created_by AS asset_created_by,
      a.expert_uploaded_by AS asset_expert, v.created_by AS version_created_by, v.expert_uploaded_by AS version_expert
      FROM portal_evidence e JOIN enterprise_assets a ON a.source_evidence_id = e.id
      JOIN enterprise_asset_versions v ON v.asset_id = a.id WHERE e.id = $1`, [evidence.id]);
    assert.deepEqual([actor.created_by, actor.expert_uploaded_by, actor.asset_created_by, actor.asset_expert,
      actor.version_created_by, actor.version_expert], [null, expert.userId, null, expert.userId, null, expert.userId]);
    assert.equal((await call(expertLogin.token, body)).statusCode, 409);
    const plan = await db.expertMonitoringPlan(expert, who.project.id);
    assert.equal(plan.sourceInventory.find((item) => item.id === evidence.id).uploadedByExpert, "王晨");
    assert.equal(plan.sourceInventory.find((item) => item.id === evidence.id).status, "UNSAFE_OR_PENDING");
    assert.equal((await query("SELECT status FROM evidence_processing_jobs WHERE evidence_id = $1 AND stage = 'SCAN'", [evidence.id]))[0].status, "QUEUED");
  } finally {
    if (previousStaff === undefined) delete process.env.STAFF_USERS; else process.env.STAFF_USERS = previousStaff;
    if (previousAuth === undefined) delete process.env.PORTAL_AUTH_ENABLED; else process.env.PORTAL_AUTH_ENABLED = previousAuth;
  }
});

test("default-only project locks a named method without a facility, then invalidates its old snapshot on change", async () => {
  const email = `default-${suffix}@example.com`;
  const account = await db.provisionPortalAccount({ email, password, name: "企业负责人", tenantSlug: `default-${suffix}`, tenantName: "默认值企业" });
  const session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: "默认值企业" });
  const original = { name: "钢结构件", cnCode: "73089098", cbamMethod: "EU_DEFAULT", country: "中国", quantityTonnes: 100 };
  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: original });
  const scope = (await db.portalScope(session)).find((item) => item.projectId === project.id);
  assert.deepEqual(scope.blockers, [], "default values do not require installation actual data");
  await assert.rejects(db.createCbamSnapshot(session, { projectId: project.id }), { code: "VALIDATION_FAILED" }, "method needs a named scope confirmation");
  await db.confirmScope(session, { projectId: project.id, expectedSha256: scope.sha256 });
  const first = await db.createCbamSnapshot(session, { projectId: project.id });
  const lookup = await (await import("../../../api/_lib/cbam-lookup.js")).getCalculatorLookup();
  await db.createCbamEstimate(session, { snapshotId: first.snapshotId, lookup });
  const state = (await db.portalCbam(session)).find((item) => item.projectId === project.id);
  assert.equal(state.snapshots[0].inputs.length, 0);
  assert.deepEqual([state.estimate.products[0].method, state.estimate.products[0].see, state.estimate.products[0].quantityTonnes], ["EU_DEFAULT", 6.6385, 100]);
  assert.equal(state.estimate.products[0].totalCosts[0].total,
    Number((state.estimate.products[0].certificates * state.estimate.products[0].costs[0].price * 100).toFixed(2)));
  const staffPassword = `Default-${suffix}-2026!`;
  const previousStaff = process.env.STAFF_USERS;
  process.env.STAFF_USERS = `default-${suffix}@lumino.tech:${staffPassword}:expert:制备专家,default-review-${suffix}@lumino.tech:${staffPassword}:reviewer:复核专家`;
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = previousStaff;
  const expert = await db.resolveExpertSession((await db.authenticateStaff({ email: `default-${suffix}@lumino.tech`, password: staffPassword })).token);
  const reviewer = await db.resolveExpertSession((await db.authenticateStaff({ email: `default-review-${suffix}@lumino.tech`, password: staffPassword })).token);
  await db.assignExpert({ staffEmail: `default-${suffix}@lumino.tech`, tenantSlug: `default-${suffix}`, year: 2026, assignedBy: "测试" });
  await query(`INSERT INTO service_assignments (tenant_id, project_id, staff_user_id, role, assigned_by)
    SELECT tenant_id, id, $2, 'REVIEWER', '测试' FROM portal_annual_projects WHERE id = $1`, [project.id, reviewer.userId]);
  await db.draftMonitoringPlan(expert, { projectId: project.id });
  const planDraft = (await db.expertMonitoringPlan(expert, project.id)).latest;
  assert.deepEqual(planDraft.content.sections.find((section) => section.id === "controls").items, [], "default-only plan has no installation control form");
  // This scenario verifies the already-issued summary workflow; the new formal A.5 gate is exercised above.
  await query("UPDATE monitoring_plans SET content = jsonb_set(content, '{version}', '2'::jsonb) WHERE id = $1", [planDraft.id]);
  await db.publishMonitoringPlan(expert, { projectId: project.id });
  const planPending = (await db.expertMonitoringPlan(reviewer, project.id)).latest;
  await db.reviewMonitoringPlan(reviewer, { projectId: project.id, planId: planPending.id, expectedSha256: planPending.contentSha256, decision: "APPROVED" });
  const planPublished = (await db.portalMonitoringPlan(session)).find((item) => item.projectId === project.id).published;
  const signedPlan = await db.decideMonitoringPlan(session, { projectId: project.id, decision: "sign", expectedSha256: planPublished.contentSha256 });
  assert.equal(signedPlan.createdRequests, 1, "default-only signing creates one project-level declaration evidence plan, without facility actual-data plans");
  assert.deepEqual((await records({ session }, "material_request")).map((item) => item.dataItemCode), ["SCOPE_DOCUMENTS"]);
  assert.equal((await db.portalCbam(session)).find((item) => item.projectId === project.id).snapshots[0].current, false,
    "a snapshot made before signing cannot stand for the newly signed monitoring plan");
  await assert.rejects(db.createCbamEstimate(session, { snapshotId: first.snapshotId, lookup }), { code: "REVISION_CONFLICT" });
  const pinned = await db.createCbamSnapshot(session, { projectId: project.id });
  const pinnedSnapshot = (await db.portalCbam(session)).find((item) => item.projectId === project.id).snapshots[0];
  assert.equal(pinnedSnapshot.current, true);
  assert.deepEqual(pinnedSnapshot.monitoringPlan, { id: planPublished.id, revision: planPublished.revision, sha256: planPublished.contentSha256 });
  assert.notEqual(pinned.snapshotId, first.snapshotId);
  await db.updatePortalProjectRecord(session, { recordId: product.id, kind: "product", record: { ...original, quantityTonnes: 120 } });
  assert.equal((await db.portalCbam(session)).find((item) => item.projectId === project.id).snapshots[0].current, false);
  await assert.rejects(db.createCbamEstimate(session, { snapshotId: first.snapshotId, lookup }), { code: "REVISION_CONFLICT" });
  await assert.rejects(db.createCbamSnapshot(session, { projectId: project.id }), { code: "VALIDATION_FAILED" });
  await db.confirmScope(session, { projectId: project.id, expectedSha256: (await db.portalScope(session)).find((item) => item.projectId === project.id).sha256 });
  const second = await db.createCbamSnapshot(session, { projectId: project.id });
  assert.notEqual(second.snapshotId, first.snapshotId);
});

test("an active unsealed project can amend its production route with a reason and stale the confirmed scope", async () => {
  const who = await tenant("active-route");
  const product = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "product",
    record: { name: "钢板", cnCode: "72085120", precursors: [{ cnCode: "72072080", sourcing: "OWN" }] } });
  const link = await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "production_link",
    record: { productId: product.id, facilityId: who.facility.id, processSummary: "本厂轧制", outsourced: [] } });
  const initial = (await db.portalScope(who.session)).find((item) => item.projectId === who.project.id);
  await db.confirmScope(who.session, { projectId: who.project.id, expectedSha256: initial.sha256 });
  await query("UPDATE portal_annual_projects SET status = 'ACTIVE' WHERE id = $1", [who.project.id]);
  await assert.rejects(db.updatePortalProjectRecord(who.session, { recordId: link.id, kind: "production_link",
    record: { productId: product.id, facilityId: who.facility.id, processSummary: "本厂热轧", outsourced: [] } }), { code: "VALIDATION_FAILED" });
  await db.updatePortalProjectRecord(who.session, { recordId: link.id, kind: "production_link",
    record: { productId: product.id, facilityId: who.facility.id, processSummary: "本厂热轧", outsourced: [] }, changeReason: "核对工艺记录后更正轧制工序" });
  const revised = (await db.portalScope(who.session)).find((item) => item.projectId === who.project.id);
  assert.equal(revised.confirmation.current, false);
  assert.notEqual(revised.sha256, initial.sha256);
  const event = (await query("SELECT payload FROM audit_events WHERE entity_id = $1 AND action = 'portal.project.record.update' ORDER BY id DESC LIMIT 1", [link.id]))[0].payload;
  assert.equal(event.changeReason, "核对工艺记录后更正轧制工序");
  assert.equal(event.before.processSummary, "本厂轧制");
  assert.equal(event.after.processSummary, "本厂热轧");
  const changes = await db.portalScopeChangeLog(who.session);
  assert.equal(changes[0].projectId, who.project.id);
  assert.equal(changes[0].kind, "production_link");
  assert.equal(changes[0].reason, "核对工艺记录后更正轧制工序");
  assert.equal("before" in changes[0], false, "the history response does not expose full record snapshots");
  await assert.rejects(db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "facility",
    record: { name: "二厂", location: "佛山" } }), { code: "VALIDATION_FAILED" });
  await db.createPortalProjectRecord(who.session, { projectId: who.project.id, kind: "facility",
    record: { name: "二厂", location: "佛山" }, changeReason: "核对生产资料后补充遗漏的设施" });
});

test("a new year starts from last year's scope as a draft to confirm again", async () => {
  const account = await db.provisionPortalAccount({ email: `carry-${suffix}@example.com`, password, name: "协调人", tenantSlug: `carry-${suffix}`, tenantName: "沿用企业" });
  const session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  const first = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: "沿用企业" });
  // The first year has nothing to carry.
  assert.deepEqual(await db.carryOverScope(session, { projectId: first.id }), { carried: false });
  const product = await db.createPortalProjectRecord(session, { projectId: first.id, kind: "product", record: { name: "热镀锌钢板", cnCode: "72104900" } });
  const facility = await db.createPortalProjectRecord(session, { projectId: first.id, kind: "facility", record: { name: "一厂", location: "佛山" } });
  await db.createPortalProjectRecord(session, { projectId: first.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id, processSummary: "本厂镀锌" } });
  const next = await db.createPortalAnnualProject(session, { serviceYear: 2027, confirmedTenantName: "沿用企业" });
  assert.deepEqual(await db.carryOverScope(session, { projectId: next.id }), { carried: true, fromYear: 2026, records: 2, links: 1 });
  const records = (await db.portalWorkspace(session)).records.filter((item) => item.projectId === next.id);
  const copied = (kind) => records.filter((item) => item.kind === kind);
  assert.deepEqual([copied("product").map((item) => item.name), copied("facility").map((item) => item.name)], [["热镀锌钢板"], ["一厂"]]);
  const [link] = copied("production_link");
  assert.deepEqual([link.productId, link.facilityId, link.processSummary], [copied("product")[0].id, copied("facility")[0].id, "本厂镀锌"]);
  // Not again once the year has its own scope; and not confirmed until someone confirms it.
  assert.deepEqual(await db.carryOverScope(session, { projectId: next.id }), { carried: false });
  assert.equal((await db.portalScope(session)).find((item) => item.projectId === next.id)?.confirmation || null, null);
  // No usage or plans come along.
  assert.equal(records.filter((item) => item.kind === "material_request").length, 0);
});
