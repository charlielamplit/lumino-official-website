"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { compileAssistedReview } = require("../monitoring-plan-assisted-review.js");

const file = { filename: "production.txt", evidenceId: "e1", derivativeId: "d1",
  derivative: { format: "TXT", lines: [{ line: 1, text: "一厂 2026 年产量 100 吨" }] } };
const draft = { origin: "Codex 本地辅助起草", topics: [{ number: 4, kind: "SOURCE_BACKED_DRAFT",
  englishText: "The first installation recorded one hundred tonnes of output in 2026, pending expert review.",
  basis: "Production ledger", questions: ["请确认实际计量点。"],
  facts: [{ file: "production.txt", ref: "L1", fact: "一厂台账记录 2026 年产量 100 吨。" }] }] };

test("local review keeps source citation and authored text separate", () => {
  const result = compileAssistedReview(draft, [file]);
  assert.equal(result.topics[0].items[0].quote, "一厂 2026 年产量 100 吨");
  assert.equal(result.topics[0].draftSuggestion.kind, "SOURCE_BACKED_DRAFT");
  assert.equal(result.topics[0].status, "SUCCEEDED");
});

test("missing or ambiguous source cannot become an expert candidate", () => {
  assert.throws(() => compileAssistedReview({ ...draft, topics: [{ ...draft.topics[0], facts: [{ file: "production.txt", ref: "L2", fact: "伪造事实" }] }] }, [file]), { code: "ASSISTED_CITATION_INVALID" });
  assert.throws(() => compileAssistedReview(draft, [file, file]), { code: "ASSISTED_SOURCE_AMBIGUOUS" });
});

test("procedure template with no client evidence stays incomplete", () => {
  const result = compileAssistedReview({ ...draft, topics: [{ ...draft.topics[0], number: 22, kind: "TEMPLATE_ONLY", facts: [] }] }, [file]);
  assert.equal(result.topics[0].status, "NEEDS_SOURCE_REVIEW");
  assert.equal(result.topics[0].items.length, 0);
});
