"use strict";

// Annex II A.5 of Commission Implementing Regulation (EU) 2025/2547.
// These prompts guide expert authoring; they are not pre-approved conclusions.
const TOPICS = [
  [1, "Version and date", "版本、日期与批准", "version", false],
  [2, "Installation and production processes", "装置与生产工艺", "scope", false],
  [3, "Goods, CN codes and functional units", "产品、CN 与功能单位", "scope", false],
  [4, "Production processes, routes and goods", "生产流程与路线", "scope", false],
  [5, "Non-CBAM goods", "非 CBAM 商品", "scope", true],
  [6, "Relevant CBAM benchmarks", "免费配额基准", "scope", false],
  [7, "Monitoring methods and measuring systems", "监测方法与计量系统", "method", false],
  [8, "Calculation factors and sampling", "计算因子与取样", "method", true],
  [9, "Source streams and emission sources", "排放源流", "method", false],
  [10, "Calculation methods and parameters", "计算方法与参数", "method", true],
  [11, "Measurement-based emission sources", "测量法排放源", "method", true],
  [12, "Primary aluminium PFC emissions", "原铝 PFC", "method", true],
  [13, "System boundary diagram", "系统边界图", "scope", false],
  [14, "Precursors and suppliers", "前体来源与消耗", "scope", true],
  [15, "Zero-rated fuels", "零税率燃料", "method", true],
  [16, "Measurable heat flows", "可测量热进出", "method", true],
  [17, "Electricity generated within the installation", "厂内电力", "method", true],
  [18, "Actual indirect emissions evidence", "间接排放实际值证据", "method", true],
  [19, "Actual emissions of imported electricity", "进口电力实际值证据", "method", true],
  [20, "Waste gases", "废气流", "method", true],
  [21, "Carbon capture, storage or use", "碳捕集与封存利用", "method", true],
  [22, "Data quality control system", "质量控制体系", "quality", false],
];

const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const cleanBody = (value, max) => String(value ?? "").replace(/\r\n?/g, "\n").split("\n")
  .map((line) => line.replace(/[\t ]+/g, " ").trim()).join("\n").trim().slice(0, max);
const annexItems = (previous, scopeChanged = false, chineseFirst = false) => TOPICS.map(([number, title, label, group, conditional]) => {
  const old = previous?.find((item) => item.number === number);
  return { number, title, label, group, conditional,
    applicability: number === 1 ? "APPLICABLE" : scopeChanged ? "UNDECIDED" : old?.applicability || "UNDECIDED",
    chineseText: chineseFirst ? old?.chineseText || "" : "",
    englishText: chineseFirst ? "" : old?.englishText || "", basis: old?.basis || "", evidence: old?.evidence || "",
    diagramEvidenceId: old?.diagramEvidenceId || "", paragraphCandidateIds: {}, confirmed: false };
});

function editAnnexItem(plan, number, fields = {}) {
  const item = plan.sections.find((section) => section.id === "annex")?.items.find((row) => row.number === Number(number));
  if (!item || item.number === 1) return null;
  const applicability = fields.applicability === undefined ? item.applicability : String(fields.applicability);
  if (!["UNDECIDED", "APPLICABLE", ...(item.conditional ? ["NOT_APPLICABLE"] : [])].includes(applicability)) return null;
  const chineseFirst = plan.languageWorkflow === "ZH_FIRST";
  if (chineseFirst && fields.englishText !== undefined) return null;
  const oldBody = chineseFirst ? item.chineseText : item.englishText;
  Object.assign(item, { applicability,
    chineseText: chineseFirst ? cleanBody(fields.chineseText ?? item.chineseText, 6000) : item.chineseText || "",
    englishText: chineseFirst ? "" : cleanBody(fields.englishText ?? item.englishText, 6000),
    basis: clean(fields.basis ?? item.basis, 2000),
    evidence: clean(fields.evidence ?? item.evidence, 1000),
    diagramEvidenceId: item.number === 13 ? clean(fields.diagramEvidenceId ?? item.diagramEvidenceId, 36) : "" });
  item.confirmed = false;
  if (oldBody !== (chineseFirst ? item.chineseText : item.englishText)) item.paragraphCandidateIds = {};
  return item;
}

function setAnnexParagraphCandidates(plan, number, paragraphIndex, candidateIds) {
  const item = plan.sections.find((section) => section.id === "annex")?.items.find((row) => row.number === Number(number));
  const body = String(plan.languageWorkflow === "ZH_FIRST" ? item?.chineseText || "" : item?.englishText || "");
  const paragraphs = body.split(/\n\s*\n|\n/).map((text) => text.trim()).filter(Boolean);
  if (!item || item.number === 1 || !Number.isInteger(paragraphIndex) || paragraphIndex < 0 || paragraphIndex >= paragraphs.length ||
      !Array.isArray(candidateIds) || candidateIds.length > 20 || new Set(candidateIds).size !== candidateIds.length) return null;
  item.paragraphCandidateIds ||= {};
  item.paragraphCandidateIds[String(paragraphIndex)] = candidateIds;
  item.confirmed = false;
  return item;
}

function annexReadiness(plan) {
  const chineseFirst = plan?.languageWorkflow === "ZH_FIRST";
  const items = plan?.sections?.find((section) => section.id === "annex")?.items || [];
  const controls = plan?.sections?.find((section) => section.id === "controls")?.items || [];
  const complete = (item) => {
    if (item.number === 1) return true;
    // A system template remains a suggestion until every explicit verification
    // marker has been resolved by the expert, even if other fields are filled.
    const body = String(chineseFirst ? item.chineseText || "" : item.englishText || "");
    if ([body, item.basis, item.evidence].some((value) => String(value || "").includes("[["))) return false;
    if (item.applicability === "NOT_APPLICABLE") return item.conditional && body.length >= 20 && item.basis.length >= 5;
    if (item.applicability !== "APPLICABLE") return false;
    return body.length >= 40 && item.basis.length >= 5 && item.evidence.length >= 3
      && (item.number !== 13 || /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item.diagramEvidenceId))
      && (item.number !== 22 || (controls.length > 0 && controls.every((control) => control.reviewed)));
  };
  const rows = TOPICS.map(([number, title, label, group]) => {
    const item = items.find((row) => row.number === number);
    return { number, title, label, group, done: Boolean(item && complete(item)) };
  });
  return { done: rows.filter((row) => row.done).length, total: rows.length, missing: rows.filter((row) => !row.done) };
}

module.exports = { TOPICS, annexItems, editAnnexItem, setAnnexParagraphCandidates, annexReadiness };
