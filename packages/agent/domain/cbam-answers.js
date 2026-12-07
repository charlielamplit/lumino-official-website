(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LuminoCbamAnswers = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Answers to a few common questions, worked out only from the enterprise's own saved data
  // (progress, estimate, coverage). No model is asked and nothing is written. Anything else
  // is said plainly to be out of reach until open questions are enabled.
  const SUGGESTED = ["下一步做什么？", "还缺什么？", "进度到哪了？", "哪个产品还没有结果？为什么？", "排放是怎么算出来的？"];
  const INTENTS = [
    ["WHY_NONE", /为什么.*(没|不|无)|没有结果|算不出|不出数|没算出|还没有结果/],
    ["HOW", /怎么算|如何算|构成|组成|为什么.*(高|低|多|少)|排放.*(多少|是多少)|来源|依据/],
    ["MISSING", /缺|还差|没齐|不全|补什么|要补/],
    ["NEXT", /下一步|接下来|做什么|该做|怎么开始|从哪/],
    ["PROGRESS", /进度|到哪|完成了|多少.*阶段|状态/],
  ];

  const number = (value, digits = 4) => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: digits });

  function answer(data, projectId, question, options = {}) {
    const issueLabel = options.issueLabel || ((code) => code);
    const itemLabel = options.itemLabel || ((code) => code);
    const progress = options.progress;
    const text = String(question || "").trim();
    const intent = (INTENTS.find(([, pattern]) => pattern.test(text)) || [null])[0];
    const state = (data?.cbam || []).find((item) => item.projectId === projectId) || {};
    const records = (data?.records || []).filter((record) => record.projectId === projectId);
    const facilityName = (id) => records.find((record) => record.id === id)?.name || "设施";
    const products = state.estimate?.products || [];
    const label = (item) => `${item.name}${item.variant ? ` · ${item.variant}` : ""}（${facilityName(item.facilityRecordId)}）`;
    // The product the question names; with one product, that one.
    const named = products.filter((item) => text.includes(item.name) && (!item.variant || text.includes(item.variant) || products.filter((other) => other.name === item.name).length === 1));
    const pick = named.length ? named : products.length === 1 ? products : [];
    const from = "依据：本企业已保存的进度与测算数据。";

    if (intent === "NEXT") {
      // The person's own next step comes first; the enterprise's is said alongside.
      const company = progress?.next;
      const own = company && company.canAct === false ? progress?.mine?.[0] : null;
      if (own) return { lines: [`你的下一步：${own.phaseTitle || own.stageTitle} · ${own.title}`, own.detail, `企业整体的下一步：${company.phaseTitle || company.stageTitle} · ${company.title}，由${company.who || company.owner}处理。`],
        actions: [{ label: "去处理", view: own.view }], source: from };
      const next = company;
      if (!next) return { lines: ["系统内的步骤都已完成；后续由 Lumino 在线下推进，完成后会在“当前工作”更新。"], actions: [], source: from };
      return { lines: [`下一步：${next.phaseTitle || next.stageTitle} · ${next.title}`, next.detail, next.canAct === false ? `这一步由${next.who || next.owner}处理。` : ""].filter(Boolean),
        actions: next.canAct === false ? [] : [{ label: "去处理", view: next.view }], source: from };
    }
    if (intent === "PROGRESS") {
      const done = progress?.stages.filter((stage) => stage.state === "DONE").length ?? 0;
      const open = progress?.stages.filter((stage) => stage.state === "OPEN") || [];
      return { lines: [`10 个阶段已完成 ${done} 个。`, ...open.map((stage) => `${stage.id} ${stage.title}：${stage.summary}`)], actions: [{ label: "查看 00–09", view: "cbam" }], source: from };
    }
    if (intent === "MISSING") {
      const lines = [];
      for (const stage of progress?.stages || []) for (const task of stage.tasks || []) lines.push(`${stage.id} · ${task.title}`);
      const year = Number(state.coverage?.[0]?.daysInYear || 365);
      for (const line of state.coverage || []) if (line.coveredDays < line.daysInYear) lines.push(`${facilityName(line.facilityRecordId)} · ${itemLabel(line.dataItemCode)}：已覆盖 ${line.coveredDays} / ${year} 天`);
      for (const code of state.missingFactors || []) lines.push(`${itemLabel(code)}：排放因子待 Lumino 专家确定`);
      return { lines: lines.length ? lines : ["目前没有缺的资料或待办。"], actions: lines.length ? [{ label: "去当前工作", view: "cbam" }] : [], source: from };
    }
    if (intent === "WHY_NONE" || intent === "HOW") {
      if (!state.estimate) return { lines: ["还没有内部测算。锁定输入快照并测算后，我可以说明每个产品的结果和原因。"], actions: [{ label: "去数据与核算", view: "data-calculation" }], source: from };
      const targets = intent === "WHY_NONE" && !named.length ? products.filter((item) => item.see === null) : pick;
      if (!targets.length) {
        return { lines: intent === "WHY_NONE" ? ["最新测算里每个产品都有结果。"] : [`请说明是哪个产品：${products.map(label).join("、")}。`], actions: [], source: from,
          suggestions: intent === "HOW" ? products.map((item) => `${item.name}${item.variant ? ` ${item.variant}` : ""}的排放是怎么算出来的？`) : [] };
      }
      const lines = [];
      for (const item of targets) {
        if (item.see === null) {
          lines.push(`${label(item)} 没有结果，原因：${(item.issues || []).map((issue) => issueLabel(issue.code)).join("；") || "数据不完整"}。`);
          continue;
        }
        lines.push(`${label(item)}：${number(item.see)} 吨 CO₂e／吨（产量 ${number(item.output, 2)} 吨）。`);
        for (const line of item.precursors || []) {
          if (line.quantity === null || line.value === null) continue;
          lines.push(`· 前体 CN ${line.cnCode}（${line.supplier || "自产"}）：${number(line.quantity, 2)} 吨 × ${number(line.value)}（${line.source === "VERIFIED_SUPPLIER" ? "供应商经核查的数值" : "欧盟默认值，含加价"}）÷ 产量 = ${number(line.quantity * line.value / item.output)}`);
        }
        if (item.ownDirect) lines.push(`· 直接排放（厂内燃料按产量分摊、外协用气）：${number(item.ownDirect)}`);
        if (item.certificates !== null && item.certificates !== undefined) lines.push(`· 扣除免费配额后，每吨产品约需 ${number(item.certificates)} 张证书。`);
      }
      return { lines, actions: [{ label: "查看测算", view: "data-calculation" }], source: `依据：最新内部测算（${state.estimate.dataPack || "默认值数据包"}）。内部测算不是经核查的结果。` };
    }
    return { lines: ["这个问题我还不能回答。目前能回答：下一步做什么、还缺什么、进度到哪了、某个产品为什么没有结果、排放是怎么算出来的。", "其他问题请联系 Lumino 专家；开放问答要在模型数据条款确认后开启。"], actions: [], source: "", unknown: true };
  }

  return { answer, SUGGESTED };
});
