"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { draftPlan, editItem, editControl, controlComplete, controlProposal } = require("../packages/platform/monitoring-plan.js");
const lineage = require("../packages/platform/monitoring-lineage.js");
const { editAnnexItem, annexReadiness } = require("../packages/platform/monitoring-plan-annex.js");
const { chapterReviewStatus } = require("../packages/platform/monitoring-plan-review.js");
const { planTemplateSuggestions } = require("../packages/platform/monitoring-plan-template.js");
const { ledgerFormDrafts } = require("../packages/platform/monitoring-plan-ledger-forms.js");
const { processFlowDraft } = require("../packages/platform/monitoring-plan-flow.js");

const scope = { products: [{ id: "product-1", name: "钢板", cnCode: "72085120" }],
  facilities: [{ id: "facility-1", name: "一厂", location: "上海" }],
  links: [{ productId: "product-1", facilityId: "facility-1" }] };
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const render = vm.runInNewContext(`${source}\nmonitoringPlanHtml`, { safe, statusChip: (value) => `<chip>${value}</chip>` });
const browserControlProposal = vm.runInNewContext(`${source}\nplanControlProposal`, { safe });
const renderCustomer = vm.runInNewContext(`${source}\ncustomerMonitoringPlanSection`, { safe, statusChip: (value) => `<chip>${value}</chip>` });
const renderWithLineage = vm.runInNewContext(`${source}\ncustomerMonitoringPlanSection`,
  { safe, statusChip: (value) => `<chip>${value}</chip>`, window: { LuminoMonitoringLineage: lineage } });
const expertSource = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/role-pages.js"), "utf8");
const eventsSource = fs.readFileSync(path.join(__dirname, "../apps/portal/runtime/portal-events.js"), "utf8");
const candidateSimilarity = vm.runInNewContext(`${eventsSource.slice(0, eventsSource.indexOf('  document.addEventListener("click"'))}\nplanCandidateSimilarity`);
const coreSource = fs.readFileSync(path.join(__dirname, "../apps/portal/runtime/portal-core.js"), "utf8");
const phaseHelper = coreSource.slice(coreSource.indexOf("  function cbamProjectPhaseRail("), coreSource.indexOf("  /** Unified in-content system states", coreSource.indexOf("  function cbamProjectPhaseRail(")));
const renderExpert = vm.runInNewContext(`${source}\n${expertSource}\nexpertPlan`,
  { safe, statusChip: (value) => `<chip>${value}</chip>`, document: { addEventListener() {} } });
const renderExpertQuality = vm.runInNewContext(`${source}\n${expertSource}\nexpertReview.planTopic = 22; expertPlan`,
  { safe, statusChip: (value) => `<chip>${value}</chip>`, document: { addEventListener() {} } });
const renderExpertOverview = vm.runInNewContext(`${phaseHelper}\n${source}\n${expertSource}\nexpertOverview`,
  { safe, statusChip: (value) => `<chip>${value}</chip>`, document: { addEventListener() {} } });
const renderExpertMaterialQuestions = vm.runInNewContext(`${source}\n${expertSource}\nexpertMaterialQuestions`,
  { safe, statusChip: (value) => `<chip>${value}</chip>`, document: { addEventListener() {} } });
const renderExpertScope = vm.runInNewContext(`${source}\n${expertSource}\n(detail, tab = "products") => { expertReview.scopeTab = tab; return expertScope(detail); }`,
  { safe, statusChip: (value) => `<chip>${value}</chip>`, document: { addEventListener() {} } });

test("customer formal, English and bilingual download buttons request their matching DOCX format", async () => {
  const marker = eventsSource.indexOf('    const button = event.target.closest("[data-monitoring-plan-download]");');
  const start = eventsSource.lastIndexOf('  $("#portal")?.addEventListener("click", async (event) => {', marker);
  const end = eventsSource.indexOf('  $("#portal")?.addEventListener("click", async (event) => {', marker + 1);
  assert.ok(start >= 0 && end > marker);
  const calls = [];
  let handler;
  vm.runInNewContext(eventsSource.slice(start, end), {
    $: () => ({ addEventListener: (_type, fn) => { handler = fn; } }),
    downloadFile: async (url, token, filename) => calls.push({ url, token, filename }),
    LuminoAuthStore: { getItem: () => "customer-token" }, portalCustomerTokenKey: "token", toast: () => {},
  });
  for (const format of ["formal", "english", "bilingual"]) {
    const button = { dataset: { monitoringPlanDownload: "project-1", planFormat: format }, disabled: false };
    await handler({ target: { closest: () => button } });
    assert.equal(button.disabled, false);
  }
  assert.deepEqual(calls.map(({ url }) => url), ["formal", "english", "bilingual"].map((format) =>
    `/api/portal-workspace?export=monitoring_plan&format=${format}&projectId=project-1`));
  assert.deepEqual(calls.map(({ filename }) => filename),
    ["CBAM Monitoring Plan.docx", "CBAM Monitoring Plan EN.docx", "CBAM Monitoring Plan ZH-EN.docx"]);
});

test("controlled diagram preview uses each role's authorized original endpoint", async () => {
  const start = eventsSource.indexOf("  async function loadControlledPlanFigure(row) {");
  const end = eventsSource.indexOf('  document.addEventListener("click"', start);
  assert.ok(start >= 0 && end > start);
  const requests = [];
  const hydrate = vm.runInNewContext(`${eventsSource.slice(start, end)}\nloadControlledPlanFigure`, {
    portalCustomerTokenKey: "customer-token-key",
    LuminoAuthStore: { getItem: (key) => key === "lumino-staff-session-token" ? "staff-token" : "customer-token" },
    fetch: async (url, options) => {
      requests.push({ url, authorization: options.headers.Authorization });
      return { ok: true, headers: { get: () => "image/png" }, blob: async () => ({ size: 1024 }) };
    },
    URL: { createObjectURL: () => "blob:diagram", revokeObjectURL() {} },
  });
  for (const expert of [true, false]) {
    const image = { hidden: true };
    const status = { textContent: "" };
    const figure = { dataset: { planControlledFigure: "11111111-1111-4111-8111-111111111111" },
      closest: () => expert ? {} : null,
      querySelector: (selector) => selector === "img" ? image : status };
    await hydrate({ querySelector: () => figure });
    assert.equal(image.src, "blob:diagram");
    assert.equal(image.hidden, false);
    assert.equal(figure.dataset.loaded, "true");
  }
  assert.deepEqual(requests.map((request) => [request.url, request.authorization]), [
    ["/api/portal-evidence?as=expert&evidenceId=11111111-1111-4111-8111-111111111111", "Bearer staff-token"],
    ["/api/portal-evidence?evidenceId=11111111-1111-4111-8111-111111111111", "Bearer customer-token"],
  ]);
});

test("assigned preparer can edit yearly products, facilities and routes; reviewer remains read only", () => {
  const content = { ...scope, links: [{ id: "route-1", ...scope.links[0], processSummary: "冷轧" }] };
  const detail = { projectId: "project-1", content, scope: { confirmation: { current: true } } };
  const preparer = { assignmentRole: "EXPERT", ...detail };
  const reviewer = { assignmentRole: "REVIEWER", ...detail };
  const products = renderExpertScope(preparer);
  const facilities = renderExpertScope(preparer, "facilities");
  const changes = renderExpertScope({ ...preparer, scopeHistory: [{ at: "2026-12-28", title: "年度范围第 1 版确认", detail: "沈悦 具名确认", state: "当前版本" }] }, "changes");
  for (const html of [products, facilities, changes]) {
    assert.match(html, /data-expert-scope-tab="products"/);
    assert.match(html, /data-expert-scope-tab="facilities"/);
    assert.match(html, /data-expert-scope-tab="changes"/);
    assert.match(html, /客户重新确认范围/);
  }
  assert.match(products, /data-expert-scope-edit="product"/);
  assert.match(facilities, /data-expert-scope-edit="facility"/);
  assert.match(facilities, /data-expert-scope-edit="production_link"/);
  assert.match(changes, /沈悦 具名确认/);
  for (const tab of ["products", "facilities", "changes"]) {
    const html = renderExpertScope(reviewer, tab);
    assert.doesNotMatch(html, /data-expert-scope-edit=/);
    assert.match(html, /复核人只读查看/);
  }
});

test("customer plan has four content-first tabs and distinguishes formal content from the summary download", () => {
  const content = draftPlan(scope, { year: 2026 });
  const plan = { id: "plan-1", revision: 1, status: "PUBLISHED", current: true, content, contentSha256: "sha",
    preparedBy: "林专家", reviewedBy: "周复核", comments: [] };
  const html = renderCustomer({ user: { roles: ["customer_admin"] }, tenant: { isDemo: false }, monitoringPlan: [
    { projectId: "project-1", published: plan, revisions: [{ revision: 1, status: "PUBLISHED", preparedBy: "林专家" }] }], assets: [] },
  { id: "project-1", sealedAt: null }, "<div>责任链</div>");
  assert.equal((html.match(/data-plan-tab=/g) || []).length, 4);
  assert.match(html, /data-plan-panel="body"/);
  assert.match(html, /data-plan-panel="review"/);
  assert.match(html, /data-plan-panel="sources"/);
  assert.match(html, /data-plan-chapter="22"/);
  assert.match(html, /当前版本为独立复核通过的中文确认稿/);
  assert.match(html, /下载计划摘要/);
  assert.match(html, /英文翻译须另行对照复核/);
  assert.match(html, /查看监测方法与备注/);
  assert.match(html, /data-plan-tab="versions"/);
  assert.match(html, /A\.5 14 · 前体来源与消耗/);
  assert.doesNotMatch(html, /data-plan-control-save=/);
  assert.match(html, /class="plan-method-overview"/);
  assert.match(html, /<details class="plan-data-chain"/);
  assert.match(html, /<details class="plan-data-group"/);
  assert.match(html, /<details class="plan-data-item"/);
  assert.match(html, /<details class="plan-method-appendix"/);
  const stale = renderCustomer({ user: { roles: ["customer_admin"] }, tenant: { isDemo: false }, monitoringPlan: [
    { projectId: "project-1", published: { ...plan, status: "SIGNED", current: false }, revisions: [] }], assets: [] },
  { id: "project-1", sealedAt: null });
  assert.match(stale, /范围已变更，待修订/);
  assert.match(stale, /只供历史查阅/);
  assert.doesNotMatch(stale, /data-plan-decision="sign"/);
});

test("customer reads saved working chapters before publication without seeing an old plan as current", () => {
  const oldContent = draftPlan(scope, { year: 2026 });
  oldContent.sections = oldContent.sections.filter((section) => section.id !== "annex");
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 2, { chineseText: "一厂按批次记录钢板生产数量，并与成品入库单核对。具体生产线及计量点仍由专家结合企业资料逐项核实。",
    basis: "已核对生产记录", evidence: "E-01" });
  const old = { id: "old", revision: 1, status: "SIGNED", current: true, content: oldContent, comments: [] };
  const preview = { id: "draft", revision: 2, status: "DRAFT", current: true, content,
    annexReadiness: annexReadiness(content), ledgerFormDrafts: ledgerFormDrafts(content), comments: [] };
  const html = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", preview, published: old, revisions: [{ revision: 2, status: "DRAFT" }, { revision: 1, status: "SIGNED" }] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.match(html, /第 2 版中文工作稿 · 专家编制中/);
  assert.match(html, /一厂按批次记录钢板生产数量/);
  assert.match(html, /均非最终计划，不能签收或作为交付文件/);
  assert.doesNotMatch(html, /旧版无正式章节|data-plan-decision="sign"|下载已确认中文计划/);
  assert.match(html, /下载上一已发布版摘要/);
  assert.doesNotMatch(html, /Agent 候选已填入编辑区/);
  const reviewing = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", preview: { ...preview, status: "IN_REVIEW" }, published: old, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.match(reviewing, /第 2 版中文工作稿 · 独立复核中/);
  assert.doesNotMatch(reviewing, /data-plan-decision="sign"/);
  const empty = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", preview: { ...preview, content: oldContent }, published: old, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.match(empty, /本章尚无专家已保存的正文/);
  assert.doesNotMatch(empty, /旧版无正式章节|前往申请修订/);
  const withCandidates = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", preview: { ...preview, content: oldContent, annexReadiness: annexReadiness(oldContent) },
      candidatePreviews: [{ number: 4, chineseText: "生产流程中文初稿，工艺边界仍待核实。", source: "ASSISTED", facts: ["生产记录 · S1R5"] }],
      published: old, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.match(withCandidates, /生产流程中文初稿，工艺边界仍待核实/);
  assert.match(withCandidates, /04 · 生产流程与路线[\s\S]*中文初稿 · 待专家审核/);
  assert.match(withCandidates, /0\/21 章工作稿已保存/);
  assert.doesNotMatch(withCandidates, /data-plan-annex-open="4"|data-plan-decision="sign"|下载已确认中文计划/);
});

test("expert and customer share the same ledger-form and process-sketch views", () => {
  const content = draftPlan(scope, { year: 2026 });
  const plan = { id: "plan-1", revision: 2, status: "PUBLISHED", current: true, content,
    ledgerFormDrafts: ledgerFormDrafts(content), processFlowDraft: processFlowDraft(scope), comments: [] };
  const expert = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: plan, published: plan, events: [] } });
  const customer = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", published: plan, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  for (const html of [expert, customer]) {
    assert.match(html, /监测台账与对账表/);
    assert.match(html, /计量器具与检定校准台账/);
    assert.match(html, /工艺关系示意图 · 待核定/);
    assert.match(html, /一厂/);
    assert.match(html, /data-plan-chapter-row="04"[\s\S]*?plan-annex-row__figure[\s\S]*?工艺关系示意图/);
    assert.match(html, /data-plan-chapter-row="13"[\s\S]*?本版尚未关联受控系统边界图/);
    assert.match(html, /data-plan-chapter-row="13"[\s\S]*?系统边界工作图 · 待核定/);
    assert.match(html, /设施边界 · 一厂 · 待现场核定/);
    assert.match(html, /用能点、排放源流、计量点：待企业提供并由专家核定/);
  }
  assert.match(customer, /空表不代表企业已经执行/);
});

test("expert, reviewer and customer see cited ordered process candidates before approval", () => {
  const content = draftPlan(scope, { year: 2026 });
  const proposed = processFlowDraft(scope).map((route, index) => index === 0 ? { ...route, proposal: true,
    steps: [{ label: "一厂冷轧", location: "INSIDE", sources: ["物料清单.xlsx · S1R4"] },
      { label: "外发热镀锌", location: "OUTSIDE", sources: ["物料清单.xlsx · S1R8"] }],
    openQuestions: ["外协天然气分摊依据"] } : route);
  const plan = { id: "plan-1", revision: 2, status: "DRAFT", current: true, content,
    ledgerFormDrafts: ledgerFormDrafts(content), processFlowDraft: proposed, comments: [] };
  const detail = { projectId: "project-1", scope: { confirmation: { current: true } },
    monitoringPlan: { latest: plan, published: null, events: [] } };
  const customer = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", preview: plan, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  for (const html of [renderExpert({ ...detail, assignmentRole: "EXPERT" }),
    renderExpert({ ...detail, assignmentRole: "REVIEWER" }), customer]) {
    assert.match(html, /一厂冷轧[\s\S]*外发热镀锌/);
    assert.match(html, /物料清单.xlsx · S1R4/);
    assert.match(html, /外协天然气分摊依据/);
    assert.match(html, /Agent 候选 · 待双方核对/);
  }
});

test("the controlled boundary original is reviewable inside chapter 13 for expert, reviewer and customer", () => {
  const content = draftPlan(scope, { year: 2026 });
  const diagramId = "11111111-1111-4111-8111-111111111111";
  editAnnexItem(content, 13, { diagramEvidenceId: diagramId });
  const plan = { id: "plan-1", revision: 2, status: "IN_REVIEW", current: true, content,
    ledgerFormDrafts: ledgerFormDrafts(content), processFlowDraft: processFlowDraft(scope), comments: [] };
  const expertDetail = { projectId: "project-1", scope: { confirmation: { current: true } },
    monitoringPlan: { latest: plan, published: plan, events: [], diagramFiles: [{ id: diagramId, filename: "边界图.png", sha256: "abc" }] } };
  const customer = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", preview: plan, published: plan, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  for (const html of [renderExpert({ ...expertDetail, assignmentRole: "EXPERT" }),
    renderExpert({ ...expertDetail, assignmentRole: "REVIEWER" }), customer]) {
    for (const chapter of ["04", "13"]) {
      assert.match(html, new RegExp(`data-plan-chapter-row="${chapter}"[\\s\\S]*?data-plan-controlled-figure="${diagramId}"`));
      assert.match(html, new RegExp(`alt="第 ${Number(chapter)} 章关联的受控系统边界与工艺流程图"`));
    }
    assert.match(html, /已关联受控图件；请对照正文核对设施、工序、表计和外协归属/);
    assert.doesNotMatch(html, /系统边界工作图 · 待核定|工艺关系示意图 · 待核定/);
  }
});

test("complete unreviewed controls show chapter 22 as ready for whole-plan submission", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 22, { chineseText: "一厂按月核对计量、原始记录、录入权限、内部复核、异常纠正及版本留痕，并由指定岗位保存受控记录。",
    basis: "已核对设施控制程序", evidence: "模拟记录 E-22" });
  for (const control of content.sections.find((section) => section.id === "controls").items) {
    Object.assign(control, { applicability: "APPLICABLE", procedure: "每月核对原始记录并登记差异", frequency: "每月",
      ownerRole: "计量主管", record: "受控台账", reviewed: false, confirmed: false });
  }
  assert.equal(chapterReviewStatus(content, 22).canAccept, true);
  assert.ok(annexReadiness(content).missing.some((row) => row.number === 22));
  const plan = { id: "plan-1", revision: 3, status: "DRAFT", current: true, content,
    annexReadiness: annexReadiness(content), chapterReview: { 22: chapterReviewStatus(content, 22) },
    ledgerFormDrafts: ledgerFormDrafts(content), comments: [] };
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: plan, events: [] } });
  assert.match(html, /data-plan-chapter="22"[^>]*>[\s\S]*?<small>已编制 · 随提交确认<\/small>/);
});

test("legacy plan explains the real gap by role; a revised chapter shows authored content", () => {
  const oldContent = draftPlan(scope, { year: 2026 });
  oldContent.sections = oldContent.sections.filter((section) => section.id !== "annex");
  const old = { id: "plan-1", revision: 1, status: "SIGNED", current: true, content: oldContent,
    contentSha256: "a".repeat(64), preparedBy: "王晨", comments: [] };
  const customer = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", published: old, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.match(customer, /旧版无正式章节/);
  assert.match(customer, /这不是你漏填或未展开/);
  assert.match(customer, /前往申请修订/);
  const expert = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: old, published: old, events: [] } });
  assert.match(expert, /请起草修订版/);
  assert.match(expert, /起草监测计划修订版/);
  const reviewer = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "REVIEWER",
    monitoringPlan: { latest: old, published: old, events: [] } });
  assert.match(reviewer, /请等待编制专家提交修订版/);
  assert.doesNotMatch(reviewer, /data-plan-draft=/);

  const revisedContent = draftPlan(scope, { year: 2026 });
  editAnnexItem(revisedContent, 7, { applicability: "APPLICABLE",
    chineseText: "一厂每月记录仪表读数，并与发票和维护记录核对。",
    basis: "计量程序第 2 版", evidence: "MTR-07" });
  const revised = { ...old, revision: 2, status: "PUBLISHED", content: revisedContent,
    annexReadiness: annexReadiness(revisedContent) };
  const published = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", published: revised, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.match(published, /一厂每月记录仪表读数/);
  assert.match(published, /已编制/);
  assert.doesNotMatch(published, /旧版无正式章节/);
});

test("expert plan opens in focused reading mode with data and control drawers", () => {
  const content = draftPlan(scope, { year: 2026 });
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan: { latest: { id: "plan-1", revision: 1, status: "DRAFT", content }, events: [] } });
  assert.equal((html.match(/data-plan-tab=/g) || []).length, 4);
  assert.match(html, /data-plan-chapter="02" aria-current="true"/);
  assert.match(html, /data-plan-chapter-row="03" hidden/);
  assert.match(html, /plan-data-list/);
  assert.match(html, /data-plan-structured-open="data"/);
  assert.match(html, /data-plan-structured-dialog="data"/);
  assert.match(html, /name="source"/);
  assert.match(html, /name="check"/);
  assert.match(html, /data-plan-structured-open="controls"/);
  assert.match(html, /data-plan-structured-dialog="controls"/);
  assert.doesNotMatch(html, /class="plan-editor"/);
  assert.equal((html.match(/data-plan-control-save=/g) || []).length, 8);
  const signed = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: { id: "plan-1", revision: 1, status: "SIGNED", current: true, content },
      published: { id: "plan-1", revision: 1, status: "SIGNED", current: true, content }, events: [] } });
  assert.match(signed, /起草监测计划修订版/);
});

test("expert sees all chapter candidates and asynchronous progress without opening each topic", () => {
  const content = draftPlan(scope, { year: 2026 });
  const agentJobs = Array.from({ length: 21 }, (_, index) => ({ id: `job-${index}`, topicNumber: index + 2,
    status: index === 20 ? "QUEUED" : "SUCCEEDED", current: true,
    draftSuggestion: index === 20 ? null : { kind: "REVIEW_DRAFT", chineseText: "待专家核对的客户章节草案", basis: "当前范围" },
    candidates: [], questions: [] }));
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: { id: "plan-1", revision: 2, status: "DRAFT", current: true, content }, agentJobs,
      agentEnabled: true, agentAvailable: true, sourceManifest: { current: true, sha256: "example", readableCount: 1 }, events: [] } });
  assert.match(html, /可审候选 20\/21 章 · 后台处理中 1 章/);
  assert.match(html, /将 20 章候选和 8 项控制建议保存为待核稿/);
  assert.match(html, /生成全部章节候选/);
  assert.match(html, /查看最新结果/);
});

test("each authored paragraph opens a contextual source drawer without changing tabs", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 2, { applicability: "APPLICABLE", chineseText: "一厂按批次记录合格钢板产量。\n异常数值由生产主管记录并复核。",
    basis: "现场流程核对", evidence: "生产记录 E-01" });
  const candidate = { number: 2, chineseText: "一厂记录钢板产量。", basis: "生产记录",
    source: "ASSISTED", facts: ["生产记录.xlsx · S1R2"], candidates: [{ id: "candidate-1", fact: "钢板产量记录", quote: "钢板 | 1000",
      filename: "生产记录.xlsx", sourceRef: "S1R2", evidenceId: "file-1" }] };
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: { id: "plan-1", revision: 2, status: "DRAFT", content }, templateSuggestions: [candidate], events: [] } });
  assert.match(html, /data-plan-paragraph="0"/);
  assert.match(html, /data-plan-paragraph="1"/);
  assert.match(html, /查看本段候选与原件/);
  assert.match(html, /data-plan-candidate-dialog="02"/);
  assert.match(html, /data-plan-selected-paragraph/);
  assert.match(html, /data-expert-evidence="file-1"/);
  assert.match(html, /data-plan-candidate-id="candidate-1"/);
  assert.match(html, /data-plan-primary-candidates/);
  assert.match(html, /data-plan-other-candidates/);
  assert.match(html, /data-plan-more-candidates hidden/);
  assert.match(html, /data-plan-candidate-link/);
  assert.match(html, /本段尚未关联原件线索/);
  assert.match(html, /class="portal-help-tip"/);
  const reviewer = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "REVIEWER",
    monitoringPlan: { latest: { id: "plan-1", revision: 2, status: "IN_REVIEW", content }, events: [] } });
  assert.match(reviewer, /<button class="text-button" type="button" data-plan-candidate-open="02">查看本段依据<\/button>/);
  assert.match(reviewer, /装置与生产工艺的正文依据/);
  assert.match(reviewer, /请由与本版制备人不同的复核员审核/);
  assert.doesNotMatch(reviewer.match(/<form class="expert-plan-review"[\s\S]*?<\/form>/)?.[0] || "", /samePersonReason/);
  assert.doesNotMatch(reviewer, /data-plan-candidate-id="candidate-1"/);
});

test("paragraph source matching only promotes overlapping lines for expert review", () => {
  const candidate = (fact, quote) => ({ querySelector: (selector) => ({ textContent: selector === "strong" ? fact : quote }) });
  assert.ok(candidateSimilarity("一厂按批次记录热镀锌钢板合格品入库数。",
    candidate("热镀锌钢板入库数量", "热镀锌钢板 | 1,200 | 外发镀锌后回厂入库数")) > 0);
  assert.equal(candidateSimilarity("一厂按批次记录热镀锌钢板合格品入库数。",
    candidate("天然气仪表校准", "能源管理员检查流量计证书")), 0);
});

test("assigned preparer can add source files in the plan while reviewer cannot", () => {
  const content = draftPlan(scope, { year: 2026 });
  const detail = { projectId: "project-1", scope: { confirmation: { current: true } },
    capabilities: { evidenceUpload: true }, materialRequests: [{ id: "material-1", dataItemCode: "SCOPE_DOCUMENTS" }],
    monitoringPlan: { latest: { id: "plan-1", revision: 2, status: "DRAFT", content }, events: [], agentEnabled: true } };
  const expert = renderExpert({ ...detail, assignmentRole: "EXPERT" });
  assert.match(expert, /data-expert-source-upload="project-1"/);
  assert.match(expert, /data-material-request="material-1"/);
  assert.match(expert, /<label class="plan-source-upload__drop" data-expert-source-drop><input class="plan-source-upload__input" type="file"/);
  assert.match(expert, /将文件拖到这里，或点击选择文件/);
  assert.match(expert, /data-expert-source-files aria-live="polite">尚未选择文件/);
  assert.match(expert, /上传原件/);
  assert.match(expert, /重新核对并更新|核对并建立清单/);
  assert.match(expert, /此操作不重新解析文件，也不改动已保存的计划正文/);
  assert.match(expert, /data-plan-diagram-upload="project-1" data-material-request="material-1"/);
  assert.match(expert, /工艺与边界图样候选/);
  assert.match(expert, /data-plan-diagram-confirm hidden/);
  assert.doesNotMatch(expert, /data-plan-diagram-send/);
  const reviewer = renderExpert({ ...detail, assignmentRole: "REVIEWER" });
  assert.doesNotMatch(reviewer, /data-expert-source-upload=/);
  assert.doesNotMatch(reviewer, /data-plan-diagram-upload=/);
});

test("Agent workflow draws a source-based diagram candidate and marks unknown monitoring points", () => {
  const labels = [];
  const context = { fillRect() {}, strokeRect() {}, measureText: (value) => ({ width: value.length * 15 }),
    fillText: (value) => labels.push(value) };
  const canvas = { getContext: () => context, toDataURL: () => "data:image/png;base64,AA==" };
  const draw = vm.runInNewContext(`${source}\n${expertSource}\nplanDiagramCandidate`, {
    safe, statusChip: (value) => `<chip>${value}</chip>`,
    document: { addEventListener() {}, createElement: () => canvas },
  });
  assert.equal(draw(processFlowDraft(scope), 2), "data:image/png;base64,AA==");
  assert.ok(labels.some((value) => value.includes("钢板")));
  assert.ok(labels.some((value) => value.includes("投入待核实")));
  assert.ok(labels.some((value) => value.includes("计量点、排放点")));
  assert.throws(() => draw(processFlowDraft(scope), 2, true), /缺少已确认工序/);
  assert.throws(() => draw([{ ...processFlowDraft(scope)[0], proposal: true,
    steps: [{ label: "外发镀锌", location: "OUTSIDE" }] }], 2, true), /仍有候选/);
});

test("chapter translation stays private and cannot be offered as a complete bilingual deliverable", () => {
  const content = draftPlan(scope, { year: 2026 });
  const signed = { id: "plan-2", revision: 2, status: "SIGNED", current: true, content, contentSha256: "a".repeat(64),
    annexReadiness: { done: 22, total: 22, missing: [] }, preparedBy: "王晨", comments: [] };
  const base = { projectId: "project-1", scope: { confirmation: { current: true } },
    monitoringPlan: { latest: signed, published: signed, signed, events: [], agentEnabled: true, agentAvailable: true } };
  const start = renderExpert({ ...base, assignmentRole: "EXPERT" });
  assert.match(start, /data-plan-bilingual-start="project-1"/);
  const candidate = { englishText: "The first installation records readings every month.", englishBasis: "Accepted metering procedure.", model: "test-model" };
  const bilingual = { planId: signed.id, status: "DRAFT", progress: { done: 0, total: 21 },
    translations: {}, suggestions: { "2": candidate } };
  const expert = renderExpert({ ...base, assignmentRole: "EXPERT", monitoringPlan: { ...base.monitoringPlan, bilingual } });
  assert.match(expert, /Agent 候选 · 待专家审查/);
  assert.match(expert, /data-plan-translation-adopt="2"/);
  assert.match(expert, /data-plan-translation-suggest="2"/);
  assert.match(expert, /提交完整英文译稿复核/);
  assert.match(expert, /附表尚未全部翻译/);
  const customer = (state) => renderCustomer({ user: { roles: ["customer_admin"] }, tenant: { isDemo: false },
    monitoringPlan: [{ projectId: "project-1", published: signed, bilingual: state, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.doesNotMatch(customer(null), /data-plan-format="bilingual"/);
  const reviewer = renderExpert({ ...base, assignmentRole: "REVIEWER", monitoringPlan: { ...base.monitoringPlan,
    bilingual: { ...bilingual, status: "IN_REVIEW", translationSha256: "b".repeat(64), suggestions: {} } } });
  assert.match(reviewer, /完整英文译稿复核通过/);
  assert.doesNotMatch(reviewer, /data-plan-translation-suggest=/);
  assert.doesNotMatch(customer({ ...bilingual, status: "APPROVED" }), /data-plan-format="bilingual"/);
  const legacyExpert = renderExpert({ ...base, assignmentRole: "EXPERT", monitoringPlan: { ...base.monitoringPlan,
    bilingual: { ...bilingual, status: "APPROVED", appendixProgress: { done: 0, total: 1, missing: ["data:old"] } } } });
  assert.match(legacyExpert, /补齐附表并重新复核/);
  const appendixRows = require("../packages/platform/monitoring-plan-bilingual.js").appendixTranslationRows(content);
  const appendixDraft = renderExpert({ ...base, assignmentRole: "EXPERT", monitoringPlan: { ...base.monitoringPlan,
    bilingual: { ...bilingual, appendixRows, appendixProgress: { done: 0, total: appendixRows.length,
      missing: appendixRows.map((item) => item.key) } } } });
  assert.match(appendixDraft, /data-plan-appendix-suggest/);
  assert.match(appendixDraft, /plan-appendix-translation-form/);
  const complete = { ...bilingual, status: "APPROVED", progress: { done: 21, total: 21 },
    appendixRows, appendixProgress: { done: appendixRows.length, total: appendixRows.length, missing: [] },
    translations: { appendices: Object.fromEntries(appendixRows.map((item) => [item.key, {
      englishTitle: `Reviewed ${item.key}`, englishText: "The signed monitoring source was reviewed." }])) } };
  const delivered = customer(complete);
  assert.match(delivered, /data-plan-format="english"/);
  assert.match(delivered, /data-plan-format="bilingual"/);
  const expertComplete = renderExpert({ ...base, assignmentRole: "EXPERT", monitoringPlan: { ...base.monitoringPlan, bilingual: complete } });
  assert.match(expertComplete, /data-expert-plan-english="project-1"/);
  assert.match(expertComplete, /data-expert-plan-bilingual="project-1"/);
});

test("unfinished Chinese draft explains the future bilingual steps without enabling translation", () => {
  const content = draftPlan(scope, { year: 2026 });
  const draft = { id: "plan-2", revision: 2, status: "DRAFT", current: true, content,
    annexReadiness: { done: 1, total: 22, missing: [] } };
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: draft, published: null, signed: null, events: [] } });
  assert.match(html, /中英对照交付路径/);
  assert.match(html, /<details class="plan-version-history"><summary>本版操作记录/);
  assert.match(html, /正式内容 1\/22 项/);
  assert.match(html, /双人对照复核/);
  assert.match(html, /data-plan-publish="project-1"\s*>审核后提交独立复核/);
  assert.match(html, /data-plan-submit-blockers hidden/);
  assert.match(html, /data-plan-submit-chapter="2"/);
  assert.match(html, /核对范围、工艺与边界/);
  assert.match(html, /核对计量与核算方法/);
  assert.match(html, /判断条件章节是否适用/);
  assert.match(html, /核实逐设施控制/);
  assert.match(html, /其他章节核对/);
  assert.match(html, /候选可一次保存为待核工作稿/);
  assert.match(html, /<section class="plan-worklist plan-submit-panel" aria-label="提交监测计划">/);
  assert.match(html, /整份提交：通读后只需提交一次/);
  assert.match(html, /data-plan-submit-details aria-expanded="false">查看待处理章节/);
  assert.match(html, /21 章待核验/);
  assert.equal((html.match(/data-plan-publish="project-1"/g) || []).length, 1, "one whole-plan submission action");
  assert.doesNotMatch(expertSource, /dataset\.planReady/, "the UI must not block server-side candidate adoption before submission");
  assert.doesNotMatch(html, /data-plan-bilingual-start=/);
});

test("expert receives a prefilled template in each empty chapter while customer sees only saved content", () => {
  const content = draftPlan(scope, { year: 2026 });
  const templateSuggestions = planTemplateSuggestions(scope, content);
  const plan = { id: "plan-1", revision: 2, status: "DRAFT", current: true, content,
    annexReadiness: annexReadiness(content) };
  const expert = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan: { latest: plan, templateSuggestions, events: [] } });
  assert.match(expert, /中文模板待审/);
  assert.match(expert, /范围中文模板已填入编辑区/);
  assert.match(expert, /data-plan-template-reset/);
  assert.match(expert, /已有中文模板/);
  assert.match(expert, /data-plan-draft-paragraph="0"/);
  assert.match(expert, /尚未计入正式正文/);
  assert.match(expert, /data-plan-candidate-open="02">查看本段候选与原件/);
  assert.doesNotMatch(expert, /本章尚无正式正文/);
  assert.match(expert, /72085120/);
  assert.match(expert, /name="chineseText"[^>]*>已确认的 2026 年度产品清单/);
  const customer = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", published: { ...plan, status: "SIGNED" }, revisions: [] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.doesNotMatch(customer, /范围中文模板已填入编辑区|中文模板待审/);
});

test("whole-plan review leaves chapter editing optional and shows missing work inside the drawer", () => {
  const content = draftPlan(scope, { year: 2026 });
  const plan = { id: "plan-1", revision: 2, status: "DRAFT", current: true, content,
    annexReadiness: annexReadiness(content), chapterReview: Object.fromEntries([2, 7, 13, 22].map((number) => [number, chapterReviewStatus(content, number)])) };
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: plan, templateSuggestions: planTemplateSuggestions(scope, content), events: [] } });
  assert.match(html, /data-plan-annex-open="02">查看或修改本章<\/button>/);
  assert.match(html, /待补 3 项 · 保存中文正式正文/);
  assert.match(html, /<ul><li>保存中文正式正文（至少 40 字；候选不计入）<\/li>/);
  assert.match(html, /登记已核对的判断依据/);
  assert.match(html, /登记已核对的原件及证据编号/);
  assert.match(html, /补齐数据方法/);
  assert.match(html, /关联已上传的受控边界图原件/);
  assert.match(html, /type="submit" value="save">保存待核稿/);
  assert.match(html, /type="submit" value="accept">核对无误，采用并认可本章/);
  assert.match(html, /查看待处理章节/);
  assert.doesNotMatch(html, /保存并认可本章/);
  assert.doesNotMatch(html, /data-plan-confirm-kind="chapter"/);
});

test("source-backed draft stays visible for expert editing without permitting premature paragraph links", () => {
  const content = draftPlan(scope, { year: 2026 });
  const suggestion = { number: 2, source: "ASSISTED", chineseText: "一厂记录合格品产量。", basis: "生产台账",
    facts: ["生产台账.xlsx · S1R4"], candidates: [{ id: "candidate-1", fact: "一厂产量", quote: "钢板 | 1000",
      filename: "生产台账.xlsx", sourceRef: "S1R4", evidenceId: "evidence-1" }] };
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: { id: "plan-1", revision: 2, status: "DRAFT", content }, templateSuggestions: [suggestion],
      agentJobs: [{ id: "11111111-1111-1111-1111-111111111111", topicNumber: 2, status: "SUCCEEDED", current: true,
        draftSuggestion: { chineseText: suggestion.chineseText, basis: suggestion.basis }, candidates: suggestion.candidates }], events: [] } });
  assert.match(html, /已有中文初稿/);
  assert.match(html, /<p data-plan-paragraph-text lang="zh-CN">一厂记录合格品产量。<\/p>/);
  assert.match(html, /data-plan-draft-paragraph="0"/);
  assert.match(html, /打开原件/);
  assert.match(html, /data-plan-candidate-discard="11111111-1111-1111-1111-111111111111"/);
  assert.match(html, /原件引用或理解错误/);
  assert.doesNotMatch(html, /data-plan-candidate-id="candidate-1"/);
});

test("discarded Agent draft is not offered again for chapter adoption", () => {
  const content = draftPlan(scope, { year: 2026 });
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: { id: "plan-1", revision: 2, status: "DRAFT", content },
      agentJobs: [{ id: "11111111-1111-1111-1111-111111111111", topicNumber: 2, status: "SUCCEEDED", current: true,
        review: { decision: "DISCARDED", note: "原件引用错误" }, draftSuggestion: { chineseText: "错误的候选正文", basis: "错误依据" }, candidates: [] }],
      templateSuggestions: planTemplateSuggestions(scope, content), events: [] } });
  const chapterBody = html.split('data-plan-panel="review"')[0];
  assert.doesNotMatch(chapterBody, /错误的候选正文/);
  assert.match(chapterBody, /范围中文模板已填入编辑区/);
});

test("a complete chapter waits for one whole-plan submission without a per-chapter click", () => {
  const content = draftPlan(scope, { year: 2026 });
  editAnnexItem(content, 2, { chineseText: "一厂按批次记录钢板产量，依据生产系统与成品入库单核对合格产量及实际工艺边界，异常由生产主管记录处理。",
    basis: "已核对生产记录与设施边界", evidence: "生产台账 E-01" });
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: { id: "plan-1", revision: 2, status: "DRAFT", content, annexReadiness: annexReadiness(content),
      chapterReview: { 2: chapterReviewStatus(content, 2) }, ledgerFormDrafts: ledgerFormDrafts(content) }, events: [] } });
  assert.match(html, /data-plan-annex-open="02">修改本章<\/button>/);
  assert.match(html, /内容齐备；可直接认可或在整份提交时一并确认/);
  assert.match(html, /name="applicability" value="APPLICABLE"/);
  assert.doesNotMatch(html, /data-plan-confirm-kind="data"|data-plan-confirm-kind="control"|data-plan-confirm-kind="ledger"/);
  assert.match(html, /可随提交确认/);
  assert.match(html, /data-plan-related-open="data,ledgers"/);
  assert.match(html, /data-plan-related="data"/);
  assert.match(html, /class="portal-help-tip" tabindex="0" role="img" aria-label=/);
  assert.doesNotMatch(html, /class="portal-help-tip"[^>]*>\?<\/span>/);
});

test("a new draft is shown as the active monitoring stage even when the old plan was signed", () => {
  const old = { revision: 1, status: "SIGNED", current: true };
  const draft = { revision: 2, status: "DRAFT", current: true };
  const overview = renderExpertOverview({ year: 2026, tenantName: "华东精工", assignmentRole: "EXPERT",
    content: { products: [], facilities: [] }, questions: [], scope: { confirmation: { current: true, revision: 1 } },
    monitoringPlan: { latest: draft, published: old } }, { missingFactors: [], snapshots: [] });
  assert.match(overview, /cbam-overview__phase is-current[^>]*data-expert-section="plan"[\s\S]*?第 2 版编制中/);
  assert.match(overview, /核对并完善监测计划草稿/);
  assert.doesNotMatch(overview, /客户已签收/);
});

test("reviewer previews the current draft and its candidate instead of an empty older signed version", () => {
  const content = draftPlan(scope, { year: 2026 });
  const draft = { id: "plan-2", revision: 2, status: "DRAFT", current: true, content, annexReadiness: annexReadiness(content) };
  const old = { id: "plan-1", revision: 1, status: "SIGNED", current: true, content: draftPlan(scope, { year: 2026 }) };
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "REVIEWER",
    monitoringPlan: { latest: draft, published: old, reviewerSuggestions: [{ number: 2, source: "ASSISTED",
      chineseText: "一厂按原件记录冷轧工序，设备边界仍待核定。", basis: "原件待核", facts: [], candidates: [] }], events: [] } });
  assert.match(html, /第 2 版中文计划/);
  assert.match(html, /一厂按原件记录冷轧工序/);
  assert.match(html, /待专家提交独立复核后才能审核通过/);
  assert.doesNotMatch(html, /data-plan-publish=|class="expert-plan-review"/);
});

test("submitted plan offers its preparer a revision entry while reviewer stays read only", () => {
  const content = draftPlan(scope, { year: 2026 });
  const latest = { id: "plan-3", revision: 3, status: "IN_REVIEW", current: true, content,
    contentSha256: "a".repeat(64) };
  const detail = { projectId: "project-1", scope: { confirmation: { current: true } },
    monitoringPlan: { latest, events: [] } };
  const expert = renderExpert({ ...detail, assignmentRole: "EXPERT" });
  assert.match(expert, /data-plan-withdraw="project-1" data-plan-id="plan-3"/);
  assert.match(expert, /撤回并修订/);
  assert.doesNotMatch(expert, /data-plan-publish="project-1"/);
  const reviewer = renderExpert({ ...detail, assignmentRole: "REVIEWER" });
  assert.doesNotMatch(reviewer, /data-plan-withdraw=/);
});

test("expert sees actual source readiness without calling it an Agent draft", () => {
  const html = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, content: scope,
    assignmentRole: "EXPERT", monitoringPlan: { latest: null, sourceInventory: [
      { id: "e-1", filename: "入库台账.pdf", documentType: "GOODS_RECEIPT", status: "PARSED_CURRENT" },
      { id: "e-2", filename: "校准记录.jpg", documentType: "OTHER", status: "ORIGINAL_ONLY" },
    ] } });
  assert.match(html, /起草依据与原件状态/);
  assert.match(html, /2 份原件，其中 1 份已解析/);
  assert.match(html, /入库台账.pdf/);
  assert.match(html, /校准记录.jpg/);
  assert.match(html, /采购与入库<\/span><small>已见 原料入库/);
  assert.match(html, /成品生产与出库<\/span><small>未见对应类别原件/);
  assert.match(html, /前体供应商声明<\/span><small>未见对应类别原件/);
  assert.match(html, /解析可用不代表 Agent 已读取或专家已采用/);
  assert.match(html, /文本已解析 · 可供候选引用/);
  assert.doesNotMatch(html, /尚未生成计划候选/);
});

test("preparer sees the saved source manifest and reviewer cannot prepare one", () => {
  const content = draftPlan(scope, { year: 2026 });
  const monitoringPlan = { latest: { id: "plan-1", revision: 2, status: "DRAFT", current: true, content },
    agentEnabled: true, sourceManifest: { sha256: "a".repeat(64), readableCount: 24, unreadableCount: 1, current: false } };
  const preparer = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan });
  assert.match(preparer, /Agent 原件清单：原件或范围已变化/);
  assert.match(preparer, /24 份可读 · 1 份待处理/);
  assert.match(preparer, /重新核对并更新/);
  assert.match(preparer, /data-plan-sources="project-1"/);
  const reviewer = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "REVIEWER", monitoringPlan });
  assert.doesNotMatch(reviewer, /data-plan-sources=/);
  const disabled = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan: { ...monitoringPlan, agentEnabled: false } });
  assert.match(disabled, /企业尚未授权 Agent/);
  assert.doesNotMatch(disabled, /data-plan-sources=/);
});

test("only the assigned preparer sees source-cited Agent candidates before adoption", () => {
  const content = draftPlan(scope, { year: 2026 });
  const monitoringPlan = { latest: { id: "plan-1", revision: 2, status: "DRAFT", current: true, content },
    agentEnabled: true, agentAvailable: false, sourceManifest: { sha256: "a".repeat(64), readableCount: 1, unreadableCount: 0, current: true },
    agentJobs: [{ id: "job-1", topicNumber: 2, status: "SUCCEEDED", sourceLineCount: 1, candidates: [{ fact: "一厂位于佛山", quote: "一厂（佛山）", filename: "设施清单.xlsx", sourceRef: "S1R2" }], questions: ["请确认设备清单。"] }] };
  const expert = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan });
  assert.match(expert, /<h4>起草候选 /);
  assert.match(expert, /一厂位于佛山/);
  assert.match(expert, /<details open><summary>查看来源线索 · 1 条<\/summary>/);
  assert.match(expert, /设施清单.xlsx · S1R2/);
  assert.match(expert, /data-plan-topic="2"/);
  assert.match(expert, /data-plan-agent-review="job-1"/);
  assert.match(expert, /已核对，继续编制/);
  assert.match(expert, /企业核实单 · 第 2 版/);
  assert.ok(expert.indexOf('data-plan-panel="review"') < expert.indexOf("企业核实单 · 第 2 版"));
  assert.ok(expert.indexOf('data-plan-panel="sources"') < expert.indexOf("<h4>起草候选 "));
  assert.match(expert, /class="plan-verification__group" open><summary><strong>02 · 装置与生产工艺/);
  assert.match(expert, /专家待筛选/);
  assert.doesNotMatch(expert, /data-plan-agent-enqueue=/);
  const reviewer = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "REVIEWER", monitoringPlan });
  assert.doesNotMatch(reviewer, /一厂位于佛山/);
  const reviewed = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan: { ...monitoringPlan, agentJobs: [
      { ...monitoringPlan.agentJobs[0], review: { decision: "ACCEPTED", reviewer: "王晨", note: "已核原件" } }] } });
  assert.match(reviewed, /王晨已核对本章候选/);
  assert.doesNotMatch(reviewed, /data-plan-agent-review=/);
  const stale = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan: { ...monitoringPlan, agentJobs: [
      { ...monitoringPlan.agentJobs[0], current: false }] } });
  assert.match(stale, /历史记录 · 原件或范围已变化/);
  assert.doesNotMatch(stale, /data-plan-agent-review=/);
  assert.doesNotMatch(stale, /选入企业核实单/);
});

test("expert can send reviewed plan questions through the existing customer evidence workflow", () => {
  const content = draftPlan(scope, { year: 2026 });
  const question = "【监测计划·第2版·02章】请确认主要设备清单。";
  const monitoringPlan = { latest: { id: "plan-1", revision: 2, status: "DRAFT", current: true, content },
    agentJobs: [{ id: "job-1", topicNumber: 2, status: "SUCCEEDED", candidates: [],
      questions: ["请确认主要设备清单。", "请提供校准记录。"] }] };
  const base = { projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan, materialRequests: [{ id: "scope-request", dataItemCode: "SCOPE_DOCUMENTS", title: "范围资料" }] };
  const unsent = renderExpert(base);
  assert.match(unsent, /data-plan-verify-send="project-1"/);
  assert.match(unsent, /name="planVerificationQuestion" value="【监测计划·第2版·02章】请确认主要设备清单。"/);
  const answered = renderExpert({ ...base, questions: [{ id: "question-1", question, status: "ANSWERED",
    history: [{ text: "已上传一厂设备台账。" }] }] });
  assert.match(answered, /待专家处理/);
  assert.match(answered, /data-expert-question-close="question-1"/);
  assert.equal((answered.match(/name="planVerificationQuestion"/g) || []).length, 1, "sent question cannot be selected again");
  const reviewer = renderExpert({ ...base, assignmentRole: "REVIEWER", questions: [{ id: "question-1", question,
    status: "ANSWERED", history: [{ text: "已上传一厂设备台账。" }] }] });
  assert.doesNotMatch(reviewer, /data-expert-question-close=/);
});

test("latest quality-control template replaces old wording and sends its questions to the review list", () => {
  const content = draftPlan(scope, { year: 2026 });
  const monitoringPlan = { latest: { id: "plan-1", revision: 2, status: "DRAFT", current: true, content },
    agentJobs: [
      { id: "new", topicNumber: 22, status: "NEEDS_SOURCE_REVIEW", current: true, provider: "codex-session",
        draftSuggestion: { kind: "TEMPLATE_ONLY", chineseText: "表计、地磅及生产数据按设施核对并留存记录。" },
        questions: ["请提供两厂计量器具清单。"], candidates: [] },
      { id: "old", topicNumber: 22, status: "NEEDS_SOURCE_REVIEW", current: true, provider: "codex-session",
        draftSuggestion: { kind: "TEMPLATE_ONLY", chineseText: "建议逐设施建立控制清单。" },
        questions: ["请提供旧版控制清单。"], candidates: [] },
    ] };
  const html = renderExpertQuality({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan, materialRequests: [{ id: "scope-request", dataItemCode: "SCOPE_DOCUMENTS" }] });
  assert.match(html, /表计、地磅及生产数据按设施核对/);
  assert.match(html, /查看历史候选 · 1 次/);
  assert.match(html, /【监测计划·第2版·22章】请提供两厂计量器具清单/);
  assert.doesNotMatch(html, /请提供旧版控制清单/);
});

test("plan verification questions stay in the plan workbench instead of the generic material queue", () => {
  const html = renderExpertMaterialQuestions({ assignmentRole: "EXPERT", projectId: "project-1", questions: [
    { question: "【监测计划·第2版·02章】请确认设备清单。", status: "OPEN" },
    { question: "请提供供应商声明。", status: "OPEN", materialTitle: "前体资料", openedBy: "王晨" },
  ] });
  assert.doesNotMatch(html, /请确认设备清单/);
  assert.match(html, /请提供供应商声明/);
});

test("local assisted plan draft is labelled and remains separate from approved content", () => {
  const content = draftPlan(scope, { year: 2026 });
  const monitoringPlan = { latest: { id: "plan-1", revision: 2, status: "DRAFT", current: true, content },
    agentEnabled: true, sourceManifest: { sha256: "a".repeat(64), readableCount: 1, unreadableCount: 0, current: true },
    agentJobs: [{ id: "job-local", topicNumber: 4, status: "SUCCEEDED", provider: "codex-session",
      sourceLineCount: 4, candidates: [{ fact: "外协镀锌", quote: "丁镀锌厂", filename: "外协清单.xlsx", sourceRef: "S1R8" }],
      draftSuggestion: { kind: "SOURCE_BACKED_DRAFT", chineseText: "外协工序的边界仍须专家核对。", basis: "外协清单原件" },
      questions: ["请确认外协边界。"] }] };
  const expert = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan });
  assert.match(expert, /data-plan-topic="4"/);
  assert.doesNotMatch(expert, /Codex 本地辅助起草 · 未调用 Aiberm/);
  const renderTopic4 = vm.runInNewContext(`${source}\n${expertSource}\nexpertReview.planTopic = 4; expertPlan`,
    { safe, statusChip: (value) => `<chip>${value}</chip>`, document: { addEventListener() {} } });
  const focused = renderTopic4({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "EXPERT", monitoringPlan });
  assert.match(focused, /Codex 本地辅助起草 · 未调用 Aiberm/);
  assert.match(focused, /查看中文初稿 · 待专家核改/);
  assert.match(focused, /外协工序的边界仍须专家核对/);
  assert.match(focused, /此内容未写入中文确认稿/);
  const reviewer = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } },
    assignmentRole: "REVIEWER", monitoringPlan: { ...monitoringPlan, agentJobs: [], reviewerSuggestions: [{ number: 4,
      source: "ASSISTED", chineseText: "外协工序的边界仍须专家核对。", basis: "外协清单原件",
      facts: ["外协清单.xlsx · S1R8"], candidates: [] }] } });
  assert.match(reviewer, /外协工序的边界仍须专家核对/);
  assert.match(reviewer, /尚未提交独立复核/);
  assert.doesNotMatch(reviewer, /Codex 本地辅助起草 · 未调用 Aiberm/);
});

test("signed plan keeps a separate revision request visible to customer and expert", () => {
  const content = draftPlan(scope, { year: 2026 });
  const request = { kind: "REVISION_REQUEST", section: "数据与方法", text: "入库与领用来源需分开",
    author: "沈悦", side: "CUSTOMER", at: "2026-12-26T10:00:00Z" };
  const signed = { id: "plan-1", revision: 1, status: "SIGNED", current: true, content,
    contentSha256: "a".repeat(64), preparedBy: "林专家", comments: [request] };
  const customer = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", published: signed, revisions: [{ revision: 1, status: "SIGNED" }] }], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null });
  assert.match(customer, /data-plan-revision="project-1"/);
  assert.match(customer, /data-sha="a{64}"/);
  assert.match(customer, /修订申请 · 沈悦/);
  assert.doesNotMatch(customer, /尚无独立的签收后修订申请入口/);
  const readOnly = renderCustomer({ user: { roles: ["customer_approver"] }, monitoringPlan: [
    { projectId: "project-1", published: signed }], assets: [] }, { id: "project-1", year: 2026, sealedAt: null });
  assert.doesNotMatch(readOnly, /data-plan-revision=/);
  const expert = renderExpert({ projectId: "project-1", scope: { confirmation: { current: true } }, assignmentRole: "EXPERT",
    monitoringPlan: { latest: signed, published: signed, revisionRequests: [{ ...request, revision: 1 }], events: [] } });
  assert.match(expert, /企业修订申请 · 1/);
  assert.match(expert, /入库与领用来源需分开/);
  const next = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", published: { ...signed, revision: 2, comments: [] },
      revisionRequests: [{ ...request, revision: 1 }] }], assets: [] }, { id: "project-1", year: 2026, sealedAt: null });
  assert.match(next, /历史修订申请 · 1/);
  assert.match(next, /原第 1 版 · 沈悦/);
  assert.doesNotMatch(next, /\[object Observable\]/);
});

test("plan preparation keeps the same four-section navigation without a released file", () => {
  const html = renderCustomer({ user: { roles: ["customer_admin"] }, tenant: {}, monitoringPlan: [], assets: [] },
    { id: "project-1", sealedAt: null });
  assert.equal((html.match(/data-plan-tab=/g) || []).length, 4);
  assert.match(html, /尚无可交付版本/);
  assert.doesNotMatch(html, /data-monitoring-plan-download=/);
});

test("an older signed plan explains why new business-row controls are not silently backfilled", () => {
  const content = draftPlan(scope, { year: 2026 });
  content.sections.find((section) => section.id === "data").items = content.sections
    .find((section) => section.id === "data").items.filter((item) =>
      !["RAW_RECEIPT", "RAW_BALANCE", "FINISHED_MOVEMENT"].includes(item.dataItemCode));
  const plan = { id: "old-plan", revision: 1, status: "SIGNED", current: true, content, preparedBy: "专家" };
  const html = renderCustomer({ user: { roles: ["customer_admin"] }, monitoringPlan: [
    { projectId: "project-1", published: plan }], records: [], assets: [] },
  { id: "project-1", year: 2026, sealedAt: null }, "");
  assert.match(html, /本版计划尚未包含逐行业务台账/);
  assert.match(html, /旧版不自动补写/);
});

test("draft plan keeps process and data-gap decisions case-specific and supports actual collection cadence", () => {
  const content = draftPlan(scope, { year: 2026 });
  const scopeText = content.sections.find((section) => section.id === "scope").lines.join(" ");
  const defaultText = content.sections.find((section) => section.id === "defaults").lines.join(" ");
  assert.doesNotMatch(scopeText, /热浸镀锌、喷涂、热处理计入/);
  assert.doesNotMatch(defaultText, /该产品改按欧盟默认值整体估算/);
  const item = content.sections.find((section) => section.id === "data").items[0];
  editItem(content, item.key, { frequency: "MONTHLY" });
  assert.equal(item.frequency, "MONTHLY");
});

test("data methods collect movement originals separately from quantity requests", () => {
  const withPrecursor = { ...scope, products: [{ ...scope.products[0], precursors: [{ cnCode: "72083900", sourcing: "PURCHASED", supplier: "供应商" }] }] };
  const content = draftPlan(withPrecursor, { year: 2026 });
  const items = content.sections.find((section) => section.id === "data").items;
  const byCode = (code) => items.find((item) => item.dataItemCode === code);
  assert.ok(byCode("RAW_RECEIPT") && byCode("RAW_BALANCE") && byCode("FINISHED_MOVEMENT") && byCode("ELECTRICITY_FLOW"));
  assert.equal(byCode("RAW_RECEIPT").request, true);
  assert.equal(byCode("FINISHED_MOVEMENT").request, true);
  assert.equal(byCode("PRECURSOR_T").request, true);
  assert.equal(byCode("PRODUCTION_T").request, true);
  assert.equal(byCode("PRECURSOR_T").frequency, "PER_BATCH");
  assert.doesNotMatch(byCode("PRODUCTION_T").method, /出口量为依据/);
  editItem(content, byCode("RAW_RECEIPT").key, { source: "仓库逐批入库记录", check: "月末与领用和库存盘点核对" });
  const revision = draftPlan(withPrecursor, { year: 2026, previous: content });
  assert.equal(revision.sections.find((section) => section.id === "data").items.find((item) => item.key === byCode("RAW_RECEIPT").key).check,
    "月末与领用和库存盘点核对");
  const plan = { revision: 2, status: "PUBLISHED", current: true, content: revision, preparedBy: "专家" };
  const html = render(plan);
  assert.match(html, /原料与前体/);
  assert.match(html, /仓库逐批入库记录/);
  assert.match(html, /月末与领用和库存盘点核对/);
  assert.doesNotMatch(html, /data-plan-save=/);
});

test("customer data methods expose a drillable evidence chain without treating plan-only flows as collected", () => {
  const content = draftPlan({ ...scope, products: [{ ...scope.products[0], precursors: [{ cnCode: "72083900", sourcing: "PURCHASED", supplier: "甲钢厂" }] }] }, { year: 2026 });
  const plan = { id: "plan-1", revision: 1, status: "SIGNED", current: true, content, contentSha256: "plan-sha", preparedBy: "专家" };
  const data = { user: { roles: ["customer_admin"] }, tenant: {}, monitoringPlan: [{ projectId: "project-1", published: plan }],
    records: [{ id: "request-1", projectId: "project-1", kind: "material_request", dataItemCode: "PRECURSOR_T", facilityId: "facility-1" }],
    evidence: [{ id: "file-1", projectId: "project-1", materialRequestId: "request-1", filename: "领料单.pdf", version: 1, sha256: "abcd1234" }],
    assets: [], usage: { candidates: [], facts: [] }, cbam: [] };
  const html = renderWithLineage(data, { id: "project-1", year: 2026 }, "");
  assert.match(html, /证据链 · 原件已归档/);
  assert.match(html, /领料单\.pdf/);
  assert.match(html, /SHA-256 abcd1234/);
  assert.match(html, /证据链 · 尚未结构化采集/);
  assert.match(html, /原件详情/);
});

test("signed data item indexes an exact original and permits an editor to withdraw the link", () => {
  const content = draftPlan({ ...scope, products: [{ ...scope.products[0], precursors: [{ cnCode: "72083900", sourcing: "PURCHASED", supplier: "甲钢厂" }] }] }, { year: 2026 });
  const item = content.sections.find((section) => section.id === "data").items.find((row) => row.dataItemCode === "RAW_BALANCE");
  const plan = { id: "plan-1", revision: 1, status: "SIGNED", current: true, content, contentSha256: "plan-sha", preparedBy: "专家" };
  const data = { user: { roles: ["customer_admin"] }, tenant: {}, monitoringPlan: [{ projectId: "project-1", published: plan }], records: [], evidence: [],
    assets: [{ id: "asset-1", evidenceId: "file-1", projectId: "project-1", facilityRecordId: "facility-1", versionId: "version-1",
      filename: "库存台账.xlsx", requestedPeriod: "2026", scanStatus: "CLEAN" }],
    monitoringDataEvidence: [{ id: "link-1", projectId: "project-1", planId: "plan-1", itemKey: item.key, evidenceId: "file-1",
      filename: "库存台账.xlsx", recordType: "ISSUE", periodStart: "2026-01-01", periodEnd: "2026-01-31",
      sourceLocator: "工作表1 第2行", evidenceSha256: "a".repeat(64), registeredBy: "协调人",
      candidates: [{ id: "candidate-1", quantityT: "12", sourceLocator: "S1R4", quantityQuote: "领用 12 吨",
        periodStart: "2026-01-04", periodEnd: "2026-01-04", model: "test-model" }],
      values: [
        { id: "value-1", recordKey: "row-1", revision: 1, batchRef: "RAW-01", occurredOn: "2026-01-02", quantityT: "10", sourceLocator: "工作表1 第2行", confirmedBy: "沈悦" },
        { id: "value-2", recordKey: "row-2", revision: 1, batchRef: "RAW-02", occurredOn: "2026-01-03", quantityT: "11", sourceLocator: "工作表1 第3行", confirmedBy: "沈悦" },
      ] }], usage: { candidates: [], facts: [] }, cbam: [] };
  const html = renderWithLineage(data, { id: "project-1", year: 2026, status: "ACTIVE" }, "");
  assert.match(html, /证据链 · 已关联原件，待核对/);
  assert.match(html, /工作表1 第2行/);
  assert.match(html, /data-plan-data-evidence="project-1"/);
  assert.match(html, /data-plan-data-evidence-void="project-1"/);
  assert.match(html, /data-version="version-1"/);
  assert.match(html, /2 条已确认，待对账/);
  assert.match(html, /工作表1 第3行/);
  assert.match(html, /data-record-key="row-2"/);
  assert.match(html, /人工记录原件中的另一行/);
  assert.match(html, /Agent 候选/);
  assert.match(html, /data-candidate-id="candidate-1"/);
  assert.match(html, /value="S1R4" readonly/);
  assert.doesNotMatch(html, /证据链 · 事实已确认/);
  const readonly = renderWithLineage({ ...data, user: { roles: ["customer_contrib"] } }, { id: "project-1", year: 2026, status: "ACTIVE" }, "");
  assert.doesNotMatch(readonly, /data-plan-data-evidence=/);
  assert.doesNotMatch(readonly, /data-record-key="row-2"/);
  assert.doesNotMatch(readonly, /data-candidate-id="candidate-1"/);
});

test("facility controls start undecided, are explicit, and require fresh review on revision", () => {
  const first = draftPlan(scope, { year: 2026 });
  const controls = first.sections.find((section) => section.id === "controls").items;
  assert.equal(controls.length, 8);
  assert.ok(controls.every((item) => item.applicability === "UNDECIDED" && !item.reviewed && !controlComplete(item)));
  const measurement = controls[0];
  editControl(first, measurement.key, { applicability: "APPLICABLE", procedure: "按仪表台账核对并校准", frequency: "按设备规程及使用前",
    ownerRole: "设备管理员", record: "校准证书与设备台账" });
  assert.equal(measurement.reviewed, true);
  editControl(first, measurement.key, { procedure: "建议建立计量清单，[[实际做法待企业核对]]" });
  assert.equal(measurement.reviewed, false, "unverified suggestions must not satisfy the submission gate");
  editControl(first, measurement.key, { procedure: "按仪表台账核对并校准" });
  const notApplicable = controls[6];
  editControl(first, notApplicable.key, { applicability: "NOT_APPLICABLE", reason: "本厂没有外包生产过程" });
  assert.equal(notApplicable.reviewed, true);
  const second = draftPlan(scope, { year: 2026, previous: first });
  const copied = second.sections.find((section) => section.id === "controls").items;
  assert.equal(copied[0].procedure, "按仪表台账核对并校准");
  assert.equal(copied[6].reason, "本厂没有外包生产过程");
  assert.ok(copied.every((item) => !item.reviewed), "old control content is not a new review");
});

test("expert and customer see the same control plan with distinct edit permissions", () => {
  const content = draftPlan(scope, { year: 2026 });
  const control = content.sections.find((section) => section.id === "controls").items[0];
  assert.deepEqual(JSON.parse(JSON.stringify(browserControlProposal({ content }, control))), controlProposal(content, control),
    "browser preview and persisted proposal use identical content");
  editControl(content, control.key, controlProposal(content, control));
  const plan = { revision: 1, status: "DRAFT", content, preparedBy: "林专家" };
  const expert = render(plan, { editable: true, projectId: "project-1" });
  const customer = render({ ...plan, status: "PUBLISHED" });
  assert.equal((expert.match(/data-plan-control-save=/g) || []).length, 8);
  assert.match(expert, /计量设备质量保证/);
  assert.match(expert, /责任岗位/);
  assert.match(expert, /带入本设施待核建议/);
  assert.match(expert, /按本设施数据链生成的待核建议/);
  assert.match(customer, /尚未判断适用性/);
  assert.match(customer, /按本设施数据链生成的待核建议/);
  assert.match(customer, /待核工作稿/);
  assert.match(customer, /建议程序/);
  assert.match(customer, /建议建立一厂的计量器具清单/);
  assert.doesNotMatch(customer, /带入本设施待核建议/);
  assert.doesNotMatch(customer, /data-plan-control-save=/);
});

test("signed control shows the exact linked asset version and allows an editor to add an execution record", () => {
  const content = draftPlan(scope, { year: 2026 });
  const control = content.sections.find((section) => section.id === "controls").items[0];
  editControl(content, control.key, { applicability: "APPLICABLE", procedure: "按设备台账核对并校准", frequency: "每次校准后",
    ownerRole: "设备管理员", record: "校准证书和设备台账" });
  const plan = { id: "plan-1", revision: 1, status: "SIGNED", content, preparedBy: "林专家" };
  const html = render(plan, { projectId: "project-1", canLink: true,
    assets: [{ id: "asset-1", projectId: "project-1", evidenceId: "file-1", versionId: "version-1",
      filename: "校准证书.pdf", requestedPeriod: "2026", classLabel: "原件", scanStatus: "CLEAN" }],
    evidenceLinks: [{ planId: "plan-1", controlKey: control.key, filename: "校准证书.pdf", assetVersionId: "version-1", recordType: "CALIBRATION_CERTIFICATE",
      periodStart: "2026-01-01", periodEnd: "2026-12-31", subject: "流量计 A", ownerRole: "设备管理员", registeredBy: "张主管" }] });
  assert.match(html, /data-control-evidence="project-1"/);
  assert.match(html, /data-version="version-1"/);
  assert.match(html, /name="recordType"/);
  assert.match(html, /仪表校准证书/);
  assert.match(html, /流量计 A/);
  assert.match(html, /归档，文件内容仍须由具名人员复核/);
  assert.doesNotMatch(render(plan), /data-control-evidence=/);
});
