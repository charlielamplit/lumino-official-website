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

function appendixTranslationRows(content) {
  const sections = content?.sections || [];
  const data = sections.find((section) => section.id === "data")?.items || [];
  const controls = sections.find((section) => section.id === "controls")?.items || [];
  const ledgers = ledgerFormDrafts(content).filter((row) => row.confirmed);
  return [
    ...data.map((row) => ({ key: `data:${row.key}`, group: "数据来源与方法", title: `${row.facilityName || "申报资料"} · ${row.title}`,
      sourceText: `实际来源：${row.source}\n监测方法：${row.method}\n交叉核对与差异处理：${row.check}\n频次：${row.frequency}；责任岗位：${row.owner}${row.note ? `\n备注：${row.note}` : ""}` })),
    ...controls.map((row) => ({ key: `control:${row.key}`, group: "逐设施质量控制", title: `${row.facilityName} · ${row.title}`,
      sourceText: row.applicability === "NOT_APPLICABLE" ? `适用性：不适用\n原因：${row.reason}`
        : `适用性：适用\n执行程序：${row.procedure}\n频次：${row.frequency}；责任岗位：${row.ownerRole}\n执行记录：${row.record}` })),
    ...ledgers.map((row) => ({ key: `ledger:${row.key}`, group: "监测台账字段表", title: `${row.code} · ${row.facilityName} · ${row.title}`,
      sourceText: `记录字段：${row.fields.join("、")}\n关联数据项：${row.dataItems.join("、")}\n实际来源：${row.sources.join("；")}\n对账与差异处理：${row.checks.join("；")}\n责任岗位：${row.ownerRoles.join("、")}` })),
  ];
}

// Chapter translation alone is not a complete bilingual deliverable. These
// appendices are generated from the signed plan and must be reviewed too.
function appendixDeliveryProgress(translations = {}, content) {
  const keys = appendixTranslationRows(content).map((row) => row.key);
  const missing = keys.filter((key) => {
    const row = translations.appendices?.[key] || {};
    const title = clean(row.englishTitle);
    const text = clean(row.englishText);
    return title.length < 3 || title.length > 300 || text.length < 20 || text.length > 6000
      || !/[A-Za-z]/.test(title) || !/[A-Za-z]/.test(text) || title.includes("[[") || text.includes("[[");
  });
  return { done: keys.length - missing.length, total: keys.length, missing };
}

module.exports = { numbers, translationProgress, translationSha, appendixTranslationRows, appendixDeliveryProgress };
