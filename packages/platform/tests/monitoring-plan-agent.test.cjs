"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const agent = require("../monitoring-plan-agent.js");
const { createModelExtractor } = require("../energy-extraction.js");
const { processMonitoringPlanAgentJob } = require("../monitoring-plan-agent-job.js");

test("plan agent uses the existing allowlisted Aiberm gateway behind its own switch", () => {
  const env = { PORTAL_PLAN_AGENT_ENABLED: "1", ADVISOR_OPENAI_API_KEY: "test", ADVISOR_OPENAI_BASE_URL: "https://api.aiberm.com/v1", ADVISOR_MODEL_SOL: "test-model" };
  assert.equal(agent.config(env).provider, "api.aiberm.com");
  assert.equal(agent.config({ ...env, PORTAL_PLAN_MODEL: "plan-model" }).model, "plan-model");
  assert.equal(agent.config(env).maxTokens, 1600);
  assert.throws(() => agent.config({ ...env, PORTAL_PLAN_AGENT_ENABLED: "0" }), { code: "PLAN_AGENT_DISABLED" });
  assert.throws(() => agent.config({ ...env, ADVISOR_OPENAI_BASE_URL: "https://other.example/v1" }), { code: "PROVIDER_NOT_ALLOWED" });
});

test("plan model request limits output and disables streaming", async () => {
  let body;
  const extractor = createModelExtractor({ key: "test", base: "https://aiberm.com/v1", model: "test-model", maxTokens: 1600 }, async (_url, options) => {
    body = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"items":[],"questions":[]}' } }] }) };
  });
  await extractor.locate([], () => "test prompt");
  assert.equal(body.max_tokens, 1600);
  assert.equal(body.stream, false);
});

test("plan candidate requires an exact quote from the fixed derivative", () => {
  const files = [{ evidenceId: "evidence-1", derivativeId: "derivative-1", documentType: "PRODUCTION",
    derivative: { format: "TXT", lines: [{ line: 1, text: "一厂热镀锌钢板 2026 年产量 4350 吨" }] } }];
  const lines = agent.sourceLines(files);
  assert.match(agent.prompt(2, lines), /E1\/L1/);
  const payload = { items: [{ source: "E1/L1", quote: "2026 年产量 4350 吨", fact: "2026 年产量为 4350 吨" }], questions: [] };
  assert.equal(agent.validate(2, payload, lines).items[0].evidenceId, "evidence-1");
  assert.throws(() => agent.validate(2, { ...payload, items: [{ ...payload.items[0], quote: "2026 年产量 9999 吨" }] }, lines), { code: "MODEL_CITATION_INVALID" });
});

test("all 21 expert chapters accept cited fact extraction and remain review drafts", () => {
  assert.equal(agent.TOPICS.size, 21);
  for (const number of agent.TOPICS.keys()) assert.match(agent.prompt(number, []), /只返回 JSON/);
  const draft = agent.reviewDraft(22, { items: [{ fact: "企业提供了生产记录" }], questions: [] });
  assert.equal(draft.kind, "REVIEW_DRAFT");
  assert.match(draft.chineseText, /请专家核对/);
  const scoped = agent.reviewDraft(22, { items: [{ fact: "一厂有生产记录" }], questions: [] },
    { chineseText: "本版一厂按实际数据流核对控制程序。[[岗位待核]]" });
  assert.match(scoped.chineseText, /本版一厂按实际数据流核对控制程序/);
  assert.match(scoped.chineseText, /一厂有生产记录/);
  assert.match(scoped.chineseText, /\[\[岗位待核\]\]/);
  assert.equal(agent.reviewDraft(22, { items: [], questions: [] }), null);
});

test("worker saves only verified candidate facts and never adopts them into plan content", async () => {
  const derivative = { format: "TXT", sourceSha256: "original-sha", lines: [{ line: 1, text: "一厂热镀锌钢板 2026 年产量 4350 吨" }] };
  const bytes = Buffer.from(JSON.stringify(derivative));
  const hash = crypto.createHash("sha256").update(bytes).digest("hex");
  let finished;
  let claimedJobId;
  const db = {
    claimMonitoringPlanAgentJob: async (_model, options) => { claimedJobId = options.jobId; return { id: "job-1", attempt: 1, topicNumber: 2,
      sources: [{ objectKey: "private", derivativeSha256: hash, evidenceSha256: "original-sha", evidenceId: "evidence-1", derivativeId: "derivative-1", documentType: "PRODUCTION" }] }; },
    monitoringPlanAgentJobCurrent: async () => true,
    finishMonitoringPlanAgentJob: async (value) => { finished = value; return true; },
  };
  const extractor = { provider: "api.aiberm.com", model: "test-model", locate: async () => ({
    payload: { items: [{ source: "E1/L1", quote: "2026 年产量 4350 吨", fact: "2026 年产量为 4350 吨" }], questions: [] }, usage: {} }) };
  const result = await processMonitoringPlanAgentJob(db, { get: async () => bytes }, extractor, { jobId: "job-1" });
  assert.equal(result.status, "SUCCEEDED");
  assert.equal(claimedJobId, "job-1");
  assert.equal(finished.items.length, 1);
  assert.equal(finished.items[0].quote, "2026 年产量 4350 吨");
  assert.equal(finished.draftSuggestion.kind, "REVIEW_DRAFT");
  const bad = { ...extractor, locate: async () => ({ payload: { items: [{ source: "E1/L1", quote: "虚构的数值", fact: "存在虚构数值" }], questions: [] } }) };
  await processMonitoringPlanAgentJob(db, { get: async () => bytes }, bad);
  assert.equal(finished.status, "FAILED");
  assert.equal(finished.errorCode, "MODEL_CITATION_INVALID");
  assert.equal(finished.items?.length || 0, 0);
});
