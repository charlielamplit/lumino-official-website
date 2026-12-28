"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { compileAssistedReview } = require("../monitoring-plan-assisted-review.js");

const file = { filename: "production.txt", evidenceId: "e1", derivativeId: "d1",
  derivative: { format: "TXT", lines: [{ line: 1, text: "一厂 2026 年产量 100 吨" }] } };
const draft = { origin: "Codex 本地辅助起草", topics: [{ number: 4, kind: "SOURCE_BACKED_DRAFT",
  chineseText: "一厂 2026 年产量台账记录 100 吨。此数值仅为待核对线索，须由专家对照原件确认计量位置、合格品口径和实际适用范围。",
  basis: "产量台账待核对", questions: ["请确认实际计量点。"],
  facts: [{ file: "production.txt", ref: "L1", fact: "一厂台账记录 2026 年产量 100 吨。" }] }] };

test("local review keeps source citation and authored text separate", () => {
  const result = compileAssistedReview(draft, [file]);
  assert.equal(result.topics[0].items[0].quote, "一厂 2026 年产量 100 吨");
  assert.equal(result.topics[0].draftSuggestion.kind, "SOURCE_BACKED_DRAFT");
  assert.match(result.topics[0].draftSuggestion.chineseText, /待核对/);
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
