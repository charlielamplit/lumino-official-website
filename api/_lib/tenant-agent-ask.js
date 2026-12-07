import { createRequire } from "node:module";
import energyExtraction from "../../packages/platform/energy-extraction.js";

const require = createRequire(import.meta.url);
const { cbamProgress } = require("../../packages/agent/domain/cbam-progress.js");

// The enterprise's own year, written out for the model: where it stands, what is open,
// what is missing, what was calculated. Nothing of other enterprises; no file contents.
export function agentContext(data, projectId) {
  const project = (data.projects || []).find((item) => item.id === projectId) || (data.projects || [])[0];
  if (!project) return `企业：${data.tenant?.name || ""}\n还没有建立 CBAM 年度项目。`;
  const progress = cbamProgress(data, project.id);
  const lines = [`企业：${data.tenant?.name || ""}`, `年度：${project.year}`, `提问人的角色：${(data.user?.roles || []).join("、")}`];
  lines.push(`全年五个阶段：${progress.phases.list.map((phase) => `${phase.title}（${{ DONE: "已完成", CURRENT: "进行中", OPEN: "进行中", OFFLINE: "线下进行", TODO: "未开始" }[phase.state]}）`).join("；")}`);
  if (progress.next) lines.push(`企业整体的下一步：${progress.next.title}（${progress.next.detail}），由${progress.next.who}处理`);
  const mine = progress.mine.map((item) => item.title);
  lines.push(`提问人现在可以做的事：${mine.length ? mine.join("；") : "无"}`);
  for (const stage of progress.stages.filter((item) => item.state === "OPEN")) lines.push(`未完成步骤「${stage.title}」：${stage.tasks.map((item) => item.title).join("；")}`);
  // Material plans by quarter, and what is still missing.
  const plans = (data.records || []).filter((record) => record.kind === "material_request" && record.projectId === project.id && !["SCOPE_DOCUMENTS", "UNFILED_DOCUMENTS"].includes(record.dataItemCode));
  const confirmedFiles = new Set((data.usage?.facts || []).map((fact) => fact.evidenceId));
  const done = (plan) => (data.evidence || []).some((item) => item.materialRequestId === plan.id && confirmedFiles.has(item.id));
  const missing = plans.filter((plan) => !done(plan)).map((plan) => plan.title);
  lines.push(`材料计划：共 ${plans.length} 项，已有确认数值 ${plans.length - missing.length} 项${missing.length ? `；尚未完成：${missing.slice(0, 20).join("；")}${missing.length > 20 ? ` 等 ${missing.length} 项` : ""}` : ""}`);
  const pending = (data.usage?.candidates || []).filter((item) => item.projectId === project.id).length;
  if (pending) lines.push(`Agent 读出、等待具名确认的数值：${pending} 条`);
  const cbam = (data.cbam || []).find((item) => item.projectId === project.id);
  if (cbam?.estimate) {
    for (const row of cbam.estimate.products || []) {
      lines.push(`测算 · ${row.name}（CN ${row.cnCode}）：${row.see === null ? `未算出，原因：${(row.issues || []).map((issue) => issue.code).join("、")}` : `单位产品隐含排放 ${row.see} tCO2e/t，每吨需证书 ${row.certificates ?? "—"}，前体来源 ${[...new Set((row.precursors || []).map((line) => line.source))].join("、") || "无"}`}`);
    }
    for (const row of cbam.scenarios?.products || []) lines.push(`与欧盟默认值比较 · ${row.name}：默认值 ${row.defaults?.see ?? "—"}，当前测算 ${row.current?.see ?? "—"}`);
    lines.push(`专家复核：${cbam.review?.current ? (cbam.review.decision === "APPROVED" ? `${cbam.review.reviewer} 已签字` : `${cbam.review.reviewer} 退回：${cbam.review.comment}`) : "尚未复核"}`);
  } else lines.push("测算：尚未测算");
  if (cbam?.approval) lines.push(`交付包：${cbam.approval.current ? `${cbam.approval.approvedBy} 已批准` : "批准已被新版本替代"}${(cbam.approval.dispatches || []).length ? `；已发给 ${cbam.approval.dispatches.map((row) => row.importer).join("、")}` : "；尚未发出"}`);
  const verification = (data.verification || []).find((item) => item.projectId === project.id)?.case;
  if (verification) lines.push(`第三方核查：${verification.status === "CLOSED" ? `结论 ${verification.conclusion}` : `进行中，${verification.findings.filter((item) => item.status !== "CLOSED").length} 条发现未关闭`}`);
  return lines.join("\n");
}

const SYSTEM = `你是 Lumino 的 CBAM Agent，帮这家企业的成员理解他们自己的年度项目：进度、还缺什么、下一步怎么做、结果是怎么算出来的。
只依据下面的“企业数据”和公开的欧盟 CBAM 法规常识回答。企业数据里没有的数字不要编造，直接说系统里还没有，并说明在哪个页面处理（当前工作、产品与设施、数据与核算、监测计划、报告与交付）。
你不能代替用户执行任何操作，也不要声称已经执行；需要确认、批准、签收的事情，提醒由有权限的人具名完成。
用简体中文，口语化、简短，最多 8 句；用中性、客观的措辞，不用 Markdown（不要星号、反引号、标题）；数字保留到小数点后三位；最后用一句话给出建议的下一步。`;

export async function askTenantAgent({ data, projectId, question, history = [], env = process.env, fetchImpl = fetch, timeoutMs = 25000 }) {
  const config = energyExtraction.modelConfig(env);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const messages = [{ role: "system", content: `${SYSTEM}\n\n企业数据：\n${agentContext(data, projectId)}` },
      ...history.slice(-6).map((turn) => ({ role: turn.me ? "user" : "assistant", content: String(turn.text || "").slice(0, 1000) })),
      { role: "user", content: String(question).slice(0, 500) }];
    const upstream = await fetchImpl(`${config.base}/chat/completions`, { method: "POST", signal: controller.signal,
      headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: config.model, temperature: 0.2, messages }) });
    if (!upstream.ok) throw Object.assign(new Error(`模型服务暂时不可用（${upstream.status}）`), { code: "DEPENDENCY_UNAVAILABLE" });
    const payload = await upstream.json();
    // Plain text for the dialog: Markdown marks are dropped even if the model uses them.
    const answer = String(payload?.choices?.[0]?.message?.content || "").replace(/\*\*|__|`/g, "").replace(/^#+\s*/gm, "").trim();
    if (!answer) throw Object.assign(new Error("模型没有给出回答"), { code: "DEPENDENCY_UNAVAILABLE" });
    return { answer, model: config.model };
  } finally { clearTimeout(timer); }
}
