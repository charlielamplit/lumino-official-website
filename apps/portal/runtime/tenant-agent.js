"use strict";

// The Agent dialog for real enterprise accounts. Same layout as the demo runtime, but
// every stage, item, source and log line comes from the enterprise's saved data. The
// Agent proposes; people confirm on the pages. Nothing here writes data.
(function () {
  const GUIDE = {
    "00": { goal: "登记法定主体和生产设施。", inputs: ["营业执照", "排污许可证或厂区资料"], outputs: ["企业与设施主档"], checks: ["企业管理员确认主档"], view: "setup" },
    "01": { goal: "确认出口产品落在 CBAM 范围内，开通服务。", inputs: ["近期出口报关单"], outputs: ["适用性结论"], checks: ["签约开通"], view: "cbam" },
    "02": { goal: "建立本年度项目：年度、产品候选、设施和团队。", inputs: ["发运台账", "出口报关单"], outputs: ["年度项目"], checks: ["企业管理员创建项目"], view: "setup" },
    "03": { goal: "确定本年度纳入的产品、CN 编码、设施、前体和外协工序。", inputs: ["出口报关单、发运台账、产品清单", "物料清单（BOM）、采购发票", "外发加工单"],
      outputs: ["产品、前体、外协的 Agent 候选", "年度范围（具名确认的版本）"], checks: ["逐条采用或不采用候选", "项目协调人确认年度范围"], view: "products" },
    "04": { goal: "Lumino 编制监测计划，客户审阅签收。", inputs: ["已确认的年度范围"], outputs: ["监测计划"], checks: ["客户签收"], view: "cbam" },
    "05": { goal: "为每份材料指定负责人，邀请供应商。", inputs: ["监测计划"], outputs: ["成员与供应商邀请"], checks: ["企业管理员发出邀请"], view: "cbam" },
    "06": { goal: "收集本季度材料，识别用量，处理缺口。", inputs: ["能源账单、仪表读数、用量台账", "生产记录、报关单", "采购发票、入库单、领料单", "供应商排放声明与核查报告"],
      outputs: ["待归类资料的归属建议", "带出处的用量候选", "本年度选用的数据"], checks: ["确认归类", "逐条确认用量", "选择用于本年度的数据"], view: "cbam" },
    "07": { goal: "锁定输入快照，做内部测算，等待专家复核。", inputs: ["已确认并选用的数据"], outputs: ["输入快照", "内部测算"], checks: ["项目协调人锁定快照", "Lumino 专家复核"], view: "data-calculation" },
    "08": { goal: "检查完整性，审批后交给进口商。", inputs: ["已复核的计算"], outputs: ["季度数据包"], checks: ["内部审批人批准"], view: "cbam-deliverables" },
    "09": { goal: "汇总全年，配合第三方核查，封存。", inputs: ["四个季度的数据与计算"], outputs: ["年度报告", "核查资料包、核查发现与报告"], checks: ["核查机构出具结论", "客户锁定年度"], view: "cbam-deliverables" },
  };
  const STATE_CHIP = { DONE: ["已完成", ""], OPEN: ["待处理", "warn"], WAITING: ["等待前一步", "locked"], OFFLINE: ["线下进行", "locked"] };
  const LOG_LABELS = {
    FILING: "判断资料归属", SCOPE: "读取范围资料", USAGE: "识别用量", SHIPMENT: "读取发运",
    "scope.candidate.accept": "采用 Agent 候选", "scope.candidate.reject": "不采用 Agent 候选", "scope.confirm": "确认年度范围", "evidence.file": "确认资料归类",
    "candidate.confirm": "确认用量", "candidate.reject": "退回用量", "candidate.return": "退回用量", "cbam.snapshot.create": "锁定输入快照", "cbam.estimate.create": "内部测算",
  };
  const JOB_STATUS = { QUEUED: "排队中", RUNNING: "进行中", SUCCEEDED: "完成", NEEDS_MANUAL_REVIEW: "无法可靠识别，交人工", FAILED: "失败" };
  const ui = { open: false, stageId: null, tab: "chg", chat: [] };

  const data = () => (typeof customerPortalData === "undefined" ? null : customerPortalData);
  const project = () => (typeof customerProject === "function" ? customerProject() : null);
  const esc = (value) => (typeof safe === "function" ? safe(value) : String(value ?? ""));
  const when = (value) => (value ? new Date(value).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
  const where = (locator = {}) => [locator.sheet, locator.page ? `第 ${locator.page} 页` : "", locator.line ? `第 ${locator.line} 行` : ""].filter(Boolean).join(" ");
  const itemLabel = (code) => (code === "SCOPE_DOCUMENTS" ? "年度范围资料" : code === "UNFILED_DOCUMENTS" ? "待归类资料" : typeof customerItemLabel === "function" ? customerItemLabel(code) : code);

  // What the Agent has put in front of people for this stage, from saved data only.
  function pending(stageId) {
    const d = data();
    const p = project();
    if (!d || !p) return [];
    const files = new Map((d.evidence || []).map((item) => [item.id, item.filename]));
    if (stageId === "03") {
      return (d.scope?.candidates || []).filter((item) => item.projectId === p.id && item.status === "READY_FOR_REVIEW").map((item) => ({
        label: `${(typeof customerScopeKinds !== "undefined" && customerScopeKinds[item.kind]) || item.kind}：${item.proposal.name}`, file: item.filename,
        sources: Object.values(item.sourceLocators || {}), view: "products" }));
    }
    if (stageId === "06") {
      const filing = (d.filing?.candidates || []).filter((item) => item.projectId === p.id && item.ordinal === 1).map((item) => ({
        label: `归类：${itemLabel(item.proposal.dataItemCode)}`, file: files.get(item.evidenceId), sources: Object.values(item.sourceLocators || {}), view: "cbam" }));
      const usage = (d.usage?.candidates || []).filter((item) => item.projectId === p.id).map((item) => ({
        label: `用量：${itemLabel(item.dataItemCode)} ${item.rawValue} ${item.rawUnit} · ${item.facilityName}`, file: item.filename,
        // In the page's order: the value, its unit, the period, then what it is.
        sources: ["quantity", "unit", "period", "metric", "material", "document", "supplier", "product"].map((key) => item.sourceLocators?.[key])
          .filter((locator) => locator && locator.quote), view: "data-calculation",
        focus: "[data-usage-pending]", candidate: item }));
      return [...filing, ...usage];
    }
    return [];
  }

  function products(stageId) {
    const d = data();
    const p = project();
    if (!d || !p) return "";
    if (stageId === "03") {
      const rows = (d.scope?.candidates || []).filter((item) => item.projectId === p.id).map((item) => [item.proposal.name, (typeof customerScopeKinds !== "undefined" && customerScopeKinds[item.kind]) || item.kind,
        { READY_FOR_REVIEW: "待处理", ACCEPTED: "已采用", REJECTED: "不采用" }[item.status] || item.status]);
      const scope = (d.scope?.states || []).find((item) => item.projectId === p.id);
      const confirmed = scope?.confirmation ? `第 ${scope.confirmation.revision} 版${scope.confirmation.current ? "已确认" : "确认后有改动"}` : "尚未确认";
      return table("范围候选", ["名称", "类别", "状态"], rows, `年度范围：${confirmed}`);
    }
    if (stageId === "06") {
      const facts = (d.usage?.facts || []).filter((item) => (d.records || []).some((record) => record.id === item.facilityRecordId && record.projectId === p.id));
      const rows = facts.map((item) => [`${itemLabel(item.dataItemCode)} · ${item.facilityName}`, `${item.rawValue} ${item.rawUnit}`, `${item.periodStart} 至 ${item.periodEnd}`]);
      return table("已确认的用量", ["数据", "数值", "期间"], rows);
    }
    if (stageId === "07") {
      const state = (d.cbam || []).find((item) => item.projectId === p.id);
      const rows = (state?.estimate?.products || []).map((item) => [item.name || item.cnCode || "产品", item.see === null || item.see === undefined ? "不出数" : `${item.see} tCO₂e/t`, (item.issues || []).length ? `${item.issues.length} 个问题` : "—"]);
      return table("内部测算", ["产品", "单位产品排放", "说明"], rows, state?.snapshots?.[0] ? `输入快照第 ${state.snapshots[0].revision} 版` : "尚未锁定快照");
    }
    if (stageId === "04") {
      const plan = (d.monitoringPlan || []).find((item) => item.projectId === p.id)?.published;
      if (!plan) return '<p class="rt-right__hint">Lumino 正在起草监测计划。</p>';
      const items = plan.content.sections.find((section) => section.id === "data")?.items || [];
      return table("监测计划 · 你需要提供的材料", ["设施", "材料", "负责人"], items.map((item) => [item.facilityName, item.title, item.owner || "待指定"]),
        `第 ${plan.revision} 版 · ${{ PUBLISHED: "待签收", CHANGES_REQUESTED: "已要求修改", SIGNED: "已签收" }[plan.status] || plan.status}`);
    }
    if (stageId === "08") {
      const state = (d.cbam || []).find((item) => item.projectId === p.id);
      const rows = [
        ["专家签字", state?.review?.current && state.review.decision === "APPROVED" ? `${state.review.reviewer} 已签字` : "等待"],
        ["内部审批", state?.approval?.current ? `${state.approval.approvedBy} 已批准` : "等待"],
        ...((state?.approval?.dispatches || []).map((row) => ["发给进口商", `${row.sentOn} · ${row.importer}`])),
      ];
      return table("交付包", ["环节", "状态"], rows);
    }
    if (stageId === "09") {
      const current = (d.verification || []).find((item) => item.projectId === p.id)?.case;
      if (!current) return '<p class="rt-right__hint">专家签字后由 Lumino 发起第三方核查。</p>';
      return table("第三方核查发现", ["编号", "内容", "状态"], current.findings.map((item) => [item.ref, item.text, { OPEN: "待回复", ANSWERED: "已回复", CLOSED: "已关闭" }[item.status] || item.status]),
        current.status === "CLOSED" ? `结论：${{ VERIFIED: "通过", VERIFIED_WITH_COMMENTS: "通过（附意见）", NOT_VERIFIED: "未通过" }[current.conclusion]} · 报告 ${current.reportRef}` : `核查进行中 · ${current.verifier}`);
    }
    return `<p class="rt-right__hint">这一阶段在系统中还没有产物。</p>`;
  }

  // A value the Agent read, confirmed or returned right here in the person's own name, through
  // the same call and the same "以你的名义" question as on the page. Values that need a
  // precursor or a verification report chosen, or that overlap confirmed data, go to the page.
  function candidateCard(item) {
    const c = item.candidate;
    const d = data();
    const roles = d?.user?.roles || [];
    const sealed = Boolean(project()?.sealedAt);
    const canConfirm = !sealed && roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canReject = !sealed && (canConfirm || roles.includes("customer_contrib"));
    const items = typeof customerDataItems !== "undefined" ? customerDataItems : {};
    const conflicts = c.conflictingFactIds || [];
    const onPage = items[c.dataItemCode]?.perPrecursor || items[c.dataItemCode]?.verified || conflicts.length > 1 || c.outdated
      || (c.dataItemCode === "PRODUCTION_T" && !c.productRecordId);
    const notes = [c.outdated ? "原文件已有更正版" : "", c.flags?.includes("OCR_TEXT") ? "识别自扫描件，请对照原件核对" : "",
      c.flags?.includes("FACILITY_NOT_STATED") ? "文件未写明设施名称" : "", conflicts.length === 1 ? "该期间已有确认的数据，确认即作为更正" : "",
      c.flags?.includes("UNIT_UNCONFIRMED") ? `原文单位「${c.rawUnit}」不是标准立方米，请在“修改数值”中选择单位` : "",
      onPage && !c.outdated ? (c.dataItemCode === "PRODUCTION_T" ? "原文产品名对不上，请在页面选择产品" : "需要在页面选择前体或核查报告") : ""].filter(Boolean);
    const attrs = `data-candidate-id="${esc(c.id)}" data-candidate-revision="${esc(c.revision)}"`;
    const volume = !onPage && canConfirm && items[c.dataItemCode]?.gasVolume && typeof customerVolumeReferences !== "undefined"
      ? `<label class="rt-chg-card__field">气体计量温度（以表具或账单为准）<select data-volume-reference><option value="">不清楚</option>${Object.entries(customerVolumeReferences).map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join("")}</select></label>` : "";
    const actions = [
      !onPage && canConfirm ? `<button type="button" class="button button--primary button--sm" data-candidate-decision="confirm" ${attrs} ${conflicts.length ? `data-replaces-fact="${esc(conflicts[0])}"` : ""}>${conflicts.length ? "以我的名义作为更正确认" : "以我的名义确认"}</button>` : "",
      canReject ? `<button type="button" class="button button--secondary button--sm" data-candidate-decision="reject" ${attrs}>退回</button>` : "",
      `<button type="button" class="text-button" data-tenant-agent="go" data-view="${esc(item.view)}" data-focus="${esc(item.focus || "")}">在页面查看 →</button>`].join("");
    return `<div class="rt-chg-card" data-candidate-card><div class="rt-chg-card__head"><strong>${esc(item.label)}</strong><small>${esc(item.file || "")}${c.periodStart ? ` · ${esc(c.periodStart)} 至 ${esc(c.periodEnd)}` : ""}</small></div>
      ${item.sources.length ? `<ul class="rt-chg-card__src">${item.sources.slice(0, 4).map((locator) => `<li>${esc(where(locator))}「${esc(locator.quote)}」</li>`).join("")}</ul>` : ""}
      ${notes.length ? `<p class="rt-chg-card__note">${esc(notes.join("；"))}</p>` : ""}${volume}
      ${!onPage && canConfirm && !c.sourceLocators?.allocation && typeof customerCandidateEdit === "function" ? customerCandidateEdit(c, { open: c.flags?.includes("UNIT_UNCONFIRMED") }) : ""}
      <div class="rt-chg-card__actions">${actions}</div></div>`;
  }

  function table(title, cols, rows, note = "") {
    const grid = `repeat(${cols.length}, minmax(0, 1fr))`;
    return `<div class="rt-art__head"><strong>${esc(title)}</strong>${note ? `<small>${esc(note)}</small>` : ""}</div>
      <div class="rt-art"><div class="rt-art__cols" style="grid-template-columns:${grid}">${cols.map((col) => `<span>${esc(col)}</span>`).join("")}</div>
      ${rows.length ? rows.map((row) => `<div class="rt-art__row" style="grid-template-columns:${grid}">${row.map((cell) => `<span>${esc(cell)}</span>`).join("")}</div>`).join("") : '<p class="rt-right__hint">暂无。</p>'}</div>`;
  }

  function right(stageId) {
    const items = pending(stageId);
    const log = (data()?.agentLog || []).filter((entry) => !entry.projectId || entry.projectId === project()?.id);
    const tabs = [["art", "产物", null], ["chg", "待确认明细", items.length || null], ["src", "依据", items.filter((item) => item.sources.length).length || null], ["log", "日志", null]];
    let body;
    if (ui.tab === "art") body = products(stageId);
    else if (ui.tab === "chg") {
      // The items behind "现在的情况", one by one; a long list is cut and handled on the page.
      const shown = items.slice(0, 8);
      body = `<p class="rt-right__hint">“现在的情况”中待确认事项的逐条明细。Agent 不直接写入：读出的数值请对照原文核对，在这里确认或退回，记录为你本人的操作；需要选前体或核查报告的，到页面处理。</p>
        ${items.length > shown.length ? `<p class="rt-right__hint">另有 ${items.length - shown.length} 条，可在页面上批量处理。<button type="button" class="text-button" data-tenant-agent="go" data-view="${esc(items[0].view)}">去页面 →</button></p>` : ""}
        <div class="rt-chg">${shown.map((item) => item.candidate ? candidateCard(item) : `<span class="rt-chg-row"><span>${esc(item.label)}<small>${esc(item.file || "")}</small></span>
          <button type="button" class="text-button" data-tenant-agent="go" data-view="${esc(item.view)}">去确认 →</button></span>`).join("") || '<p class="rt-right__hint">这一阶段没有待确认的事项。</p>'}</div>`;
    } else if (ui.tab === "src") {
      body = `<div class="rt-src">${items.filter((item) => item.sources.length).map((item) => `<span class="rt-src-row"><span class="rt-src-row__icon" aria-hidden="true">▢</span>
        <span><strong>${esc(item.label)}</strong><small>${esc(item.file || "")}</small>${item.sources.slice(0, 4).map((locator) => `<small>${esc(where(locator))}：“${esc(locator.quote)}”</small>`).join("")}</span></span>`).join("")
        || '<p class="rt-right__hint">没有待确认事项的原文依据。</p>'}</div>`;
    } else {
      body = `<div class="rt-log">${log.map((entry) => entry.by === "AGENT"
        ? `<span class="rt-log-row"><b>Agent</b><span>${esc(LOG_LABELS[entry.action])} · ${esc(entry.filename)} · ${esc(JOB_STATUS[entry.status] || entry.status)}<small>${esc(when(entry.at))}</small></span></span>`
        : `<span class="rt-log-row"><b>${esc(entry.actor)}</b><span>${esc(LOG_LABELS[entry.action] || entry.action)}${entry.item ? ` · ${esc(itemLabel(entry.item))}` : ""}${entry.revision ? ` · 第 ${esc(entry.revision)} 版` : ""}<small>${esc(when(entry.at))}</small></span></span>`).join("")
        || '<span class="rt-log-row"><b>就绪</b><span>还没有记录</span></span>'}</div>
        <div class="rt-wont"><strong>Agent 不会自作主张</strong>归类、确认数值、选用、锁定快照、签收计划、批准交付，只有你点“执行”并确认后，Agent 才以你的名义提交；专家复核和第三方核查只能由相应人员完成。</div>`;
    }
    return `<aside class="rt-right"><div class="rt-tabs" role="tablist">${tabs.map(([id, label, badge]) => `<button type="button" role="tab" aria-selected="${ui.tab === id}" class="${ui.tab === id ? "is-on" : ""}" data-tenant-agent="tab" data-tab="${id}">${esc(label)}${badge ? `<span class="rt-tab-badge">${esc(badge)}</span>` : ""}</button>`).join("")}</div>
      <div class="rt-right__body" role="tabpanel">${body}</div></aside>`;
  }

  function render() {
    const layer = document.getElementById("agentRuntimeLayer");
    const d = data();
    const p = project();
    if (!layer) return;
    if (!ui.open || !d || !p) { layer.hidden = true; layer.innerHTML = ""; return; }
    const progress = window.LuminoCbamProgress.cbamProgress(d, p.id);
    const stage = progress.stages.find((item) => item.id === ui.stageId) || progress.stages.find((item) => item.id === progress.next?.stageId) || progress.stages[0];
    ui.stageId = stage.id;
    const guide = GUIDE[stage.id];
    const [chip, tone] = STATE_CHIP[stage.state];
    const groups = [["开通期 · 只做一次", ["00", "01", "02", "03", "04", "05"]], ["季度循环 · 每季度", ["06", "07", "08"]], ["年度 · 每年一次", ["09"]]];
    const left = groups.map(([title, ids]) => `<div class="rt-pb-group"><small>${esc(title)}</small>${progress.stages.filter((item) => ids.includes(item.id)).map((item) => `
      <button type="button" class="rt-pb-item${item.id === stage.id ? " is-on" : ""}${item.state === "DONE" ? " is-done" : ""}" data-tenant-agent="stage" data-stage="${item.id}">
        <span class="rt-pb-item__mark" aria-hidden="true">${item.state === "DONE" ? "✓" : esc(Number(item.id))}</span><strong>${esc(item.title)}</strong><small>${esc(STATE_CHIP[item.state][0])}</small></button>`).join("")}</div>`).join("");
    const tasks = stage.tasks.map((item) => `<li><span><strong>${esc(item.title)}</strong><small>${esc(item.detail)}</small></span>
      ${progress.next?.canAct !== false ? `<button type="button" class="button button--secondary button--sm" data-tenant-agent="go" data-view="${esc(item.view)}" data-focus="${esc(item.focus || "")}">去处理</button>` : ""}</li>`).join("");
    const center = `<div class="rt-pb-card"><small>阶段 ${esc(stage.id)} · ${esc(stage.owner)}</small><strong>${esc(stage.title)}</strong><span>${esc(guide.goal)}</span>
        <div class="rt-pb-facts"><div><small>需要的输入</small>${guide.inputs.map((t) => `<span>· ${esc(t)}</span>`).join("")}</div>
          <div><small>会产出</small>${guide.outputs.map((t) => `<span>· ${esc(t)}</span>`).join("")}</div>
          <div><small>需要人确认</small>${guide.checks.map((t) => `<span>· ${esc(t)}</span>`).join("")}</div></div></div>
      <section class="tenant-agent-now"><h3>现在的情况</h3>${tasks ? "" : `<p>${esc(stage.summary)}</p>`}
        ${stage.state === "OFFLINE" ? "<p>这一阶段暂由 Lumino 在系统外完成，完成后会在这里更新。</p>" : tasks ? `<ul class="tenant-agent-tasks">${tasks}</ul>` : ""}
        <button type="button" class="button button--primary" data-tenant-agent="go" data-view="${esc(guide.view)}">在页面上处理</button></section>
      ${doable().length ? `<section class="tenant-agent-now tenant-agent-do"><h3>Agent 可以替你做</h3><p>每一项都会先请你确认，并以你的名义记录。</p>
        <ul class="tenant-agent-tasks">${doable().map((item, index) => `<li><span><strong>${esc(item.label)}</strong><small>${esc(item.note)}</small></span>
          <button type="button" class="button button--primary button--sm" data-tenant-agent="act" data-index="${index}">执行</button></li>`).join("")}</ul></section>` : ""}
`;
    // Questions answered from the enterprise's own data only; no model is asked.
    const thread = ui.chat.map((turn) => `<div class="tenant-agent-turn"><p class="tenant-agent-q">${esc(turn.q)}</p><div class="tenant-agent-a">
        ${turn.a.lines.map((line) => `<p>${esc(line)}</p>`).join("")}${turn.a.source ? `<small>${esc(turn.a.source)}</small>` : ""}
        ${(turn.a.actions || []).length || (turn.a.suggestions || []).length ? `<div class="tenant-agent-actions">${(turn.a.actions || []).map((action) => `<button type="button" class="button button--secondary button--sm" data-tenant-agent="go" data-view="${esc(action.view)}">${esc(action.label)}</button>`).join("")}
          ${(turn.a.suggestions || []).map((q) => `<button type="button" class="text-button" data-tenant-agent="ask" data-question="${esc(q)}">${esc(q)}</button>`).join("")}</div>` : ""}</div></div>`).join("");
    const chips = (window.LuminoCbamAnswers?.SUGGESTED || []).map((q) => `<button type="button" class="tenant-agent-chip" data-tenant-agent="ask" data-question="${esc(q)}">${esc(q)}</button>`).join("");
    const ask = `<div class="tenant-agent-ask-box">${thread ? `<div class="tenant-agent-thread" aria-live="polite">${thread}</div>` : ""}<div class="tenant-agent-chips">${chips}</div>
      <form class="tenant-agent-ask" data-tenant-agent-form><input type="text" name="q" maxlength="200" autocomplete="off" placeholder="问：下一步做什么？还缺什么？某产品为什么没有结果？" aria-label="向 Agent 提问">
        <button type="submit" class="button button--secondary">发送</button></form>
      <small class="tenant-agent-note">${d.capabilities?.agentAsk ? "常见问题按本企业数据直接回答；其他问题交给模型，模型只看到本企业的进度与测算摘要，回答需你核对。" : "只根据本企业已保存的数据回答，不调用外部模型；企业开通 Agent 后可开放提问。"}</small></div>`;
    layer.hidden = false;
    layer.className = `agent-runtime-layer is-modal${ui.pane === "right" ? " is-mobile-right" : ""}`;
    // On a narrow screen the three columns become a stage picker and a switch between the
    // situation and the items to confirm, which are confirmed there.
    const waiting = pending(stage.id).length;
    const mobileBar = `<div class="rt-mobile-bar"><label><span>阶段</span><select data-tenant-agent-stage aria-label="选择阶段">${progress.stages.map((item) => `<option value="${esc(item.id)}"${item.id === stage.id ? " selected" : ""}>${esc(item.id)} · ${esc(item.title)} · ${esc(STATE_CHIP[item.state][0])}</option>`).join("")}</select></label>
      <span class="rt-mobile-views" role="radiogroup" aria-label="Agent 面板">${[["center", "现在的情况"], ["right", waiting ? `待确认 ${waiting}` : "产物与依据"]].map(([id, label]) => `<button type="button" role="radio" aria-checked="${(ui.pane || "center") === id}" class="${(ui.pane || "center") === id ? "is-on" : ""}" data-tenant-agent="pane" data-pane="${id}">${esc(label)}</button>`).join("")}</span></div>`;
    layer.innerHTML = `<button type="button" class="rt-backdrop" data-tenant-agent="close" aria-label="关闭 Agent"></button>
      <div class="rt-dialog" role="dialog" aria-modal="true" aria-label="Lumino Agent">
        <header class="rt-head"><span class="rt-head__mark" aria-hidden="true">✦</span><strong class="rt-head__brand">Lumino Agent</strong><span class="rt-head__sep" aria-hidden="true"></span>
          <strong class="rt-head__title">${esc(stage.id)} · ${esc(stage.title)}</strong><span class="status-chip ${tone}">${esc(chip)}</span>
          <span class="rt-head__context">${esc(d.tenant.name)} · ${esc(p.year)} 年度项目</span><span class="rt-spacer"></span>
          <button type="button" class="rt-close" data-tenant-agent="close" aria-label="关闭">×</button></header>
        ${mobileBar}<div class="rt-grid"><aside class="rt-left">${left}</aside><div class="rt-center"><div class="rt-body">${center}</div>${ask}</div>${right(stage.id)}</div>
      </div>`;
    layer.querySelector(".rt-close")?.focus();
  }

  // Known questions are answered by rule from the enterprise's data; others go to the model
  // when the enterprise's Agent is switched on (api ask_agent), with its own data only.
  async function ask(question) {
    const q = String(question || "").trim();
    if (!q || !window.LuminoCbamAnswers) return;
    const d = data();
    const p = project();
    const a = window.LuminoCbamAnswers.answer(d, p.id, q, { progress: window.LuminoCbamProgress.cbamProgress(d, p.id),
      issueLabel: (code) => (typeof customerEstimateIssues !== "undefined" && customerEstimateIssues[code]) || code, itemLabel });
    const useModel = a.unknown && d.capabilities?.agentAsk;
    const turn = { q, a: useModel ? { lines: ["正在查看你们的进度和数据……"], actions: [], source: "" } : a };
    ui.chat = [...ui.chat, turn].slice(-6);
    showThread();
    if (!useModel) return;
    try {
      const history = ui.chat.slice(0, -1).flatMap((item) => [{ me: true, text: item.q }, { me: false, text: item.a.lines.join("\n") }]);
      const result = await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey), method: "POST",
        body: { operation: "ask_agent", question: q, projectId: p.id, history } });
      turn.a = result.mode === "model"
        ? { lines: String(result.answer).split(/\n+/).filter(Boolean), actions: [], source: "Lumino Agent · 模型回答，依据本企业的进度与测算摘要；请核对后再行动。" }
        : a;
    } catch (error) {
      turn.a = { lines: ["模型暂时没有回答，请稍后再试。", ...a.lines.slice(0, 1)], actions: [], source: error.message || "" };
    }
    showThread();
  }
  function showThread() {
    render();
    document.querySelector(".tenant-agent-thread")?.lastElementChild?.scrollIntoView({ block: "nearest" });
    document.querySelector("[data-tenant-agent-form] input")?.focus();
  }

  // What the Agent can do for this person now: the same buttons the pages show, so the
  // page's own confirmation ("以你的名义……") and permissions apply.
  const DOABLE = [
    ["[data-filing-all]", "按 Agent 建议全部归类", "确认后 Agent 开始读出用量"],
    ["[data-candidate-all]", "确认全部待确认数值", "每条都已标明原文出处；有疑问的请到页面逐条核对"],
    ["[data-cbam-bind-all]", "把已确认数据全部选用于本年度", "选用后才参与核算"],
    ["[data-cbam-snapshot]", "锁定输入快照", "固定本次核算用的数据版本"],
    ["[data-cbam-estimate]", "按最新快照测算", "算出每个产品的隐含排放与证书成本"],
    ['[data-plan-decision="sign"]', "签收监测计划", "签收后系统按计划建立材料清单"],
    [".deliverable-approval__form", "批准交付包发给进口商", "批准后由协调人发出"],
  ];
  function doable() {
    return DOABLE.map(([selector, label, note]) => ({ el: [...document.querySelectorAll(`#main ${selector}`)].find((item) => !item.disabled), label, note })).filter((item) => item.el);
  }
  function act(index) {
    const item = doable()[Number(index)];
    if (!item) return;
    if (item.el.tagName === "FORM") item.el.requestSubmit(); else item.el.click();
  }
  // Items waiting for a person, for the badge on the Agent button.
  function waiting() {
    const d = data();
    const p = project();
    if (!d || !p) return 0;
    return (d.scope?.candidates || []).filter((item) => item.projectId === p.id && item.status === "READY_FOR_REVIEW").length
      + (d.filing?.candidates || []).filter((item) => item.projectId === p.id && item.ordinal === 1).length
      + (d.usage?.candidates || []).filter((item) => item.projectId === p.id).length;
  }

  function open(stageId = null) { ui.open = true; ui.stageId = stageId; ui.tab = "chg"; ui.pane = "center"; render(); }
  function close() { ui.open = false; render(); }

  document.addEventListener("click", (event) => {
    const el = event.target.closest("[data-tenant-agent]");
    if (!el) return;
    const action = el.dataset.tenantAgent;
    if (action === "open") open(el.dataset.stage || null);
    if (action === "close") close();
    if (action === "stage") { ui.stageId = el.dataset.stage; render(); }
    if (action === "tab") { ui.tab = el.dataset.tab; render(); }
    if (action === "pane") { ui.pane = el.dataset.pane; if (ui.pane === "right") ui.tab = "chg"; render(); }
    if (action === "ask") void ask(el.dataset.question);
    if (action === "act") act(el.dataset.index);
    if (action === "go") { close(); if (typeof setCustomerPortalView === "function") setCustomerPortalView(el.dataset.view, true); if (el.dataset.focus && typeof focusCustomerSection === "function") focusCustomerSection(el.dataset.focus); }
  });
  document.addEventListener("change", (event) => {
    const select = event.target.closest("[data-tenant-agent-stage]");
    if (select) { ui.stageId = select.value; render(); }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-tenant-agent-form]");
    if (!form) return;
    event.preventDefault();
    void ask(form.elements.q.value);
  });
  document.addEventListener("keydown", (event) => { if (ui.open && event.key === "Escape") close(); });

  window.LuminoTenantAgent = { open, close,
    // Data reloaded: the dialog and the badge on the Agent button follow.
    refresh: () => { if (ui.open) render(); const slot = document.getElementById("agentTopbarSlot"); if (slot?.firstElementChild?.matches(".agent-topbar-btn")) slot.innerHTML = window.LuminoTenantAgent.topbar(); },
    // In the top bar on every page, like the demo workspace.
    topbar: () => { const count = waiting(); return `<button type="button" class="agent-topbar-btn${count ? " is-live" : ""}" data-tenant-agent="open" data-stage="" title="Lumino Agent${count ? `：${count} 项等你确认` : ""}"><span class="agent-topbar-btn__icon" aria-hidden="true">✦</span>Agent${count ? `<span class="agent-topbar-btn__count">${count}</span>` : ""}</button>`; },
    button: (stageId = "") =>
    `<button type="button" class="button button--secondary button--sm agent-page-cta" data-tenant-agent="open" data-stage="${esc(stageId)}"><span aria-hidden="true">✦</span> 用 Agent 完成</button>` };
})();
