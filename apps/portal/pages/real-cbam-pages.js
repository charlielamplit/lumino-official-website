"use strict";

// Real enterprise CBAM pages, laid out like the demo workspace: the same page structure,
// wording and components (road-*, cbam-work__*, ds-card, stage-gate-panel), filled with the
// enterprise's saved data. Where the system does not hold something yet, the page says so
// instead of showing sample values.

const REAL_PHASE_CHIP = { DONE: ["已完成", ""], CURRENT: ["进行中", "warn"], OPEN: ["进行中", "warn"], OFFLINE: ["线下进行", "locked"], TODO: ["未开始", "locked"] };
const REAL_PHASE_CLASS = { DONE: "done", CURRENT: "cur", OPEN: "cur", OFFLINE: "todo", TODO: "todo" };
let realRoadPhase = null;

const realWhen = (value) => (value ? new Date(value).toLocaleDateString("zh-CN") : "");
const realCbamState = (data, project) => (data.cbam || []).find((item) => item.projectId === project?.id) || null;
const realPlanState = (data, project) => (data.monitoringPlan || []).find((item) => item.projectId === project?.id) || null;
const realVerification = (data, project) => (data.verification || []).find((item) => item.projectId === project?.id)?.case || null;
const realRoles = (data) => data.user?.roles || [];
const realIsEditor = (data) => realRoles(data).some((role) => ["customer_admin", "customer_owner"].includes(role));

// Each quarter's material plans and where they stand, from the plans the monitoring plan created.
function realQuarters(data, project) {
  const plans = customerPlanFiles(data, project);
  return [1, 2, 3, 4].map((n) => {
    const own = plans.filter((plan) => plan.record.period === `${project.year}-Q${n}`);
    const statuses = own.map((plan) => customerPlanStatus(data, plan));
    const ok = statuses.filter(([, tone]) => tone === "ok").length;
    const started = own.filter((plan) => plan.files).length;
    const label = !own.length ? "无材料计划" : ok === own.length ? "已确认" : started ? "采集中" : "未开始";
    const tone = !own.length ? "muted" : ok === own.length ? "ok" : started ? "warn" : "muted";
    return { q: `Q${n}`, total: own.length, ok, started, label, tone, pct: own.length ? Math.round((ok / own.length) * 100) : 0,
      missing: own.filter((plan, index) => statuses[index][1] !== "ok").map((plan) => plan.record.title.replace(/^[^·]*·\s*/, "")) };
  });
}
const realCurrentQuarter = (quarters) => quarters.find((item) => item.total && item.ok < item.total) || [...quarters].reverse().find((item) => item.total) || quarters[0];

// The five phases as a compact rail panel (the demo's "分步门槛" block).
function realPhasePanel(progress) {
  const { list, done, current } = progress.phases;
  const rows = list.map((phase) => {
    const [label] = REAL_PHASE_CHIP[phase.state];
    const tone = phase.state === "DONE" ? "pass" : ["CURRENT", "OPEN"].includes(phase.state) ? "fail" : "blocked";
    const detail = phase.state === "DONE" ? phase.stages.map((stage) => stage.summary).slice(-1)[0] : ["CURRENT", "OPEN"].includes(phase.state) ? (phase.stages.find((stage) => stage.state === "OPEN")?.summary || "") : phase.gate;
    return `<li class="stage-gate-row stage-gate-row--${tone}"><span>${phase.n}</span><div><strong>${safe(phase.title)}</strong><small>${safe(detail)}</small></div><em>${label}</em></li>`;
  }).join("");
  return `<section class="stage-gate-panel is-rail" aria-label="全年进度">
    <header><p class="eyebrow">全年进度</p><h2>五个阶段</h2></header>
    <p class="stage-gate-summary"><strong>${done}/${list.length}</strong> 已完成${current ? ` · 当前：${safe(current.title)}` : ""}</p>
    <ol>${rows}</ol></section>`;
}

// 00–09 stay available as the detailed progress, folded away.
function realStageDetails(progress) {
  const labels = { DONE: ["已完成", "pass"], OPEN: ["待处理", "fail"], WAITING: ["等待前一步", "blocked"], OFFLINE: ["线下进行", "blocked"] };
  const rows = progress.stages.map((stage) => {
    const [label, tone] = labels[stage.state];
    const more = stage.tasks.slice(1).map((item) => `<small>· ${safe(item.title)}</small>`).join("");
    return `<li class="stage-gate-row stage-gate-row--${tone}" data-cbam-stage="${safe(stage.id)}"><span>${safe(stage.id)}</span>
      <div><strong>${safe(stage.title)}</strong><small>${safe(stage.summary)} · ${safe(stage.state === "OPEN" && stage.tasks[0]?.who ? `由${stage.tasks[0].who}处理` : stage.owner)}</small>${more}</div><em>${label}</em></li>`;
  }).join("");
  const done = progress.stages.filter((stage) => stage.state === "DONE").length;
  return `<details class="stage-details"><summary>详细进度 · 00–09（${done}/${progress.stages.length} 已完成）</summary>
    <section class="stage-gate-panel" aria-label="CBAM 服务流程"><p class="stage-gate-summary">标“线下进行”的步骤暂由 Lumino 在系统外完成，不影响其他步骤。</p><ol>${rows}</ol></section></details>`;
}

// 当前工作: my to-dos on the left; the quarter's package progress and the year's phases on the right.
function realCbamWorkBoard(data, project, progress) {
  const quarters = realQuarters(data, project);
  const current = realCurrentQuarter(quarters);
  const mine = progress.mine.filter((item) => !item.optional);
  const others = progress.stages.filter((stage) => stage.state === "OPEN").flatMap((stage) => stage.tasks.filter((item) => !item.canAct && !item.optional).map((item) => ({ ...item, stageId: stage.id, stageTitle: stage.title })));
  const row = (item, own) => `<li><button type="button" class="cbam-work__row" ${own ? `data-customer-view="${safe(item.view)}" data-focus="${safe(item.focus || "")}"` : 'disabled aria-disabled="true"'}>
      <span class="cbam-work__row-copy"><strong>${safe(item.title)}</strong><small>${safe(item.stageTitle)} · ${safe(own ? item.detail : `由${item.who}处理`)}</small></span>
      <span class="status-chip ${own ? "warn" : "locked"}">${own ? (item.returnedToMe ? "被退回" : "待处理") : "等待他人"}</span>
      <span class="cbam-work__go">${own ? "处理 →" : ""}</span></button></li>`;
  const list = [...mine.map((item) => row(item, true)), ...others.slice(0, 3).map((item) => row(item, false))].join("")
    || '<li class="cbam-work__empty"><p class="workbench-quiet">你现在没有待办。其他人的进展会在这里更新。</p></li>';
  const note = !current.total ? "监测计划签收后，系统按计划建立每个季度要收集的材料。"
    : current.ok === current.total ? `${current.q} 的材料都已确认。`
      : `剩余：${current.missing.slice(0, 3).join("、")}${current.missing.length > 3 ? ` 等 ${current.missing.length} 项` : ""}。`;
  const quarterRows = quarters.map((item) => `<li class="cbam-work__quarter is-${item.tone === "ok" ? "ok" : item.tone === "warn" ? "warn" : "muted"}"><span>${item.q} 数据包</span><strong>${safe(item.label)}${item.total ? ` · ${item.ok}/${item.total}` : ""}</strong></li>`).join("");
  return `<div class="cbam-work__board">
      <section class="cbam-work__queue ds-card" aria-label="我的待办">
        <header class="ds-card__head"><h2>${safe(project.year)} · 我的待办</h2><span>${mine.length} 项待我处理</span></header>
        <ul class="cbam-work__list">${list}</ul>
      </section>
      <aside class="cbam-work__progress ds-card" aria-label="${current.q} 数据包进度">
        <strong>${current.q} 数据包进度</strong>
        <span class="cbam-work__pct">${current.pct}%</span>
        <span class="cbam-work__bar" aria-hidden="true"><i style="width:${current.pct}%"></i></span>
        <p>${safe(note)}</p>
        <ul class="cbam-work__quarters">${quarterRows}</ul>
        ${realPhasePanel(progress)}
        <button class="text-button cbam-work__flow-link" type="button" data-customer-view="roadmap">查看完整全年流程 →</button>
      </aside>
    </div>${realStageDetails(progress)}`;
}

// 全年流程: five phases, the selected one's detail, and what has been recorded so far.
function renderRealRoadmap(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="roadmap"]');
  if (!panel) return;
  if (!project) { panel.innerHTML = ""; return; }
  const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
  const { list, current } = progress.phases;
  const currentIndex = Math.max(0, list.indexOf(current || list.find((phase) => phase.state !== "DONE") || list[list.length - 1]));
  const selected = realRoadPhase !== null && list[realRoadPhase] ? realRoadPhase : currentIndex;
  const phase = list[selected];
  const [stLabel, stChip] = REAL_PHASE_CHIP[phase.state];
  const nav = list.map((item, index) => `<button type="button" class="road-stage${index === selected ? " is-selected" : ""} is-${REAL_PHASE_CLASS[item.state]}" data-real-road="${index}" aria-pressed="${index === selected}">
      <span class="road-stage__meta"><span class="road-stage__n">${item.n}</span><span class="road-stage__st">${REAL_PHASE_CHIP[item.state][0]}</span></span>
      <strong class="road-stage__title">${safe(item.title)}</strong><small class="road-stage__when">${safe(item.when)}</small></button>`).join("");
  const openStage = phase.stages.find((stage) => stage.state === "OPEN");
  const [metaK, metaV] = phase.state === "DONE" ? ["完成", phase.stages[phase.stages.length - 1].summary]
    : ["CURRENT", "OPEN"].includes(phase.state) ? ["当前", openStage ? `${openStage.summary}${openStage.tasks[0]?.who ? ` · 由${openStage.tasks[0].who}处理` : ""}` : "进行中"]
      : ["开始条件", phase.gate];
  const quarters = phase.quarters ? realQuarters(data, project).map((item) => `<button class="road-q" type="button" data-customer-view="data-calculation">
      <b class="road-q__q">${item.q}</b><span class="road-q__d">${item.total ? `${item.ok}/${item.total} 项材料已确认` : "无材料计划"}</span>
      <span class="status-chip ${item.tone === "ok" ? "" : item.tone === "warn" ? "warn" : "locked"}">${safe(item.label)}</span><span class="road-q__go">季度数据 →</span></button>`).join("") : "";
  const outs = phase.quarters ? "" : `<div class="road-outs"><small>${phase.state === "DONE" ? "产出" : "将产出"}</small>${phase.outputs.map((text) => `<span class="road-out${phase.state === "DONE" ? " is-done" : ""}"><span class="road-out__mark" aria-hidden="true">${phase.state === "DONE" ? "✓" : ""}</span><span>${safe(text)}</span></span>`).join("")}</div>`;
  const steps = `<ul class="road-steps">${phase.stages.map((stage) => `<li>${statusChip({ DONE: "已完成", OPEN: "待处理", WAITING: "未开始", OFFLINE: "线下进行" }[stage.state], stage.state === "DONE" ? "" : stage.state === "OPEN" ? "warn" : "locked")}<span>${safe(stage.title)} · <small>${safe(stage.summary)}</small></span></li>`).join("")}</ul>`;
  // What has happened, with dates, from the records the system holds.
  const scope = (data.scope?.states || []).find((item) => item.projectId === project.id)?.confirmation;
  const plan = realPlanState(data, project);
  const cbam = realCbamState(data, project);
  const verification = realVerification(data, project);
  const events = [
    [project.createdAt, `建立 ${project.year} 年度项目`],
    [scope?.confirmedAt, `年度范围第 ${scope?.revision} 版由 ${scope?.confirmedBy} 确认`],
    [plan?.signed?.decidedAt, `监测计划第 ${plan?.signed?.revision} 版由 ${plan?.signed?.decidedBy} 签收`],
    [cbam?.snapshots?.[0]?.createdAt, `输入快照第 ${cbam?.snapshots?.[0]?.revision} 版锁定`],
    [cbam?.review?.decision === "APPROVED" && cbam.review.createdAt, `Lumino 专家 ${cbam?.review?.reviewer} 复核签字`],
    [cbam?.approval?.createdAt, `${cbam?.approval?.approvedBy} 批准交付包`],
    ...((cbam?.approval?.dispatches || []).map((row) => [row.sentOn, `发给 ${row.importer}`])),
    [verification?.status === "CLOSED" && verification.reportDate, `第三方核查结论 · 报告 ${verification?.reportRef}`],
  ].filter(([at]) => at).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const dates = events.map(([at, text]) => `<div class="road-date"><b>${safe(realWhen(at))}</b><span>${safe(text)}</span></div>`).join("") || '<p class="workbench-quiet">还没有记录。</p>';
  panel.innerHTML = `
    ${pageHeader(`${safe(data.tenant.name)} / CBAM`, "全年流程", `<div class="head-actions">${statusChip(`${project.year} · ${progress.phases.done}/5 已完成`, progress.phases.done === 5 ? "" : "warn")}</div>`)}
    <section class="road-page" aria-label="全年流程">
      <nav class="road-stages" aria-label="五个阶段">${nav}</nav>
      <div class="road-body">
        <article class="road-detail panel">
          <header class="road-detail__head"><div class="road-detail__eyebrow"><small>阶段 ${phase.n} · ${safe(phase.when)}</small>${statusChip(stLabel, stChip)}</div>
            <strong class="road-detail__title">${safe(phase.title)}</strong><p class="road-detail__desc">${safe(phase.desc)}</p></header>
          <dl class="road-detail__kv"><div><dt>负责</dt><dd>${safe(phase.who)}</dd></div><div><dt>${metaK}</dt><dd>${safe(metaV)}</dd></div></dl>
          ${quarters ? `<div class="road-qs" role="list">${quarters}</div>` : ""}${outs}${steps}
          <div class="road-detail__foot"><button type="button" class="button button--secondary" data-customer-view="${safe(phase.view)}">去这一阶段的页面 →</button></div>
        </article>
        <aside class="road-dates panel"><div class="panel-head"><h2>已记录的节点</h2></div><div class="road-dates__list">${dates}</div>
          <p class="road-dates__note">年度申报由欧盟进口商完成，截止日期以欧盟规定为准。</p></aside>
      </div>
    </section>`;
}

// 监测计划: its own page, with who prepared, reviewed and signed it.
function renderRealPlan(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="plan"]');
  if (!panel) return;
  if (!project) { panel.innerHTML = ""; return; }
  const state = realPlanState(data, project);
  const plan = state?.published;
  const cbam = realCbamState(data, project);
  const chain = [
    ["Lumino 专家编制", plan?.preparedBy || cbam?.expert || "待指派", plan ? `第 ${plan.revision} 版${plan.publishedAt ? ` · ${realWhen(plan.publishedAt)} 发布` : ""}` : state?.drafting ? "起草中" : "年度范围确认后开始"],
    ["独立复核", "尚未建立", "制备与复核分离的机制在建设中；目前由编制专家对内容负责"],
    ["企业签收", plan?.status === "SIGNED" ? plan.decidedBy : plan?.status === "CHANGES_REQUESTED" ? `${plan.decidedBy}（要求修改）` : "待签收", plan?.decidedAt ? realWhen(plan.decidedAt) : "由企业管理员或项目协调人签收"],
  ];
  const label = !plan ? ["起草中", "warn"] : ({ PUBLISHED: ["待签收", "warn"], CHANGES_REQUESTED: ["已要求修改", "warn"], SIGNED: ["已签收", ""] }[plan.status] || ["起草中", "warn"]);
  panel.innerHTML = `
    ${pageHeader(`${safe(data.tenant.name)} / CBAM`, "监测计划", statusChip(`${project.year} · ${label[0]}`, label[1]))}
    <section class="plan-chain ds-card" aria-label="责任链"><header class="ds-card__head"><h2>谁编制、谁复核、谁签收</h2><span>签收后，系统按计划建立每个季度要收集的材料</span></header>
      <ol class="plan-chain__steps">${chain.map(([role, who, note], index) => `<li class="${index === 1 && !plan ? "" : ""}"><small>${String(index + 1).padStart(2, "0")} · ${safe(role)}</small><strong>${safe(who)}</strong><span>${safe(note)}</span></li>`).join("")}</ol></section>
    ${customerMonitoringPlanSection(data, project)}`;
}

// Deliverables as rows: the package, the plan, verification and where it was sent.
function realDeliverableRows(data, project, { service = false } = {}) {
  const cbam = realCbamState(data, project);
  const plan = realPlanState(data, project)?.published;
  const verification = realVerification(data, project);
  const canDownload = realRoles(data).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
  const cell = (label, value) => `<td data-label="${label}">${value}</td>`;
  const row = (title, sub, who, chip, action) => `<tr class="shared-row">${service ? cell("服务", '<span class="mono">CBAM</span>') : ""}${cell("交付物", `<strong>${safe(title)}</strong><small>${safe(sub)}</small>`)}${cell("接收方 · 更新", `<small>${safe(who)}</small>`)}${cell("状态", chip)}<td>${action}</td></tr>`;
  const rows = [];
  const signed = cbam?.review?.current && cbam.review.decision === "APPROVED" && cbam.snapshots?.[0];
  rows.push(row(`${project.year} 年度 CBAM 交付包`, signed ? `排放数据通报草稿与计算底稿 · 快照第 ${cbam.snapshots[0].revision} 版` : "专家复核签字后生成",
    signed ? `Lumino 专家 ${cbam.review.reviewer} 签字 · ${realWhen(cbam.review.createdAt)}` : "—",
    !signed ? statusChip("未就绪", "locked") : !cbam.snapshots[0].current ? statusChip("数据已更正，待重新签字", "warn") : (cbam.approval?.dispatches || []).length ? statusChip(`已发给 ${cbam.approval.dispatches.length} 家进口商`) : cbam.approval?.current ? statusChip(`已由 ${cbam.approval.approvedBy} 批准 · 待发出`, "warn") : statusChip("待审批人批准", "warn"),
    signed && canDownload ? `<button class="text-button" type="button" data-cbam-deliverable="${safe(project.id)}">下载 Excel</button>` : ""));
  rows.push(row(`${project.year} 年度监测计划`, plan ? `第 ${plan.revision} 版 · 编制 ${plan.preparedBy}` : "Lumino 起草中", plan?.decidedBy ? `${plan.decidedBy} ${plan.status === "SIGNED" ? "签收" : "要求修改"} · ${realWhen(plan.decidedAt)}` : "企业内部",
    !plan ? statusChip("起草中", "locked") : plan.status === "SIGNED" ? statusChip("已签收") : statusChip(plan.status === "PUBLISHED" ? "待签收" : "已要求修改", "warn"),
    `<button class="text-button" type="button" data-customer-view="plan">查看</button>`));
  rows.push(row("第三方核查报告", verification ? `${verification.verifier}${verification.reportRef ? ` · 报告 ${verification.reportRef}` : ""}` : "专家签字后由 Lumino 发起", verification ? `送核查快照第 ${verification.snapshotRevision} 版` : "核查机构",
    !verification ? statusChip("未开始", "locked") : verification.status === "CLOSED" ? statusChip({ VERIFIED: "核查通过", VERIFIED_WITH_COMMENTS: "通过（附意见）", NOT_VERIFIED: "未通过" }[verification.conclusion], verification.conclusion === "NOT_VERIFIED" ? "warn" : "") : statusChip("核查中", "warn"),
    `<button class="text-button" type="button" data-customer-view="cbam-deliverables" data-focus=".verification-panel">查看</button>`));
  return rows.join("");
}

// 分配给我: a contributor's materials, nothing else.
function renderRealAssigned(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="assigned"]');
  if (!panel) return;
  if (!project) { panel.innerHTML = ""; return; }
  const plans = customerPlanFiles(data, project).map((plan) => ({ ...plan, status: customerPlanStatus(data, plan) }));
  const open = plans.filter((plan) => plan.status[1] !== "ok" && plan.record.dataItemCode !== "PRECURSOR_SEE");
  const first = open.find((plan) => !plan.files) || open[0];
  const row = (plan) => `<li><span class="mono">${safe(customerItemLabel(plan.record.dataItemCode).slice(0, 4))}</span><div><strong>${safe(plan.record.title)}</strong><small>${plan.files ? `已上传 ${plan.files} 个文件` : "尚未上传"}</small></div>${statusChip(plan.status[0], plan.status[1] === "ok" ? "" : plan.status[1] === "danger" ? "danger" : "warn")}</li>`;
  panel.innerHTML = `
    ${pageHeader(`${project.year} · 分配给我`, "分配给我的工作", statusChip(`${open.length} 项待处理`, open.length ? "warn" : ""))}
    <div class="privacy-band"><strong>你当前是数据贡献者</strong><span>可以上传和查看本年度要收集的材料；产品范围、完整计算结果和成员权限由项目协调人管理。上传的数值要由项目协调人具名确认后才算数。</span></div>
    ${first ? `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">下一步</small><strong>请上传：${safe(first.record.title)}</strong>
      <span>直接上传原件（账单、台账、领料单等），Agent 会读出用量并标明在原文第几行；读不出的会提示你。</span></div>
      <button class="button button--primary" type="button" data-real-upload="${safe(first.record.id)}">上传资料 <span aria-hidden="true">→</span></button></section>` : '<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">下一步</small><strong>你负责的材料都已上传</strong><span>项目协调人确认后会在这里显示“已确认”。</span></div></section>'}
    <section class="panel assigned-list"><div class="panel-head"><div><h2>我的任务</h2><small>${open.length} 项待处理 · ${plans.length - open.length} 项已完成或可选</small></div></div>
      <ul class="assigned-rows">${open.map(row).join("") || '<li><p class="workbench-quiet">没有待处理的材料。</p></li>'}</ul>
      ${plans.length - open.length ? `<details><summary>已完成或可选（${plans.length - open.length}）</summary><ul class="assigned-rows">${plans.filter((plan) => !open.includes(plan)).map(row).join("")}</ul></details>` : ""}</section>
    <div data-real-evidence-slot></div>`;
}

// 待我审批: what waits for the approver's decision, with what the decision means.
function renderRealApprovals(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="approvals"]');
  if (!panel) return;
  if (!project) { panel.innerHTML = ""; return; }
  const cbam = realCbamState(data, project);
  const signed = cbam?.review?.current && cbam.review.decision === "APPROVED" && cbam.snapshots?.[0];
  const waiting = signed && cbam.snapshots[0].current && !cbam.approval?.current;
  const products = (cbam?.estimate?.products || []).filter((item) => item.see !== null && item.see !== undefined);
  const cost = products.map((item) => item.costs?.[item.costs.length - 1]).filter(Boolean);
  const perTonne = cost.length ? `每吨产品约 ${cost.map((row) => row.perTonne.toFixed(2)).join(" / ")} 欧元证书成本（${cost[0].quarter} 价格）` : "测算未给出证书成本";
  const decision = waiting ? `<section class="decision-panel panel"><div class="decision-copy"><small>DECISION · 交付包</small><h2>${safe(project.year)} 年度交付包是否发给进口商？</h2>
      <p>Lumino 专家 ${safe(cbam.review.reviewer)} 已于 ${safe(realWhen(cbam.review.createdAt))} 复核签字。批准后由项目协调人发给进口商并记录。</p></div>
      <ul class="decision-points"><li><span aria-hidden="true">€</span><div><strong>成本影响</strong><small>${safe(perTonne)}</small></div></li>
        <li><span aria-hidden="true">✓</span><div><strong>可以撤回</strong><small>数据之后有更正，需要重新签字和重新批准；旧版本不会被覆盖</small></div></li>
        <li><span aria-hidden="true">→</span><div><strong>批准后</strong><small>交付包可发给进口商；发给谁、哪天发，由协调人记录</small></div></li></ul>
      <div class="decision-actions"><button class="button button--secondary" type="button" data-cbam-deliverable="${safe(project.id)}">先下载核对</button></div></section>
      ${customerDeliverableApproval(data, project, cbam)}` : "";
  const done = cbam?.approval ? `<li>${statusChip(cbam.approval.current ? "已批准" : "已被新版本替代", cbam.approval.current ? "" : "locked")}<span>${safe(project.year)} 年度交付包 · ${safe(cbam.approval.approvedBy)} 于 ${safe(realWhen(cbam.approval.createdAt))} 批准${cbam.approval.note ? `：${safe(cbam.approval.note)}` : ""}</span></li>` : "";
  panel.innerHTML = `
    ${pageHeader(`${project.year} · 内部审批`, "待我审批", statusChip(waiting ? "1 项等待决定" : "没有待审批事项", waiting ? "warn" : ""))}
    <div class="privacy-band"><strong>职责分离</strong><span>批准只决定这一版能否发给进口商，不会修改数据，也不会覆盖已锁定的历史版本。</span></div>
    ${decision || `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">审批队列</small><strong>${signed ? "当前版本已批准" : "交付包还没有就绪"}</strong>
      <span>${signed ? "数据有更正、重新签字后，会再次出现在这里。" : "Lumino 专家复核签字后，交付包会出现在这里等你批准。"}</span></div></section>`}
    <section class="panel"><div class="panel-head"><h2>已处理</h2></div><ul class="approval-history">${done || '<li><p class="workbench-quiet">还没有审批记录。</p></li>'}</ul></section>`;
}

// 新建下一年度: what is carried over, what is not, before anything is created.
function renderRealNewYear(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="new-year"]');
  if (!panel) return;
  const projects = data.projects || [];
  if (!projects.length) { panel.innerHTML = ""; return; }
  const latest = [...projects].sort((a, b) => Number(b.year) - Number(a.year))[0];
  const next = Number(latest.year) + 1;
  const records = (data.records || []).filter((record) => record.projectId === latest.id);
  const count = (kind) => records.filter((record) => record.kind === kind).length;
  const products = records.filter((record) => record.kind === "product");
  const precursors = products.reduce((sum, item) => sum + (item.precursors || []).length, 0);
  const outsourced = records.filter((record) => record.kind === "production_link").reduce((sum, link) => sum + (link.outsourced || []).length, 0);
  const rows = [
    ["产品与 CN 编码", `${count("product")} 项`, "带入为草稿", "需重新确认年度范围"],
    ["生产设施", `${count("facility")} 座`, "带入为草稿", "设施主档跨年度沿用"],
    ["生产关系", `${count("production_link")} 条`, "带入为草稿", "产品与设施的对应"],
    ["前体", `${precursors} 项`, "带入为草稿", "供应商、原产国可修改"],
    ["外协工序", `${outsourced} 项`, "带入为草稿", "没有外协也要重新声明"],
    ["监测计划", "—", "重新编制", "Lumino 按新范围起草，你签收"],
    ["产量、前体、能源用量", "—", "不复制", "按季度重新收集"],
    ["快照、测算、复核签字", "—", "不复制", "年度结论始终重新取得"],
    ["交付、核查结论", "—", "不复制", `${latest.year} 年度的记录保留可查`],
  ];
  const tone = (text) => (text === "不复制" ? "locked" : text === "重新编制" ? "warn" : "");
  panel.innerHTML = `
    ${pageHeader(`${safe(data.tenant.name)} / CBAM`, `新建 ${next} 年度`, statusChip("创建前预览", "warn"))}
    <section class="year-setup"><div class="year-step active"><span>01</span><div><small>基线年度</small><strong>使用 ${safe(latest.year)} 的结构，不复制年度数值</strong>
      <p>设施、产品和工艺作为待确认的草稿带入；产量、能耗、采购量和核算结果不会复制。第二年只需要确认变化。</p></div></div></section>
    <section class="panel inheritance-panel"><div class="panel-head"><div><h2>${safe(latest.year)} → ${next} 继承清单</h2><span>继承的是可复用的结构；年度事实和结论始终重新取得</span></div>${statusChip("创建前预览", "warn")}</div>
      <table class="data-table"><thead><tr><th>内容</th><th>${safe(latest.year)} 年度</th><th>${next} 年度</th><th>说明</th></tr></thead>
        <tbody>${rows.map(([name, size, how, note]) => `<tr><th scope="row">${safe(name)}</th><td>${safe(size)}</td><td>${statusChip(how, tone(how))}</td><td><small>${safe(note)}</small></td></tr>`).join("")}</tbody></table>
      <div class="customer-portal__form-actions"><button class="button button--primary" type="button" data-customer-new-year="${next}" data-previewed="1">创建 ${next} 年度项目</button>
        <button class="button button--secondary" type="button" data-customer-view="annual">返回年度项目</button></div></section>`;
}

// 年度项目: the year at a glance, as the demo shows it: how the three lines run together,
// the scope in numbers, the plan, the team, then the five phases.
function realAnnualCards(data, project, records, progress) {
  const count = (kind) => records.filter((record) => record.kind === kind).length;
  const scope = (data.scope?.states || []).find((item) => item.projectId === project.id)?.confirmation;
  const plan = realPlanState(data, project);
  const cbam = realCbamState(data, project);
  const names = { customer_admin: "企业管理员", customer_owner: "项目协调人", customer_contrib: "数据贡献者", customer_approver: "内部审批人" };
  const team = (data.team || []).filter((member) => member.active !== false).map((member) => `<li><span class="annual-team__mark" aria-hidden="true">${safe(member.name.slice(0, 1))}</span><div><strong>${safe(member.name)}</strong><small>${safe(member.roles.map((role) => names[role]).filter(Boolean).join(" · "))}</small></div></li>`).join("");
  const lumino = `<li><span class="annual-team__mark is-lumino" aria-hidden="true">L</span><div><strong>${safe(cbam?.expert || "待指派")}</strong><small>Lumino 制备专家</small></div></li>
    <li><span class="annual-team__mark is-lumino" aria-hidden="true">L</span><div><strong>尚未建立</strong><small>独立复核（建设中）</small></div></li>`;
  return `<section class="annual-context ds-card"><small>年度执行</small><strong>范围、监测计划与季度收资同步推进</strong>
      <p>产品范围与监测计划按变化确认，不阻断首轮收资；${safe(project.year)} 年的数据在 ${Number(project.year) + 1} 年汇总、复核、核查并交付进口商，项目不会在 12 月 31 日自动结束。</p></section>
    <div class="annual-cards">
      <article class="ds-card"><header class="ds-card__head"><h2>产品与年度范围</h2>${statusChip(scope ? `第 ${scope.revision} 版${scope.current ? " · 已确认" : " · 有改动待确认"}` : "待确认", scope?.current ? "" : "warn")}</header>
        <dl class="annual-figures"><div><dt>${count("product")}</dt><dd>产品</dd></div><div><dt>${count("facility")}</dt><dd>生产设施</dd></div><div><dt>${count("production_link")}</dt><dd>生产关系</dd></div></dl>
        <button class="text-button" type="button" data-customer-view="products">查看产品与范围 →</button></article>
      <article class="ds-card"><header class="ds-card__head"><h2>监测计划</h2>${statusChip(plan?.signed ? `第 ${plan.signed.revision} 版 · 已签收` : plan?.published ? "待签收" : "起草中", plan?.signed?.current ? "" : "warn")}</header>
        <p>每类数据用什么方法、从哪里来、由谁负责；没有实测数据时怎样使用默认值。</p>
        <button class="text-button" type="button" data-customer-view="plan">查看监测计划 →</button></article>
      <article class="ds-card"><header class="ds-card__head"><h2>项目团队</h2><span>企业与 Lumino 分工</span></header>
        <ul class="annual-team">${team}${lumino}</ul></article>
    </div>
    <section class="annual-phases">${realPhasePanel(progress)}${realStageDetails(progress)}</section>`;
}

function renderRealCbamPages(data, project) {
  renderRealRoadmap(data, project);
  renderRealPlan(data, project);
  renderRealAssigned(data, project);
  renderRealApprovals(data, project);
  renderRealNewYear(data, project);
}

document.addEventListener("click", (event) => {
  const road = event.target.closest("[data-real-road]");
  if (road && typeof customerPortalData !== "undefined" && customerPortalData) {
    realRoadPhase = Number(road.dataset.realRoad);
    renderRealRoadmap(customerPortalData, customerProject());
  }
});
