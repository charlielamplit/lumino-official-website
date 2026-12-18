(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LuminoGuides = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // #322 使用指引。所有文字集中在这一处，由负责人审定后再改这里。
  // 指引出现在页面原位，不做遮罩式导览；每条可以关闭，也能在“使用指引”里重看。
  // 是否关闭按人、按企业存在服务器上（portal_user_guides）。

  const COPY = {
    welcome: {
      title: "欢迎使用 Lumino 企业工作台",
      // 你负责什么：按角色。
      roles: {
        coordinator: "你负责这一年的 CBAM 项目：确认出口欧盟的产品和设施、签收监测计划、组织上传资料、确认数值，最后把交付包发给进口商。企业不分角色时，管理员一个人就能完成全部步骤。",
        contributor: "你负责上传分配给你的材料。Agent 会读出其中的数值；读不出来时，按原件补录。上传和补录的结果由项目协调人确认。",
        approver: "你负责在交付包发给进口商之前审批：审阅 Lumino 专家签字的交付包，批准或写明原因退回。",
      },
      phasesIntro: "一个年度项目分五个阶段：",
      next: "首页最上方的“下一步”始终是现在该做的事；“我的任务”列出所有轮到你的事。右上角的“使用指引”可以随时重看这些说明。",
      agent: "Agent 会读你上传的资料、标出原文出处并提出候选，但不会替你确认：每个数值都要由人对照原文后具名确认。",
    },
    checklist: {
      title: "开通清单",
      intro: "按实际数据自动打勾。年度中途开始使用的，已经做完的会直接显示为完成。",
      items: {
        year: ["建立年度项目", "确认企业名称和年度，系统才能开始收资。"],
        records: ["登记产品、生产设施和生产关系", "出口欧盟的产品与 CN 编码、实际生产它的设施。可以上传报关单或物料清单，让 Agent 读出候选。"],
        scope: ["确认年度范围", "产品、前体和外协工序都说明后，由协调人具名确认。"],
        plan: ["签收监测计划", "Lumino 专家编制，你核对材料、方法和负责人后签收；签收后自动生成材料清单。"],
        members: ["邀请资料员或审批人（可选）", "不邀请也可以：资料由管理员或协调人自己上传。"],
        upload: ["上传第一批资料", "能源账单、产量记录、采购发票等。也可以直接上传，交给 Agent 判断归属。"],
        confirm: ["确认第一批数值", "打开原文核对 Agent 读出的数值，具名确认后才会用于计算。"],
      },
      waiting: "等待中",
      done: "已完成",
      go: "去处理 →",
    },
    // 页面提示：第一次打开该页时出现在页面顶部。roles 是会看到它的角色组。
    tips: {
      cbam: { title: "当前工作", roles: ["coordinator"],
        text: "这里汇总本年度现在要做的事和资料上传区。上传时可以选对应的材料计划，也可以直接上传，交给 Agent 判断资料类型、设施和季度，你确认归类后它再读取数值。" },
      products: { title: "产品与设施", roles: ["coordinator"],
        text: "登记出口欧盟的产品和 CN 编码、实际生产它的设施，以及前体和外协工序。同一 CN 编码的产品，前体或供应商不同要分开列。上传报关单或物料清单，Agent 会读出候选，采用后才写入。全部说明后由协调人具名确认年度范围。" },
      plan: { title: "监测计划", roles: ["coordinator"],
        text: "监测计划由 Lumino 专家编制，写明每类数据用什么方法、从哪里来、由谁负责。请逐项核对是否符合实际，有问题可以评论或要求修改。签收后系统按计划建立材料清单。" },
      "data-calculation": { title: "数据与核算", roles: ["coordinator", "contributor"],
        text: "“本年度数据”每行是交付物需要的一项数据，12 个月格显示齐了没有。上传资料或手动补录都从这一行开始；点格子在右侧对照原件核对，确认后直接用于本年度。全年补齐后锁定快照并测算，交 Lumino 专家复核签字。",
        // A data contributor sees only their own materials, and their entries are confirmed by others.
        contributor: { title: "我的材料", text: "这里是分配给你的材料，12 个月格显示齐了没有。年度进行中时，点格子或“上传资料 / 手动补录”对照原件上传或填写，提交后由企业管理员或项目协调人确认；年度封存后只能查看。" } },
      "cbam-deliverables": { title: "报告与交付", roles: ["coordinator", "approver"],
        text: "专家签字后的交付包，经审批人批准，再由协调人发给进口商并记录。某个进口商某季度的出口完成后就可以生成季度资料包；之后补充或更正，会生成新版本。" },
      annual: { title: "年度项目", roles: ["coordinator"],
        text: "先看整体状态和当前状态。年度数据在第三方核查完成后可以封存；封存后只读，留作申报和核查依据，需要修改时开启更正版本。" },
      approvals: { title: "待我审批", roles: ["approver"],
        text: "审阅 Lumino 专家签字的交付包。批准后由协调人发给进口商；有问题请退回并写明原因，补充后需专家重新签字，再交你审批。" },
      assigned: { title: "分配给我", roles: ["contributor"],
        text: "这里是分配给你的材料和期限。上传原件即可，Agent 会读出数值并标出原文位置；读不出来时按原件补录，再由协调人确认。" },
      tasks: { title: "我的任务", roles: ["coordinator", "contributor", "approver"],
        text: "列出现在轮到你的事，按阶段排序。做完的会收进“已完成”，点开可以查看。" },
      members: { title: "成员与权限", roles: ["coordinator"],
        text: "可以邀请资料员上传材料、审批人批准交付包，也可以不邀请：企业不分角色时，管理员可以独自完成所有步骤。" },
    },
    help: {
      title: "使用指引",
      intro: "每页的说明都列在这里：关闭过的点“在页面上显示”，会回到那一页并重新显示；其它的点“前往该页”查看。",
      show: "在页面上显示",
      reset: "重新显示全部指引",
      close: "知道了",
      all: "查看全部指引",
    },
  };

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

  // 指引按“角色组”给内容：协调（管理员、协调人）、资料员、审批人。一个人可以属于多组。
  function groups(roles = []) {
    const list = [];
    if (roles.some((role) => ["customer_admin", "customer_owner"].includes(role))) list.push("coordinator");
    if (roles.includes("customer_contrib")) list.push("contributor");
    if (roles.includes("customer_approver")) list.push("approver");
    return list;
  }
  // 服务器没给指引状态（旧接口、Lumino 只读查看、样例界面）时一律不显示。
  const enabled = (data) => Boolean(data?.guides && Array.isArray(data.guides.dismissed) && !data.readOnly && !data.tenant?.isDemo);
  const isOpen = (data, key) => enabled(data) && !data.guides.dismissed.includes(key);
  const closeButton = (key, label = "知道了") => `<button class="text-button guide__close" type="button" data-guide-dismiss="${esc(key)}">${esc(label)}</button>`;

  function welcome(data, progress) {
    if (!isOpen(data, "welcome")) return "";
    const mine = groups(data.user?.roles);
    if (!mine.length) return "";
    const phases = phaseList(progress);
    const current = progress?.phases?.current?.title || (data.enterpriseProgress || [])[0]?.phaseTitle || null;
    return `<section class="guide guide--welcome" data-guide="welcome" aria-labelledby="guideWelcomeTitle">
      <div class="guide__body">
        <p class="guide__eyebrow">使用指引</p>
        <h2 id="guideWelcomeTitle">${esc(COPY.welcome.title)}</h2>
        ${mine.map((group) => `<p>${esc(COPY.welcome.roles[group])}</p>`).join("")}
        <p class="guide__phases-intro">${esc(COPY.welcome.phasesIntro)}</p>
        <ol class="guide__phases">${phases.map((phase) => `<li class="${phase.title === current ? "is-current" : phase.state === "DONE" ? "is-done" : ""}"><span>${esc(phase.n)}</span>${esc(phase.title)}${phase.title === current ? "<small>当前</small>" : ""}</li>`).join("")}</ol>
        <p>${esc(COPY.welcome.next)}</p>
        <p class="guide__note">${esc(COPY.welcome.agent)}</p>
      </div>
      <div class="guide__actions">
        <button class="button button--primary" type="button" data-guide-dismiss="welcome">${esc(COPY.help.close)}</button>
        <button class="text-button" type="button" data-guide-open>${esc(COPY.help.all)}</button>
      </div>
    </section>`;
  }
  // 五个阶段：有进度时用进度里的状态，否则只列名称。
  function phaseList(progress) {
    if (progress?.phases?.list?.length) return progress.phases.list;
    const PHASES = (typeof globalThis !== "undefined" && globalThis.LuminoCbamProgress?.PHASES) || [];
    return PHASES.map((phase) => ({ n: phase.n, title: phase.title, state: "TODO" }));
  }

  // 开通清单的每一项都从真实数据判断，不看用户点过什么。
  function checklistItems(data, project, progress) {
    const records = project ? (data.records || []).filter((record) => record.projectId === project.id) : [];
    const count = (kind) => records.filter((record) => record.kind === kind).length;
    const stage = (id) => (progress?.stages || []).find((item) => item.id === id) || null;
    const facilities = new Set(records.filter((record) => record.kind === "facility").map((record) => record.id));
    const stateOf = (item) => item && ({ DONE: "done", WAITING: "waiting", OFFLINE: "waiting" })[item.state] || "todo";
    const canManage = (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
    const items = [
      { key: "year", view: "setup", state: project ? "done" : "todo" },
      { key: "records", view: "products", state: !project ? "todo" : count("product") && count("facility") && count("production_link") ? "done" : "todo" },
      { key: "scope", view: "products", state: !project ? "todo" : stateOf(stage("03")) },
      { key: "plan", view: "plan", state: !project ? "todo" : stateOf(stage("04")), detail: stage("04")?.state === "WAITING" ? stage("04").summary : null },
      ...(canManage ? [{ key: "members", view: "members", optional: true, state: (data.team || []).length > 1 ? "done" : "todo" }] : []),
      { key: "upload", view: "cbam", state: project && (data.evidence || []).some((item) => item.projectId === project.id) ? "done" : "todo" },
      { key: "confirm", view: "data-calculation", state: project && (data.usage?.facts || []).some((fact) => facilities.has(fact.facilityRecordId)) ? "done" : "todo" },
    ];
    return items.map((item) => ({ ...item, title: COPY.checklist.items[item.key][0], hint: COPY.checklist.items[item.key][1] }));
  }

  function checklist(data, project, progress) {
    if (!isOpen(data, "checklist") || !groups(data.user?.roles).includes("coordinator") || project?.sealedAt) return "";
    const items = checklistItems(data, project, progress);
    const required = items.filter((item) => !item.optional);
    // 必做项全部完成后清单自动消失。
    if (required.every((item) => item.state === "done")) return "";
    const done = items.filter((item) => item.state === "done").length;
    const firstTodo = items.find((item) => item.state === "todo" && !item.optional);
    return `<section class="guide guide--checklist" data-guide="checklist" aria-labelledby="guideChecklistTitle">
      <header class="guide__head">
        <div><p class="guide__eyebrow">${esc(COPY.checklist.title)} · ${done}/${items.length}</p>
        <h2 id="guideChecklistTitle">把 CBAM 项目准备起来</h2>
        <p class="guide__intro">${esc(COPY.checklist.intro)}</p></div>
        ${closeButton("checklist", "收起清单")}
      </header>
      <div class="guide__meter" role="progressbar" aria-valuemin="0" aria-valuemax="${items.length}" aria-valuenow="${done}" aria-label="开通清单进度"><span style="width:${Math.round(done / items.length * 100)}%"></span></div>
      <ol class="guide__checklist">${items.map((item) => `<li class="is-${item.state}${item === firstTodo ? " is-next" : ""}">
        <span class="guide__mark" aria-hidden="true">${item.state === "done" ? "✓" : ""}</span>
        <span class="guide__item"><strong>${esc(item.title)}</strong><small>${esc(item.state === "waiting" && item.detail ? item.detail : item.hint)}</small></span>
        <span class="guide__state">${item.state === "done" ? esc(COPY.checklist.done) : item.state === "waiting" ? esc(COPY.checklist.waiting)
          : `<button class="text-button" type="button" data-customer-view="${esc(item.view)}">${esc(COPY.checklist.go)}</button>`}</span>
      </li>`).join("")}</ol>
    </section>`;
  }

  // 页面提示：只给与这个人角色相关的页面。
  function tipFor(view, data) {
    const tip = COPY.tips[view];
    if (!tip || !isOpen(data, `tip:${view}`)) return null;
    const mine = groups(data.user?.roles);
    if (!tip.roles.some((group) => mine.includes(group))) return null;
    return tip.contributor && !mine.includes("coordinator") ? { ...tip, ...tip.contributor } : tip;
  }
  function pageTip(view, data) {
    const tip = tipFor(view, data);
    if (!tip) return "";
    return `<aside class="guide guide--tip" data-guide="tip:${esc(view)}" aria-label="${esc(tip.title)} · 说明">
      <span class="guide__tip-icon" aria-hidden="true">i</span>
      <p><strong>${esc(tip.title)}</strong>${esc(tip.text)}</p>
      ${closeButton(`tip:${view}`)}
    </aside>`;
  }

  // “使用指引”面板：这个人能看到的全部说明，可以单条重新显示或全部重置。
  function helpPanel(data) {
    const mine = groups(data.user?.roles);
    const entries = [
      { key: "welcome", title: "欢迎与五个阶段", text: mine.map((group) => COPY.welcome.roles[group]).join(" "), view: "home" },
      ...(mine.includes("coordinator") ? [{ key: "checklist", title: COPY.checklist.title, text: COPY.checklist.intro, view: "home" }] : []),
      ...Object.entries(COPY.tips).filter(([, tip]) => tip.roles.some((group) => mine.includes(group)))
        .map(([view, tip]) => ({ key: `tip:${view}`, title: tip.title, text: tip.text, view })),
    ];
    const closed = new Set(data.guides?.dismissed || []);
    return { eyebrow: "帮助", title: COPY.help.title,
      html: `<p class="muted">${esc(COPY.help.intro)}</p>
        <ul class="record-detail__list guide-help">${entries.map((entry) => `<li><strong>${esc(entry.title)}</strong><small>${esc(entry.text)}</small>
          ${enabled(data) ? `<button class="text-button" type="button" data-guide-show="${esc(entry.key)}" data-guide-view="${esc(entry.view)}">${closed.has(entry.key) ? esc(COPY.help.show) : "前往该页 →"}</button>` : ""}</li>`).join("")}</ul>
        ${enabled(data) ? `<p><button class="button button--secondary" type="button" data-guide-reset>${esc(COPY.help.reset)}</button></p>` : ""}` };
  }

  return { COPY, groups, enabled, isOpen, welcome, checklist, checklistItems, pageTip, helpPanel };
});
