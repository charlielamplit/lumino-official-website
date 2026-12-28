import energyExtraction from "../../packages/platform/energy-extraction.js";
import estimateLabels from "../../packages/platform/estimate-labels.js";

// The Agent on the expert review page (#244): explains the rule checks, says what the
// customer still owes, and drafts a return note the expert edits and sends. It never
// decides or sends anything. The model sees the project's figures, never file contents.
const ITEM = { PRODUCTION_T: "产量", PRECURSOR_T: "前体用量", PRECURSOR_SEE: "供应商排放声明", NATURAL_GAS_NM3: "天然气", OUTSOURCED_GAS_NM3: "外协工序用气" };
export const EXPERT_TASKS = ["explain", "missing", "plan_next", "draft_return", "ask"];
const clip = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
// Issue codes in the words the customer reads: a draft may be sent to them.
const issues = (product) => (product.issues || []).map((issue) => estimateLabels.ISSUE_LABELS[issue.code] || "数据不完整").join("；");
const num = (value) => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 3 });

// Checks are computed on the page from the same data; only short plain lines are accepted.
export function cleanChecks(checks) {
  return (Array.isArray(checks) ? checks : []).slice(0, 30).map((item) => clip(item, 200)).filter(Boolean);
}

function quarterOf(row) {
  const start = String(row.periodStart || "");
  const end = String(row.periodEnd || "");
  if (start.slice(5) === "01-01" && end.slice(5) === "12-31") return "全年";
  return `Q${Math.ceil(Number(end.slice(5, 7)) / 3)}`;
}

// What remains to be done, from the project itself: open questions, the snapshot and estimate,
// precursors on default values without a reviewed reason, and the monitoring plan.
// Missing quarters come from the page's rule checks.
export function missingItems(d) {
  const cbam = d.cbam || {};
  const list = [];
  for (const question of (d.questions || []).filter((item) => item.status === "OPEN")) list.push(`专家提问未回复：${clip(question.materialTitle, 60)} — ${clip(question.question, 80)}`);
  const snapshot = cbam.snapshots?.[0];
  if (!snapshot) list.push("客户还没有锁定输入快照");
  else if (!snapshot.current) list.push("客户锁定快照后又改了数据，需要重新锁定快照并测算");
  if (snapshot && !cbam.estimate) list.push("还没有基于当前快照的测算");
  for (const product of cbam.estimate?.products || []) {
    if (product.see === null) list.push(`${product.name}（CN ${product.cnCode}）没有算出结果：${issues(product)}`);
    (product.precursors || []).forEach((line, index) => {
      if (line.source !== "EU_DEFAULT") return;
      const decided = (d.defaultPaths || []).some((item) => item.productRecordId === product.productRecordId && item.precursorIndex === index && item.decision === "APPROVED"
        && item.snapshotId === snapshot?.id && item.estimateSha256 === cbam.estimate.sha256);
      if (!decided) list.push(`${product.name} 的前体 CN ${line.cnCode} 按欧盟默认值，尚无经复核的原因说明`);
    });
  }
  const plan = d.monitoringPlan?.latest || d.monitoringPlan;
  if (plan && plan.status && plan.status !== "SIGNED") list.push(`监测计划状态：${{ DRAFT: "起草中", IN_REVIEW: "待复核", PUBLISHED: "待客户签收", CHANGES_REQUESTED: "客户要求修改" }[plan.status] || plan.status}`);
  return list;
}

export function expertContext(d, checks) {
  const cbam = d.cbam || {};
  const facilities = new Map((d.content?.facilities || []).map((item) => [item.id, item.name]));
  const products = new Map((d.content?.products || []).map((item) => [item.id, `${item.name}（CN ${item.cnCode}）`]));
  const lines = [`企业：${d.tenantName}`, `年度：${d.year}`, `提问人的身份：Lumino ${d.assignmentRole === "REVIEWER" ? "复核专家" : "制备专家"}`];
  lines.push(`产品：${[...(d.content?.products || [])].map((item) => `${item.name}（CN ${item.cnCode}，前体 ${(item.precursors || []).map((pre) => `${pre.cnCode} ${pre.supplier || ""}`.trim()).join("、") || "无"}）`).join("；") || "无"}`);
  lines.push(`设施：${[...facilities.values()].join("、") || "无"}`);
  const groups = new Map();
  for (const row of cbam.bindings || []) {
    const key = [facilities.get(row.facilityRecordId) || "设施", ITEM[row.dataItemCode] || row.dataItemCode, row.productRecordId ? products.get(row.productRecordId) || "" : "", row.precursor?.cnCode ? `前体 ${row.precursor.cnCode}` : ""].filter(Boolean).join(" · ");
    const entry = groups.get(key) || { unit: row.unit, quarters: {} };
    entry.quarters[quarterOf(row)] = (entry.quarters[quarterOf(row)] || 0) + Number(row.value);
    groups.set(key, entry);
  }
  for (const [key, entry] of groups) lines.push(`本年度选用的数据 · ${key}：${Object.entries(entry.quarters).sort().map(([q, v]) => `${q} ${num(v)}`).join("，")} ${entry.unit}`);
  // Values entered by hand rather than read by the Agent, so the expert knows which to check.
  const facts = new Map((d.facts || []).map((fact) => [fact.id, fact]));
  for (const row of (cbam.bindings || []).filter((item) => facts.get(item.factId)?.origin === "MANUAL")) {
    const fact = facts.get(row.factId);
    lines.push(`手工录入的数值：${facilities.get(row.facilityRecordId) || "设施"} · ${ITEM[row.dataItemCode] || row.dataItemCode}${row.productRecordId ? ` · ${products.get(row.productRecordId) || ""}` : ""} ${num(row.value)} ${row.unit}（${fact.enteredBy || "企业成员"}录入，${fact.confirmedBy || ""}确认，原件 ${clip(fact.filename, 60)}）`);
  }
  for (const product of cbam.estimate?.products || []) {
    lines.push(`测算 · ${product.name}（CN ${product.cnCode}）：${product.see === null ? `未算出（${issues(product)}）` : `单位产品隐含排放 ${product.see} tCO2e/t，产量 ${product.output} t，前体 ${(product.precursors || []).map((line) => `${line.cnCode} ${line.quantity} t（${line.source === "EU_DEFAULT" ? "欧盟默认值" : "实测"}）`).join("、")}`}`);
  }
  if (!cbam.estimate) lines.push("测算：尚未测算");
  for (const item of d.defaultPaths || []) lines.push(`默认值说明：${clip(item.reason, 120)}（${item.decision === "APPROVED" ? "已复核" : item.decision === "RETURNED" ? "被退回" : "待复核"}）`);
  const review = (d.reviews || [])[0];
  if (review) lines.push(`最近一次复核：${review.reviewer} ${review.decision === "APPROVED" ? "通过并签字" : `退回：${clip(review.comment, 120)}`}`);
  const plan = d.monitoringPlan?.latest;
  if (plan) lines.push(`监测计划：第 ${plan.revision} 版，状态 ${plan.status}，正式章节 ${plan.annexReadiness?.done || 0}/22；原件清单${d.monitoringPlan.sourceManifest?.current ? `当前且含 ${d.monitoringPlan.sourceManifest.readableCount} 份解析件` : "未固定或已变化"}`);
  for (const job of (d.monitoringPlan?.agentJobs || []).slice(0, 10)) lines.push(`章节 ${job.topicNumber} 候选任务：${job.status}，${job.candidates?.length || 0} 条带出处线索，${job.questions?.length || 0} 项待核实建议`);
  const planQuestions = (d.questions || []).filter((item) => item.question?.startsWith("【监测计划·第"));
  if (planQuestions.length) lines.push(`已发送的计划核实问题：待企业回复 ${planQuestions.filter((item) => item.status === "OPEN").length} 项，待专家处理 ${planQuestions.filter((item) => item.status === "ANSWERED").length} 项`);
  lines.push(`规则检查（需要留意）：${checks.length ? checks.join("；") : "无"}`);
  const missing = missingItems(d);
  lines.push(`尚缺事项：${missing.length ? missing.join("；") : "无"}`);
  return lines.join("\n");
}

// Without the model (the enterprise has not agreed to it), the same three tasks by rule.
export function rulesAnswer(task, d, rawChecks) {
  const bare = (text) => String(text).replace(/[。；;.\s]+$/u, "");
  const checks = rawChecks.map(bare);
  const missing = missingItems(d).map(bare);
  if (task === "explain") return checks.length
    ? `按固定规则检查到 ${checks.length} 项：${checks.join("；")}。逐项对照“数据与原件”里的原文出处核对；数值确有问题时，向客户逐项要材料或退回。`
    : "规则检查没有发现需要留意的地方：各季度齐全、季度波动在 30% 以内、前体单耗在 1.0–1.3 之间。";
  if (task === "missing") return missing.length ? `还缺 ${missing.length} 项：${missing.join("；")}。` : "按当前数据，客户这边没有缺项；可以继续复核测算。";
  if (task === "plan_next") {
    const plan = d.monitoringPlan?.latest;
    if (!plan || plan.status !== "DRAFT") return "先进入监测计划建立或打开可编辑草稿，再按章核对客户资料。";
    if (!d.monitoringPlan.sourceManifest?.current) return "先核对并固定本版原件输入清单，避免引用已替换的资料。";
    const pending = (d.questions || []).filter((item) => item.question?.startsWith(`【监测计划·第${plan.revision}版·`) && item.status !== "CLOSED");
    if (pending.length) return `先处理 ${pending.length} 项已发送的企业核实问题：企业回复后由专家核对原件并记录结论。`;
    if (!(d.monitoringPlan.agentJobs || []).length) return "可在 Agent 工作台选择章节生成带出处的事实线索，核对后再编制中文正式章节。";
    return `按章节审查候选与出处，筛选需要企业核实的问题，再补齐中文正式章节；当前已完成 ${plan.annexReadiness?.done || 0}/22 项。`;
  }
  if (task === "draft_return") {
    const reasons = [...checks.filter((item) => !/欧盟默认值/.test(item)), ...missing].slice(0, 6);
    return reasons.length
      ? `本版测算暂不签字，请核对以下事项后重新锁定快照：${reasons.map((item, index) => `${index + 1}. ${item}`).join("；")}。核对或补充后告知我们，我们会重新复核。`
      : "规则检查没有发现需要退回的事项。如仍要退回，请写明具体原因。";
  }
  return "";
}

const SYSTEM = `你是 Lumino 的 CBAM 专家助手，协助 Lumino 内部的制备专家和复核专家审阅某个客户的年度项目。
只依据下面的“项目数据”和公开的欧盟 CBAM 法规常识回答；数据里没有的数字不要编造，直接说系统里没有。
你不做决定，也不代替专家签字、退回或向客户发消息；起草的文字只是草稿，由专家修改后自己提交。
用简体中文，客观、具体，不用 Markdown（不要星号、反引号、标题），数字保留到小数点后三位。`;
const TASK = {
  explain: "逐条解释“规则检查”里的每一项：可能的原因、要在原件里看什么、需要时向客户要什么材料。每条最多两句，总共不超过 220 字。",
  missing: "汇总这个客户还缺什么、由谁处理、先做哪一件。“尚缺事项”为无时直接说明可以继续复核，再提可选的改进（如供应商声明）。不超过 160 字。",
  plan_next: "根据当前监测计划版本、原件清单、章节候选和已发送核实问题，说明专家现在应先做的两件事。区分候选与已编制正式内容，不推断原件事实。不超过 160 字。",
  draft_return: "起草一段给客户的退回意见：说明本版为什么暂不签字，逐项列出要核对或补充的内容（编号），语气礼貌，最多 150 字。只输出意见正文。",
  ask: "回答专家的问题，不超过 200 字。",
};

export async function askExpertAgent({ d, checks, task, question = "", env = process.env, fetchImpl = fetch, timeoutMs = 25000 }) {
  const config = energyExtraction.modelConfig(env);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const messages = [{ role: "system", content: `${SYSTEM}\n\n项目数据：\n${expertContext(d, checks)}` },
      { role: "user", content: `${TASK[task]}${task === "ask" ? `\n问题：${clip(question, 500)}` : ""}` }];
    let upstream;
    try {
      upstream = await fetchImpl(`${config.base}/chat/completions`, { method: "POST", signal: controller.signal,
        headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: config.model, temperature: 0.2, messages }) });
    } catch { throw Object.assign(new Error("模型服务暂时不可用"), { code: "DEPENDENCY_UNAVAILABLE" }); }
    if (!upstream.ok) throw Object.assign(new Error(`模型服务暂时不可用（${upstream.status}）`), { code: "DEPENDENCY_UNAVAILABLE" });
    const payload = await upstream.json();
    const answer = String(payload?.choices?.[0]?.message?.content || "").replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").trim();
    if (!answer) throw Object.assign(new Error("模型没有给出回答"), { code: "DEPENDENCY_UNAVAILABLE" });
    return { answer, model: config.model };
  } finally { clearTimeout(timer); }
}
