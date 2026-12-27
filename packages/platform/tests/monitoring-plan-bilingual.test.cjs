"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { numbers, translationProgress, translationSha } = require("../monitoring-plan-bilingual.js");
const { translationConfig, translationPrompt, validateSuggestion } = require("../monitoring-plan-translation-agent.js");

test("all 21 translated chapters and bases are required before independent review", () => {
  const translations = Object.fromEntries(numbers.map((number) => [number, {
    englishText: `The reviewed translation for chapter ${number} follows the accepted Chinese source.`,
    englishBasis: "Verified against the Chinese basis.",
  }]));
  assert.deepEqual(translationProgress(translations), { done: 21, total: 21, missing: [] });
  translations[13].englishText = "[[check source]]";
  assert.deepEqual(translationProgress(translations).missing, [13]);
  translations[13].englishText = "此处复制了中文正文，不能当作英文译文提交复核。";
  assert.deepEqual(translationProgress(translations).missing, [13]);
  translations[13].englishText = "The controlled diagram was checked against the signed Chinese source.";
  const digest = translationSha("a".repeat(64), translations);
  assert.notEqual(digest, translationSha("b".repeat(64), translations), "a new Chinese source invalidates the translation hash");
  translations[13].englishBasis += " Reviewed again.";
  assert.notEqual(digest, translationSha("a".repeat(64), translations), "an edited basis changes the reviewed translation hash");
});

test("translation Agent is limited to the configured gateway and one accepted chapter", () => {
  const env = { PORTAL_PLAN_AGENT_ENABLED: "1", ADVISOR_OPENAI_API_KEY: "test", ADVISOR_OPENAI_BASE_URL: "https://aiberm.com/v1",
    ADVISOR_MODEL_SOL: "test-model" };
  assert.equal(translationConfig(env).model, "test-model");
  assert.throws(() => translationConfig({ ...env, ADVISOR_OPENAI_BASE_URL: "https://api.openai.com/v1" }), { code: "PROVIDER_NOT_ALLOWED" });
  const prompt = translationPrompt({ number: 2, title: "Installation", chineseText: "一厂每月记录读数。", basis: "已签收的计量程序", evidence: "MTR-07" });
  assert.match(prompt, /一厂每月记录读数/);
  assert.match(prompt, /MTR-07/);
  assert.doesNotMatch(prompt, /24 份原件/);
  assert.deepEqual(validateSuggestion({ englishText: "The first installation records readings every month.",
    englishBasis: "Accepted metering procedure." }), {
    englishText: "The first installation records readings every month.", englishBasis: "Accepted metering procedure." });
  assert.throws(() => validateSuggestion({ englishText: "[[unknown]]", englishBasis: "Unknown basis" }), { code: "MODEL_OUTPUT_INVALID" });
});
