// Known ways the model gets CBAM facts wrong (#208). Each answer is checked clause by
// clause before anyone sees it; a clause with a negation ("不需要购买证书") is not an error.
// On a hit the answer is written again with the correction, and if it is still wrong the
// visitor gets a safe answer instead. Facts checked against (EU) 2023/956 as amended by
// (EU) 2025/2083.
const ZH_NEGATION = /不|无需|无须|没有|而非|并非|不是|而不是|结束|已过|之前|至\s*2025|到\s*2025/;
const EN_NEGATION = /\b(not|no|never|don't|doesn't|do not|does not|without|instead of|rather than)\b/i;

const RULES = [
  { id: "period-2026", lang: "zh", all: [/2026\s*年/, /过渡期/], fix: "CBAM 正式期从 2026 年 1 月 1 日开始；过渡期已在 2025 年底结束。" },
  { id: "period-ongoing", lang: "zh", all: [/过渡期/, /(收尾|尚未结束|还没结束|仍处于|仍在|继续|延续|仍是)/], none: /已经结束|已结束/, fix: "CBAM 过渡期已在 2025 年底结束，2026 年 1 月 1 日起是正式期。" },
  { id: "period-2027", lang: "zh", all: [/2027\s*年/, /正式期/, /(起|开始|进入)/], none: /申报|清缴|首次|证书/, fix: "CBAM 正式期从 2026 年 1 月 1 日开始，不是 2027 年。" },
  { id: "exporter-buys", lang: "zh", all: [/(出口商|生产商|中国工厂|工厂|贵司|你们|你方|供应商|贵厂)/, /证书/, /(购买|买|清缴)/], none: /进口商|申报人/, fix: "CBAM 证书由欧盟进口商（经授权的 CBAM 申报人）购买和清缴，欧盟以外的生产商、出口商不购买证书。" },
  { id: "sale-2026", lang: "zh", all: [/证书/, /(出售|开始购买|开始买|可以买|可购买|开售)/, /2026\s*年/], none: /2027|2026\s*年(的)?进口|对应/, fix: "CBAM 证书自 2027 年 2 月 1 日起开始出售（对应 2026 年的进口）。" },
  { id: "indirect", lang: "zh", all: [/(钢|铝)/, /(外购电|间接排放|用电)/, /(计入|算入|算进|计算在内|要算|需要算|纳入)/], none: /水泥|化肥/, fix: "钢铁、铝的 CBAM 嵌入排放只计直接排放，外购电力产生的间接排放不计入。" },
  { id: "period-2026", lang: "en", all: [/2026/, /transitional period/i], none: /\b(ended|over|until|before|to 2025|through 2025)\b/i, fix: "The CBAM definitive period began on 1 January 2026; the transitional period ended at the end of 2025." },
  { id: "period-ongoing", lang: "en", all: [/transitional period/i, /\b(still|ongoing|continues|winding down|not yet over)\b/i], fix: "The CBAM transitional period ended at the end of 2025; the definitive period began on 1 January 2026." },
  { id: "period-2027", lang: "en", all: [/2027/, /definitive period/i, /(start|begin|enter)/i], none: /declar|surrender|certificate/i, fix: "The CBAM definitive period began on 1 January 2026, not 2027." },
  { id: "exporter-buys", lang: "en", all: [/(exporter|producer|manufacturer|your (company|plant|factory|mill)|chinese (factory|plant|mill|exporter)|supplier)/i, /certificate/i, /(buy|purchase|surrender)/i], none: /importer|declarant/i, fix: "CBAM certificates are bought and surrendered by the EU importer (authorised CBAM declarant); producers and exporters outside the EU do not buy them." },
  { id: "sale-2026", lang: "en", all: [/certificate/i, /(on sale|sold|sale|buy|purchase)/i, /2026/], none: /2027|imports? (of|in) 2026|2026 imports|for 2026/i, fix: "CBAM certificates go on sale from 1 February 2027 (covering 2026 imports)." },
  { id: "indirect", lang: "en", all: [/(steel|alumin)/i, /(purchased electricity|indirect emissions|electricity)/i, /(includ|count|add(ed)?|reported|covered)/i], none: /cement|fertili/i, fix: "For iron and steel and aluminium only direct emissions count; indirect emissions from purchased electricity are not included." },
];

export function factViolations(answer, lang = "zh") {
  const negation = lang === "en" ? EN_NEGATION : ZH_NEGATION;
  const clauses = String(answer || "").split(lang === "en" ? /(?<=[.;!?])\s+|\n/ : /[。；;！!？?\n，,]/).map((item) => item.trim()).filter(Boolean);
  const found = new Map();
  for (const rule of RULES.filter((item) => item.lang === (lang === "en" ? "en" : "zh"))) {
    for (const clause of clauses) {
      if (!rule.all.every((pattern) => pattern.test(clause))) continue;
      if (negation.test(clause) || (rule.none && rule.none.test(clause))) continue;
      found.set(rule.id, { id: rule.id, fix: rule.fix, clause });
      break;
    }
  }
  return [...found.values()];
}
