"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const finder = require("../apps/portal/pages/customer-finder.js");

const project = { id: "p-2026", year: 2026 };
const fact = { id: "f1", evidenceId: "e2", versionId: "v1", dataItemCode: "PRODUCTION_T", value: "800", unit: "t", rawValue: "800", rawUnit: "吨",
  periodStart: "2026-01-01", periodEnd: "2026-03-31", facilityName: "一厂", productName: "冷轧钢板", productCn: "72091690", origin: "MODEL",
  revision: 1, confirmedBy: "沈悦", confirmedAt: "2026-12-10T13:38:00Z",
  sourceLocators: { quantity: { ref: "S1R4", line: 4, sheet: "产量", quote: "800" }, product: { ref: "S1R4", line: 4, sheet: "产量", quote: "冷轧钢板" } } };
const data = {
  user: { roles: ["customer_admin"] },
  records: [
    { id: "r1", projectId: project.id, kind: "material_request", title: "一厂 · 2026-Q1 产量资料", dataItemCode: "PRODUCTION_T" },
    { id: "r2", projectId: project.id, kind: "material_request", title: "2026 年度范围资料", dataItemCode: "SCOPE_DOCUMENTS" },
    { id: "prod", projectId: project.id, kind: "product", name: "冷轧钢板", cnCode: "72091690" },
  ],
  evidence: [
    { id: "e1", projectId: project.id, materialRequestId: "r1", version: 1, filename: "一厂产量台账-旧.xlsx", declaredDocumentType: "PRODUCTION_RECORD", sha256: "a".repeat(64), scanStatus: "CLEAN", parseStatus: "SUCCEEDED" },
    { id: "e2", projectId: project.id, materialRequestId: "r1", version: 2, supersedesEvidenceId: "e1", filename: "一厂产量台账-<Q1>.xlsx", declaredDocumentType: "PRODUCTION_RECORD", sha256: "b".repeat(64), scanStatus: "CLEAN", parseStatus: "SUCCEEDED" },
  ],
  usage: { facts: [fact], candidates: [{ id: "c1", projectId: project.id, evidenceId: "e2", outdated: false }, { id: "c2", projectId: project.id, evidenceId: "e2", outdated: true }], extractions: [{ evidenceId: "e2", status: "SUCCEEDED" }] },
  cbam: [{ projectId: project.id, bindings: [{ factVersionId: "v1" }], snapshots: [{ revision: 1, current: true, inputs: [{ factVersionId: "v1" }] }] }],
  scope: { candidates: [{ projectId: project.id, status: "READY_FOR_REVIEW" }, { projectId: project.id, status: "ACCEPTED" }] },
  filing: { candidates: [] },
  questions: [{ id: "q1", projectId: project.id, status: "OPEN", materialTitle: "一厂 · 2026 供应商排放声明", question: "请补充甲钢厂的声明" }],
  deadlineNotifications: [{ id: 1, projectId: project.id, kind: "material", stage: "OVERDUE_0", dueDate: "2026-12-08", title: "一厂 · 2026-Q1 产量资料" }],
};

test("an original's detail names its versions, what was confirmed from it and where that went", () => {
  const detail = finder.evidenceDetail(data, "e2");
  assert.equal(detail.title, "一厂产量台账-<Q1>.xlsx", "the title is set as text by the caller");
  assert.match(detail.html, /第 2 版/);
  assert.match(detail.html, /替换了 一厂产量台账-旧.xlsx/);
  assert.match(detail.html, /1 条读出的数值等待确认/, "outdated candidates are not counted");
  assert.match(detail.html, /data-customer-detail="fact:f1"/);
  assert.match(detail.html, /已用于本年度计算 · 输入快照第 1 版/);
  assert.match(detail.html, /data-customer-detail="evidence:e1"/);
  assert.doesNotMatch(detail.html, /<Q1>/, "file names are escaped in the body");
  assert.equal(finder.evidenceDetail(data, "missing"), null);
});

test("a value's detail quotes the original line and the person who confirmed it", () => {
  const detail = finder.factDetail(data, "f1");
  assert.equal(detail.title, "产量 · 冷轧钢板");
  assert.match(detail.html, /工作表“产量” · 第 4 行：“800”/);
  assert.match(detail.html, /沈悦/);
  assert.match(detail.html, /Agent 从原件读出/);
  assert.match(detail.html, /data-customer-detail="evidence:e2"/);
});

test("a corrected manual value identifies the correcting person", () => {
  const revised = { ...fact, revision: 2, origin: "MANUAL", enteredBy: "陈静", correctionReason: "复核更正" };
  const html = finder.factDetail({ ...data, usage: { ...data.usage, facts: [revised] } }, "f1").html;
  assert.match(html, /人工更正 · 陈静/);
  assert.doesNotMatch(html, /手工录入 · 陈静/);
});

test("search finds pages, products, materials and current originals, not replaced ones", () => {
  const items = finder.searchItems(data, project, [["tasks", "我的任务"], ["products", "产品与设施"]]);
  assert.deepEqual(finder.searchFilter(items, "").map((item) => item.label), ["我的任务", "产品与设施"]);
  assert.deepEqual(finder.searchFilter(items, "冷轧").map((item) => item.group), ["产品"]);
  assert.deepEqual(finder.searchFilter(items, "台账").map((item) => item.action.detail), ["evidence:e2"]);
  assert.deepEqual(finder.searchFilter(items, "q1 产量").map((item) => item.group), ["材料计划", "原件"], "every word must match");
  assert.deepEqual(finder.searchFilter(items, "q1 冷轧"), [], "a word missing from an item rules it out");
  assert.ok(!items.some((item) => item.label === "2026 年度范围资料"), "internal inboxes are not offered");
});

test("notifications list reminders, questions and the Agent results waiting for this person", () => {
  const list = finder.notifications(data, project);
  assert.deepEqual(list.map((item) => item.kind), ["deadline", "question", "values", "scope"]);
  assert.equal(list[0].detail, "已逾期 · 2026-12-08");
  assert.equal(list[2].title, "1 条读出的数值待确认");
  const contributor = finder.notifications({ ...data, user: { roles: ["customer_contrib"] } }, project);
  assert.deepEqual(contributor.map((item) => item.kind), ["deadline", "question"], "a contributor is not asked to confirm or adopt");
});

test("fields read from one line are quoted once, and a value equal to the original is not repeated", () => {
  const gas = { ...fact, id: "g1", dataItemCode: "NATURAL_GAS_NM3", value: "13600", unit: "Nm3", rawValue: "13,600", rawUnit: "Nm³", productName: null,
    sourceLocators: { unit: { ref: "P1L5", page: 1, line: 5, quote: "2026-04 | 13,600 | Nm³" }, period: { ref: "P1L5", page: 1, line: 5, quote: "2026-04 | 13,600 | Nm³" },
      quantity: { ref: "P1L5", page: 1, line: 5, quote: "2026-04 | 13,600 | Nm³" }, metric: { ref: "P1L1", page: 1, line: 1, quote: "天然气用气结算单" } } };
  const html = finder.factDetail({ ...data, usage: { ...data.usage, facts: [gas] } }, "g1").html;
  assert.equal((html.match(/2026-04 \| 13,600/g) || []).length, 1);
  assert.match(html, /<strong>数值、期间、单位<\/strong>/);
  assert.doesNotMatch(html, /原文 13,600/);
});
