"use strict";

const crypto = require("node:crypto");
const { TOPICS } = require("./monitoring-plan-annex.js");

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
      clean(translations[String(number)]?.englishBasis)])])).digest("hex");
}

module.exports = { numbers, translationProgress, translationSha };
