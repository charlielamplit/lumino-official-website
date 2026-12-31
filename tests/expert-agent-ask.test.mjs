import test from "node:test";
import assert from "node:assert/strict";
import { askExpertAgent, cleanChecks, expertContext, missingItems, rulesAnswer } from "../api/_lib/expert-agent-ask.js";

const d = {
  tenantName: "华东精工钢构有限公司", year: 2026, assignmentRole: "REVIEWER",
  content: { products: [{ id: "p1", name: "钢结构件", cnCode: "73089098", precursors: [{ cnCode: "72163310", supplier: "乙钢厂" }] }], facilities: [{ id: "f1", name: "二厂" }] },
  cbam: {
    bindings: [{ factId: "a", facilityRecordId: "f1", productRecordId: "p1", dataItemCode: "PRODUCTION_T", value: "500", unit: "t", periodStart: "2026-01-01", periodEnd: "2026-03-31" },
      { factId: "b", facilityRecordId: "f1", productRecordId: "p1", dataItemCode: "PRODUCTION_T", value: "520", unit: "t", periodStart: "2026-04-01", periodEnd: "2026-06-30" }],
    snapshots: [{ id: "s1", revision: 1, current: true }],
    estimate: { sha256: "e1", products: [{ productRecordId: "p1", name: "钢结构件", cnCode: "73089098", see: 3.765, output: 2060, issues: [], precursors: [{ cnCode: "72163310", quantity: 2225, source: "EU_DEFAULT" }] }] },
  },
  defaultPaths: [], reviews: [], questions: [{ status: "OPEN", materialTitle: "二厂 · 供应商排放声明", question: "请补充乙钢厂声明" }],
  monitoringPlan: { latest: { status: "SIGNED" } },
};

test("checks from the page are short plain lines, at most thirty", () => {
  const many = Array.from({ length: 40 }, (_, i) => `第 ${i} 项\n  多余空白`);
  const cleaned = cleanChecks([...many, "", null, "x".repeat(400)]);
  assert.equal(cleaned.length, 30);
  assert.equal(cleaned[0], "第 0 项 多余空白");
  assert.deepEqual(cleanChecks("not a list"), []);
});

test("what is missing comes from the project: open questions and defaults without a reviewed reason", () => {
  const list = missingItems(d);
  assert.ok(list.some((item) => item.startsWith("专家提问未回复：二厂 · 供应商排放声明")));
  assert.ok(list.some((item) => item.includes("72163310 按欧盟默认值，尚无经复核的原因说明")));
  const decided = missingItems({ ...d, questions: [], defaultPaths: [{ productRecordId: "p1", precursorIndex: 0, decision: "APPROVED", snapshotId: "s1", estimateSha256: "e1" }] });
  assert.deepEqual(decided, []);
});

test("the model context holds figures and rule checks, nothing from file contents", () => {
  const text = expertContext(d, ["二厂 · 产量：缺 Q3、Q4。"]);
  assert.match(text, /二厂 · 产量 · 钢结构件（CN 73089098）：Q1 500，Q2 520 t/);
  assert.match(text, /单位产品隐含排放 3.765/);
  assert.match(text, /规则检查（需要留意）：二厂 · 产量：缺 Q3、Q4。/);
  assert.doesNotMatch(text, /sourceLocators|quote/);
});

test("without the model the three tasks are answered by rule; a draft is only a draft", () => {
  assert.match(rulesAnswer("explain", d, ["二厂 · 产量：缺 Q3、Q4。"]), /按固定规则检查到 1 项/);
  assert.match(rulesAnswer("missing", d, []), /^还缺 2 项/);
  const draft = rulesAnswer("draft_return", d, ["二厂 · 产量：缺 Q3、Q4。", "钢结构件：1 项前体用欧盟默认值"]);
  assert.match(draft, /^本版测算暂不签字/);
  assert.match(draft, /1\. 二厂 · 产量：缺 Q3、Q4/);
  assert.doesNotMatch(draft, /欧盟默认值（含加价）/, "default-value notes are information, not a reason to return");
  assert.equal(rulesAnswer("ask", d, []), "");
});

test("the model call sends the context and the task, and returns plain text", async () => {
  let sent;
  const env = { PORTAL_EXTRACTION_ENABLED: "1", ADVISOR_OPENAI_API_KEY: "k", ADVISOR_OPENAI_BASE_URL: "https://api.aiberm.com/v1", PORTAL_INTAKE_MODEL: "m" };
  const fetchImpl = async (url, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ choices: [{ message: { content: "**草稿**：请补充 Q3。" } }] }) }; };
  const result = await askExpertAgent({ d, checks: ["缺 Q3"], task: "draft_return", env, fetchImpl });
  assert.equal(result.answer, "草稿：请补充 Q3。");
  assert.match(sent.messages[0].content, /项目数据：/);
  assert.match(sent.messages[1].content, /起草一段给客户的退回意见/);
});

test("rule answers join checks without doubled punctuation", () => {
  const text = rulesAnswer("explain", d, ["1 条数值是手工补录的，建议对照原件核对。", "二厂 · 产量：Q3 比 Q2 减少 8%。"]);
  assert.doesNotMatch(text, /。；|。。|；；/);
  assert.match(text, /核对；二厂 · 产量：Q3 比 Q2 减少 8%。逐项/);
});

test("an unreachable model is reported as unavailable, so the API can fall back to rules", async () => {
  const env = { PORTAL_EXTRACTION_ENABLED: "1", ADVISOR_OPENAI_API_KEY: "k", ADVISOR_OPENAI_BASE_URL: "https://api.aiberm.com/v1", PORTAL_INTAKE_MODEL: "m" };
  await assert.rejects(askExpertAgent({ d, checks: [], task: "explain", env, fetchImpl: async () => { throw new TypeError("fetch failed"); } }), { code: "DEPENDENCY_UNAVAILABLE" });
  await assert.rejects(askExpertAgent({ d, checks: [], task: "explain", env, fetchImpl: async () => ({ ok: false, status: 502 }) }), { code: "DEPENDENCY_UNAVAILABLE" });
});

test("a product without a result is described in Chinese, never by its internal code", () => {
  const gap = { ...d, cbam: { ...d.cbam, estimate: { sha256: "e1", products: [{ productRecordId: "p1", name: "镀锌钢丝", cnCode: "72172030", see: null, output: 540, issues: [{ code: "OUTSOURCED_GAP" }], precursors: [] }] } } };
  const draft = rulesAnswer("draft_return", gap, []);
  assert.match(draft, /外协工序缺少用气数据/);
  assert.doesNotMatch(draft + expertContext(gap, []), /OUTSOURCED_GAP/);
});

test("expert Agent distinguishes plan candidates from formal chapters and directs the next action", () => {
  const project = { ...d, monitoringPlan: { latest: { revision: 2, status: "DRAFT", annexReadiness: { done: 4 } },
    sourceManifest: { current: true, readableCount: 24 }, agentJobs: [{ topicNumber: 2, status: "SUCCEEDED",
      candidates: [{ fact: "一厂生产钢板" }], questions: ["确认设备"] }] },
  questions: [{ question: "【监测计划·第2版·02章】请确认设备。", status: "OPEN" }] };
  assert.match(expertContext(project, []), /正式章节 4\/22/);
  assert.match(expertContext(project, []), /1 条带出处线索/);
  assert.match(rulesAnswer("plan_next", project, []), /先处理 1 项已发送/);
});
