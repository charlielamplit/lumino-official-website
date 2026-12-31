"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { STAGES, cbamProgress } = require("../domain/cbam-progress.js");

const P = "p1";
const facility = { id: "f1", projectId: P, kind: "facility", name: "一厂" };
const product = (id, extra = {}) => ({ id, projectId: P, kind: "product", name: id, cnCode: "73083000", precursors: [{ cnCode: "72104900" }], ...extra });
const link = (productId, extra = {}) => ({ id: `l-${productId}`, projectId: P, kind: "production_link", productId, facilityId: "f1", outsourced: [], ...extra });
const request = (id, dataItemCode = "PRODUCTION_T") => ({ id, projectId: P, kind: "material_request", facilityId: "f1", dataItemCode, period: "2026-Q1" });
const base = (extra = {}) => ({
  user: { roles: ["customer_owner"] }, projects: [{ id: P, year: "2026", status: "SETUP_DRAFT" }],
  records: [facility, product("a"), link("a"), request("r1")], evidence: [{ id: "e1", projectId: P, materialRequestId: "r1", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" }],
  usage: { candidates: [], facts: [] }, cbam: [{ projectId: P, ready: false, bindings: [], coverage: [], snapshots: [], estimate: null }], ...extra,
});
const stage = (data, id) => cbamProgress(data, P).stages.find((item) => item.id === id);

test("a sealed prior verification does not count as this revision's verification", () => {
  const verification = [{ projectId: P, case: { status: "CLOSED", conclusion: "VERIFIED",
    snapshotId: "snapshot-1", estimateSha256: "a".repeat(64), reportRef: "VR-2026" } }];
  const cbam = (current) => [{ projectId: P, ready: true, bindings: [], coverage: [], snapshots: [{ id: "snapshot-1", current }],
    estimate: { sha256: "a".repeat(64) } }];
  assert.equal(stage(base({ cbam: cbam(true), verification, projects: [{ id: P, year: "2026", status: "ACTIVE", sealedAt: "2026-12-11" }] }), "09").state, "DONE");
  const corrected = stage(base({ cbam: cbam(false), verification }), "09");
  assert.equal(corrected.state, "WAITING");
  assert.match(corrected.summary, /重新核查/);
});

test("the ten stages follow the agreed 00-09 flow", () => {
  assert.deepEqual(STAGES.map(([id]) => id), ["00", "01", "02", "03", "04", "05", "06", "07", "08", "09"]);
  assert.deepEqual(cbamProgress(base(), P).stages.filter((item) => item.state === "OFFLINE").map((item) => item.id), ["05", "08"]);
});

test("without a project the next step is to create one", () => {
  const result = cbamProgress({ user: { roles: ["customer_admin"] }, projects: [], records: [], masters: [{ kind: "facility" }] }, null);
  assert.equal(result.next.stageId, "02");
  assert.equal(result.next.view, "setup");
  assert.equal(stage({ projects: [], records: [] }, "00").state, "OPEN");
});

test("scope is open until every product has a facility, precursors and an outsourcing answer", () => {
  assert.equal(stage(base(), "03").state, "DONE");
  const titles = (records) => stage(base({ records: [facility, request("r1"), ...records] }), "03").tasks.map((item) => item.title);
  assert.deepEqual(titles([]), ["上传报关单或产品清单"]);
  assert.deepEqual(titles([product("a"), product("b"), link("a")]), ["为 1 项产品关联生产设施"]);
  assert.deepEqual(titles([product("a", { precursors: [] }), link("a")]), ["说明 1 项产品的前体"]);
  // Resold goods have no precursors; an undeclared link is unknown, an empty list is "none".
  assert.deepEqual(titles([product("a", { origin: "RESALE", precursors: [] }), link("a", { outsourced: undefined })]), ["说明 1 条生产关系有无外协工序"]);
});

test("open tasks lead to a visible action for the current role and missing setup records", () => {
  assert.equal(stage(base({ records: [] }), "03").tasks[0].focus, "#customerScopeUploadForm");
  assert.equal(stage(base({ records: [], capabilities: { evidenceUpload: false } }), "03").tasks[0].setupStep, "product");
  const missingFacility = stage(base({ records: [product("a")] }), "03").tasks[0];
  assert.equal(missingFacility.view, "setup");
  assert.equal(missingFacility.setupStep, "facility");
  assert.equal(stage(base({ records: [facility, product("a", { precursors: [] }), link("a")] }), "03").tasks[0].focus, "#customerPrecursorForm");
  const noPlan = base({ records: [facility, product("a"), link("a")] });
  assert.equal(stage(noPlan, "06").tasks[0].view, "data-calculation");
  assert.equal(stage(noPlan, "06").tasks[0].focus, ".customer-evidence");
  const contributor = base({ ...noPlan, user: { roles: ["customer_contrib"] } });
  assert.equal(stage(contributor, "06").state, "WAITING");
  const filing = stage(base({ records: [facility, product("a"), link("a"), { id: "inbox", projectId: P, kind: "material_request", dataItemCode: "UNFILED_DOCUMENTS" }],
    evidence: [{ id: "unfiled", projectId: P, materialRequestId: "inbox", scanStatus: "CLEAN" }] }), "06").tasks[0];
  assert.equal(filing.view, "data-calculation");
  assert.equal(filing.focus, "#customerFilingPanel");
});

test("data collection points at the most urgent open item first", () => {
  const data = base({ usage: { candidates: [{ id: "c1", projectId: P, evidenceId: "e1" }], facts: [] } });
  assert.equal(cbamProgress(data, P).next.title, "确认 1 条待确认数据");
  assert.equal(cbamProgress(data, P).next.view, "data-calculation", "confirmed where the CBAM work is, not on the asset page");
  assert.equal(cbamProgress(base({ records: [facility, product("a"), link("a")] }), P).next.title, "上传本年度的用量资料");
  // Work that can be done now comes before uploads for later quarters.
  assert.deepEqual(stage(base({ evidence: [] }), "06").tasks.map((item) => item.title), ["说明 1 座设施的厂内燃料", "上传 1 项材料计划的文件"]);
  const scan = base({ evidence: [{ id: "e1", projectId: P, materialRequestId: "r1", scanStatus: "CLEAN", parseStatus: "NEEDS_MANUAL_REVIEW" }] });
  assert.equal(stage(scan, "06").tasks[0].title, "补录 1 项资料缺的月份");
});

test("a read file the Agent took no values from waits for manual entry", () => {
  const file = (extra) => ({ id: "e1", projectId: P, materialRequestId: "r1", scanStatus: "CLEAN", parseStatus: "SUCCEEDED", ...extra });
  const titles = (data) => stage(data, "06").tasks.map((item) => item.title);
  const quarter = { periodStart: "2026-01-01", periodEnd: "2026-03-31" };
  // Production records are not read by the Agent: someone enters the values.
  assert.ok(titles(base({ evidence: [file()] })).includes("补录 1 项资料缺的月份"));
  // Still being read, already proposed, already confirmed, or replaced by a newer file: nothing to enter.
  assert.ok(!titles(base({ evidence: [file()], usage: { candidates: [], facts: [], extractions: [{ evidenceId: "e1", status: "RUNNING" }] } })).some((title) => title.startsWith("补录")));
  assert.ok(!titles(base({ evidence: [file()], usage: { candidates: [{ id: "c", projectId: P, evidenceId: "e1", dataItemCode: "PRODUCTION_T", facilityRecordId: "f1", productRecordId: "a", ...quarter }], facts: [] } })).some((title) => title.startsWith("补录")));
  assert.ok(!titles(base({ evidence: [file()], usage: { candidates: [], facts: [{ id: "x", facilityRecordId: "f1", evidenceId: "e1", dataItemCode: "PRODUCTION_T", productRecordId: "a", ...quarter }] } })).some((title) => title.startsWith("补录")));
  assert.ok(!titles(base({ evidence: [file(), file({ id: "e2", supersedesEvidenceId: "e1", scanStatus: "QUEUED" })] })).some((title) => title.startsWith("补录")));
});

test("entering counts the months still missing, and what waits for confirmation counts as entered", () => {
  const gas = { ...request("g1", "NATURAL_GAS_NM3"), period: "2026-Q2", title: "一厂 · 2026-Q2 天然气用量资料" };
  const evidence = [{ id: "e1", projectId: P, materialRequestId: "g1", scanStatus: "CLEAN", parseStatus: "NEEDS_MANUAL_REVIEW" }];
  const month = (m, extra = {}) => ({ id: `v${m}`, projectId: P, evidenceId: "e1", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1",
    periodStart: `2026-0${m}-01`, periodEnd: `2026-0${m}-28`, ...extra });
  const data = (candidates, facts = []) => base({ records: [facility, product("a"), link("a"), gas], evidence, usage: { candidates, facts } });
  const titles = (value) => stage(value, "06").tasks.map((item) => item.title);
  assert.ok(titles(data([])).includes("补录 1 项资料缺的月份"));
  // One month entered: two still missing, and the confirmation shows beside it, not after it.
  const one = titles(data([month(4)]));
  assert.ok(one.includes("确认 1 条待确认数据") && one.includes("补录 1 项资料缺的月份"), one.join(" | "));
  assert.match(stage(data([month(4)]), "06").tasks.find((item) => item.title.startsWith("补录")).detail, /2026-Q2 天然气用量资料：缺 5、6 月/);
  // A quarterly total covers all three months.
  assert.ok(!titles(data([], [{ ...month(4), periodEnd: "2026-06-30" }])).some((title) => title.startsWith("补录")));
  // Production is counted per product made at the facility.
  const production = { ...request("p2"), period: "2026-Q2" };
  const made = base({ records: [facility, product("a"), product("b"), link("a"), link("b"), production],
    evidence: [{ id: "e1", projectId: P, materialRequestId: "p2", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" }],
    usage: { candidates: [], facts: [{ id: "x", facilityRecordId: "f1", evidenceId: "e1", dataItemCode: "PRODUCTION_T", productRecordId: "a", periodStart: "2026-04-01", periodEnd: "2026-06-30" }] } });
  assert.match(stage(made, "06").tasks.find((item) => item.title === "补录 1 项资料缺的月份").detail, /缺 4、5、6 月/, "product b has none of the three months");
  const both = base({ records: [facility, product("a"), product("b"), link("a"), link("b"), production],
    evidence: [{ id: "e1", projectId: P, materialRequestId: "p2", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" }], usage: { candidates: [], facts: [] } });
  assert.match(stage(both, "06").tasks.find((item) => item.title.startsWith("补录")).detail, /缺 4、5、6 月（2 项产品）/);
});

test("the next step skips ongoing uploads and puts a verifier's or expert's wait first", () => {
  const records = [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("r1"), request("r2", "PRECURSOR_T")];
  const evidence = [{ id: "e1", projectId: P, materialRequestId: "r1", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" }];
  const facts = [{ id: "x", facilityRecordId: "f1", evidenceId: "e1", dataItemCode: "PRODUCTION_T", productRecordId: "a", periodStart: "2026-01-01", periodEnd: "2026-03-31" }];
  const cbam = (extra) => [{ projectId: P, ready: true, bindings: [{ factId: "x" }], coverage: [], snapshots: [], estimate: null, ...extra }];
  // r2 still has no file: 06 stays open, but the snapshot of what is there can be locked.
  const lock = cbamProgress(base({ records, evidence, usage: { candidates: [], facts }, cbam: cbam() }), P);
  assert.equal(stage(base({ records, evidence, usage: { candidates: [], facts }, cbam: cbam() }), "06").state, "OPEN");
  assert.deepEqual([lock.next.stageId, lock.next.title], ["07", "锁定输入快照"]);
  // A confirmation still owed in 06 comes before 07.
  const owed = cbamProgress(base({ records, evidence, usage: { candidates: [{ id: "c", projectId: P, evidenceId: "e1" }], facts }, cbam: cbam() }), P);
  assert.equal(owed.next.title, "确认 1 条待确认数据");
  // An open verification finding is answered first, even with confirmations owed.
  const verification = [{ projectId: P, case: { status: "OPEN", verifier: "某核查机构", findings: [{ id: "f", status: "OPEN" }] } }];
  const reply = cbamProgress(base({ records, evidence, usage: { candidates: [{ id: "c", projectId: P, evidenceId: "e1" }], facts }, cbam: cbam(), verification }), P);
  assert.deepEqual([reply.next.stageId, reply.next.title], ["09", "回复 1 条核查发现"]);
  // So is an expert's return.
  const returned = cbam({ snapshots: [{ id: "s1", revision: 1, current: true }], estimate: { products: [] }, review: { decision: "RETURNED", reviewer: "王晨", comment: "缺少依据", current: true } });
  assert.equal(cbamProgress(base({ records, evidence, usage: { candidates: [{ id: "c", projectId: P, evidenceId: "e1" }], facts }, cbam: returned }), P).next.title, "处理专家退回意见");
});

test("fuel must be declared or recorded for each producing facility", () => {
  const fact = (extra) => ({ id: "x", facilityRecordId: "f1", dataItemCode: "PRODUCTION_T", ...extra });
  const titles = (data) => stage(data, "06").tasks.map((item) => item.title);
  assert.ok(titles(base()).includes("说明 1 座设施的厂内燃料"));
  assert.ok(!titles(base({ records: [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("r1")] })).includes("说明 1 座设施的厂内燃料"));
  assert.ok(!titles(base({ usage: { candidates: [], facts: [fact({ dataItemCode: "NATURAL_GAS_NM3" })] } })).includes("说明 1 座设施的厂内燃料"));
  // An unverified supplier declaration is not offered for use.
  assert.ok(!titles(base({ usage: { candidates: [], facts: [fact({ dataItemCode: "PRECURSOR_SEE" })] } })).some((title) => title.startsWith("选择")));
  assert.ok(titles(base({ usage: { candidates: [], facts: [fact()] } })).includes("选择 1 条已确认数据用于本年度"));
});

test("calculation moves from snapshot to internal estimate and then waits for review", () => {
  const cbam = (extra) => base({ records: [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("r1")],
    cbam: [{ projectId: P, ready: true, bindings: [{ factId: "x" }], coverage: [], snapshots: [], estimate: null, ...extra }] });
  assert.equal(stage(cbam(), "07").tasks[0].title, "锁定输入快照");
  assert.equal(stage(cbam({ snapshots: [{ id: "s1", current: true }] }), "07").tasks[0].title, "按最新快照进行内部测算");
  const finished = stage(cbam({ snapshots: [{ id: "s1", current: true }], estimate: { products: [] } }), "07");
  assert.equal(finished.state, "WAITING");
  assert.match(finished.summary, /等待制备专家核对并提交复核/);
  assert.match(stage(cbam({ snapshots: [{ id: "s1", current: true }], estimate: { products: [] },
    estimatePreparation: { preparedBy: "林一帆" } }), "07").summary, /等待复核人处理/);
  assert.equal(stage(base(), "07").summary, "等待季度数据");
});

test("people who cannot confirm see who will act instead of a button", () => {
  const data = base({ user: { roles: ["customer_contrib"] }, usage: { candidates: [{ id: "c1", projectId: P }], facts: [] } });
  const { next } = cbamProgress(data, P);
  assert.equal(next.canAct, false);
  assert.equal(next.owner, "贡献者上传 · 协调人确认");
});

test("other projects' records do not leak into this project's progress", () => {
  const data = base({ records: [facility, product("a"), link("a"), request("r1"), { ...request("r2"), projectId: "other" }] });
  assert.equal(stage(data, "06").tasks.filter((item) => item.title.startsWith("上传")).length, 0);
});

test("open Agent candidates come first in scope", () => {
  const scope = { candidates: [{ projectId: P, status: "READY_FOR_REVIEW" }, { projectId: P, status: "ACCEPTED" }, { projectId: "other", status: "READY_FOR_REVIEW" }] };
  const result = cbamProgress(base({ scope }), P);
  assert.equal(result.next.title, "处理 1 条 Agent 候选");
  assert.equal(result.next.view, "products");
  assert.equal(stage(base({ scope, records: [facility] }), "03").tasks[0].title, "处理 1 条 Agent 候选");
});

test("scope document plans do not count as quarterly material plans", () => {
  const scopePlan = { ...request("s1", "SCOPE_DOCUMENTS") };
  assert.equal(stage(base({ records: [facility, product("a"), link("a"), scopePlan], evidence: [] }), "06").tasks[0].title, "上传本年度的用量资料");
  assert.ok(!stage(base({ records: [facility, product("a"), link("a"), request("r1"), scopePlan] }), "06").tasks.some((item) => item.title.startsWith("上传")));
});

test("scope is done only when a named confirmation matches the current scope", () => {
  const state = (confirmation) => ({ scope: { candidates: [], states: [{ projectId: P, confirmation }] } });
  assert.equal(stage(base(state(null)), "03").tasks[0].title, "确认 2026 年度范围");
  assert.equal(stage(base(state(null)), "03").tasks[0].view, "products");
  assert.equal(stage(base(state({ revision: 1, confirmedBy: "周岚", current: false })), "03").tasks[0].title, "重新确认 2026 年度范围");
  const done = stage(base(state({ revision: 2, confirmedBy: "周岚", current: true })), "03");
  assert.deepEqual([done.state, done.summary], ["DONE", "第 2 版范围已由周岚确认"]);
  // Open answers come before the confirmation; resold goods need no facility.
  assert.equal(stage(base({ ...state(null), records: [facility, product("a", { precursors: [] }), link("a"), request("r1")] }), "03").tasks[0].title, "说明 1 项产品的前体");
  assert.equal(stage(base({ ...state(null), records: [facility, product("a"), link("a"), product("b", { origin: "RESALE", precursors: [] }), request("r1")] }), "03").tasks[0].title, "确认 2026 年度范围");
});

test("unfiled documents are filed before anything else in data collection", () => {
  const inbox = { ...request("u1", "UNFILED_DOCUMENTS"), facilityId: null };
  const file = { id: "e9", projectId: P, materialRequestId: "u1", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" };
  const only = stage(base({ records: [facility, product("a"), link("a"), inbox], evidence: [file] }), "06");
  assert.deepEqual(only.tasks.map((item) => item.title), ["归类 1 份待归类资料"]);
  const mixed = stage(base({ records: [facility, product("a"), link("a"), request("r1"), inbox], evidence: [file], usage: { candidates: [{ id: "c", projectId: P }], facts: [] } }), "06");
  assert.deepEqual(mixed.tasks.map((item) => item.title), ["归类 1 份待归类资料", "确认 1 条待确认数据", "说明 1 座设施的厂内燃料", "上传 1 项材料计划的文件"]);
});

test("the expert's review decides whether calculation is done", () => {
  const with_ = (review) => base({ records: [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("r1")],
    cbam: [{ projectId: P, ready: true, bindings: [{ factId: "x" }], coverage: [], snapshots: [{ id: "s1", revision: 3, current: true }], estimate: { products: [] }, review }] });
  const approved = stage(with_({ decision: "APPROVED", reviewer: "王晨", current: true }), "07");
  assert.deepEqual([approved.state, approved.summary], ["DONE", "快照第 3 版已由 王晨 复核签字"]);
  const returned = stage(with_({ decision: "RETURNED", reviewer: "王晨", comment: "外协用气缺少分摊依据", current: true }), "07");
  assert.deepEqual([returned.state, returned.tasks[0].title, returned.tasks[0].detail], ["OPEN", "处理专家退回意见", "王晨：外协用气缺少分摊依据"]);
  // A review of an older snapshot or estimate does not count.
  assert.equal(stage(with_({ decision: "APPROVED", reviewer: "王晨", current: false }), "07").state, "WAITING");
});

test("verification follows the case: answers from the customer, closure and conclusion from Lumino", () => {
  const withCase = (value) => base({ verification: [{ projectId: P, case: value }] });
  const finding = (status) => ({ id: status, status });
  assert.equal(stage(base(), "09").summary, "专家签字后交付第三方核查");
  // Signed, but the year is not covered yet: the annual verification waits.
  const signedWith = (coveredDays) => base({ cbam: [{ projectId: P, ready: true, bindings: [{ factId: "x" }], coverage: [], estimate: { products: [] },
    snapshots: [{ id: "s1", revision: 1, current: true, coverage: [{ coveredDays, daysInYear: 365 }] }], review: { decision: "APPROVED", reviewer: "王晨", current: true } }] });
  assert.equal(stage(signedWith(90), "09").summary, "全年数据覆盖并经专家签字后，发起年度核查");
  assert.equal(stage(signedWith(365), "09").summary, "等待 Lumino 发起第三方核查");
  // A conclusion on an older snapshot no longer completes the stage.
  const closed = { status: "CLOSED", conclusion: "VERIFIED", reportRef: "R-1", snapshotId: "s0", findings: [] };
  const later = signedWith(90);
  assert.deepEqual([stage({ ...later, verification: [{ projectId: P, case: closed }] }, "09").state, stage({ ...later, verification: [{ projectId: P, case: closed }] }, "09").summary], ["WAITING", "数据已更新；全年数据覆盖后重新核查"]);
  assert.equal(stage({ ...later, verification: [{ projectId: P, case: { ...closed, snapshotId: "s1" } }] }, "09").state, "OPEN");
  const open = stage(withCase({ status: "OPEN", verifier: "某核查机构", findings: [finding("OPEN"), finding("ANSWERED")] }), "09");
  assert.deepEqual([open.state, open.tasks[0].title, open.tasks[0].view], ["OPEN", "回复 1 条核查发现", "cbam-deliverables"]);
  assert.equal(stage(withCase({ status: "OPEN", verifier: "某核查机构", findings: [finding("ANSWERED"), finding("CLOSED")] }), "09").summary, "核查进行中：1 条发现待核查机构关闭");
  const done = stage(withCase({ status: "CLOSED", conclusion: "VERIFIED_WITH_COMMENTS", reportRef: "VR-1", findings: [] }), "09");
  // Verified, not yet sealed: sealing is the customer's last step of the year.
  assert.deepEqual([done.state, done.summary, done.tasks[0].title, done.tasks[0].view, done.tasks[0].canAct], ["OPEN", "核查通过（附意见） · 报告 VR-1", "封存 2026 年度", "cbam-deliverables", true]);
  const sealed = stage({ ...withCase({ status: "CLOSED", conclusion: "VERIFIED_WITH_COMMENTS", reportRef: "VR-1", findings: [] }), projects: [{ id: P, year: "2026", status: "ACTIVE", sealedAt: "2026-12-11" }] }, "09");
  assert.deepEqual([sealed.state, sealed.summary], ["DONE", "核查通过（附意见） · 报告 VR-1 · 已封存"]);
  assert.equal(stage(withCase({ status: "CLOSED", conclusion: "NOT_VERIFIED", reportRef: "VR-2", findings: [] }), "09").state, "OPEN");
});

test("the monitoring plan is the customer's to sign once Lumino publishes it", () => {
  const scope = { candidates: [], states: [{ projectId: P, confirmation: { revision: 1, confirmedBy: "周岚", current: true } }] };
  const plan = (value) => base({ scope, monitoringPlan: [{ projectId: P, ...value }] });
  assert.equal(stage(base(), "04").summary, "年度范围确认后，Lumino 起草监测计划");
  // Without an expert the customer is told so, and whom to ask.
  assert.equal(stage(plan({}), "04").summary, "等待 Lumino 指派专家起草监测计划；超过 1 个工作日未开始请联系客户成功");
  assert.equal(stage({ ...plan({}), cbam: [{ projectId: P, expert: "王晨", bindings: [], coverage: [], snapshots: [] }] }, "04").summary, "Lumino 专家 王晨 正在起草监测计划");
  const open = stage(plan({ published: { revision: 2, status: "PUBLISHED", current: true } }), "04");
  assert.deepEqual([open.state, open.tasks[0].title, open.tasks[0].view], ["OPEN", "审阅并签收监测计划（第 2 版）", "plan"]);
  assert.equal(stage(plan({ published: { revision: 2, status: "CHANGES_REQUESTED", current: true } }), "04").summary, "已要求修改，Lumino 修订中");
  const signed = { revision: 2, status: "SIGNED", decidedBy: "周岚", current: true };
  assert.deepEqual([stage(plan({ published: signed, signed }), "04").state, stage(plan({ published: signed, signed }), "04").summary], ["DONE", "第 2 版已由 周岚 签收"]);
  assert.equal(stage(plan({ published: { ...signed, current: false }, signed: { ...signed, current: false } }), "04").summary, "年度范围有改动，Lumino 修订监测计划中");
});

test("the signed deliverable waits for the enterprise's approver", () => {
  const signed = (extra = {}) => base({ user: { roles: ["customer_admin"] }, cbam: [{ projectId: P, ready: true, bindings: [{ factId: "x" }], coverage: [], estimate: { products: [] },
    snapshots: [{ id: "s1", revision: 1, current: true, coverage: [] }], review: { id: "r1", decision: "APPROVED", reviewer: "王晨", current: true },
    approvalRoles: ["customer_approver", "customer_owner"], ...extra }] });
  assert.equal(stage(base(), "08").state, "OFFLINE");
  const waiting = stage(signed(), "08");
  assert.deepEqual([waiting.state, waiting.tasks[0].title, waiting.tasks[0].roles], ["OPEN", "批准交付包发给进口商", ["customer_approver", "customer_owner"]]);
  const returned = signed({ approvalReturn: { returnedBy: "钱审批", reason: "请补充报关单", current: true } });
  assert.deepEqual([stage(returned, "07").tasks[0].title, stage(returned, "08").state], ["处理审批退回意见", "WAITING"]);
  // The reason is quoted as written: one full stop, whether or not the approver typed it.
  assert.equal(stage(returned, "07").tasks[0].detail, "钱审批：请补充报关单。补充资料或请专家说明处理结果，再由专家重新签字。");
  assert.equal(stage(signed({ approvalReturn: { returnedBy: "钱审批", reason: "请补充报关单。", current: true } }), "07").tasks[0].detail, "钱审批：请补充报关单。补充资料或请专家说明处理结果，再由专家重新签字。");
  // The coordinator prepares; approving is for the approver or owner (or the administrator where there is neither).
  assert.ok(!waiting.tasks[0].roles.includes("customer_admin"));
  assert.ok(stage(signed({ approvalRoles: ["customer_approver", "customer_owner", "customer_admin"] }), "08").tasks[0].roles.includes("customer_admin"));
  // Approved is not yet delivered: the coordinator sends it and records to whom and when.
  const approved = stage(signed({ approval: { approvedBy: "钱审批", current: true, dispatches: [] } }), "08");
  assert.deepEqual([approved.state, approved.tasks[0].title, approved.tasks[0].roles], ["OPEN", "把交付包发给进口商并记录", ["customer_admin", "customer_owner"]]);
  const done = stage(signed({ approval: { approvedBy: "钱审批", current: true, dispatches: [{ importer: "NordWerk GmbH", sentOn: "2026-12-04" }] } }), "08");
  assert.deepEqual([done.state, done.summary], ["DONE", "已由 钱审批 批准；2026-12-04 发给 NordWerk GmbH"]);
  // A newer signed version needs a new approval.
  assert.equal(stage(signed({ approval: { approvedBy: "钱审批", current: false } }), "08").state, "OPEN");
});

test("a correction after binding asks for the new version and withdraws the release", () => {
  const records = [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("r1")];
  const evidence = [{ id: "e1", projectId: P, materialRequestId: "r1", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" }];
  const facts = [{ id: "x", facilityRecordId: "f1", evidenceId: "e1", dataItemCode: "PRODUCTION_T" }];
  const state = (current) => ({ projectId: P, ready: false, bindings: [{ factId: "x", revision: 1, latestRevision: 2 }], coverage: [], estimate: { products: [] },
    snapshots: [{ id: "s1", revision: 1, current, coverage: [] }], review: { id: "r", decision: "APPROVED", reviewer: "王晨", current: true },
    approval: { approvedBy: "钱审批", current: true }, approvalRoles: ["customer_approver"] });
  const data = base({ records, evidence, usage: { candidates: [], facts }, cbam: [state(false)] });
  assert.ok(stage(data, "06").tasks.some((item) => item.title === "改用 1 条数据的更正版本"));
  assert.deepEqual([stage(data, "07").state, stage(data, "07").summary], ["WAITING", "有数据已更正，改用新版本后重新锁定"]);
  assert.deepEqual([stage(data, "08").state, stage(data, "08").summary], ["WAITING", "已批准的交付包基于旧数据；重新测算并经专家签字后需重新批准"]);
});

test("production and precursors over different quarters are raised in data collection", () => {
  const data = base({ records: [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("r1")],
    cbam: [{ projectId: P, ready: false, blockers: ["PERIOD_MISMATCH"], bindings: [{ factId: "x" }], coverage: [], snapshots: [] }] });
  const item = stage(data, "06").tasks.find((entry) => entry.title === "核对前体与产量的季度");
  assert.equal(item.view, "data-calculation");
});

test("a supporting file is not asked for values of its own", () => {
  const records = [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("r1", "OUTSOURCED_GAS_NM3")];
  const evidence = [{ id: "bill", projectId: P, materialRequestId: "r1", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" },
    { id: "letter", projectId: P, materialRequestId: "r1", scanStatus: "CLEAN", parseStatus: "SUCCEEDED" }];
  const facts = [{ id: "x", facilityRecordId: "f1", evidenceId: "letter", dataItemCode: "OUTSOURCED_GAS_NM3", sourceLocators: { allocation: { evidenceId: "bill" } } }];
  assert.ok(!stage(base({ records, evidence, usage: { candidates: [], facts } }), "06").tasks.some((item) => /补录/.test(item.title)));
});

test("a missing supplier declaration is optional and never blocks the year", () => {
  const records = [{ ...facility, noFuelYear: "2026" }, product("a"), link("a"), request("see", "PRECURSOR_SEE")];
  // Only the option is left: the stage is done and says what could still be added.
  const done = stage(base({ records }), "06");
  assert.deepEqual([done.state, done.tasks], ["DONE", []]);
  assert.match(done.summary, /可选：上传 1 项供应商排放声明/);
});

test("each task names who does it; a contributor's next step is the upload, not the coordinator's", () => {
  const team = [{ name: "吴管理", roles: ["customer_admin"] }, { name: "冯资料", roles: ["customer_contrib"] }];
  // Two empty plans to upload, and a facility whose fuel is not yet stated (the coordinator's).
  const records = [facility, product("a"), link("a"), request("r1"), request("r2", "PRECURSOR_T")];
  const contributor = cbamProgress(base({ user: { roles: ["customer_contrib"] }, team, evidence: [], records }), P);
  assert.equal(contributor.next.title, "说明 1 座设施的厂内燃料");
  assert.equal(contributor.next.canAct, false);
  assert.equal(contributor.next.who, "吴管理（企业管理员）");
  assert.deepEqual(contributor.mine.map((item) => item.title), ["上传 2 项材料计划的文件"]);
  assert.equal(contributor.mine[0].who, "吴管理（企业管理员）或冯资料（资料员）");
  // The administrator of an enterprise that does not split roles does everything.
  const alone = cbamProgress(base({ user: { roles: ["customer_admin"] }, team: [team[0]], evidence: [], records }), P);
  assert.equal(alone.next.canAct, true);
  assert.deepEqual(alone.mine.map((item) => item.title), ["说明 1 座设施的厂内燃料", "上传 2 项材料计划的文件"]);
  assert.match(stage(base({ team: [team[0]] }), "05").summary, /未邀请资料员/);
  assert.equal(stage(base({ team }), "05").summary, "已有 1 位资料员：冯资料");
  // Without the member list (the sample workspace) 05 stays offline as before.
  assert.equal(stage(base(), "05").state, "OFFLINE");
});

test("customers see five phases that cover stages 00-09 once each", () => {
  const { PHASES } = require("../domain/cbam-progress.js");
  assert.deepEqual(PHASES.flatMap((phase) => phase.stages), STAGES.map(([id]) => id));
  const result = cbamProgress(base(), P);
  assert.equal(result.phases.list.length, 5);
  // The phase holding the next step is the current one; earlier finished phases are done.
  const current = result.phases.list.find((phase) => phase.state === "CURRENT");
  assert.ok(current.stages.some((stage) => stage.id === result.next.stageId));
  assert.equal(result.phases.current, current);
});
