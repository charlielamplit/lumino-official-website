"use strict";

const crypto = require("node:crypto");
const { TOPICS } = require("./monitoring-plan-annex.js");
const { ledgerFormDrafts } = require("./monitoring-plan-ledger-forms.js");

const numbers = TOPICS.filter(([number]) => number !== 1).map(([number]) => number);
const clean = (value) => String(value ?? "").trim();

function translationProgress(translations = {}) {
  const missing = numbers.filter((number) => {
    const item = translations[String(number)] || {};
    const text = clean(item.englishText);
    const basis = clean(item.englishBasis);
    return text.length < 20 || text.length > 6000 || basis.length < 8 || basis.length > 2000
      || !/[A-Za-z]/.test(text) || !/[A-Za-z]/.test(basis)
      || text.includes("[[") || basis.includes("[[");
  });
  return { done: numbers.length - missing.length, total: numbers.length, missing };
}

function translationSha(sourceSha, translations) {
  return crypto.createHash("sha256").update(JSON.stringify([sourceSha,
    ...numbers.map((number) => [number, clean(translations[String(number)]?.englishText),
      clean(translations[String(number)]?.englishBasis)]),
    ...Object.entries(translations.appendices || {}).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => [key, clean(value?.englishTitle), clean(value?.englishText)])])).digest("hex");
}

// Chapter translation alone is not a complete bilingual deliverable. These
// appendices are generated from the signed plan and must be reviewed too.
function appendixDeliveryProgress(translations = {}, content) {
  const sections = content?.sections || [];
  const data = sections.find((section) => section.id === "data")?.items || [];
  const controls = sections.find((section) => section.id === "controls")?.items || [];
  const ledgers = ledgerFormDrafts(content).filter((row) => row.confirmed);
  const keys = [...data.map((row) => `data:${row.key}`), ...controls.map((row) => `control:${row.key}`),
    ...ledgers.map((row) => `ledger:${row.key}`)];
  const missing = keys.filter((key) => {
    const row = translations.appendices?.[key] || {};
    const title = clean(row.englishTitle);
    const text = clean(row.englishText);
    return title.length < 3 || title.length > 300 || text.length < 20 || text.length > 6000
      || !/[A-Za-z]/.test(title) || !/[A-Za-z]/.test(text) || title.includes("[[") || text.includes("[[");
  });
  return { done: keys.length - missing.length, total: keys.length, missing };
}

module.exports = { numbers, translationProgress, translationSha, appendixDeliveryProgress };
