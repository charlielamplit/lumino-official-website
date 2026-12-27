"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const agent = require("../monitoring-plan-agent.js");
const { processMonitoringPlanAgentJob } = require("../monitoring-plan-agent-job.js");

test("plan agent uses the existing allowlisted Aiberm gateway behind its own switch", () => {
  const env = { PORTAL_PLAN_AGENT_ENABLED: "1", ADVISOR_OPENAI_API_KEY: "test", ADVISOR_OPENAI_BASE_URL: "https://api.aiberm.com/v1", ADVISOR_MODEL_SOL: "test-model" };
  assert.equal(agent.config(env).provider, "api.aiberm.com");
  assert.equal(agent.config({ ...env, PORTAL_PLAN_MODEL: "plan-model" }).model, "plan-model");
  assert.throws(() => agent.config({ ...env, PORTAL_PLAN_AGENT_ENABLED: "0" }), { code: "PLAN_AGENT_DISABLED" });
  assert.throws(() => agent.config({ ...env, ADVISOR_OPENAI_BASE_URL: "https://other.example/v1" }), { code: "PROVIDER_NOT_ALLOWED" });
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

test("worker saves only verified candidate facts and never adopts them into plan content", async () => {
  const derivative = { format: "TXT", sourceSha256: "original-sha", lines: [{ line: 1, text: "一厂热镀锌钢板 2026 年产量 4350 吨" }] };
  const bytes = Buffer.from(JSON.stringify(derivative));
  const hash = crypto.createHash("sha256").update(bytes).digest("hex");
  let finished;
  const db = {
    claimMonitoringPlanAgentJob: async () => ({ id: "job-1", attempt: 1, topicNumber: 2,
      sources: [{ objectKey: "private", derivativeSha256: hash, evidenceSha256: "original-sha", evidenceId: "evidence-1", derivativeId: "derivative-1", documentType: "PRODUCTION" }] }),
    monitoringPlanAgentJobCurrent: async () => true,
    finishMonitoringPlanAgentJob: async (value) => { finished = value; return true; },
  };
  const extractor = { provider: "api.aiberm.com", model: "test-model", locate: async () => ({
    payload: { items: [{ source: "E1/L1", quote: "2026 年产量 4350 吨", fact: "2026 年产量为 4350 吨" }], questions: [] }, usage: {} }) };
  const result = await processMonitoringPlanAgentJob(db, { get: async () => bytes }, extractor);
  assert.equal(result.status, "SUCCEEDED");
  assert.equal(finished.items.length, 1);
  assert.equal(finished.items[0].quote, "2026 年产量 4350 吨");
  const bad = { ...extractor, locate: async () => ({ payload: { items: [{ source: "E1/L1", quote: "虚构的数值", fact: "存在虚构数值" }], questions: [] } }) };
  await processMonitoringPlanAgentJob(db, { get: async () => bytes }, bad);
  assert.equal(finished.status, "FAILED");
  assert.equal(finished.errorCode, "MODEL_CITATION_INVALID");
  assert.equal(finished.items?.length || 0, 0);
});
