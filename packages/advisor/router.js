(function (root, factory) {
  "use strict";
  const catalog = typeof module === "object" && module.exports ? require("./catalog.js") : root.LuminoAdvisorCatalog;
  const schema = typeof module === "object" && module.exports ? require("./schema.js") : root.LuminoAdvisorSchema;
  const router = factory(catalog, schema);
  if (typeof module === "object" && module.exports) module.exports = router;
  root.LuminoAdvisor = router;
})(typeof window !== "undefined" ? window : globalThis, function (catalog, schema) {
  "use strict";

  if (!catalog || !schema) throw new Error("Lumino advisor dependencies are missing");

  const topicKeywords = Object.freeze({
    cbam_vs_pcf: ["cbam和pcf", "cbam 和 pcf", "cbam vs pcf", "产品碳足迹有什么区别", "difference between cbam", "cbam和产品碳足迹", "cbam 和产品碳足迹", "cbam和碳足迹", "cbam 和碳足迹", "碳足迹是一回事", "cbam and carbon footprint", "cbam and pcf"],
    cbam_data_start: ["进口商", "碳数据", "cbam 要准备什么", "cbam要准备什么", "cbam 需要准备", "cbam需要准备", "cbam 准备哪些", "prepare for cbam", "prepare for the cbam", "cbam相关的报告", "cbam相关报告", "cbam报告", "importer data", "communication template", "准备什么数据", "customer asks for a cbam report"],
    pcf_data_start: ["产品碳足迹", "活动数据", "pcf data", "carbon footprint data", "功能单位", "系统边界怎么采", "collecting pcf", "pcf activity data", "activity data"],
    inventory_first_year: ["组织碳盘查", "首年盘查", "第一次盘查", "year one inventory", "first year ghg", "组织温室气体"],
    eudr_csddd: ["eudr", "csddd", "零毁林", "尽职管理", "毁林", "due diligence directive"],
    esg_ghg: ["scope 1", "scope1", "scope 2", "scope2", "scope 3", "scope3", "碳盘查", "ghg inventory", "esg报告", "esg 报告"],
    renewable_power: ["绿电", "绿证", "i-rec", "irec", "renewable power", "renewable certificate"],
    cbam_scope: ["是否涉及cbam", "是否属于cbam", "cbam范围", "cbam scope", "covered by cbam", "可能涉及 cbam", "涉及 cbam", "需要做 cbam", "需要做cbam", "要做 cbam", "要做cbam", "要不要做 cbam", "要不要做cbam", "需不需要做 cbam", "要交 cbam", "受 cbam 影响", "do we need cbam", "do we need to do cbam", "does cbam apply"],
    service_triage: ["不确定需要", "哪项服务", "which service", "not sure which service"]
  });

  function text(value, lang) {
    if (!value) return "";
    if (typeof value === "string") return value;
    return value[lang] || value.zh || value.en || "";
  }

  function normalize(value) {
    return String(value || "").toLowerCase().replace(/[\s\u3000]+/g, " ").trim();
  }

  function isPublished(record, asOf) {
    if (!record || record.status !== "published" || !/^\d{4}-\d{2}-\d{2}$/.test(record.reviewedAt || "") || !record.reviewer) return false;
    const reviewedAt = Date.parse(`${record.reviewedAt}T00:00:00Z`);
    const now = asOf ? Date.parse(`${asOf}T00:00:00Z`) : Date.now();
    const ageDays = (now - reviewedAt) / 86400000;
    return Number.isFinite(ageDays) && ageDays >= 0 && ageDays <= catalog.reviewCycleDays;
  }

  function sourceById(id, lang) {
    const item = Object.values(catalog.sources).find((candidate) => candidate.id === id);
    return item ? { title: text(item.title, lang), url: item.url } : null;
  }

  function serviceMatch(serviceId, lang, priority) {
    if (!serviceId) return null;
    const names = {
      cbam: { zh: "欧盟碳边境调节", en: "EU CBAM" },
      pcf: { zh: "产品碳足迹", en: "Product carbon footprint" },
      esg: { zh: "ESG 报告", en: "ESG reporting" },
      inventory: { zh: "碳盘查", en: "GHG inventory" },
      assets: { zh: "碳资产与绿证", en: "Carbon assets and EACs" },
      export: { zh: "出口合规", en: "Export compliance" }
    };
    const name = names[serviceId] || { zh: serviceId, en: serviceId };
    return {
      service_id: serviceId,
      reason: lang === "en" ? `The current question maps to ${name.en}.` : `当前问题主要对应${name.zh}。`,
      priority
    };
  }

  function buildFixed(record, lang) {
    const services = [serviceMatch(record.serviceId, lang, 1), serviceMatch(record.secondaryServiceId, lang, 2)].filter(Boolean);
    const response = {
      schema_version: catalog.schemaVersion,
      content_version: catalog.contentVersion,
      topic_id: record.topicId,
      intent: record.intent,
      answer_mode: "fixed",
      outcome_type: "answer",
      answer: text(record.answer, lang),
      confidence: "high",
      service_matches: services,
      next_question: text(record.nextQuestion, lang) || null,
      suggested_replies: (record.suggestedReplies || []).map((item) => ({ id: item.id, label: text(item.label, lang) })).slice(0, 5),
      sources: (record.sourceIds || []).map((id) => sourceById(id, lang)).filter(Boolean).slice(0, 3),
      links: record.cta ? [{ type: record.cta.type, label: text(record.cta.label, lang), url: record.cta.url }] : [],
      cta: record.cta ? { type: record.cta.type, label: text(record.cta.label, lang), url: record.cta.url } : null,
      handoff: "none"
    };
    assertValid(response);
    return response;
  }

  function buildFaq(record, lang) {
    const response = {
      schema_version: catalog.schemaVersion,
      content_version: catalog.contentVersion,
      topic_id: record.intent,
      intent: record.intent,
      answer_mode: "fixed",
      outcome_type: "answer",
      answer: text(record.answer, lang),
      confidence: "high",
      service_matches: [serviceMatch(record.serviceId || "cbam", lang, 1)].filter(Boolean),
      next_question: null,
      suggested_replies: [],
      sources: (record.sourceIds || []).map((id) => sourceById(id, lang)).filter(Boolean).slice(0, 3),
      links: [],
      cta: null,
      handoff: "none"
    };
    assertValid(response);
    return response;
  }

  function buildReplyOutcome(record, replyId, lang) {
    const response = buildFixed(record, lang);
    const allowed = (record.suggestedReplies || []).find((item) => item.id === replyId);
    if (!allowed) return response;
    const outcome = catalog.replyOutcomes && catalog.replyOutcomes[record.topicId] && catalog.replyOutcomes[record.topicId][replyId];
    if (!outcome) throw new Error(`Missing deterministic reply outcome: ${record.topicId}.${replyId}`);
    response.answer = text(outcome, lang);
    response.next_question = null;
    response.suggested_replies = [];
    assertValid(response);
    return response;
  }

  function buildToolRoute(record, lang, cnCode = null) {
    // A code the visitor wrote opens the calculator on that code.
    const links = record.links.map((item) => ({ type: item.type, label: text(item.label, lang),
      url: cnCode && item.type === "tool" && item.url === "/calculator" ? `/calculator?cnCode=${cnCode}` : item.url }));
    const response = {
      schema_version: catalog.schemaVersion,
      content_version: catalog.contentVersion,
      intent: record.intent,
      answer_mode: "tool_route",
      outcome_type: "tool",
      answer: cnCode ? `${lang === "en" ? `CN ${cnCode} recognised. Open the calculator on this code to see whether it is on the CBAM list and estimate the cost. ` : `已识别编码 ${cnCode}。点“进入 CBAM 试算器”会直接打开这个编码，可以看它是否在 CBAM 编码清单内，并试算成本。`}${text(record.answer, lang)}` : text(record.answer, lang),
      confidence: "high",
      service_matches: record.serviceId === null ? [] : [serviceMatch(record.serviceId || "cbam", lang, 1)],
      next_question: null,
      suggested_replies: [],
      sources: (record.sourceIds || []).map((id) => sourceById(id, lang)).filter(Boolean).slice(0, 3),
      links,
      cta: links[0] || null,
      handoff: record.handoff || "expert_required"
    };
    assertValid(response);
    return response;
  }

  function buildFallback(lang) {
    const response = {
      schema_version: catalog.schemaVersion,
      content_version: catalog.contentVersion,
      intent: "unresolved",
      answer_mode: "fallback",
      outcome_type: "clarify",
      answer: lang === "en"
        ? "Here is a useful starting point: identify who is asking, the exact file or decision they need, and the deadline. Keep the original email, template or screenshot, then list what you already have and what is missing. Share any one of those details and I can turn it into a more specific action list."
        : "可以先从三个动作开始：确认是谁提出要求、具体要什么文件或判断、截止时间是什么；保留原始邮件、模板或截图；再列出已有资料和缺口。你补充其中任意一项，我就可以继续整理成更具体的行动清单。",
      confidence: "low",
      service_matches: [],
      next_question: lang === "en" ? "Who is asking, what do they expect, and when is it due?" : "是谁提出要求、希望收到什么、什么时候要？",
      suggested_replies: catalog.topics.slice(0, 5).map((item) => ({ id: item.id, label: text(item.label, lang) })),
      sources: [],
      links: [{ type: "contact", label: lang === "en" ? "Contact Lumino" : "联系 Lumino", url: "/apps/site/contact.html?source=homepage-advisor&topic=unresolved" }],
      cta: { type: "contact", label: lang === "en" ? "Contact Lumino" : "联系 Lumino", url: "/apps/site/contact.html?source=homepage-advisor&topic=unresolved" },
      handoff: "contact"
    };
    assertValid(response);
    return response;
  }

  function assertValid(response) {
    const result = schema.validateResponse(response);
    if (!result.ok) throw new Error(`Invalid advisor response: ${result.errors.join("; ")}`);
  }

  function inferTopic(inputText) {
    for (const [topicId, keywords] of Object.entries(topicKeywords)) {
      if (keywords.some((keyword) => inputText.includes(keyword))) return topicId;
    }
    return "";
  }

  // A visitor who wrote their own volumes, plant or deadline is likely buying: a fixed
  // answer then also invites them to leave details (#208). Preset choices are unchanged.
  const BUYING = /\d[\d,.]*\s*(吨|t\b|tonnes?|tons?)|每年|年出口|出口量|截止|之前给|月前|月底前|deadline|by (january|february|march|april|may|june|july|august|september|october|november|december)/i;
  function withBuyingIntent(response, request, lang) {
    if (!request.text || request.topicId || !BUYING.test(String(request.text))) return response;
    const contact = { type: "contact", label: lang === "en" ? "Leave details for a proposal" : "留下联系方式，获取方案", url: "/apps/site/contact.html?source=homepage-advisor&topic=" + (response.topic_id || "unresolved") };
    const invited = {
      ...response,
      answer: `${response.answer}${lang === "en" ? " If you would like Lumino to prepare this with you against your importer's deadline, leave your contact details and we will send a proposal within one working day." : "如果希望 Lumino 按进口商的要求和截止时间帮你准备，留下联系方式，我们会在 1 个工作日内给出方案。"}`,
      links: [contact, ...(response.links || []).filter((item) => item.type !== "contact")],
      cta: contact,
      handoff: "contact",
    };
    assertValid(invited);
    return invited;
  }

  function route(input) {
    const request = input || {};
    const lang = request.lang === "en" ? "en" : "zh";
    const inputText = normalize(request.text);
    const topicId = request.topicId || inferTopic(inputText);
    const asOf = request.asOf || "";

    const toolRoute = catalog.toolRoutes.find((record) => {
      if (!isPublished(record, asOf)) return false;
      if ((record.topicIds || []).includes(topicId)) return true;
      return inputText && record.keywords.some((keyword) => inputText.includes(normalize(keyword)));
    });
    // A CN code written out (8 digits, spaces allowed) goes to the code tools directly.
    const written = /(?:^|\D)(\d{4})\s?(\d{2})\s?(\d{2})(?!\d)/.exec(String(request.text || ""));
    const codeRoute = written && !request.topicId ? catalog.toolRoutes.find((record) => record.id === "tool-cn-code" && isPublished(record, asOf)) : null;
    if (codeRoute) return buildToolRoute(codeRoute, lang, written.slice(1).join(""));
    if (toolRoute) return buildToolRoute(toolRoute, lang);

    // High-frequency questions typed in free text get the answer written from the
    // regulation, not a model answer (#208).
    const faq = !request.topicId && inputText ? (catalog.faqAnswers || []).find((record) => isPublished(record, asOf)
      && record.match.every((group) => group.some((keyword) => inputText.includes(normalize(keyword))))) : null;
    if (faq) return withBuyingIntent(buildFaq(faq, lang), request, lang);

    const answer = catalog.fixedAnswers.find((record) => isPublished(record, asOf) && record.topicId === topicId);
    if (answer && request.replyId) return buildReplyOutcome(answer, request.replyId, lang);
    if (answer) return withBuyingIntent(buildFixed(answer, lang), request, lang);
    return buildFallback(lang);
  }

  function getTopics(lang) {
    const locale = lang === "en" ? "en" : "zh";
    return catalog.topics.map((item) => ({ id: item.id, label: text(item.label, locale) }));
  }

  return Object.freeze({ route, getTopics, normalize, schemaVersion: catalog.schemaVersion, contentVersion: catalog.contentVersion });
});
