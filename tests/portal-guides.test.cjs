"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
require("../packages/agent/domain/cbam-progress.js");
const guides = require("../apps/portal/runtime/portal-guides.js");

const project = { id: "p-2026", year: 2026 };
const base = (roles, extra = {}) => ({ user: { roles, name: "测试" }, tenant: { name: "测试企业" }, guides: { dismissed: [] },
  projects: [project], records: [], evidence: [], usage: { facts: [] }, team: [{ name: "测试", roles }], ...extra });

test("the welcome is per role, shown once, and never in a read-only or sample view (#322)", () => {
  assert.match(guides.welcome(base(["customer_admin"]), null), /确认出口欧盟的产品和设施/);
  assert.match(guides.welcome(base(["customer_contrib"]), null), /上传分配给你的材料/);
  assert.doesNotMatch(guides.welcome(base(["customer_contrib"]), null), /发给进口商/);
  assert.match(guides.welcome(base(["customer_approver"]), null), /批准或写明原因退回/);
  assert.match(guides.welcome(base(["customer_admin"]), null), /年度范围.*监测计划.*季度数据循环.*计算与年度报告.*核查与交付/s);
  assert.equal(guides.welcome(base(["customer_admin"], { guides: { dismissed: ["welcome"] } }), null), "");
  assert.equal(guides.welcome({ ...base(["customer_admin"]), readOnly: true }, null), "");
  assert.equal(guides.welcome({ ...base(["customer_admin"]), tenant: { isDemo: true } }, null), "");
  assert.equal(guides.welcome({ ...base(["customer_admin"]), guides: undefined }, null), "", "no guide state from the server, no guides");
});

test("the setup checklist ticks itself from the enterprise's own data and goes away when done", () => {
  const empty = guides.checklistItems(base(["customer_admin"], { projects: [] }), null, null);
  assert.deepEqual(empty.map((item) => item.state), ["todo", "todo", "todo", "todo", "todo", "todo", "todo"]);
  const records = [{ id: "pr", projectId: project.id, kind: "product" }, { id: "fa", projectId: project.id, kind: "facility" },
    { id: "ln", projectId: project.id, kind: "production_link", productId: "pr", facilityId: "fa" }];
  const progress = { stages: [{ id: "03", state: "DONE" }, { id: "04", state: "WAITING", summary: "Lumino 专家 王晨 正在起草监测计划" }] };
  const data = base(["customer_admin"], { records, evidence: [{ projectId: project.id }] });
  const items = guides.checklistItems(data, project, progress);
  assert.deepEqual(Object.fromEntries(items.map((item) => [item.key, item.state])),
    { year: "done", records: "done", scope: "done", plan: "waiting", members: "todo", upload: "done", confirm: "todo" });
  const html = guides.checklist(data, project, progress);
  assert.match(html, /开通清单 · 4\/7/);
  assert.match(html, /王晨 正在起草监测计划/);
  const finished = { ...data, usage: { facts: [{ facilityRecordId: "fa" }] } };
  const doneProgress = { stages: [{ id: "03", state: "DONE" }, { id: "04", state: "DONE" }] };
  assert.equal(guides.checklist(finished, project, doneProgress), "", "the optional member step does not keep it open");
  assert.equal(guides.checklist(base(["customer_contrib"]), project, null), "", "only those who run the project see it");
  assert.equal(guides.checklist({ ...data, guides: { dismissed: ["checklist"] } }, project, progress), "");
  assert.equal(guides.checklist(data, { ...project, sealedAt: "2027-05-01" }, progress), "");
});

test("page tips follow the role and can be reopened from the guide list", () => {
  // A data contributor's tip is about their own materials; a coordinator's about the year's ledger.
  assert.match(guides.pageTip("data-calculation", base(["customer_contrib"])), /我的材料.*分配给你的材料/s);
  assert.match(guides.pageTip("data-calculation", base(["customer_admin"])), /本年度数据.*确认后直接用于本年度/s);
  assert.equal(guides.pageTip("plan", base(["customer_contrib"])), "", "a contributor has no plan to sign");
  assert.match(guides.pageTip("approvals", base(["customer_approver"])), /退回并写明原因/);
  assert.equal(guides.pageTip("home", base(["customer_admin"])), "");
  assert.equal(guides.pageTip("plan", base(["customer_admin"], { guides: { dismissed: ["tip:plan"] } })), "");
  const panel = guides.helpPanel(base(["customer_admin"], { guides: { dismissed: ["tip:plan"] } }));
  assert.match(panel.html, /data-guide-show="tip:plan" data-guide-view="plan">在页面上显示/);
  assert.match(panel.html, /data-guide-reset/);
  assert.doesNotMatch(guides.helpPanel(base(["customer_approver"])).html, /tip:plan/);
});
