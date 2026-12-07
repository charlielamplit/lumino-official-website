import test from "node:test";
import assert from "node:assert/strict";
import { agentContext, askTenantAgent } from "../api/_lib/tenant-agent-ask.js";

const data = {
  tenant: { name: "样例钢构" }, user: { roles: ["customer_admin"] }, team: [],
  projects: [{ id: "p1", year: "2026", status: "ACTIVE" }],
  records: [{ id: "f1", projectId: "p1", kind: "facility", name: "一厂" }, { id: "r1", projectId: "p1", kind: "material_request", facilityId: "f1", dataItemCode: "NATURAL_GAS_NM3", period: "2026-Q1", title: "一厂 · 2026-Q1 天然气用量资料" }],
  evidence: [], usage: { candidates: [], facts: [] }, cbam: [], scope: { candidates: [], states: [] },
};
const env = { PORTAL_EXTRACTION_ENABLED: "1", ADVISOR_OPENAI_API_KEY: "k", ADVISOR_OPENAI_BASE_URL: "https://api.aiberm.com/v1", PORTAL_INTAKE_MODEL: "m" };

test("the Agent's context is this enterprise's year and what is missing", () => {
  const text = agentContext(data, "p1");
  assert.match(text, /企业：样例钢构/);
  assert.match(text, /年度：2026/);
  assert.match(text, /尚未完成：一厂 · 2026-Q1 天然气用量资料/);
  assert.match(text, /测算：尚未测算/);
});

test("a question goes to the configured model with the enterprise context, and only the answer comes back", async () => {
  let sent;
  const fetchImpl = async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return { ok: true, json: async () => ({ choices: [{ message: { content: "先上传天然气账单。" } }] }) }; };
  const result = await askTenantAgent({ data, projectId: "p1", question: "还缺什么？", env, fetchImpl });
  assert.equal(result.answer, "先上传天然气账单。");
  assert.equal(sent.url, "https://api.aiberm.com/v1/chat/completions");
  assert.equal(sent.body.model, "m");
  assert.match(sent.body.messages[0].content, /企业数据：[\s\S]*样例钢构/);
  assert.equal(sent.body.messages.at(-1).content, "还缺什么？");
});

test("with the server switch off or another provider, no model is called", async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return { ok: true, json: async () => ({}) }; };
  await assert.rejects(askTenantAgent({ data, question: "x", env: { ...env, PORTAL_EXTRACTION_ENABLED: "0" }, fetchImpl }), { code: "EXTRACTION_DISABLED" });
  await assert.rejects(askTenantAgent({ data, question: "x", env: { ...env, ADVISOR_OPENAI_BASE_URL: "https://example.com/v1" }, fetchImpl }), { code: "PROVIDER_NOT_ALLOWED" });
  assert.equal(called, false);
});
