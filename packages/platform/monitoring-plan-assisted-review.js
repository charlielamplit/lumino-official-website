"use strict";

const { toSegments } = require("./energy-extraction.js");
const { TOPICS } = require("./monitoring-plan-agent.js");

const fail = (code) => Object.assign(new Error(code), { code });
const clean = (value) => String(value ?? "").trim();

// Compile a locally authored review package against the exact derivatives in
// the frozen manifest. No suggestion is adopted into the formal plan here.
function compileAssistedReview(input, files) {
  if (input?.origin !== "Codex 本地辅助起草" || !Array.isArray(input.topics) || !input.topics.length)
    throw fail("ASSISTED_REVIEW_INVALID");
  const sources = new Map();
  let sourceLineCount = 0;
  for (const file of files) {
    if (sources.has(file.filename)) throw fail("ASSISTED_SOURCE_AMBIGUOUS");
    const segments = new Map(toSegments(file.derivative).map((row) => [row.ref, row]));
    sourceLineCount += segments.size;
    sources.set(file.filename, { ...file, segments });
  }
  const seen = new Set();
  return { sourceLineCount, topics: input.topics.map((topic) => {
    const number = Number(topic?.number);
    if (!TOPICS.has(number) || seen.has(number) || !["SOURCE_BACKED_DRAFT", "TEMPLATE_ONLY"].includes(topic.kind)
      || !Array.isArray(topic.facts) || topic.facts.length > 12 || !Array.isArray(topic.questions) || topic.questions.length > 5)
      throw fail("ASSISTED_REVIEW_INVALID");
    seen.add(number);
    const chineseText = clean(topic.chineseText);
    const basis = clean(topic.basis);
    if (chineseText.length < 40 || chineseText.length > 6000 || basis.length < 5 || basis.length > 2000
      || (topic.kind === "TEMPLATE_ONLY" && topic.facts.length) || (topic.kind === "SOURCE_BACKED_DRAFT" && !topic.facts.length))
      throw fail("ASSISTED_REVIEW_INVALID");
    const questions = topic.questions.map(clean);
    if (questions.some((item) => item.length < 5 || item.length > 300)) throw fail("ASSISTED_REVIEW_INVALID");
    const items = topic.facts.map((fact) => {
      const file = sources.get(clean(fact?.file));
      const row = file?.segments.get(clean(fact?.ref));
      const text = clean(fact?.fact);
      if (!row || text.length < 4 || text.length > 500 || row.text.length < 4 || row.text.length > 500)
        throw fail("ASSISTED_CITATION_INVALID");
      return { topicNumber: number, fact: text, quote: row.text, evidenceId: file.evidenceId,
        derivativeId: file.derivativeId, sourceRef: row.ref, locator: row.locator };
    });
    return { number, status: items.length ? "SUCCEEDED" : "NEEDS_SOURCE_REVIEW", questions, items,
      draftSuggestion: { kind: topic.kind, chineseText, basis } };
  }) };
}

module.exports = { compileAssistedReview };
