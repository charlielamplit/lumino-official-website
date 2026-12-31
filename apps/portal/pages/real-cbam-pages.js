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
  // What the year's ledger still lacks in each quarter, even where no plan asks for it yet.
  const records = (data.records || []).filter((record) => record.projectId === project.id);
  const state = (data.cbam || []).find((item) => item.projectId === project.id);
  const groups = typeof customerLedgerGroups === "function" ? customerLedgerGroups(data, project, records, state) : [];
  return [1, 2, 3, 4].map((n) => {
    const own = plans.filter((plan) => plan.record.period === `${project.year}-Q${n}`);
    const statuses = own.map((plan) => customerPlanStatus(data, plan));
    const lacking = groups.filter((group) => group.missing.some((month) => Math.ceil(month / 3) === n));
    const unplanned = lacking.filter((group) => !own.some((plan) => plan.record.facilityId === group.facilityId && plan.record.dataItemCode === group.item));
    const ok = statuses.filter(([, tone]) => tone === "ok").length;
    const total = own.length + (unplanned.length ? 1 : 0);
    const started = own.filter((plan) => plan.files).length;
    const complete = own.length && ok === own.length && !unplanned.length;
    const label = !own.length && !unplanned.length ? "待建立" : complete ? "已确认" : started ? "采集中" : "未开始";
    const tone = !own.length && !unplanned.length ? "muted" : complete ? "ok" : started ? "warn" : "muted";
    return { q: `Q${n}`, total, ok, started, label, tone, pct: total ? Math.round((ok / total) * 100) : 0,
      missing: [...own.filter((plan, index) => statuses[index][1] !== "ok").map((plan) => plan.record.title.replace(/^[^·]*·\s*/, "")),
        ...[...new Set(unplanned.map((group) => customerItemLabel(group.item)))].map((label) => `${label}（尚无材料计划）`)] };
  });
}
const realCurrentQuarter = (quarters) => quarters.find((item) => item.total && item.ok < item.total) || [...quarters].reverse().find((item) => item.total) || quarters[0];

const REAL_OVERVIEW_PHASES = [
  ["年度范围", "确认本年度产品、CN 编码与生产设施。", "确定出口产品、CN 编码与生产设施"],
  ["监测计划", "确定数据来源、方法和责任人。", "确定数据方法、来源与负责人"],
  ["季度数据循环", "按季度收集资料并确认生产数据。", "逐季收集并确认生产数据"],
  ["计算与年度报告", "锁定数据、完成测算与专家复核。", "锁定年度数据、计算并复核"],
  ["核查与交付", "审批交付包、记录发出并配合独立核查。", "批准交付包、发给进口商并配合核查"],
];

// The five-phase project map is shared by every role. Restricted users receive only
// the enterprise phase summary supplied by the server, never hidden object details.
function realOverviewProgress(progress, summary, selected = null) {
  const available = Boolean(summary || progress?.phases);
  const done = Number(summary?.phasesDone ?? progress?.phases?.done ?? 0);
  const currentTitle = summary?.phaseTitle || progress?.phases?.current?.title || "";
  const currentIndex = REAL_OVERVIEW_PHASES.findIndex(([title]) => title === currentTitle);
  const active = !available ? -1 : currentIndex >= 0 ? currentIndex : done < 5 ? done : -1;
  const phases = REAL_OVERVIEW_PHASES.map(([title, , core], index) => {
    const state = !available ? "待同步" : index < done ? "已完成" : index === active ? "进行中" : "未开始";
    const tone = !available ? "locked" : index < done ? "" : index === active ? "warn" : "locked";
    return { title, status: state, tone, current: index === active, selected: index === selected, selectable: selected !== null,
      detail: selected !== null ? core : "", actionAttrs: `data-real-road="${index}" data-customer-view="roadmap"` };
  });
  return cbamProjectPhaseRail({ phases, summary: available ? `${Math.min(done, 5)}/5 阶段已完成${currentTitle ? ` · 当前：${currentTitle}` : ""}` : "企业进度待同步",
    actionAttrs: 'data-customer-view="roadmap"' });
}

// The project overview states the yearly facts first, then the parallel work and its delivery gates.
function realCbamOverviewBoard(data, project, progress) {
  const summary = customerEnterpriseProgress(data, project);
  const phaseRail = realOverviewProgress(progress, customerScopedContributor(data) ? summary : null);
  if (customerScopedContributor(data)) {
    const contributor = customerScopedContributor(data);
    const ownView = contributor ? "assigned" : "approvals";
    const ownLabel = contributor ? "分配给我的材料" : "待我审批";
    const plans = contributor ? customerPlanFiles(data, project) : [];
    const pending = contributor ? plans.filter((item) => !item.files).length : 0;
    const current = summary?.phaseTitle || progress?.phases?.current?.title || "进度待同步";
    const companyNext = summary?.nextTitle ? `${summary.nextTitle}${summary.nextWho ? ` · 由${summary.nextWho}处理` : ""}` : "后续节点由项目协调人更新";
    return `${phaseRail}<section class="ds-card cbam-overview__context" aria-label="年度项目概况"><div><small>申报数据年度 · ${safe(project.year)}</small><strong>当前：${safe(current)}</strong><span>${summary ? `${safe(summary.phasesDone)}/5 阶段已完成。企业下一步：${safe(companyNext)}。` : "企业进度待同步；个人任务仍可在工作区查看。"}</span></div><div class="cbam-overview__role"><small>你的工作</small><strong>${contributor ? `已分配 ${plans.length} 项材料` : "核对待批准的交付版本"}</strong><span>${contributor ? `${pending} 项尚未上传；设施、期间和文件状态在“分配给我”。` : "在“待我审批”核对当前版本、专家签字与待决事项。"}</span><button class="text-button" type="button" data-customer-view="${ownView}">查看${ownLabel} →</button></div></section>`;
  }
  const records = (data.records || []).filter((item) => item.projectId === project.id);
  const products = records.filter((item) => item.kind === "product");
  const facilities = records.filter((item) => item.kind === "facility");
  const cnCodes = new Set(products.map((item) => item.cnCode).filter(Boolean));
  const scope = (data.scope?.states || []).find((item) => item.projectId === project.id)?.confirmation;
  const draftNotice = project.status === "SETUP_DRAFT" && !scope?.current && realIsEditor(data)
    ? `<section class="ds-card cbam-overview__draft" aria-label="年度范围草稿"><div>${statusChip("已保存草稿", "warn")}<strong>年度范围尚未确认</strong><span>可以先上传报关单或产品清单、继续补充产品与设施。正式确认范围和测算仍需完成核对。</span></div><button class="button button--secondary" type="button" data-customer-view="setup">继续完善启动信息 →</button></section>` : "";
  const plan = realPlanState(data, project);
  const quarters = realQuarters(data, project);
  const priority = realCurrentQuarter(quarters);
  const progressText = progress.phases.current ? `当前：${progress.phases.current.title}` : "五个阶段已完成";
  const scopeText = scope?.current ? `第 ${scope.revision} 版已确认` : scope ? "范围有改动，待重新确认" : "范围待确认";
  const planText = plan?.signed?.current ? `第 ${plan.signed.revision} 版已签收` : plan?.published ? "待签收或修订" : "待制备";
  const quarterRows = quarters.map((item) => `<li><details class="cbam-overview__quarter"><summary><strong>${item.q}</strong>${statusChip(item.label, item.tone === "ok" ? "" : item.tone === "warn" ? "warn" : "locked")}<small>${item.total ? `${item.ok}/${item.total} 项确认` : "尚无材料计划"}</small></summary><div class="cbam-overview__quarter-detail">${item.missing?.length ? `<p>待补齐</p><ul>${item.missing.map((name) => `<li>${safe(name)}</li>`).join("")}</ul>` : `<p>${item.total ? "本季材料已确认。" : "本季尚无材料计划。"}</p>`}${realIsEditor(data) ? '<button class="text-button" type="button" data-customer-view="data-calculation">查看材料与数据 →</button>' : ""}</div></details></li>`).join("");
  const quarterSummary = quarters.some((item) => item.total && item.ok < item.total)
    ? `优先补齐 ${priority.q}；这里是收资期间，不是欧盟法定季度申报。`
    : quarters.some((item) => item.total) ? "已建立的季度材料均已确认；这里是收资期间，不是欧盟法定季度申报。" : "按监测计划建立材料任务后，显示每季的覆盖状态。";
  const step = (view, title, state, body) => `<article class="cbam-overview__stream"><div><h3>${title}</h3>${statusChip(state, state.includes("已") ? "" : "warn")}</div><p>${body}</p>${realIsEditor(data) ? `<button class="text-button" type="button" data-customer-view="${view}">查看${title} →</button>` : ""}</article>`;
  return `${phaseRail}${draftNotice}<section class="ds-card cbam-overview__context" aria-label="年度项目概况">
      <div><small>申报数据年度 · ${safe(project.year)}</small><strong>${safe(progressText)}</strong><span>${safe(progress.phases.done)}/5 阶段已完成。范围、监测计划与季度收资同步推进；数据在次年汇总并交付。</span></div>
      <dl><div><dt>产品档案</dt><dd>${products.length}</dd><small>按产品逐项统计</small></div><div><dt>不同 CN 编码</dt><dd>${cnCodes.size}</dd><small>按编码去重</small></div><div><dt>生产设施</dt><dd>${facilities.length}</dd></div></dl>
      <div class="cbam-overview__links">${realIsEditor(data) ? `<div class="cbam-overview__archive-entry"><div><strong>年度项目档案</strong><span>版本记录、项目团队、封存与更正</span></div><button class="button button--secondary" type="button" data-customer-view="annual">查看项目档案 →</button></div>` : ""}<button class="text-button" type="button" data-customer-view="roadmap">了解全年流程 →</button></div>
    </section>
    <section class="ds-card cbam-overview__quarters" aria-label="季度材料覆盖"><header class="ds-card__head"><div><h2>季度材料</h2><span>${quarterSummary}</span></div>${realIsEditor(data) ? '<button class="text-button" type="button" data-customer-view="data-calculation">查看材料与数据 →</button>' : ""}</header><ol>${quarterRows}</ol></section>
    <section class="ds-card cbam-overview__parallel" aria-label="并行的年度工作"><header class="ds-card__head"><div><h2>三项工作同步推进</h2><span>范围与监测计划有变化时，应重新确认受影响的版本。</span></div></header><div>
      ${step("products", "产品与设施", scopeText, `已登记 ${products.length} 项产品、${facilities.length} 处设施；确认哪些产品和 CN 编码属于本年度。`)}
      ${step("plan", "监测计划", planText, "明确各项数据的来源、方法和责任人，发布后由企业签收。")}
      ${step("data-calculation", "资料与数据", quarters.some((item) => item.total) ? "收资中" : "待建立任务", "按设施和期间收集原件，识别结果经具名确认后用于计算。")}
    </div></section>
    <section class="ds-card cbam-overview__flow" aria-label="后续核算与交付"><header class="ds-card__head"><div><h2>报告与交付</h2><span>当前版的计算、审批、发出和核查状态在此查看。</span></div><button class="text-button" type="button" data-customer-view="cbam-deliverables">查看报告与交付 →</button></header><p>交付包供进口商使用，欧盟法定申报由进口商办理；核查结论由独立机构出具。</p></section>`;
}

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
  const madeProducts = (data.records || []).filter((item) => item.kind === "product" && item.projectId === project.id && item.origin !== "RESALE");
  const defaultsOnly = madeProducts.length > 0 && madeProducts.every((item) => item.cbamMethod === "EU_DEFAULT");
  const note = !current.total ? defaultsOnly ? "默认值路径的申报凭证列在“我的任务”，请上传并核对报关或发运数量。" : "监测计划签收后，系统按计划建立所需材料任务。"
    : current.ok === current.total ? `${current.q} 的材料都已确认。`
      : `剩余：${current.missing.slice(0, 3).join("、")}${current.missing.length > 3 ? ` 等 ${current.missing.length} 项` : ""}。`;
  const quarterRows = quarters.map((item) => `<li class="cbam-work__quarter is-${item.tone === "ok" ? "ok" : item.tone === "warn" ? "warn" : "muted"}"><span>${item.q} 数据包</span><strong>${safe(item.label)}${item.total ? ` · ${item.ok}/${item.total}` : ""}</strong></li>`).join("");
  return `<div class="cbam-work__board">
      <section class="cbam-work__queue ds-card" aria-label="我的待办">
        <header class="ds-card__head"><h2>${safe(project.year)} · 我的待办</h2><span>${mine.length} 项待我处理</span></header>
        <ul class="cbam-work__list">${list}</ul>
      </section>
      <aside class="cbam-work__progress ds-card" aria-label="${current.q} 数据包进度">
        <strong>${current.total ? `${current.q} 数据包进度` : "季度数据包"}</strong>
        <span class="cbam-work__pct">${current.total ? `${current.pct}%` : "尚未开始"}</span>
        <span class="cbam-work__bar" aria-hidden="true"><i style="width:${current.pct}%"></i></span>
        <p>${safe(note)}</p>
        <ul class="cbam-work__quarters">${quarterRows}</ul>
        ${realPhasePanel(progress)}
        <button class="text-button cbam-work__flow-link" type="button" data-customer-view="roadmap">查看完整全年流程 →</button>
      </aside>
    </div>${realStageDetails(progress)}`;
}

// Project subpages share the same visible route back to the overview.
function realCbamSubpageHeader(meta, title, aside = "") {
  return `<nav class="cbam-roadmap__breadcrumb" aria-label="页面层级"><button class="button button--secondary" type="button" data-customer-view="cbam">← 返回项目总览</button><span aria-hidden="true">/</span><span aria-current="page">${safe(title)}</span></nav>${pageHeader(meta, title, aside)}`;
}

// 全年流程: five phases, the selected one's detail, and what has been recorded so far.
function realRoadmapHeader(data, project, completion) {
  const tone = completion === "进度待同步" ? "locked" : completion.includes("5/5") ? "" : "warn";
  return realCbamSubpageHeader(`${safe(data.tenant.name)} / CBAM`, "全年流程", statusChip(`${project.year} · ${completion}`, tone));
}

function realRoadmapOwners(data, project, phaseIndex) {
  const members = (data.team || []).filter((member) => member.active !== false);
  const cbam = realCbamState(data, project);
  const plan = realPlanState(data, project);
  const scope = (data.scope?.states || []).find((item) => item.projectId === project.id)?.confirmation;
  const verification = realVerification(data, project);
  const people = (roles, duty, recordedName) => {
    if (recordedName) return [{ name: recordedName, duty }];
    const assigned = members.filter((member) => (member.roles || []).some((role) => roles.includes(role)));
    if (assigned.length) return assigned.map((member) => ({ name: member.name, duty }));
    return (data.user?.roles || []).some((role) => roles.includes(role)) && data.user?.name
      ? [{ name: data.user.name, duty }] : [{ name: "待指定", duty }];
  };
  const expert = (name, duty) => [{ name: name || "待指派", duty }];
  const owners = [
    () => [...people(["customer_admin", "customer_owner"], "企业确认", scope?.confirmedBy), ...expert(cbam?.expert, "Lumino 专家")],
    () => [...expert(plan?.published?.preparedBy || cbam?.expert, "Lumino 编制"), ...people(["customer_admin", "customer_owner"], "企业签收", plan?.signed?.decidedBy)],
    () => [...people(["customer_contrib"], "资料提供"), ...people(["customer_admin", "customer_owner"], "数据确认")],
    () => [...people(["customer_admin", "customer_owner"], "锁定输入"), ...expert(cbam?.expert, "Lumino 制备"), ...expert(cbam?.review?.reviewer || cbam?.assignedReviewer, "Lumino 复核")],
    () => [...people(["customer_approver"], "企业审批", cbam?.approval?.approvedBy), ...people(["customer_admin", "customer_owner"], "发给进口商"), ...expert(verification?.verifier, "独立核查")],
  ][phaseIndex]?.() || [];
  return `<span class="road-owners">${owners.map(({ name, duty }) => `<span class="road-owner"><strong>${safe(name)}</strong><small>${safe(duty)}</small></span>`).join("")}</span>`;
}

const REAL_ROADMAP_DESTINATIONS = ["查看产品与设施", "查看监测计划", "查看材料与数据", "查看数据与核算", "查看报告与交付"];
function renderRealRoadmap(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="roadmap"]');
  if (!panel) return;
  if (!project) { panel.innerHTML = ""; return; }
  if (!realIsEditor(data)) {
    const summary = customerEnterpriseProgress(data, project) || (!customerScopedContributor(data) ? (() => {
      const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
      return { phaseTitle: progress.phases.current?.title || "全年完成", phasesDone: progress.phases.done,
        phasesTotal: progress.phases.list.length, nextTitle: progress.next?.title, nextWho: progress.next?.who };
    })() : null);
    const contributor = customerScopedContributor(data);
    const ownView = contributor ? "assigned" : "approvals";
    const ownLabel = contributor ? "分配给我" : "待我审批";
    const done = Number(summary?.phasesDone || 0);
    const selected = realRoadPhase !== null && REAL_OVERVIEW_PHASES[realRoadPhase] ? realRoadPhase : Math.min(done, 4);
    const [title, description, core] = REAL_OVERVIEW_PHASES[selected];
    const currentTitle = summary?.phaseTitle || "进度待同步";
    const selectedState = !summary ? "待同步" : selected < done ? "已完成" : title === currentTitle ? "进行中" : "未开始";
    const selectedTone = selectedState === "已完成" ? "" : selectedState === "进行中" ? "warn" : "locked";
    panel.innerHTML = `<div class="cbam-work cbam-roadmap">${realRoadmapHeader(data, project, summary ? `${done}/5 阶段已完成` : "进度待同步")}
      ${realOverviewProgress(null, summary, selected)}<section class="ds-card cbam-overview__phase-detail"><div class="cbam-overview__phase-detail-head"><small>正在查看 · 阶段 ${String(selected + 1).padStart(2, "0")}</small>${statusChip(selectedState, selectedTone)}</div><h2>${safe(title)}</h2><p class="cbam-roadmap__core"><strong>阶段核心</strong><span>${safe(core)}</span></p><p>${safe(description)}</p><div class="cbam-overview__phase-current"><strong>项目当前 · ${safe(currentTitle)}</strong>${summary?.nextTitle ? `<span>下一步：${safe(summary.nextTitle)}${summary.nextWho ? ` · 由${safe(summary.nextWho)}处理` : ""}</span>` : ""}</div><button class="text-button" type="button" data-customer-view="${ownView}">查看${ownLabel} →</button></section></div>`;
    return;
  }
  const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
  const { list, current } = progress.phases;
  const currentIndex = Math.max(0, list.indexOf(current || list.find((phase) => phase.state !== "DONE") || list[list.length - 1]));
  const selected = realRoadPhase !== null && list[realRoadPhase] ? realRoadPhase : currentIndex;
  const phase = list[selected];
  const phaseCore = REAL_OVERVIEW_PHASES[selected]?.[2] || phase.title;
  const [stLabel, stChip] = REAL_PHASE_CHIP[phase.state];
  const nav = list.map((item, index) => `<button type="button" class="road-stage${index === selected ? " is-selected" : ""} is-${REAL_PHASE_CLASS[item.state]}" data-real-road="${index}" aria-pressed="${index === selected}"${index === currentIndex && progress.phases.done < list.length ? ' aria-current="step"' : ""}>
      <span class="road-stage__meta"><span class="road-stage__n">${item.n}</span>${statusChip(...REAL_PHASE_CHIP[item.state])}</span>
      <strong class="road-stage__title">${safe(item.title)}</strong><span class="road-stage__core">${safe(REAL_OVERVIEW_PHASES[index]?.[2] || item.title)}</span><small class="road-stage__when">${safe(item.when)}</small></button>`).join("");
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
  panel.innerHTML = `<div class="cbam-work cbam-roadmap">
    ${realRoadmapHeader(data, project, `${progress.phases.done}/5 阶段已完成`)}
    <section class="road-page" aria-label="全年流程">
      <div class="road-current-context"><strong>项目当前 · ${safe(current?.title || "全年完成")}</strong><span>${safe(progress.next?.title || "查看已记录的阶段与交付结果")}${progress.next?.who ? ` · 由${safe(progress.next.who)}处理` : ""}</span></div>
      <nav class="road-stages" aria-label="五个阶段">${nav}</nav>
      <div class="road-body">
        <article class="road-detail panel">
          <header class="road-detail__head"><div class="road-detail__eyebrow"><small>正在查看 · 阶段 ${phase.n} · ${safe(phase.when)}</small>${statusChip(stLabel, stChip)}</div>
            <strong class="road-detail__title">${safe(phase.title)}</strong><p class="cbam-roadmap__core"><strong>阶段核心</strong><span>${safe(phaseCore)}</span></p><p class="road-detail__desc">${safe(phase.desc)}</p></header>
          <dl class="road-detail__kv"><div><dt>负责人及分工</dt><dd>${realRoadmapOwners(data, project, selected)}</dd></div><div><dt>${metaK}</dt><dd>${safe(metaV)}</dd></div></dl>
          ${quarters ? `<div class="road-qs" role="list">${quarters}</div>` : ""}${outs}${steps}
          <div class="road-detail__foot"><button type="button" class="button button--secondary" data-customer-view="${safe(phase.view)}">${REAL_ROADMAP_DESTINATIONS[selected]} →</button></div>
        </article>
        <aside class="road-dates panel"><div class="panel-head"><h2>全年已记录的节点</h2></div><div class="road-dates__list">${dates}</div>
          <p class="road-dates__note">年度申报由欧盟进口商完成，截止日期以欧盟规定为准。</p></aside>
      </div>
    </section></div>`;
}

// 监测计划: its own page, with who prepared, reviewed and signed it.
function renderRealPlan(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="plan"]');
  if (!panel) return;
  if (!project) { panel.innerHTML = ""; return; }
  const state = realPlanState(data, project);
  const plan = state?.preview || state?.published;
  const isPreview = Boolean(state?.preview);
  const cbam = realCbamState(data, project);
  const chain = [
    ["Lumino 专家编制", plan?.preparedBy || cbam?.expert || "待指派", plan ? `第 ${plan.revision} 版${plan.publishedAt ? ` · ${realWhen(plan.publishedAt)} 发布` : ""}` : state?.drafting ? "起草中" : "年度范围确认后开始"],
    ["复核", plan?.reviewedBy || (isPreview ? cbam?.assignedReviewer || "待指派" : plan ? "历史版未记录" : cbam?.assignedReviewer || "待指派"), plan?.reviewedBy
      ? plan.independentReview === false ? `未独立复核 · ${plan.samePersonReason || "同一人兼任"}` : "已独立复核"
      : isPreview ? plan.status === "IN_REVIEW" ? "已提交，等待独立复核" : "制备专家提交后，由复核人审阅"
        : plan ? "此版发布于独立复核机制启用前" : state?.reviewing ? "已提交，等待复核人处理" : "制备专家提交后，由复核人审阅"],
    ["企业签收", plan?.status === "SIGNED" ? plan.decidedBy : plan?.status === "CHANGES_REQUESTED" ? `${plan.decidedBy}（要求修改）` : "待签收", isPreview ? "独立复核发布后才能确认" : plan?.decidedAt ? realWhen(plan.decidedAt) : "由企业管理员或项目协调人签收"],
  ];
  const label = !plan ? ["起草中", "warn"] : plan.current === false ? ["范围已变更，待修订", "warn"]
    : isPreview ? [plan.status === "IN_REVIEW" ? "工作稿 · 独立复核中" : "工作稿 · 专家编制中", "warn"]
    : ({ PUBLISHED: ["待签收", "warn"], CHANGES_REQUESTED: ["已要求修改", "warn"], SIGNED: ["已签收", ""] }[plan.status] || ["起草中", "warn"]);
  const responsibility = `<section class="plan-chain" aria-label="责任链"><div class="plan-worklist__head"><h3>谁编制、谁复核、谁签收</h3></div>
    <ol class="plan-chain__steps">${chain.map(([role, who, note], index) => `<li><small>${String(index + 1).padStart(2, "0")} · ${safe(role)}</small><strong>${safe(who)}</strong><span>${safe(note)}</span></li>`).join("")}</ol></section>`;
  panel.innerHTML = `<div class="monitoring-plan-layout">
    ${pageHeader(`${safe(data.tenant.name)} / CBAM`, "监测计划", statusChip(`${project.year} · ${label[0]}`, label[1]))}
    ${customerMonitoringPlanSection(data, project, responsibility)}</div>`;
}

// Deliverables as rows: the package, the plan, verification and where it was sent.
function realDeliverableRows(data, project, { service = false } = {}) {
  const cbam = realCbamState(data, project);
  const planState = realPlanState(data, project);
  const plan = planState?.preview || planState?.published;
  const publishedPlan = planState?.published;
  const isPreview = Boolean(planState?.preview);
  const formalReady = !data.tenant?.isDemo && publishedPlan?.status === "SIGNED" && publishedPlan.current !== false
    && publishedPlan.annexReadiness?.done === 22;
  const bilingualReady = formalReady && planState?.bilingual?.status === "APPROVED"
    && planState.bilingual.planId === publishedPlan.id
    && planState.bilingual.appendixProgress?.total > 0
    && planState.bilingual.appendixProgress.done === planState.bilingual.appendixProgress.total;
  const verification = realVerification(data, project);
  const verificationCurrent = verification && cbam?.snapshots?.[0]?.current
    && cbam.snapshots[0].id === verification.snapshotId && cbam?.estimate?.sha256 === verification.estimateSha256;
  const canDownload = realRoles(data).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
  const cell = (label, value) => `<td data-label="${label}">${value}</td>`;
  const row = (title, sub, who, chip, action) => `<tr class="shared-row">${service ? cell("服务", '<span class="mono">CBAM</span>') : ""}${cell("交付物", `<strong>${safe(title)}</strong><small>${safe(sub)}</small>`)}${cell("接收方 · 更新", `<small>${safe(who)}</small>`)}${cell("状态", chip)}<td>${action}</td></tr>`;
  const rows = [];
  const signed = cbam?.review?.current && cbam.review.decision === "APPROVED" && cbam.snapshots?.[0];
  rows.push(row(`${project.year} 年度 CBAM 交付包`, signed ? `排放数据通报草稿与计算底稿 · 快照第 ${cbam.snapshots[0].revision} 版` : "专家复核签字后生成",
    signed ? `Lumino 专家 ${cbam.review.reviewer} 签字 · ${realWhen(cbam.review.createdAt)}` : "—",
    !signed ? statusChip("未就绪", "locked") : !cbam.snapshots[0].current ? statusChip("数据已更正，待重新签字", "warn") : cbam.approvalReturn?.current ? statusChip("审批人已退回", "warn") : (cbam.approval?.dispatches || []).length ? statusChip(`已发给 ${cbam.approval.dispatches.length} 家进口商`) : cbam.approval?.current ? statusChip(`已由 ${cbam.approval.approvedBy} 批准 · 待发出`, "warn") : statusChip("待审批人批准", "warn"),
    signed && canDownload ? `<button class="text-button" type="button" data-cbam-deliverable="${safe(project.id)}">下载 Excel</button>` : ""));
  const planStatus = !plan ? ["起草中", "locked"] : plan.current === false ? ["年度范围已变更 · 待修订", "warn"]
    : planState?.preview?.id === plan.id ? [plan.status === "IN_REVIEW" ? "中文工作稿 · 独立复核中" : "中文工作稿 · 专家编制中", "warn"]
      : plan.status === "SIGNED" ? ["中文计划已确认", ""]
        : plan.status === "PUBLISHED" ? ["中文计划待企业确认", "warn"] : ["企业要求修改", "warn"];
  const planDetails = plan ? `第 ${plan.revision} 版 · 编制 ${plan.preparedBy || "待记录"}${plan.reviewedBy ? ` · 复核 ${plan.reviewedBy}` : ""}` : "Lumino 起草中";
  const planOwner = isPreview ? plan.status === "IN_REVIEW" ? "Lumino 独立复核中；企业待确认" : "Lumino 编制中；企业待确认"
    : publishedPlan?.decidedBy ? `${publishedPlan.decidedBy} ${publishedPlan.status === "SIGNED" ? "已确认" : "要求修改"} · ${realWhen(publishedPlan.decidedAt)}` : "Lumino 编制与复核；企业确认";
  rows.push(row(`${project.year} 年度监测计划`, planDetails, planOwner, statusChip(planStatus[0], planStatus[1]),
    `<button class="text-button" type="button" data-customer-view="plan">查看计划</button>${publishedPlan && canDownload ? ` <button class="text-button" type="button" data-monitoring-plan-download="${safe(project.id)}">${isPreview ? `下载上一已发布版摘要（第 ${safe(publishedPlan.revision)} 版）` : "下载摘要"}</button>` : ""}${formalReady && canDownload ? ` <button class="text-button" type="button" data-monitoring-plan-download="${safe(project.id)}" data-plan-format="formal">${isPreview ? "下载上一已确认中文计划" : "下载中文计划"}</button>` : ""}${bilingualReady && canDownload ? ` <button class="text-button" type="button" data-monitoring-plan-download="${safe(project.id)}" data-plan-format="english">${isPreview ? "下载上一已复核英文版" : "下载英文版"}</button> <button class="text-button" type="button" data-monitoring-plan-download="${safe(project.id)}" data-plan-format="bilingual">${isPreview ? "下载上一已复核中英对照版" : "下载中英对照版"}</button>` : ""}`));
  rows.push(row("第三方核查报告", verification ? `${verificationCurrent ? "" : "上一版 · "}${verification.verifier}${verification.reportRef ? ` · 报告 ${verification.reportRef}` : ""}` : "专家签字后由 Lumino 发起", verification ? `送核查快照第 ${verification.snapshotRevision} 版${verificationCurrent ? "" : "；本版待核查"}` : "核查机构",
    !verification ? statusChip("未开始", "locked") : !verificationCurrent ? statusChip("本版待核查", "warn") : verification.status === "CLOSED" ? statusChip({ VERIFIED: "核查通过", VERIFIED_WITH_COMMENTS: "通过（附意见）", NOT_VERIFIED: "未通过" }[verification.conclusion], verification.conclusion === "NOT_VERIFIED" ? "warn" : "") : statusChip("核查中", "warn"),
    `<button class="text-button" type="button" data-customer-view="cbam-deliverables" data-focus=".verification-panel">查看</button>`));
  if (canDownload) {
    const packs = new Map((data.quarterExportPacks || []).filter((item) => item.projectId === project.id)
      .map((item) => [`${item.importerId}:${item.quarter}`, item]));
    const reviews = new Map((data.shipmentReviews || []).map((item) => [item.shipmentId, item]));
    const production = new Map((data.shipmentProduction || []).map((item) => [item.shipmentId, item]));
    const emissions = new Map((data.shipmentEmissions || []).map((item) => [item.shipmentId, item]));
    for (const slot of realDeliverySlots(data, project)) {
      const pack = packs.get(`${slot.importerId}:${slot.quarter}`);
      const shares = (data.quarterPacketShares || []).filter((item) => item.versionId === pack?.versionId);
      const packetReceipt = (data.quarterPacketReceipts || []).find((item) => shares.some((share) => share.id === item.shareId));
      const receiptClaims = (data.quarterPacketReceiptClaims || []).filter((item) => shares.some((share) => share.id === item.shareId));
      const validReceiptClaims = receiptClaims.filter((item) => item.evidenceCurrent);
      const shipments = (data.exportShipments || []).filter((item) => item.projectId === project.id
        && item.importerId === slot.importerId && item.quarter === slot.quarter && !item.voidedAt);
      const missing = [
        ["报关原件核对", shipments.filter((item) => reviews.get(item.id)?.status !== "MATCHED").length],
        ["生产年度归属", shipments.filter((item) => !production.get(item.id)?.reporting?.current).length],
        ["排放适用性", shipments.filter((item) => !emissions.get(item.id)?.decision?.current).length],
      ].filter(([, count]) => count).map(([label, count]) => `${label} ${count} 笔`);
      const ready = pack?.current && pack.summary?.status === "QUARTER_DATA_READY";
      const state = !shipments.length ? ["待登记发运", "locked"] : pack?.versionId && !pack.current
        ? ["资料包已过期", "warn"] : ready ? [packetReceipt ? "受邀链接已确认收到" : validReceiptClaims.length ? "客户代录回执 · 待进口商确认" : receiptClaims.length ? "代录原件已失效 · 需更换" : shares.length ? "已记录分享 · 待回执" : "季度数据就绪 · 待分享", ""]
          : missing.length ? ["资料待补齐", "warn"] : ["待生成季度包", "warn"];
      // A sealed year, or a person who cannot act on it, sees the state, not a "去处理" that leads nowhere.
      const canAct = !project.sealedAt && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
      if (project.sealedAt && !ready && shipments.length) state.splice(0, 2, "已封存 · 未补齐", "locked");
      const next = !shipments.length ? "企业负责人登记发运" : missing.length
        ? `企业负责人核对：${missing.join("、")}` : !ready ? "企业负责人生成或更新季度包"
          : packetReceipt ? `${packetReceipt.recipientName}（${packetReceipt.recipientEmail}）通过受邀链接确认收到` : validReceiptClaims.length ? `${validReceiptClaims[0].recordedBy} 已代录回执原件；等待进口商直接确认` : receiptClaims.length ? "回执原件已作废或被替代；企业负责人需要重新登记" : shares.length ? `${shares[0].recordedBy} 已记录分享；等待进口商回执凭据` : "企业负责人向进口商分享此版；下载不代表对方收到";
      rows.push(row(`${project.year} Q${slot.quarter} · ${slot.importer}`, `${shipments.length} 笔发运${slot.dueDate ? ` · 准备期限 ${slot.dueDate}` : ""}${pack?.versionId ? ` · 第 ${pack.revision} 版` : " · 尚无资料包版本"}`,
        next, statusChip(state[0], state[1]),
        `<button class="text-button" type="button" data-customer-switch-project="${safe(project.id)}" data-then-view="cbam-deliverables" data-then-focus="#quarter-delivery-${safe(project.id)}">${ready ? "查看季度包" : canAct ? "去处理" : "查看"}</button>`));
    }
  }
  return rows.join("");
}

// Importer quarters with something to deliver: a shipment, or a pack already made. Quarters
// without either stay in the CBAM delivery plan (with their deadlines), not in the list of deliverables.
function realDeliverySlots(data, project) {
  const packs = new Set((data.quarterExportPacks || []).filter((item) => item.projectId === project.id && item.versionId)
    .map((item) => `${item.importerId}:${item.quarter}`));
  return (data.deliveryPlans || []).filter((item) => item.projectId === project.id
    && (item.shipmentCount || packs.has(`${item.importerId}:${item.quarter}`)));
}

// 分配给我: a contributor's materials, nothing else.
function renderRealAssigned(data, project) {
  const panel = document.querySelector('[data-customer-view-panel="assigned"]');
  if (!panel) return;
  // The upload section may sit in this page; put it back before the page is redrawn.
  const evidence = panel.querySelector(".customer-evidence");
  if (evidence) document.getElementById("customerCbamWorkFrame")?.after(evidence);
  if (!project) { panel.innerHTML = ""; return; }
  const plans = customerPlanFiles(data, project).map((plan) => ({ ...plan, status: customerPlanStatus(data, plan) }));
  const open = plans.filter((plan) => plan.status[1] !== "ok" && plan.record.dataItemCode !== "PRECURSOR_SEE");
  const first = open.find((plan) => !plan.files) || open[0];
  const row = (plan) => `<li><span class="mono">${safe(customerItemLabel(plan.record.dataItemCode).slice(0, 4))}</span><div><strong>${safe(plan.record.title)}</strong><small>${plan.files ? `已上传 ${plan.files} 个文件` : "尚未上传"}</small></div>${statusChip(plan.status[0], plan.status[1] === "ok" ? "" : plan.status[1] === "danger" ? "danger" : "warn")}${project.sealedAt ? "" : `<button class="text-button" type="button" data-real-upload="${safe(plan.record.id)}">${plan.files ? "再传一份" : "去上传"}</button>`}</li>`;
  panel.innerHTML = `
    ${pageHeader(`${project.year} · 分配给我`, "分配给我的工作", statusChip(`${open.length} 项待处理`, open.length ? "warn" : ""))}
    <div class="privacy-band"><strong>你当前是数据贡献者</strong><span>只可查看和上传分配给你的设施与材料；产品范围、完整计算结果和成员权限由项目协调人管理。上传的数值要由项目协调人具名确认后才算数。</span></div>
    ${project.sealedAt ? '<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">年度已封存</small><strong>当前资料只读</strong><span>如需补充资料，请联系企业管理员或项目协调人开启更正版本。</span></div></section>' : first ? `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">下一步</small><strong>请上传：${safe(first.record.title)}</strong>
      <span>直接上传原件（账单、台账、领料单等），Agent 会读出用量并标明在原文第几行；读不出的会提示你。</span></div>
      <button class="button button--primary" type="button" data-real-upload="${safe(first.record.id)}">上传资料 <span aria-hidden="true">→</span></button></section>`
    : !plans.length ? '<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">下一步</small><strong>暂无分配给你的材料</strong><span>请联系项目协调人分配设施和材料计划。分配后，这里会出现你的上传任务。</span></div></section>'
        : '<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">下一步</small><strong>你负责的材料都已上传</strong><span>项目协调人确认后会在这里显示“已确认”。</span></div></section>'}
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
  const waiting = signed && cbam.snapshots[0].current && !cbam.approval?.current && !cbam.approvalReturn?.current;
  const products = (cbam?.estimate?.products || []).filter((item) => item.see !== null && item.see !== undefined);
  const cost = products.map((item) => item.costs?.[item.costs.length - 1]).filter(Boolean);
  const perTonne = cost.length ? `每吨产品约 ${cost.map((row) => row.perTonne.toFixed(2)).join(" / ")} 欧元证书成本（${cost[0].quarter} 价格）` : "测算未给出证书成本";
  const decision = waiting ? `<section class="decision-panel panel"><div class="decision-copy"><small>DECISION · 交付包</small><h2>${safe(project.year)} 年度交付包是否发给进口商？</h2>
      <p>Lumino 复核人 ${safe(cbam.review.reviewer)} 已于 ${safe(realWhen(cbam.review.createdAt))} ${cbam.review.independentReview === false ? `签字（未独立复核；原因：${safe(cbam.review.samePersonReason)}）` : cbam.review.independentReview === true ? "独立复核签字" : "复核签字（历史版本未记录独立性）"}。批准后由项目协调人发给进口商并记录。</p></div>
      <ul class="decision-points"><li><span aria-hidden="true">€</span><div><strong>成本影响</strong><small>${safe(perTonne)}</small></div></li>
        <li><span aria-hidden="true">✓</span><div><strong>可以撤回</strong><small>数据之后有更正，需要重新签字和重新批准；旧版本不会被覆盖</small></div></li>
        <li><span aria-hidden="true">→</span><div><strong>批准后</strong><small>交付包可发给进口商；发给谁、哪天发，由协调人记录</small></div></li></ul>
      <div class="decision-actions"><button class="button button--secondary" type="button" data-cbam-deliverable="${safe(project.id)}">先下载核对</button></div></section>
      ${customerDeliverableApproval(data, project, cbam)}` : "";
  const done = `${cbam?.approvalReturn ? `<li>${statusChip(cbam.approvalReturn.current ? "已退回" : "历史退回", "warn")}<span>${safe(cbam.approvalReturn.returnedBy)} 于 ${safe(realWhen(cbam.approvalReturn.createdAt))} 退回：${safe(cbam.approvalReturn.reason)}</span></li>` : ""}${cbam?.approval ? `<li>${statusChip(cbam.approval.current ? "已批准" : "已被新版本替代", cbam.approval.current ? "" : "locked")}<span>${safe(project.year)} 年度交付包 · ${safe(cbam.approval.approvedBy)} 于 ${safe(realWhen(cbam.approval.createdAt))} 批准${cbam.approval.note ? `：${safe(cbam.approval.note)}` : ""}</span></li>` : ""}`;
  panel.innerHTML = `
    ${pageHeader(`${project.year} · 内部审批`, "待我审批", statusChip(waiting ? "1 项等待决定" : "没有待审批事项", waiting ? "warn" : ""))}
    <div class="privacy-band"><strong>职责分离</strong><span>批准只决定这一版能否发给进口商，不会修改数据，也不会覆盖已锁定的历史版本。</span></div>
    ${decision || `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">审批队列</small><strong>${cbam?.approvalReturn?.current ? "交付包已退回补充" : signed && !cbam.snapshots[0].current ? "数据已更正，待重新签字" : signed && cbam?.approval?.current ? "当前版本已批准" : "交付包还没有就绪"}</strong>
      <span>${cbam?.approvalReturn?.current ? `退回原因：${safe(endSentence(cbam.approvalReturn.reason))}补充后由专家重新签字，才会再次进入审批队列。` : signed && !cbam.snapshots[0].current ? `快照第 ${cbam.snapshots[0].revision} 版之后数据或排放因子有变化，此前的批准不适用于新数据。重新锁定、测算并经复核签字后，会再次出现在这里等你批准。` : signed ? "数据有更正、重新签字后，会再次出现在这里。" : "Lumino 专家复核签字后，交付包会出现在这里等你批准。"}</span></div></section>`}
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
  // The next year is prepared once the latest one has begun (same rule as the year switch).
  if (typeof customerNextYear === "function" && customerNextYear() !== next) {
    panel.innerHTML = `${pageHeader(`${safe(data.tenant.name)} / CBAM`, "新建年度", "")}${systemStatePanel({ title: `${latest.year} 年度还没开始`, reason: `${latest.year} 年度开始后，才能准备 ${next} 年度。`, primary: { label: "返回年度项目", attrs: 'data-customer-view="annual"' } })}`;
    return;
  }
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

// The annual archive holds the project's own metadata, people, records and seal history.
function realAnnualCards(data, project, versions) {
  const cbam = realCbamState(data, project);
  const verification = realVerification(data, project);
  const archive = (data.annualArchive?.seals || []).filter((item) => item.projectId === project.id);
  const sealReady = cbam?.snapshots?.[0]?.current && cbam?.estimate && cbam?.review?.current && cbam.review.decision === "APPROVED"
    && cbam?.approval?.current && !cbam?.approvalReturn?.current && cbam.approval.dispatches?.length
    && verification?.status === "CLOSED" && ["VERIFIED", "VERIFIED_WITH_COMMENTS"].includes(verification.conclusion)
    && verification.snapshotId === cbam.snapshots[0].id && verification.estimateSha256 === cbam.estimate.sha256
    && archive[0]?.snapshotId !== cbam.snapshots[0].id;
  // What sealing still waits for, step by step, so a grey button says why.
  const snapshotNow = cbam?.snapshots?.[0];
  const verifiedNow = verification?.status === "CLOSED" && ["VERIFIED", "VERIFIED_WITH_COMMENTS"].includes(verification.conclusion)
    && verification.snapshotId === snapshotNow?.id && verification.estimateSha256 === cbam?.estimate?.sha256;
  const sealSteps = [
    ["锁定当前快照并测算", Boolean(snapshotNow?.current && cbam?.estimate)],
    ["Lumino 专家复核签字", Boolean(cbam?.review?.current && cbam.review.decision === "APPROVED")],
    ["企业审批人批准交付包", Boolean(cbam?.approval?.current && !cbam?.approvalReturn?.current)],
    ["记录交付包已发给进口商", Boolean(cbam?.approval?.dispatches?.length)],
    ["第三方核查通过当前快照", Boolean(verifiedNow)],
    ...(archive[0]?.snapshotId && archive[0].snapshotId === snapshotNow?.id ? [["更正后重新锁定快照（当前快照已封存过）", false]] : []),
  ];
  const sealChecklist = `<ul class="annual-archive__steps">${sealSteps.map(([label, done]) => `<li class="${done ? "is-done" : "is-open"}"><span aria-hidden="true">${done ? "✓" : "○"}</span>${safe(label)}<small>${done ? "已完成" : "待完成"}</small></li>`).join("")}</ul>`;
  const archiveRows = archive.map((item) => `<li><strong>第 ${safe(item.revision)} 次封存</strong> · ${safe(realWhen(item.sealedAt))} · ${safe(item.sealedBy)}
    <button class="text-button" type="button" data-annual-seal-download="${safe(item.id)}">下载封存包</button>
    ${item.correction ? `<small>第 ${safe(item.correction.revision)} 版更正由 ${safe(item.correction.openedBy)} 于 ${safe(realWhen(item.correction.openedAt))} 开启：${safe(item.correction.reason)}</small>` : ""}</li>`).join("");
  const archivePanel = data.annualArchive?.ready ? `<section class="panel annual-archive" aria-label="年度封存与更正">
      <div class="panel-head"><div><h2>年度封存与更正</h2><small>当前第 ${safe(project.revision || 1)} 版 · ${project.sealedAt ? `已于 ${safe(realWhen(project.sealedAt))} 封存` : "可继续工作"}</small></div>
      ${statusChip(project.sealedAt ? "只读" : "进行中", project.sealedAt ? "" : "warn")}</div>
      ${project.sealedAt ? `<p>本年度已封存。项目数据只读；需要修改时，由企业管理员或项目协调人说明原因，开启更正版本。</p>
        ${realIsEditor(data) ? `<form data-annual-correction="${safe(project.id)}" class="account-form"><label>更正原因<textarea name="reason" required minlength="10" maxlength="2000" rows="3" placeholder="说明发现的问题及需要更正的内容"></textarea></label>
          <button class="button button--secondary" type="submit">开启更正版本（第 ${safe(Number(project.revision || 1) + 1)} 版）</button></form>` : ""}`
        : realIsEditor(data) ? `<p>${sealReady ? "当前版本已完成交付和第三方核查，可以封存。" : `封存前还差 ${sealSteps.filter(([, done]) => !done).length} 步：`}</p>${sealReady ? "" : sealChecklist}
          <button class="button button--secondary" type="button" data-annual-seal="${safe(project.id)}" ${sealReady ? "" : "disabled"}>封存当前版本</button>` : ""}
      ${archive.length ? `<h3>历史封存版本</h3><ul class="annual-archive__history">${archiveRows}</ul>` : ""}
      <p id="customerAnnualFeedback" role="status"></p></section>` : "";
  const names = { customer_admin: "企业管理员", customer_owner: "项目协调人", customer_contrib: "数据贡献者", customer_approver: "内部审批人" };
  const team = (data.team || []).filter((member) => member.active !== false).map((member) => `<li><span class="annual-team__mark" aria-hidden="true">${safe(member.name.slice(0, 1))}</span><div><strong>${safe(member.name)}</strong><small>${safe(member.roles.map((role) => names[role]).filter(Boolean).join(" · "))}</small></div></li>`).join("");
  const lumino = `<li><span class="annual-team__mark is-lumino" aria-hidden="true">L</span><div><strong>${safe(cbam?.expert || "待指派")}</strong><small>Lumino 制备专家</small></div></li>
    <li><span class="annual-team__mark is-lumino" aria-hidden="true">L</span><div><strong>${safe(cbam?.assignedReviewer || cbam?.review?.reviewer || "待指派")}</strong><small>${cbam?.review?.independentReview === false ? "复核人 · 未独立复核" : "Lumino 复核人"}</small></div></li>`;
  return `<div class="annual-profile">
      <section class="panel annual-profile__facts"><div class="panel-head"><div><h2>项目资料</h2><small>年度项目的登记信息</small></div></div>
        <dl class="annual-profile__details"><div><dt>企业</dt><dd>${safe(data.tenant.name)}</dd></div><div><dt>申报数据年度</dt><dd>${safe(project.year)} 年</dd></div><div><dt>建立日期</dt><dd>${safe(realWhen(project.createdAt) || "待记录")}</dd></div><div><dt>当前版次</dt><dd>第 ${safe(project.revision || 1)} 版</dd></div><div><dt>档案状态</dt><dd>${project.sealedAt ? `已封存 · ${safe(realWhen(project.sealedAt))}` : "进行中 · 可继续更新"}</dd></div></dl></section>
      <section class="panel annual-profile__team"><div class="panel-head"><div><h2>项目团队</h2><small>企业成员与 Lumino 专家</small></div></div>
        <ul class="annual-team">${team}${lumino}</ul></section>
    </div>
    <section class="panel annual-versions-panel"><div class="panel-head"><div><h2>关键记录与版本</h2><small>当前记录；资料变更后，相关确认、签收或复核可能需要重做。</small></div></div>
      <table class="data-table annual-versions"><tbody>${versions.map(([name, value, view]) => `<tr><th scope="row">${safe(name)}</th><td>${safe(value)}</td><td><button class="text-button" type="button" data-customer-view="${safe(view)}">查看 →</button></td></tr>`).join("")}</tbody></table></section>
    ${archivePanel}`;
}

function renderRealCbamPages(data, project) {
  renderRealRoadmap(data, project);
  renderRealPlan(data, project);
  renderRealAssigned(data, project);
  renderRealApprovals(data, project);
  renderRealNewYear(data, project);
}

document.addEventListener("click", (event) => {
  // 分配给我 → 上传资料: pick that material plan in the upload form below and open the file chooser.
  const upload = event.target.closest("[data-real-upload]");
  if (upload) {
    const form = document.getElementById("customerEvidenceForm");
    const select = form?.elements.materialRequestId;
    if (select && [...select.options].some((option) => option.value === upload.dataset.realUpload)) {
      select.value = upload.dataset.realUpload;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    form?.closest(".customer-evidence")?.scrollIntoView({ behavior: "smooth", block: "start" });
    form?.elements.evidenceFile?.focus();
    return;
  }
  const road = event.target.closest("[data-real-road]");
  if (road && typeof customerPortalData !== "undefined" && customerPortalData) {
    realRoadPhase = Number(road.dataset.realRoad);
    renderRealRoadmap(customerPortalData, customerProject());
  }
});

// 计算结果 / 成本情景 (the demo's "计算与成本"), from the saved estimate and its comparison
// with the EU default values. detail is the estimate's own breakdown, kept below.
const realNumber = (value, digits = 2) => (value === null || value === undefined ? "—" : Number(value).toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits }));
function realRunCard(data, project, state) {
  const declared = (data.records || []).filter((item) => item.projectId === project.id && item.kind === "product" && item.origin !== "RESALE");
  const defaultsOnly = declared.length > 0 && declared.every((item) => item.cbamMethod === "EU_DEFAULT");
  const snapshot = state.snapshots?.[0];
  const estimate = state.estimate;
  const review = state.review?.current ? state.review : null;
  const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
  const calc = progress.stages.find((stage) => stage.id === "07");
  const [chip, tone, top] = !snapshot ? ["尚未锁定", "locked", ""] : !snapshot.current ? ["输入已变化", "warn", "danger"] : !estimate ? ["待测算", "warn", ""]
    : state.approvalReturn?.current ? ["审批人已退回", "warn", "danger"] : review?.decision === "APPROVED" ? ["专家已签字", "", "green"] : review?.decision === "RETURNED" ? ["专家已退回", "warn", "danger"]
      : state.estimatePreparation ? ["待复核人处理", "warn", ""] : ["待制备专家提交", "warn", ""];
  const title = !snapshot ? "全年数据确认并选用后，锁定输入快照再测算" : !snapshot.current ? "数据在锁定后有变化，需要重新锁定和测算"
    : !estimate ? "快照已锁定，可以测算" : state.approvalReturn?.current ? `审批人退回：${state.approvalReturn.reason}` : review?.decision === "APPROVED" ? "测算已经 Lumino 专家复核签字" : review?.decision === "RETURNED" ? `专家退回：${review.comment}`
      : state.estimatePreparation ? `制备专家 ${state.estimatePreparation.preparedBy} 已提交，等待复核人处理` : "测算已完成，等待制备专家核对并提交复核";
  const desc = estimate ? `快照第 ${snapshot.revision} 版 · ${estimate.createdBy} 于 ${realWhen(estimate.createdAt)} 测算${review ? ` · ${review.reviewer} ${review.decision === "APPROVED" ? "签字" : "退回"} ${realWhen(review.createdAt)}` : ""}`
    : defaultsOnly ? "按具名确认的 CN、原产国、数量和欧盟默认值测算，无需设施实测用量。" : "测算只用已确认并选用于本年度的数据。";
  const blockers = calc.state === "OPEN" ? calc.tasks.map((item) => `<li><button type="button" class="cbam-run__blocker" ${item.canAct ? `data-customer-view="${safe(item.view)}" data-focus="${safe(item.focus || "")}"` : "disabled"}>
      <span class="cbam-run__dot is-danger" aria-hidden="true">!</span><span class="cbam-run__blocker-copy"><strong>${safe(item.title)}</strong><small>${safe(item.canAct ? item.detail : `由${item.who}处理`)}</small></span>
      <span class="cbam-run__diff"></span><span class="cbam-work__go">${item.canAct ? "去处理 →" : ""}</span></button></li>`).join("") : "";
  return `<section class="cbam-run ${top === "danger" ? "cbam-run--danger" : top === "green" ? "cbam-run--ok" : ""}" aria-label="当前计算版本">
    <div class="cbam-run__head"><div class="cbam-run__copy"><span class="cbam-run__meta"><small>当前计算版本</small><b>${snapshot ? `快照 v${snapshot.revision}` : "—"}</b>${statusChip(chip, tone)}</span>
      <strong>${safe(title)}</strong><span>${safe(desc)}</span></div></div>
    ${blockers ? `<ul class="cbam-run__blockers">${blockers}</ul>` : ""}</section>`;
}

function realResultsView(data, project, state, detail) {
  const facilities = new Map((data.records || []).filter((record) => record.kind === "facility").map((record) => [record.id, record.name]));
  const source = (row) => { if (row.method === "EU_DEFAULT") return `成品欧盟默认值 · ${row.country || "原产国待确认"}`;
    const kinds = [...new Set(row.precursors.map((line) => line.source))]; return kinds.length ? kinds.map((kind) => ({ EU_DEFAULT: "前体用欧盟默认值", VERIFIED_SUPPLIER: "前体用供应商核查声明" }[kind] || "前体来源待定")).join("、") : "无外购前体"; };
  const rows = (state.estimate?.products || []).map((row) => `<tr><td><strong>${safe(row.name)}</strong><small>CN ${safe(row.cnCode)} · ${safe(facilities.get(row.facilityRecordId) || "")}</small></td>
      <td>${row.output === null ? "—" : `${realNumber(row.output, 0)} t${row.method === "EU_DEFAULT" ? "（申报数量）" : ""}`}</td><td>${row.see === null ? statusChip("未计算", "warn") : `<strong>${realNumber(row.see, 3)}</strong>`}</td>
      <td><small>${row.see === null ? safe(row.issues.map((issue) => customerEstimateIssues[issue.code] || issue.code).join("；")) : safe(source(row))}</small></td>
      <td>${row.certificates === null || row.certificates === undefined ? "—" : realNumber(row.certificates, 3)}</td></tr>`).join("");
  const history = (state.estimateHistory || []).map((item, index) => `<li><div class="cbam-history__row"><b>v${safe(item.snapshotRevision)}</b>
      <span><strong>快照第 ${safe(item.snapshotRevision)} 版的测算</strong><small>${safe(realWhen(item.createdAt))} · ${safe(item.createdBy)}</small></span>
      ${statusChip(index === 0 ? (state.snapshots?.[0]?.current ? "当前" : "旧输入") : "已被替代", index === 0 && state.snapshots?.[0]?.current ? "" : "locked")}</div></li>`).join("");
  return `<div class="cbam-results" data-template="T5">${realRunCard(data, project, state)}
    ${state.snapshots?.[0] && !state.snapshots[0].current ? '<p class="estimate-review is-warn">下列数值来自旧输入快照，仅供追溯；当前范围须重新确认、锁定快照并测算。</p>' : ""}
    ${rows ? `<section class="ds-card real-results" aria-label="单位产品隐含排放"><header class="ds-card__head"><h2>单位产品隐含排放</h2><span>tCO₂e / 吨产品 · 钢铁、铝只计直接排放</span></header>
      <div class="plan-table"><table class="data-table"><thead><tr><th>产品</th><th>产量</th><th>隐含排放</th><th>依据</th><th>每吨需证书</th></tr></thead><tbody>${rows}</tbody></table></div></section>` : ""}
    <div class="cbam-results__bottom">
      <section class="cbam-history ds-card" aria-label="计算版本记录"><header class="ds-card__head"><h2>计算版本记录</h2><span>新计算生成新版本，不覆盖旧结果</span></header>
        <ul class="cbam-history__list">${history || '<li><p class="workbench-quiet">还没有测算。</p></li>'}</ul></section>
      <aside class="cbam-results__aside" aria-label="页面说明"><strong>这一页回答什么</strong><p>${state.snapshots?.[0]?.current ? "当前确认的数据下，每个产品每吨的隐含排放是多少、依据是什么。" : "上方数值是旧快照的历史测算，不能代表当前范围。"}正式结果需经 Lumino 专家复核签字后才进入交付包。</p></aside>
    </div>
    <details class="estimate-detail"${state.estimate ? "" : " open"}><summary>测算明细：前体数量、来源与说明</summary>${detail}</details></div>`;
}

function realCostView(data, project, state) {
  const scenarios = state.scenarios?.products || [];
  if (!state.estimate || !scenarios.length) return `<div class="cbam-results" data-template="T5">${realRunCard(data, project, state)}${systemStatePanel({ title: "尚无成本情景", reason: "测算完成后，这里把每个产品的结果与欧盟默认值放在一起比较，算出每吨和全年的证书成本差多少。", primary: { label: "查看计算结果", attrs: 'data-customer-tab="data-calculation:results"' } })}</div>`;
  const latest = (costs) => costs?.[costs.length - 1] || null;
  const cards = scenarios.map((row) => {
    const defaultApplied = row.method === "EU_DEFAULT";
    const actualApplied = row.method === "ACTUAL" || row.method === "LEGACY_ACTUAL" && Boolean(row.fullChain);
    const cols = [
      { name: "纯默认值", tag: defaultApplied ? "当前采用" : "参考口径", tone: defaultApplied ? "" : "locked", applied: defaultApplied, data: row.defaults,
        note: row.defaults.issue ? customerEstimateIssues[row.defaults.issue] || "默认值或免费配额待核对，暂不给成本" : "欧盟默认值（含加价）及同路线免费配额" },
      { name: "前体默认 + 成品实测", tag: defaultApplied ? "需要企业实测" : actualApplied ? "需切换方法重算" : "当前采用", tone: defaultApplied || actualApplied ? "warn" : "", data: defaultApplied || actualApplied ? null : row.current, applied: !defaultApplied && !actualApplied, note: defaultApplied ? "尚无成品实际值" : actualApplied ? "现有测算采用供应商实际值，不能冒充前体默认情景" : row.current.precursorDefaults ? `${row.current.precursorDefaults} 项前体用默认值` : "无前体默认值" },
      { name: "全链路实测", tag: actualApplied ? "当前采用" : row.fullChain ? "已具备" : "需供应商数据", tone: row.fullChain ? "" : "warn", data: row.fullChain, applied: actualApplied, note: row.fullChain ? "前体均有经核查声明" : "前体需要供应商经核查声明" },
    ];
    const base = latest(row.defaults.costs);
    const cell = (col, value, note = "", noteTone = "") => `<div class="cbam-scenario__cell ${col.applied ? "is-applied" : ""}" role="cell"><strong>${value}</strong>${note ? `<small class="${noteTone}">${safe(note)}</small>` : ""}</div>`;
    const yearCost = (data) => { const cost = latest(data?.costs); return cost && row.output ? cost.total ?? Number((data.certificates * cost.price * row.output).toFixed(2)) : null; };
    const baseYear = yearCost(row.defaults);
    const lines = [
      ["单位产品隐含排放", "tCO₂e / t", (col) => cell(col, col.data?.see === null || col.data?.see === undefined ? "—" : realNumber(col.data.see, 3), col.note, col.tone === "warn" ? "is-warn" : "")],
      ["每吨需证书", "张 / t（扣除免费配额）", (col) => cell(col, col.data?.certificates === null || col.data?.certificates === undefined ? "—" : realNumber(col.data.certificates, 3))],
      ["每吨证书成本", base ? `€ / t · ${base.quarter} 价格 €${realNumber(base.price)}` : "€ / t", (col) => cell(col, latest(col.data?.costs) ? `€${realNumber(latest(col.data.costs).perTonne)}` : "—")],
      ["按申报数量估算证书成本", row.output ? `× ${realNumber(row.output, 0)} t ${row.method && row.method !== "LEGACY_ACTUAL" ? "申报数量" : "产量"}` : "数量未知", (col, index) => {
        const value = yearCost(col.data);
        const delta = value !== null && baseYear !== null && index > 0 ? value - baseYear : null;
        return cell(col, value === null ? "—" : `€${realNumber(value)}`, index === 0 ? "基准" : delta === null ? "" : `较默认 ${delta <= 0 ? "−" : "+"}€${realNumber(Math.abs(delta))}`, delta !== null && delta <= 0 ? "is-ok" : "is-warn");
      }],
    ];
    return `<section class="cbam-scenario ds-card" aria-label="三情景对比"><header class="ds-card__head"><h2>三情景同口径对比 · ${safe(row.name)} · CN ${safe(row.cnCode)}</h2><span>${safe(row.country || "原产国待确认")} · ${row.output ? `${row.method && row.method !== "LEGACY_ACTUAL" ? "申报数量" : "产量"} ${realNumber(row.output, 0)} t` : "数量待确认"}</span></header>
      <div class="cbam-scenario__grid" role="table"><div class="cbam-scenario__corner" role="columnheader">口径</div>
        ${cols.map((col) => `<div class="cbam-scenario__colhead ${col.applied ? "is-applied" : ""}" role="columnheader"><strong>${safe(col.name)}</strong>${statusChip(col.tag, col.tone)}</div>`).join("")}
        ${lines.map(([label, unit, render]) => `<div class="cbam-scenario__label" role="rowheader"><span>${safe(label)}</span><small>${safe(unit)}</small></div>${cols.map((col, index) => render(col, index)).join("")}`).join("")}
      </div></section>`;
  }).join("");
  return `<div class="cbam-results" data-template="T5">${realRunCard(data, project, state)}${state.snapshots?.[0] && !state.snapshots[0].current ? '<p class="estimate-review is-warn">下列成本来自旧输入快照，仅供追溯；当前范围须重新确认、锁定快照并测算。</p>' : ""}${cards}
    <p class="cbam-scenario__note">证书成本按最近一个已公布季度的证书价格估算，已扣除免费配额，未扣除原产国已付碳价。默认值按各产品登记的原产国和欧盟当年数据；历史未登记原产国的测算仍按中国参考，需核对。申报用哪种数值以法规和核查要求为准，不能按成本挑选。内部测算，不构成报价或合规结论；正式结果以 Lumino 专家签字的交付包为准。</p></div>`;
}

// 材料与数据: progress by kind of data, where confirmed values go, and this page's next step.
const REAL_DATA_GROUPS = [
  ["产量", "计算分母", (code) => code === "PRODUCTION_T"],
  ["前体", "外购钢坯、卷材等", (code) => ["PRECURSOR_T", "PRECURSOR_SEE"].includes(code)],
  ["能源", "厂内燃料与外协用气", (code) => !["PRODUCTION_T", "PRECURSOR_T", "PRECURSOR_SEE"].includes(code)],
];
function realDataOverview(data, project) {
  const plans = customerPlanFiles(data, project).map((plan) => ({ ...plan, status: customerPlanStatus(data, plan) }));
  if (!plans.length) return "";
  const required = plans.filter((plan) => plan.record.dataItemCode !== "PRECURSOR_SEE");
  const ok = required.filter((plan) => plan.status[1] === "ok").length;
  const groups = REAL_DATA_GROUPS.map(([name, note, match]) => {
    const own = required.filter((plan) => match(plan.record.dataItemCode));
    const done = own.filter((plan) => plan.status[1] === "ok").length;
    const missing = own.filter((plan) => !plan.files).length;
    const waiting = own.length - done - missing;
    return `<div class="data-group${done === own.length && own.length ? " is-done" : ""}"><small>${safe(name)} · ${safe(note)}</small><strong>${done} / ${own.length}</strong>
      <span>${!own.length ? "无需收集" : done === own.length ? "已齐全" : [missing ? `${missing} 项缺材料` : "", waiting ? `${waiting} 项待确认` : ""].filter(Boolean).join(" · ")}</span></div>`;
  }).join("");
  const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
  const dataStage = progress.stages.find((stage) => stage.id === "06");
  const next = dataStage.state === "OPEN" ? dataStage.tasks.find((item) => item.canAct) || dataStage.tasks[0] : null;
  const state = realCbamState(data, project);
  return `<section class="data-overview ds-card" aria-label="本年度材料进度">
      <header class="ds-card__head"><h2>${safe(project.year)} 年度材料</h2><span>${ok} / ${required.length} 项已确认${plans.length > required.length ? " · 供应商排放声明为可选" : ""}</span></header>
      <div class="data-groups"><div class="data-group is-all"><small>全部</small><strong>${ok} / ${required.length}</strong><span>${ok === required.length ? "已齐全" : `${required.length - ok} 项未完成`}</span></div>${groups}</div>
      <ol class="data-flow"><li><b>1</b><div><strong>企业事实 · ${ok}/${required.length} 已确认</strong><small>Agent 读出的数值由具名人员确认，原文件不可修改</small></div></li>
        <li><b>2</b><div><strong>年度计算 · ${state?.snapshots?.[0] ? `快照第 ${state.snapshots[0].revision} 版${state.snapshots[0].current ? "" : "（输入已变化）"}` : "尚未锁定"}</strong><small>选用于本年度的数据锁定为快照后测算</small></div></li>
        <li><b>3</b><div><strong>交付包 · ${state?.review?.current && state.review.decision === "APPROVED" ? "专家已签字" : "待专家签字"}</strong><small>签字、审批后发给进口商</small></div></li></ol>
    </section>
    ${next ? `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">本页下一步</small><strong>${safe(next.title)}</strong><span>${safe(next.canAct ? next.detail : `由${next.who}处理`)}</span></div>
      ${next.canAct ? `<button class="button button--primary" type="button" data-customer-view="${safe(next.view)}" data-focus="${safe(next.focus || "")}">去处理 <span aria-hidden="true">→</span></button>` : ""}</section>` : ""}`;
}

// 设施与生产路线: per facility, precursor → process (and outsourced steps) → product.
function realCurrentProductResults(cbam, productId, facilityId = null) {
  if (!cbam?.snapshots?.[0]?.current || !cbam.estimate) return [];
  return (cbam.estimate.products || []).filter((row) => row.productRecordId === productId
    && (facilityId === null || row.facilityRecordId === facilityId));
}

function realFacilityOutcome(cbam, links, facilityId) {
  const related = links.filter((link) => link.facilityId === facilityId);
  const measured = related.map((link) => realCurrentProductResults(cbam, link.productId, facilityId)[0])
    .filter((row) => row && Number.isFinite(row.see) && Number.isFinite(row.output) && Number.isFinite(row.ownDirect));
  return { count: measured.length, total: related.length,
    output: measured.reduce((sum, row) => sum + row.output, 0),
    direct: measured.reduce((sum, row) => sum + row.ownDirect * row.output, 0) };
}

function realFacilityRoutes(records, cbam = null, canEdit = false) {
  const products = records.filter((record) => record.kind === "product");
  const links = records.filter((record) => record.kind === "production_link");
  return records.filter((record) => record.kind === "facility").map((facility) => {
    const canAdd = canEdit && products.some((product) => product.origin !== "RESALE" && product.cbamMethod !== "EU_DEFAULT"
      && !links.some((link) => link.facilityId === facility.id && link.productId === product.id));
    const routes = links.filter((link) => link.facilityId === facility.id).map((link) => {
      const product = products.find((item) => item.id === link.productId);
      const result = realCurrentProductResults(cbam, link.productId, facility.id)[0];
      const attributed = result?.see !== null && Number.isFinite(result?.ownDirect) && Number.isFinite(result?.output)
        ? realNumber(result.ownDirect * result.output) : null;
      const precursors = (product?.precursors || []).map((item) => `${item.sourcing === "OWN" ? "自产" : item.supplier || "外购"} · CN ${item.cnCode}`).join("、") || (product?.origin === "RESALE" ? "外购转售" : "前体待补充");
      const outsourced = Array.isArray(link.outsourced) ? (link.outsourced.length ? link.outsourced.map(customerStepLabel).join("、") : "无外协") : "外协未说明";
      return `<li class="route-row"><span class="route-node">${safe(precursors)}</span><span class="route-arrow" aria-hidden="true">→</span>
        <span class="route-node is-proc">${safe(link.processSummary || "工序未登记")}<small>外协：${safe(outsourced)}</small></span><span class="route-arrow" aria-hidden="true">→</span>
        <span class="route-node is-prod">${safe(product?.name || "产品")}<small>CN ${safe(product?.cnCode || "")}</small>${attributed === null ? "" : `<small>本关系已计入直接排放 ${attributed} tCO₂e</small>`}
          ${canEdit ? `<button class="text-button route-row__edit" type="button" data-route-link-edit="${safe(link.id)}" aria-label="修改${safe(product?.name || "产品")}在${safe(facility.name)}的生产路线">修改这条路线 →</button>` : ""}</span></li>`;
    }).join("");
    return `<article class="route-facility"><header><strong>${safe(facility.name)}</strong><small>${safe(facility.location || "")}</small>${statusChip(routes ? "在本年度范围内" : "未关联产品", routes ? "" : "locked")}${canAdd ? `<button class="text-button route-facility__add" type="button" data-route-add="${safe(facility.id)}" aria-label="为${safe(facility.name)}新增生产关系">＋ 新增生产关系</button>` : ""}</header>
      <ul class="route-list">${routes || '<li><p class="workbench-quiet">这座设施还没有关联产品，不在本年度范围内。</p></li>'}</ul></article>`;
  }).join("");
}

// 导入与变更记录: source files, candidate decisions and named scope versions.
function realScopeHistory(data, project) {
  const scope = (data.scope?.states || []).find((item) => item.projectId === project.id);
  const confirmations = scope?.history || (scope?.confirmation ? [scope.confirmation] : []);
  const candidates = (data.scope?.candidates || []).filter((item) => item.projectId === project.id);
  const scopeRequests = new Set((data.records || []).filter((item) => item.projectId === project.id && item.kind === "material_request" && item.dataItemCode === "SCOPE_DOCUMENTS").map((item) => item.id));
  const files = (data.evidence || []).filter((item) => scopeRequests.has(item.materialRequestId));
  const changeLabels = {
    "portal.project.record.create": "新增范围记录",
    "portal.project.record.update": "修改范围记录",
    "portal.expert.scope.record.update": "专家修订范围记录",
    "portal.project.products.add": "批量加入产品",
    "portal.project.masters.reuse": "带入企业主档",
    "portal.project.master.adopt": "采用主档新版本",
  };
  const kindLabels = { product: "产品", facility: "生产设施", production_link: "生产关系" };
  const extractions = new Map((data.usage?.extractions || []).map((item) => [item.evidenceId, item]));
  const fileState = (item) => {
    if (item.scanStatus === "FAILED") return "安全检查失败";
    if (item.scanStatus !== "CLEAN") return "安全检查中";
    if (item.parseStatus === "FAILED") return "文件解析失败";
    if (item.parseStatus !== "SUCCEEDED") return "文件解析中";
    if (!data.capabilities?.agentExtraction) return "已保存，识别未开启";
    return ({ SUCCEEDED: "已提取候选", NEEDS_MANUAL_REVIEW: "需人工核对", FAILED: "识别失败", QUEUED: "识别中", RUNNING: "识别中" })[extractions.get(item.id)?.status] || "等待识别";
  };
  const rows = [
    ...(data.scopeChanges || []).filter((item) => item.projectId === project.id).map((item) => ({
      at: item.at, title: `${changeLabels[item.action] || "范围修订"}${item.kind ? ` · ${kindLabels[item.kind] || ""}` : ""}`,
      detail: `${item.actor} 修订 · 原因：${item.reason}`, state: "已记录",
    })),
    ...confirmations.map((item) => ({ at: item.confirmedAt, title: `年度范围第 ${item.revision} 版确认`, detail: `${item.confirmedBy} 具名确认${item.note ? ` · ${item.note}` : ""}`, state: item.current === false ? "历史版本" : "当前版本" })),
    ...candidates.map((item) => ({ at: item.decidedAt || item.updatedAt || item.createdAt, title: `${({ PRODUCT: "产品", PRECURSOR: "前体", OUTSOURCED_STEP: "外协工序" })[item.kind] || "范围"}候选 · ${item.proposal?.name || "待核对"}`,
      detail: `${item.filename ? `来自 ${item.filename}` : "来源文件待核对"}${item.decidedBy ? ` · ${item.decidedBy} 处理` : ""}`, state: ({ READY_FOR_REVIEW: "待核对", ACCEPTED: "已采用", REJECTED: "未采用" })[item.status] || "处理中", action: item.status === "READY_FOR_REVIEW" })),
    ...files.map((item) => ({ at: item.createdAt, title: `原件 · ${item.filename}`, detail: "上传资料只作为候选来源；采用后才改变年度范围。", state: fileState(item) })),
  ].filter((item) => item.at).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!rows.length) return "";
  return `<section class="panel prod-history"><div class="panel-head"><div><h2>资料与范围版本</h2><small>按时间查看修订原因、原件处理、候选决定和具名范围确认；这里保留历史，不把上传视为已采用。</small></div></div>
    <ol class="prod-history-list">${rows.map((item) => `<li><time datetime="${safe(item.at)}">${safe(new Date(item.at).toLocaleString("zh-CN", { hour12: false }))}</time><div><strong>${safe(item.title)}</strong><small>${safe(item.detail)}</small></div><div>${statusChip(item.state, ["当前版本", "已采用"].includes(item.state) ? "" : "warn")}${item.action ? '<button class="text-button" type="button" data-customer-tab="products:products" data-focus="#customerScopeTitle">去核对 →</button>' : ""}</div></li>`).join("")}</ol></section>`;
}
