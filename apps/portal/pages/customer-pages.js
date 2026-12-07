"use strict";

  function goldenPathBanner(playbookId) {
    const stage = cbamGoldenPath.stage(playbookId);
    const labels = { not_started: "可开始", in_progress: "进行中", waiting_human: `等待 ${stage.assignee || "具名处理人"}`, blocked: "前置阻断", failed: "需要处理", done: "已完成", done_external: "已进入外部流程" };
    const tone = ["done", "done_external"].includes(stage.state) ? "" : ["blocked", "failed", "waiting_human"].includes(stage.state) ? "warn" : "locked";
    return `<section class="privacy-band" role="status" aria-label="Q3 演示场景状态">
      <strong>Q3 演示场景</strong>
      <span>${safe(labels[stage.state] || stage.state)}${stage.recovery ? ` · ${safe(stage.recovery)}` : ""} · 页面与 Agent 使用同一工作流状态。</span>
      <span class="status-chip ${tone}">${safe(playbookId.toUpperCase())}</span>
      <button class="text-button" type="button" data-action="cbam-reset-demo">重置演示</button>
    </section>`;
  }

  function customerQuestion() {
    if (state.year === "2028") return `
      <p class="question-count">年度变化确认 · 第 1 项</p>
      <h2>2028 年还会使用这 2 个生产设施吗？</h2>
      <p class="why">我从 2027 年带入的是设施结构，不是年度数值。确认后，我会继续询问新增生产线、产品和供应商变化。</p>
      <div class="answer-row"><button class="answer-button" type="button" data-answer="设施没有变化">是，没有变化</button><button class="answer-button" type="button" data-answer="设施发生变化">有新增或停用</button><button class="answer-button secondary" type="button" data-answer="不确定">我不确定</button><button class="answer-button secondary" type="button" data-answer="delegate">交给生产同事</button></div>`;
    if (state.year === "2025") return lockedYearBanner();
    if (state.year === "2027") return `
      <p class="question-count">年度范围确认 · 第 1 项</p>
      <h2>2027 年还会使用当前这 2 座生产设施吗？</h2>
      <p class="why">系统只带入企业、产品与设施结构，不会复制 2026 年的产量、能耗、计算结果或批准状态。</p>
      <div class="answer-row"><button class="answer-button" type="button" data-answer="设施没有变化">是，没有变化</button><button class="answer-button" type="button" data-answer="设施发生变化">有新增或停用</button><button class="answer-button secondary" type="button" data-answer="不确定">我不确定</button><button class="answer-button secondary" type="button" data-answer="delegate">交给生产同事</button></div>`;
    if (state.answer) return `
      <div class="agent-result"><strong>已记录：${state.answer === "delegate" ? "已交给生产负责人" : state.answer}</strong><p>Agent 已更新待确认理解，正式数据不会被直接覆盖。</p><button class="text-button" type="button" data-action="revise-answer">修改回答</button></div>`;
    return `
      <p class="question-count">今天第 1 个问题 · 预计 1 分钟</p>
      <h2>生产热轧卷时使用的钢坯，是你们自己生产的吗？</h2>
      <p class="why">这会决定钢坯的排放数据从内部生产记录获取，还是向供应商索取。你不需要判断它属于哪类“前体”。</p>
      ${state.questionHelpOpen ? '<div class="question-explainer"><strong>为什么现在问？</strong><p>产品和生产配置决定后，Agent 才能生成准确的材料清单、监测计划任务和供应商请求。此处只记录业务事实。</p></div>' : ""}
      <div class="answer-row"><button class="answer-button" type="button" data-answer="是，钢坯自产">是，自己生产</button><button class="answer-button" type="button" data-answer="不是，从供应商采购">不是，向外采购</button><button class="answer-button secondary" type="button" data-answer="不确定">我不确定</button><button class="answer-button secondary" type="button" data-answer="delegate">交给同事</button></div>`;
  }

  function cbamWorkQueueItems(profile) {
    const locked = profile.mode === "archived";
    const planned = profile.mode === "planned";
    if (locked) {
      return [
        { title: "Communication Package 已交付", sub: "NordWerk GmbH · 已接收", state: "已完成", tone: "ok", go: "查看", attrs: 'data-page="deliverables"' },
        { title: "核查报告已归档", sub: "Verification Report · Rev 1", state: "已封存", tone: "locked", go: "查看", attrs: 'data-page="deliverables"' },
      ];
    }
    if (planned) {
      return [
        { title: "确认年度产品与设施范围", sub: "核对从上一年度引用的结构与本年变化", state: "现在可做", tone: "warn", go: "开始确认", attrs: 'data-page="products"' },
        { title: "生成年度监测计划草稿", sub: "范围确认后由 Agent 和专家准备", state: "下一步", tone: "locked", go: "查看要求", attrs: 'data-page="deliverables"' },
        { title: "安排 Q1 数据责任人", sub: "不会复制上一年度季度数值", state: "待范围确认", tone: "locked", go: "查看团队", attrs: 'data-page="team"' },
      ];
    }
    const actor = roleConfig[state.role].name;
    const fromCenter = sharedCenterViews.tasks({ role: state.role, actor }).items
      .filter((task) => task.serviceCode === "CBAM" || task.serviceId === "cbam")
      .map((task) => ({
        title: task.title,
        sub: `${task.object} · ${task.nextStep}`,
        state: task.due?.tone === "danger" ? "已逾期" : task.due?.label || "待处理",
        tone: task.due?.tone === "danger" ? "danger" : task.due?.tone === "warn" ? "warn" : "",
        go: "处理",
        attrs: `data-page="${safe(task.page || "data")}"`,
      }));
    if (fromCenter.length) return fromCenter;
    if (state.findingResolved) {
      return [
        { title: "完成监测计划的剩余缺口", sub: "已确认事实会自动复用", state: "今天", tone: "warn", go: "去处理", attrs: 'data-page="deliverables"' },
        { title: "等待专家复核 Run 05", sub: "王晨制备 · 李娜独立复核", state: "处理中", tone: "", go: "查看结果", attrs: 'data-page="results"' },
        { title: "继续跟进供应商实测数据", sub: "默认值并行路径不会停止供应商请求", state: "等待中", tone: "locked", go: "查看", attrs: 'data-page="products"' },
      ];
    }
    if (state.factConfirmed) {
      return [
        { title: "处理前体排放数据缺口", sub: "FND-PRE-004 · 北方特钢", state: "已逾期", tone: "danger", go: "处理", attrs: 'data-page="results"' },
        { title: "复核 Run 05 成本变化", sub: "确认新增能源数据带来的影响", state: "待决定", tone: "warn", go: "查看", attrs: 'data-page="results"' },
        { title: "完成 Q3 数据包", sub: "NordWerk GmbH · 10 月 31 日", state: "进行中", tone: "", go: "查看", attrs: 'data-page="deliverables"' },
      ];
    }
    if (state.uploadAdded) {
      return [
        { title: "确认 Agent 提取的能源数据", sub: "核对用量、账期与设施", state: "待确认", tone: "warn", go: "核对", attrs: 'data-page="data"' },
        { title: "处理前体排放数据缺口", sub: "FND-PRE-004 · 北方特钢", state: "已逾期", tone: "danger", go: "处理", attrs: 'data-page="results"' },
        { title: "完成 Q3 数据包", sub: "NordWerk GmbH · 10 月 31 日", state: "进行中", tone: "", go: "查看", attrs: 'data-page="deliverables"' },
      ];
    }
    return [
      { title: "处理前体排放数据缺口", sub: "FND-PRE-004 · 北方特钢", state: "已逾期 3 天", tone: "danger", go: "处理", attrs: 'data-action="resolve-finding"' },
      { title: `上传 ${state.quarter} 能源证明`, sub: `上海一厂 · ${quarterMeta[state.quarter].months}`, state: "待上传", tone: "warn", go: "上传", attrs: 'data-action="mock-upload"' },
      { title: "完成 Q3 数据包", sub: "NordWerk GmbH · 10 月 31 日", state: "进行中", tone: "", go: "查看", attrs: 'data-page="deliverables"' },
    ];
  }

  function cbamWorkNext(profile, openCount) {
    if (profile.mode === "archived") return "";
    if (profile.mode === "planned") {
      const p02 = cbamGoldenPath.stage("p02");
      const p03 = cbamGoldenPath.stage("p03");
      const p04 = cbamGoldenPath.stage("p04");
      if (p02.state !== "done") return `<section class="next-action" aria-label="下一步">
        <div class="next-action__copy">
          <small class="next-action__kicker">第一步 · 2027 年度项目</small>
          <strong>用 5 步向导建立年度项目</strong>
          <span>确认起点、交付节奏、进口商、产品候选与项目角色；可保存草稿后继续。</span>
        </div>
        <button class="button button--primary" type="button" data-page="onboarding">开始创建<span aria-hidden="true">→</span></button>
      </section>`;
      if (p03.state !== "done") return `<section class="next-action" aria-label="下一步">
        <div class="next-action__copy"><small class="next-action__kicker">第二步 · 年度范围</small><strong>确认 2027 年的产品、工厂与进口商</strong><span>年度项目已建立，现在确认从长期主档引用的范围。</span></div>
        <button class="button button--primary" type="button" data-page="products">确认年度范围<span aria-hidden="true">→</span></button>
      </section>`;
      if (p04.state !== "done") return `<section class="next-action" aria-label="下一步">
        <div class="next-action__copy"><small class="next-action__kicker">第三步 · 监测计划</small><strong>进入制备、复核与签收工作区</strong><span>年度范围已确认；监测计划必须按具名角色顺序完成。</span></div>
        <button class="button button--primary" type="button" data-page="monitoring-plan">查看监测计划<span aria-hidden="true">→</span></button>
      </section>`;
      return `<section class="next-action" aria-label="下一步">
        <div class="next-action__copy">
          <small class="next-action__kicker">下一步 · 年度准备</small>
          <strong>确认 ${state.year} 年的产品、工厂与进口商</strong>
          <span>系统已引用长期主档作为建议；确认变化后再生成监测计划草稿和 Q1 任务。</span>
        </div>
        <button class="button button--primary" type="button" data-page="products">确认年度范围<span aria-hidden="true">→</span></button>
      </section>`;
    }
    if (state.findingResolved) {
      return `<section class="next-action" aria-label="下一步">
        <div class="next-action__copy">
          <small class="next-action__kicker">下一步 · CBAM</small>
          <strong>检查报告与交付准备度</strong>
          <span>季度数据路径已记录；现在检查监测计划和年度文件还缺什么。</span>
        </div>
        <button class="button button--primary" type="button" data-page="deliverables">检查报告与交付<span aria-hidden="true">→</span></button>
      </section>`;
    }
    if (state.factConfirmed) {
      return `<section class="next-action" aria-label="下一步">
        <div class="next-action__copy">
          <small class="next-action__kicker">下一步 · 1 / ${Math.max(openCount, 1)}</small>
          <strong>处理前体排放数据缺口</strong>
          <span>FND-PRE-004 已逾期。选择补数、等待供应商或受控默认值后，${state.quarter} 计算才能继续。</span>
        </div>
        <button class="button button--primary" type="button" data-page="results">选择处理路径<span aria-hidden="true">→</span></button>
      </section>`;
    }
    if (state.uploadAdded) {
      return `<section class="next-action" aria-label="下一步">
        <div class="next-action__copy">
          <small class="next-action__kicker">下一步 · CBAM</small>
          <strong>确认 Agent 提取的能源数据</strong>
          <span>核对用量、账期和设施。确认后才会产生新计算版本。</span>
        </div>
        <button class="button button--primary" type="button" data-page="data">核对提取结果<span aria-hidden="true">→</span></button>
      </section>`;
    }
    return `<section class="next-action" aria-label="下一步">
      <div class="next-action__copy">
        <small class="next-action__kicker">下一步 · 1 / ${Math.max(openCount, 1)}</small>
        <strong>处理前体排放数据缺口</strong>
        <span>已逾期 3 天，阻塞 ${state.quarter} 计算与 NordWerk 数据包交付（10 月 31 日）。</span>
      </div>
      <button class="button button--primary" type="button" data-action="resolve-finding">选择处理路径<span aria-hidden="true">→</span></button>
    </section>`;
  }

  function renderCustomer() {
    if (renderMultiServicePage()) return;
    if (state.page !== "work") return renderCustomerSecondary();
    const profile = annualProfile();
    const locked = profile.mode === "archived";
    const planned = profile.mode === "planned";
    const org = state.organization?.name || "华星钢铁";
    const queue = cbamWorkQueueItems(profile);
    const openCount = queue.filter((item) => !["已完成", "已封存", "已回执"].includes(item.state)).length;
    const progress = Number(profile.quarters?.[state.quarter]?.[1] ?? profile.progress ?? 0);
    const progressNote = locked
      ? "全年数据包、年度报告与核查已锁定为快照。"
      : planned
        ? "季度数据不会跨年度复制，确认范围后从 Q1 开始产生。"
        : state.findingResolved
          ? "前体路径已记录；剩余能源证明与数据包收尾。"
          : "截止 10 月 31 日交付 NordWerk GmbH。剩余：前体数据、能源证明。";
    const quarterTone = (tone) => tone === "ok" ? "is-ok" : tone === "warn" ? "is-warn" : "is-muted";
    const quarterRows = Object.entries(profile.quarters || {}).map(([q, [label, , tone]]) => `
      <li class="cbam-work__quarter ${quarterTone(tone)}"><span>${q} 数据包</span><strong>${safe(label)}</strong></li>`).join("");

    const yearStateCard = locked
      ? `<section class="cbam-work__state" aria-label="年度已封存">
          <header><span class="cbam-work__state-icon" aria-hidden="true"></span><strong>${state.year} 年度已封存，只读</strong></header>
          <p>Q1–Q4 数据包、年度排放报告、核查与交付已锁定为快照。如需更正，请创建更正修订，原快照保持不变。</p>
          <div class="cbam-work__state-actions">
            <button class="button button--primary" type="button" data-drawer="generic-action" data-drawer-label="创建 Amendment Revision">创建更正修订</button>
            <button class="text-button" type="button" data-page="deliverables">查看封存的交付物</button>
          </div>
        </section>`
      : planned
        ? `<section class="cbam-work__state" aria-label="年度尚未开始">
          <strong>${state.year} 年度尚未开始</strong>
          <p>可以先确认范围、产品与设施变化和监测方法。季度数据和计算结果不会跨年度复制，会在 ${state.year} Q1 开始后逐季产生。</p>
          <ul class="cbam-work__inherit">
            <li>继承为待确认：企业主体、设施、产品与 CN Code 候选</li>
            <li>复制为草稿：工艺、供应商、职责与数据源映射</li>
            <li>不复制：产量、能耗、计算、报告与核查结论</li>
          </ul>
          <div class="cbam-work__state-actions">
            <button class="button button--primary" type="button" data-page="products">开始确认 ${state.year} 范围</button>
          </div>
        </section>`
        : "";

    const queueCard = (locked || planned) ? "" : `
      <div class="cbam-work__board">
        <section class="cbam-work__queue ds-card" aria-label="${state.quarter} 待办">
          <header class="ds-card__head">
            <h2>${state.quarter} 数据包 · 我的待办</h2>
            <span>${openCount || queue.length} 项未完成</span>
          </header>
          <ul class="cbam-work__list">
            ${queue.map((item) => `
              <li>
                <button type="button" class="cbam-work__row" ${item.attrs}>
                  <span class="cbam-work__row-copy"><strong>${safe(item.title)}</strong><small>${safe(item.sub)}</small></span>
                  <span class="status-chip ${item.tone === "danger" ? "danger" : item.tone === "warn" ? "warn" : item.tone === "ok" ? "" : item.tone === "locked" ? "locked" : ""}">${safe(item.state)}</span>
                  <span class="cbam-work__go">${safe(item.go)} →</span>
                </button>
              </li>`).join("")}
          </ul>
        </section>
        <aside class="cbam-work__progress ds-card" aria-label="${state.quarter} 数据包进度">
          <strong>${state.quarter} 数据包进度</strong>
          <span class="cbam-work__pct">${progress}%</span>
          <span class="cbam-work__bar" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, progress))}%"></i></span>
          <p>${safe(progressNote)}</p>
          <ul class="cbam-work__quarters">${quarterRows}</ul>
          ${stageGatePanelHtml("cbam", { variant: "rail" })}
          <button class="text-button cbam-work__flow-link" type="button" data-page="roadmap">查看完整全年流程 →</button>
        </aside>
      </div>`;

    $("#main").innerHTML = cbamWorkPageMarkup({
      org,
      aside: `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${statusChip(`${state.year} · ${years[state.year]?.short || profile.position}`, years[state.year]?.chip === "warn" ? "warn" : years[state.year]?.chip === "locked" ? "locked" : "")}</div>`,
      before: `${state.online ? "" : '<div class="offline-banner" role="status"><strong>当前处于离线状态</strong><span>你仍可查看本页，但上传、分享和状态变更将在恢复网络后才能提交。</span></div>'}${state.importedTrial && state.year === String(state.importedTrial.year) ? `<section class="trial-handoff"><div><small>来自免费成本试算</small><strong>${safe(state.importedTrial.cnCode)} · ${safe(state.importedTrial.quantity.toLocaleString("zh-CN"))} 吨</strong><p>估算成本 ¥${safe(state.importedTrial.estimatedCostCny.toLocaleString("zh-CN"))}。这只是线索，确认产品与工厂后才会建立正式事实。</p></div><button class="button button--secondary" type="button" data-action="review-trial">核对并转为项目</button></section>` : ""}`,
      nextAction: cbamWorkNext(profile, openCount || queue.length),
      stateCard: yearStateCard,
      board: queueCard,
    });
  }

  function cbamWorkPageMarkup({ org, aside = "", before = "", nextAction = "", stateCard = "", board = "" }) {
    return `<div class="cbam-work" data-template="T1">
      ${pageHeader(`${safe(org)} / CBAM`, "当前工作", aside)}
      ${before}${nextAction}${stateCard}${board}
    </div>`;
  }

  // The home page answers "what do I do now" for this person, from the same 00-09 progress.
  const customerCanCreateProject = (data) => (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
  // Who creates the year, by name, for those who cannot.
  const customerProjectCreators = (data) => (data.team || []).filter((member) => member.roles.some((role) => ["customer_admin", "customer_owner"].includes(role))).map((member) => member.name).join("或") || "企业管理员";
  // This person's next step: the enterprise's, if it is theirs; else the first open step
  // that is theirs; else the enterprise's, saying who does it.
  function customerPersonalNext(progress) {
    const next = progress.next;
    if (!next || next.canAct) return { task: next, company: null };
    return { task: progress.mine?.[0] || null, company: next };
  }
  function tenantNextStep(data, project) {
    if (!project) return customerCanCreateProject(data)
      ? { title: "启动 CBAM 年度项目", detail: "首次进入 CBAM 服务时，按步骤确认企业、年度、产品与设施。", view: "cbam", label: "进入 CBAM" }
      : { title: "等待建立年度项目", detail: `由${customerProjectCreators(data)}建立 CBAM 年度项目；建好后这里会显示你要做的事。`, view: "cbam", label: "查看 CBAM" };
    const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
    const { task, company } = customerPersonalNext(progress);
    if (!task && !company) return { title: "系统内的步骤已完成", detail: "后续阶段由 Lumino 在线下推进，完成后会在 CBAM 当前工作中更新。", view: "cbam", label: "查看进度" };
    if (task) return { title: task.title, detail: `${task.phaseTitle} · ${task.detail}`, view: task.view, label: "去处理", focus: task.focus };
    // Nothing of theirs in this year: their work in another year comes first.
    const elsewhere = customerMineAll(data, project).find((item) => item.other);
    if (elsewhere) return { title: `${elsewhere.year} 年度：${elsewhere.title}`, detail: `${elsewhere.phaseTitle} · ${elsewhere.detail}`, view: elsewhere.view, label: `去 ${elsewhere.year} 年度处理`, focus: elsewhere.focus, switchTo: elsewhere.projectId };
    return { title: `${company.phaseTitle}：${company.title}`, detail: `由${company.who}处理，现在没有需要你做的事。`, view: "cbam", label: "查看进度" };
  }

  // Other years with work still open, so a new year does not hide the old one.
  function customerOtherYears(data, project) {
    // This person's own work in that year comes first; otherwise the enterprise's next step.
    const items = (data.projects || []).filter((item) => item.id !== project?.id).map((item) => {
      const progress = window.LuminoCbamProgress.cbamProgress(data, item.id);
      return { project: item, next: progress.mine?.[0] || progress.next, mine: Boolean(progress.mine?.length) };
    }).filter((item) => item.next);
    return items.length ? `<div class="other-years">${items.map(({ project: other, next, mine }) => `<p><strong>${safe(other.year)} 年度${mine ? "有等你处理的事" : "还有未完成的事"}：</strong>${safe(next.title)}
      <button class="text-button" type="button" data-customer-switch-project="${safe(other.id)}">切换到 ${safe(other.year)} 年度 →</button></p>`).join("")}</div>` : "";
  }

  // Material plans people collect for (not the scope or unfiled inboxes), with how many current files each has.
  function customerPlanFiles(data, project) {
    const replaced = new Set((data.evidence || []).map((item) => item.supersedesEvidenceId).filter(Boolean));
    return (data.records || []).filter((record) => record.kind === "material_request" && record.projectId === project?.id && !["SCOPE_DOCUMENTS", "UNFILED_DOCUMENTS"].includes(record.dataItemCode))
      .map((record) => ({ record, files: (data.evidence || []).filter((item) => item.materialRequestId === record.id && !replaced.has(item.id)).length }))
      // Facility, then period, then item: the order people look for them in.
      .sort((a, b) => String(a.record.title).localeCompare(String(b.record.title), "zh-CN"));
  }
  const customerPlanLine = ({ record, files }) => `${record.title} · ${files ? `已上传 ${files} 个文件` : "待上传"}`;
  // Where a material plan stands for the people who upload: nothing yet, read and waiting
  // for a named confirmation, or confirmed.
  function customerPlanStatus(data, { record, files }) {
    const ids = new Set((data.evidence || []).filter((item) => item.materialRequestId === record.id).map((item) => item.id));
    const facts = (data.usage?.facts || []).filter((fact) => ids.has(fact.evidenceId));
    const candidates = (data.usage?.candidates || []).filter((item) => ids.has(item.evidenceId));
    const returned = (data.usage?.returned || []).filter((item) => ids.has(item.evidenceId));
    if (!files) return record.dataItemCode === "PRECURSOR_SEE" ? ["可选 · 待上传", "muted"] : ["待上传", "warn"];
    if (returned.length) return [`被退回：${returned[0].note}`, "danger"];
    if (facts.length && !candidates.length) return ["已确认", "ok"];
    if (candidates.length) {
      const entered = candidates.filter((item) => item.origin === "MANUAL").length;
      return [entered === candidates.length ? `已补录 ${entered} 条，待确认` : `已读出 ${candidates.length} 条，待确认`, "warn"];
    }
    const reading = (data.usage?.extractions || []).some((item) => ids.has(item.evidenceId) && ["QUEUED", "RUNNING"].includes(item.status));
    return reading ? [`已上传 ${files} 个文件，Agent 读取中`, "warn"] : [`已上传 ${files} 个文件，待对照原件补录`, "warn"];
  }
  // What this person can do in every year: the year shown first, then the others, each
  // saying its year. Opening one from another year switches to that year first.
  function customerMineAll(data, project) {
    const projects = [...(data.projects || [])].sort((a, b) => Number(b.id === project?.id) - Number(a.id === project?.id) || Number(b.year) - Number(a.year));
    // Returned to them first, then work that can be finished now, then ongoing uploads, then optional.
    const rank = (task) => (task.returnedToMe ? 0 : task.optional ? 3 : task.ongoing ? 2 : 1);
    return projects.flatMap((item, order) => (window.LuminoCbamProgress.cbamProgress(data, item.id).mine || [])
      .map((task, index) => ({ ...task, projectId: item.id, year: String(item.year), other: item.id !== project?.id, order: order * 100 + index })))
      .sort((a, b) => rank(a) - rank(b) || a.order - b.order);
  }
  const customerTaskAttrs = (item) => item.other
    ? `data-customer-switch-project="${safe(item.projectId)}" data-then-view="${safe(item.view)}" data-then-focus="${safe(item.focus || "")}"`
    : `data-customer-view="${safe(item.view)}" data-focus="${safe(item.focus || "")}"`;
  function customerMineList(items, limit = 6) {
    const shown = (items || []).slice(0, limit);
    const years = new Set(shown.map((item) => item.year)).size > 1 || shown.some((item) => item.other);
    return shown.length ? `<ul class="workbench-queue">${shown.map((item) => `<li ${customerTaskAttrs(item)} role="button" tabindex="0">
        <span class="workbench-queue__code">${years ? `${safe(item.year)} · ` : ""}${safe(item.phaseTitle || item.stageId)}</span>
        <div class="workbench-queue__body"><strong>${safe(item.title)}</strong><small>${item.other ? `${safe(item.year)} 年度 · ` : ""}${safe(item.stageTitle)} · ${safe(item.detail)}</small></div>
        <span class="workbench-queue__go">去处理</span></li>`).join("")}</ul>` : "";
  }

  function renderTenantWorkbench(data, project, counts) {
    const step = tenantNextStep(data, project);
    const nextAction = `<section class="next-action" aria-labelledby="workbenchFocusTitle">
      <div class="next-action__copy"><small class="next-action__kicker">下一步 · CBAM</small><strong id="workbenchFocusTitle">${safe(step.title)}</strong><span>${safe(step.detail)}</span></div>
      <button class="button button--primary" type="button" ${step.switchTo ? customerTaskAttrs({ other: true, projectId: step.switchTo, view: step.view, focus: step.focus }) : `data-customer-view="${safe(step.view)}" data-focus="${safe(step.focus || "")}"`}>${safe(step.label)} <span aria-hidden="true">→</span></button>
    </section>${customerOtherYears(data, project)}`;
    const queuePreview = customerMineList(customerMineAll(data, project)) || `<p class="workbench-quiet">${project ? "现在没有需要你做的事。轮到你时会列在这里。" : step.detail}</p>`;
    const meta = project ? `${project.year} · ${counts.product} 项产品 · ${counts.facility} 座设施` : "待建立年度项目";
    const serviceCards = `<button class="workbench-service-card" type="button" data-customer-view="cbam">
      <span class="workbench-service-card__top"><span class="mono workbench-service-card__code">CBAM · 已开通</span><span class="workbench-service-card__meta">${safe(meta)}</span></span>
      <strong>${safe(serviceRegistry.cbam.name)}</strong>
      <span class="workbench-service-card__foot"><span>${safe(!project ? "从企业年度项目开始" : (() => { const next = window.LuminoCbamProgress?.cbamProgress(data, project.id)?.next; return next ? `当前：${next.phaseTitle} · ${next.title}` : "全年已完成"; })())}</span><span class="workbench-service-card__go">进入频道 →</span></span>
    </button>`;
    document.querySelector('[data-customer-view-panel="home"]').innerHTML = workbenchMarkup({
      crumb: orgShortName(data.tenant.name), actor: data.user.name, nextAction, queuePreview, serviceCards,
      consultLink: '<button class="workbench-consult-link" type="button" data-customer-view="services"><span>其他企业服务</span><span>查看全部服务 →</span></button>',
      taskAction: 'data-customer-view="tasks"', queueTitle: "等你处理的",
    });
  }

  const customerDataItems = {
    NATURAL_GAS_NM3: { fuel: true, gasVolume: true, label: "天然气", units: [["Nm3", "Nm³（标准立方米）"], ["万Nm3", "万 Nm³"]] },
    ANTHRACITE_T: { fuel: true, label: "无烟煤", units: [["t", "吨"], ["kg", "千克"], ["万t", "万吨"]] },
    BITUMINOUS_T: { fuel: true, label: "烟煤", units: [["t", "吨"], ["kg", "千克"], ["万t", "万吨"]] },
    COAL_T: { fuel: true, label: "煤（煤种不明或其他）", units: [["t", "吨"], ["kg", "千克"], ["万t", "万吨"]] },
    COKE_T: { fuel: true, label: "焦炭", units: [["t", "吨"], ["kg", "千克"], ["万t", "万吨"]] },
    DIESEL_L: { fuel: true, label: "柴油", units: [["L", "升"], ["kL", "千升"]] },
    LPG_T: { fuel: true, label: "液化石油气", units: [["t", "吨"], ["kg", "千克"], ["万t", "万吨"]] },
    PRODUCTION_T: { label: "产量", perProduct: true, evidence: { PRODUCTION_RECORD: ["QUALIFIED_OUTPUT", "TOTAL_OUTPUT"], CUSTOMS_EXPORT: ["EXPORTED_QUANTITY"] }, units: [["t", "吨"], ["kg", "千克"], ["万t", "万吨"]] },
    PRECURSOR_T: { label: "前体", perPrecursor: true, evidence: { PURCHASE_INVOICE: ["PURCHASED_QUANTITY"], GOODS_RECEIPT: ["RECEIVED_QUANTITY"], MATERIAL_ISSUE: ["ISSUED_QUANTITY"] }, units: [["t", "吨"], ["kg", "千克"], ["万t", "万吨"]],
      evidenceHint: "前体数量须以采购发票、入库单或生产领料单为依据" },
    PRECURSOR_SEE: { label: "供应商排放声明", perPrecursor: true, annual: true, verified: true, evidence: { SUPPLIER_DECLARATION: ["DIRECT_SEE", "EMBEDDED_ALLOCATION"] }, units: [["tCO2e/t", "吨 CO₂e／吨"], ["kgCO2e/t", "千克 CO₂e／吨"], ["kgCO2e/kg", "千克 CO₂e／千克"]],
      yearsBack: 1, evidenceHint: "数值须以供应商排放声明为依据；核查报告只作核查依据，在确认时选择" },
    OUTSOURCED_GAS_NM3: { label: "外协工序用气", gasVolume: true, perStep: true, perProduct: true, annual: true, evidence: { CONTRACTOR_BATCH_RECORD: ["BATCH_METERED"], CONTRACTOR_CONFIRMATION: ["SHARE_ALLOCATED"] }, units: [["Nm3", "Nm³（标准立方米）"], ["万Nm3", "万 Nm³"]],
      evidenceHint: "外协用气须以外协厂批次计量记录或年度数据确认函为依据" },
  };
  const customerBasisLabels = { QUALIFIED_OUTPUT: "合格品产量", TOTAL_OUTPUT: "总产出", EXPORTED_QUANTITY: "海关出口量", PURCHASED_QUANTITY: "采购量", RECEIVED_QUANTITY: "入库量", ISSUED_QUANTITY: "领用量", DIRECT_SEE: "单位直接排放", EMBEDDED_ALLOCATION: "单位免费配额（SEFA，已含当年系数）", BATCH_METERED: "按批次计量", SHARE_ALLOCATED: "按比例分摊" };
  const customerVolumeReferences = { C0: "0 ℃", C20: "20 ℃" };
  const customerStepLabels = { COATING: "喷涂", HEAT_TREATMENT: "热处理", BLASTING: "喷砂", GALVANIZING: "热浸镀锌", PLATING: "电镀（电解镀锌、镀镍、镀铬等）", OTHER: "其他" };
  const customerEnergyLabels = { ELECTRIC: "用电", NATURAL_GAS: "天然气", OTHER_FUEL: "其他燃料", UNKNOWN: "不清楚" };
  const customerBaseUnits = { PIECES: "件", KG: "千克", T: "吨", M2: "平方米" };
  const customerStepLabel = (row) => `${customerStepLabels[row.step] || row.step} · ${row.contractor}`;
  const customerPrecursorLabel = (item) => `前体 CN ${item.cnCode} · ${item.sourcing === "OWN" ? "自产" : [item.supplier, item.producer ? `产：${item.producer}` : "", item.country].filter(Boolean).join(" · ")}`;
  // Purchases and receipts belong to the facility; an issue belongs to one product.
  // Stage 03: documents the Agent reads into scope candidates, and the candidates a
  // named editor accepts or rejects. Accepting writes through the same rules as the forms.
  const customerScopeDocuments = { CUSTOMS_EXPORT: "出口报关单", SHIPMENT_LEDGER: "发运台账", PRODUCT_LIST: "产品清单", BILL_OF_MATERIALS: "物料清单（BOM）",
    PURCHASE_INVOICE: "采购发票", OUTSOURCING_ORDER: "外发加工单" };
  const customerScopeFlags = { NOT_IN_CBAM: "商品编码不在 CBAM 覆盖范围，通常不纳入", NOT_EU_DESTINATION: "目的国不是欧盟成员国，通常不纳入",
    DESTINATION_NOT_STATED: "资料未写目的国，请确认是否出口欧盟", CODE_NOT_STATED: "资料未写商品编码，请选择 CN 编码", ALREADY_IN_SCOPE: "年度范围中已有同名、同编码的产品",
    PRODUCT_UNRESOLVED: "未能对应到已登记的产品，请选择", ZINC_METHOD_UNCLEAR: "资料只写了“镀锌”：热浸镀锌计入，电镀不计入，请选择",
    CONTRACTOR_NOT_STATED: "资料未写外协厂，请填写" };
  const customerScopeKinds = { PRODUCT: "产品", PRECURSOR: "前体", OUTSOURCED_STEP: "外协工序" };

  // 06: files uploaded without saying what they are. The Agent proposes a plan, facility
  // and quarter with quotes; an editor files each one, and it is then read as usual.
  const customerFilingDocuments = { ENERGY_INVOICE: "能源账单", METER_RECORD: "仪表读数", USAGE_LEDGER: "用量台账", PRODUCTION_RECORD: "排产或生产记录",
    CUSTOMS_EXPORT: "出口报关单", PURCHASE_INVOICE: "采购发票", GOODS_RECEIPT: "入库单", MATERIAL_ISSUE: "生产领料单", SUPPLIER_DECLARATION: "供应商排放声明",
    VERIFICATION_REPORT: "第三方核查报告", CONTRACTOR_BATCH_RECORD: "外协厂批次计量记录", CONTRACTOR_CONFIRMATION: "外协厂年度数据确认函",
    SHIPMENT_LEDGER: "发运台账", PRODUCT_LIST: "产品清单", BILL_OF_MATERIALS: "物料清单（BOM）", OUTSOURCING_ORDER: "外发加工单" };
  const customerFilingFlags = { FACILITY_UNRESOLVED: "资料未写明属于哪个设施，请选择", FACILITY_ONLY_ONE: "资料未写设施，按唯一的设施预选",
    PERIOD_UNCLEAR: "资料期间不清楚，请选择季度", PERIOD_SPANS_QUARTERS: "资料覆盖多个季度：按全年归类，读取时每个数值按自己的月份分到各季度", PERIOD_OUTSIDE_YEAR: "资料期间不在本年度，请核对",
    MULTI_FACILITY: "资料包含多个设施：按“多个设施”归类，读取时按工作表名称或标题判断每个数值属于哪个设施" };
  // Items one document may report for the year and several facilities.
  const customerYearSpanItems = (code) => code === "PRODUCTION_T" || code === "PRECURSOR_T" || Boolean(customerDataItems[code]?.fuel);
  function customerFilingTypes(code) {
    if (code === "SCOPE_DOCUMENTS") return Object.keys(customerScopeDocuments);
    const item = customerDataItems[code];
    if (!item) return [];
    const support = { PRECURSOR_SEE: ["VERIFICATION_REPORT"], OUTSOURCED_GAS_NM3: ["ENERGY_INVOICE"] }[code] || [];
    return item.evidence ? [...Object.keys(item.evidence), ...support] : ["ENERGY_INVOICE", "METER_RECORD", "USAGE_LEDGER"];
  }
  const customerFilingTargets = () => [...Object.keys(customerDataItems), "SCOPE_DOCUMENTS"];
  const customerFilingLabel = (code) => (code === "SCOPE_DOCUMENTS" ? "年度范围资料" : customerItemLabel(code));
  function customerFilingTypeOptions(code, selected) {
    if (!code) return '<option value="">先选资料类型</option>';
    return customerFilingTypes(code).map((type) => `<option value="${type}" ${type === selected ? "selected" : ""}>${safe(customerFilingDocuments[type] || type)}</option>`).join("");
  }

  // Editors may void a file no confirmed value or adopted scope item came from.
  function customerCanVoid(data, evidence) {
    const editor = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role));
    return Boolean(editor && !(data.usage?.facts || []).some((fact) => fact.evidenceId === evidence.id)
      && !(data.scope?.candidates || []).some((item) => item.evidenceId === evidence.id && item.status === "ACCEPTED"));
  }

  function customerFilingSection(data, project, records) {
    if (!project) return "";
    const inbox = new Set(records.filter((record) => record.kind === "material_request" && record.dataItemCode === "UNFILED_DOCUMENTS").map((record) => record.id));
    const all = (data.evidence || []).filter((item) => inbox.has(item.materialRequestId));
    // Blocked by the security check: never filed or read, only voided.
    const blocked = all.filter((item) => item.scanStatus === "REJECTED");
    const files = all.filter((item) => item.scanStatus !== "REJECTED");
    const blockedCards = blocked.map((item) => `<div class="scope-candidate"><div class="scope-candidate__head"><span class="status-chip warn">已拦截</span><strong>${safe(item.filename)}</strong>
      <small>安全检查未通过，文件不会被读取或归类。</small></div>${customerCanVoid(data, item) ? `<div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="button" data-evidence-void="${safe(item.id)}" data-filename="${safe(item.filename)}">作为误传作废</button></div>` : ""}</div>`).join("");
    if (!files.length) return blockedCards ? `<section class="customer-filing"><h3>未通过安全检查 · ${blocked.length} 份</h3>${blockedCards}</section>` : "";
    const canEdit = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && project.status === "SETUP_DRAFT";
    const facilities = records.filter((record) => record.kind === "facility");
    const extraction = new Map((data.usage?.extractions || []).map((item) => [item.evidenceId, item]));
    const agentOn = Boolean(data.capabilities?.agentExtraction);
    // A contractor's documents name the contractor, not our facility: the one facility with a counted gas step is meant.
    const gasFacilities = [...new Set(records.filter((record) => record.kind === "production_link" && (record.outsourced || []).some((row) => row.energy === "NATURAL_GAS")).map((record) => record.facilityId))];
    const proposals = (id) => (data.filing?.candidates || []).filter((item) => item.evidenceId === id).sort((a, b) => a.ordinal - b.ordinal)
      .map((item) => item.proposal.dataItemCode === "OUTSOURCED_GAS_NM3" && !item.proposal.facilityRecordId && gasFacilities.length === 1 ? { ...item, proposal: { ...item.proposal, facilityRecordId: gasFacilities[0] } } : item);
    const state = (item) => {
      // A file nothing can be read from is filed by hand first; its values are entered after that.
      if (item.scanStatus === "CLEAN" && item.parseStatus === "NEEDS_MANUAL_REVIEW") return `${customerEvidenceStatusLabel(item).replace(/，请对照原件补录$/, "")}。先在下面手动归类，归类后到数据资产页对照原件补录数值`;
      if (item.scanStatus !== "CLEAN" || item.parseStatus !== "SUCCEEDED") return customerEvidenceStatusLabel(item);
      const job = extraction.get(item.id);
      if (!job) return agentOn ? "等待 Agent 判断" : "Agent 判断尚未开启，请手动归类";
      return { QUEUED: "Agent 判断中", RUNNING: "Agent 判断中", SUCCEEDED: "Agent 已给出建议", NEEDS_MANUAL_REVIEW: "Agent 无法可靠判断，请手动归类", FAILED: "判断失败，请手动归类" }[job.status] || "等待 Agent 判断";
    };
    const where = (locator) => [locator.sheet, locator.page ? `第 ${locator.page} 页` : "", locator.line ? `第 ${locator.line} 行` : ""].filter(Boolean).join(" ");
    const label = (proposal) => [customerFilingLabel(proposal.dataItemCode), customerFilingDocuments[proposal.documentType],
      proposal.facilityRecordId === "ALL" ? "多个设施" : facilities.find((record) => record.id === proposal.facilityRecordId)?.name || "设施待选",
      customerDataItems[proposal.dataItemCode]?.annual || proposal.dataItemCode === "SCOPE_DOCUMENTS" || proposal.span === "YEAR" ? "全年" : proposal.quarter ? `Q${proposal.quarter}` : "季度待选"].join(" · ");
    const cards = files.map((item) => {
      const options = proposals(item.id);
      const first = options[0]?.proposal || {};
      // Without a proposal nothing is preselected: a wrong default is easy to confirm unread.
      const target = first.dataItemCode || "";
      const annual = customerDataItems[target]?.annual || target === "SCOPE_DOCUMENTS";
      const uses = options.map((option, index) => `<li><label><input type="radio" name="candidateId" value="${safe(option.id)}" ${index === 0 ? "checked" : ""}
          data-filing-use='${safe(JSON.stringify(option.proposal))}'> ${safe(label(option.proposal))}</label>
          ${Object.values(option.sourceLocators).map((locator) => `<small class="scope-source">${safe(where(locator))}：“${safe(locator.quote)}”</small>`).join("")}
          ${option.flags.length ? `<ul class="scope-candidate__flags">${option.flags.map((flag) => `<li>${safe(customerFilingFlags[flag] || flag)}</li>`).join("")}</ul>` : ""}</li>`).join("");
      const fields = canEdit ? `<fieldset class="scope-candidate__fields"><legend class="sr-only">归入的材料计划</legend>
          <label>资料类型<select name="dataItemCode" data-filing-item required><option value="">请选择</option>${customerFilingTargets().map((code) => `<option value="${code}" ${code === target ? "selected" : ""}>${safe(customerFilingLabel(code))}</option>`).join("")}</select></label>
          <label>单据种类<select name="documentType" required>${customerFilingTypeOptions(target, first.documentType)}</select></label>
          <label data-filing-span ${customerYearSpanItems(target) ? "" : "hidden"}>覆盖期间<select name="span"><option value="QUARTER" ${first.span === "YEAR" ? "" : "selected"}>单个季度</option><option value="YEAR" ${first.span === "YEAR" ? "selected" : ""}>全年（多个季度）</option></select></label>
          <label>生产设施<select name="facilityId" required><option value="">请选择</option>${facilities.map((record) => `<option value="${safe(record.id)}" ${record.id === first.facilityRecordId ? "selected" : ""}>${safe(record.name)}</option>`).join("")}<option value="ALL" ${first.facilityRecordId === "ALL" ? "selected" : ""} ${first.span === "YEAR" ? "" : "disabled"}>多个设施（按工作表判断）</option></select></label>
          <label data-filing-quarter ${annual || first.span === "YEAR" ? "hidden" : ""}>季度<select name="quarter" ${annual || first.span === "YEAR" ? "" : "required"}><option value="">请选择</option>${[1, 2, 3, 4].map((quarter) => `<option value="${quarter}" ${quarter === (first.quarter || 0) ? "selected" : ""}>Q${quarter}</option>`).join("")}</select></label></fieldset>
          <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">确认归类</button>${customerCanVoid(data, item) ? `<button class="button button--secondary" type="button" data-evidence-void="${safe(item.id)}" data-filename="${safe(item.filename)}">作为误传作废</button>` : ""}</div><p class="scope-candidate__feedback" role="status"></p>`
        : "<small>由企业管理员或项目协调人确认归类。</small>";
      return `<form class="scope-candidate" data-filing-evidence="${safe(item.id)}">
        <div class="scope-candidate__head"><span class="status-chip warn">待归类</span><strong>${safe(item.filename)}</strong><small>${safe(state(item))}</small></div>
        ${uses ? `<ul class="filing-uses">${uses}<li><label><input type="radio" name="candidateId" value=""> 都不对，手动选择</label></li></ul>` : ""}${fields}</form>`;
    }).join("");
    // Files whose first proposal is complete and has no flag may be filed together, by name.
    const ready = canEdit ? files.map((item) => ({ item, first: proposals(item.id)[0] })).filter(({ first }) => first && !first.flags.length && first.proposal.facilityRecordId
      && (first.proposal.quarter || customerDataItems[first.proposal.dataItemCode]?.annual || first.proposal.dataItemCode === "SCOPE_DOCUMENTS")) : [];
    const filingBatch = ready.length > 1 ? `<div class="batch-bar"><button class="button button--primary" type="button" data-filing-all="${safe(JSON.stringify(ready.map(({ item, first }) => ({ evidenceId: item.id, candidateId: first.id,
      dataItemCode: first.proposal.dataItemCode, documentType: first.proposal.documentType, facilityId: first.proposal.facilityRecordId, quarter: first.proposal.quarter || 1, span: first.proposal.span || "QUARTER" }))))}">按 Agent 建议全部归类（${ready.length} 份）</button>
      <small>${files.length - ready.length ? `另有 ${files.length - ready.length} 份建议不完整或有提示，需逐份确认。` : "每份都有原文出处，可在下方核对。"}</small></div>` : "";
    const pending = files.some((item) => ["QUEUED", "RUNNING"].includes(item.scanStatus) || (item.scanStatus === "CLEAN" && ["QUEUED", "RUNNING"].includes(item.parseStatus))
      || (agentOn && item.parseStatus === "SUCCEEDED" && (!extraction.get(item.id) || ["QUEUED", "RUNNING"].includes(extraction.get(item.id).status))));
    return `<section class="customer-filing" aria-labelledby="customerFilingTitle"${pending ? " data-scope-pending" : ""}>
      <h3 id="customerFilingTitle">待归类资料 · ${files.length} 份</h3>${filingBatch}
      <p>这些文件上传时没有指定材料计划。Agent 会判断资料类型、设施和季度并引用原文；确认归类后，按所归入的材料计划识别用量。</p>
      <div class="scope-candidates">${cards}</div>${blockedCards ? `<h3>未通过安全检查 · ${blocked.length} 份</h3>${blockedCards}` : ""}</section>`;
  }

  function customerScopeSource(item) {
    const where = (locator) => [locator.sheet, locator.page ? `第 ${locator.page} 页` : "", locator.line ? `第 ${locator.line} 行` : ""].filter(Boolean).join(" ");
    return Object.values(item.sourceLocators || {}).slice(0, 3).map((locator) => `<small class="scope-source">${safe(where(locator))}：“${safe(locator.quote)}”</small>`).join("");
  }

  function customerScopeFields(item, records) {
    const products = records.filter((record) => record.kind === "product");
    const facilities = new Map(records.filter((record) => record.kind === "facility").map((record) => [record.id, record.name]));
    const productOptions = (selected) => `<option value="">请选择产品</option>${products.map((record) => `<option value="${safe(record.id)}" ${record.id === selected ? "selected" : ""}>${safe(customerProductLabel(record))}</option>`).join("")}`;
    const cn = (options, suggested, label) => options.length
      ? `<label>${label}<select name="cnCode" required>${options.length > 1 && !suggested ? '<option value="">请选择</option>' : ""}${options.map((code) => `<option value="${safe(code)}" ${code === suggested ? "selected" : ""}>${safe(code)}</option>`).join("")}</select></label>`
      : `<label>${label}<input name="cnCode" inputmode="numeric" pattern="\\d{8}" maxlength="8" required placeholder="8 位 CN 编码"></label>`;
    const p = item.proposal;
    // Products adopted after the Agent read the document: the quoted name may now point at exactly one.
    const named = products.filter((record) => p.productName && [record.name, record.variant].filter(Boolean).every((label) => p.productName.includes(label)));
    const productId = p.productRecordId || (named.length === 1 ? named[0].id : "");
    if (item.kind === "PRODUCT") {
      return `<label>产品名称<input name="name" maxlength="120" required value="${safe(p.name)}"></label>${cn(p.cnOptions || [], p.suggestedCn, "CN 编码")}
        <label>区分名称（同一 CN 已有产品时必填）<input name="variant" maxlength="60"></label>
        <label>产品性质<select name="origin"><option value="OWN">本企业生产</option><option value="RESALE">外购转售</option></select></label>`;
    }
    if (item.kind === "PRECURSOR") {
      return `<label>用于哪个产品<select name="productRecordId" required>${productOptions(productId)}</select></label>${cn(p.cnOptions || [], p.suggestedCn, "前体 CN 编码")}
        <label>供应商<input name="supplier" maxlength="120" required value="${safe(p.supplier || "")}"></label>
        <label>供应商所在国<input name="country" maxlength="60" value="中国"></label><label>实际生产厂（可选）<input name="producer" maxlength="120"></label>`;
    }
    const links = records.filter((record) => record.kind === "production_link");
    const linkLabel = (link) => `${customerProductLabel(products.find((record) => record.id === link.productId) || { name: "产品待核对", cnCode: "" })} · ${facilities.get(link.facilityId) || "设施待核对"}`;
    const preferred = links.filter((link) => link.productId === productId);
    return `<label>外协所属的产品与设施<select name="linkId" required><option value="">请选择</option>${links.map((link) => `<option value="${safe(link.id)}" ${preferred.length === 1 && preferred[0].id === link.id ? "selected" : ""}>${safe(linkLabel(link))}</option>`).join("")}</select></label>
      <label>工序<select name="step" required>${p.step ? "" : '<option value="">请选择</option>'}${Object.entries(customerStepLabels).map(([key, label]) => `<option value="${key}" ${key === p.step ? "selected" : ""}>${safe(label)}</option>`).join("")}</select></label>
      <label>外协厂<input name="contractor" minlength="2" maxlength="120" required value="${safe(p.contractor || "")}"></label>
      <label>主要用能<select name="energy">${Object.entries(customerEnergyLabels).map(([key, label]) => `<option value="${key}" ${key === (p.energy || "UNKNOWN") ? "selected" : ""}>${safe(label)}</option>`).join("")}</select></label>`;
  }

  // The named confirmation that closes stage 03; outdated as soon as the scope changes.
  function customerScopeConfirmation(data, project, records) {
    const scope = (data.scope?.states || []).find((item) => item.projectId === project?.id);
    if (!scope) return "";
    const canEdit = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && ["SETUP_DRAFT", "ACTIVE"].includes(project.status);
    const name = (id) => { const record = records.find((item) => item.id === id); return record ? customerProductLabel(record) : "产品"; };
    const linkName = (id) => { const link = records.find((item) => item.id === id); return link ? `${name(link.productId)} · ${records.find((item) => item.id === link.facilityId)?.name || "设施"}` : "生产关系"; };
    const reason = (item) => ({ NO_PRODUCTS: "还没有登记出口欧盟的产品", CANDIDATES_OPEN: `还有 ${item.count} 条 Agent 候选未处理`,
      PRODUCT_UNLINKED: `${name(item.productId)}：未关联生产设施`, PRECURSORS_MISSING: `${name(item.productId)}：未列出前体（外购转售品不用列）`,
      OUTSOURCING_UNDECLARED: `${linkName(item.linkId)}：未说明有无外协工序` }[item.code] || "范围尚未完成");
    const confirmation = scope.confirmation;
    const time = confirmation ? new Date(confirmation.confirmedAt).toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    const status = confirmation?.current ? statusChip(`第 ${confirmation.revision} 版 · 已确认`)
      : confirmation ? statusChip(`第 ${confirmation.revision} 版确认后有改动`, "warn") : statusChip("尚未确认", "warn");
    const ready = !scope.blockers.length && !confirmation?.current;
    return `<section class="panel scope-confirm" aria-labelledby="customerScopeConfirmTitle" data-scope-sha="${safe(scope.sha256)}">
      <div class="panel-head"><div><h2 id="customerScopeConfirmTitle">${safe(project.year)} 年度范围确认</h2>
        <small>${scope.counts.products} 项产品 · ${scope.counts.facilities} 座设施 · ${scope.counts.links} 条生产关系。确认的是本页当前内容；之后任何改动都需要重新确认。</small></div>${status}</div>
      ${confirmation ? `<p class="workbench-quiet">第 ${confirmation.revision} 版由 ${safe(confirmation.confirmedBy)} 于 ${safe(time)} 确认${confirmation.note ? `：${safe(confirmation.note)}` : ""}。</p>` : ""}
      ${scope.blockers.length ? `<p>确认前还需要完成：</p><ul class="scope-confirm__blockers">${scope.blockers.map((item) => `<li>${safe(reason(item))}</li>`).join("")}</ul>` : ""}
      ${canEdit && ready ? `<form id="customerScopeConfirmForm" class="scope-confirm__form"><label>说明（可选）<input name="note" maxlength="500" placeholder="例如：按 2026 年报关单与 BOM 核对"></label>
        <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">以我的名义确认 ${safe(project.year)} 年度范围</button></div>
        <p id="customerScopeConfirmFeedback" role="status"></p></form>`
        : !canEdit && ready ? "<small>由企业管理员或项目协调人确认。</small>" : ""}
    </section>`;
  }

  function customerScopeSection(data, project, records) {
    if (!project) return "";
    const canEdit = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && project.status === "SETUP_DRAFT";
    const facilities = records.filter((record) => record.kind === "facility");
    const requests = new Set(records.filter((record) => record.kind === "material_request" && record.dataItemCode === "SCOPE_DOCUMENTS").map((record) => record.id));
    const files = (data.evidence || []).filter((item) => requests.has(item.materialRequestId));
    const extraction = new Map((data.usage?.extractions || []).map((item) => [item.evidenceId, item]));
    const agentOn = Boolean(data.capabilities?.agentExtraction);
    const fileState = (item) => {
      if (item.scanStatus !== "CLEAN" || item.parseStatus !== "SUCCEEDED") return customerEvidenceStatusLabel(item);
      const job = extraction.get(item.id);
      if (!job) return agentOn ? "等待 Agent 识别" : "已保存；Agent 识别尚未开启";
      return { QUEUED: "Agent 识别中", RUNNING: "Agent 识别中", SUCCEEDED: "Agent 已识别", NEEDS_MANUAL_REVIEW: "Agent 无法可靠识别，请在下方表单中手动填写", FAILED: "识别失败，可稍后重试" }[job.status] || "等待 Agent 识别";
    };
    const candidates = (data.scope?.candidates || []).filter((item) => item.projectId === project.id);
    const open = candidates.filter((item) => item.status === "READY_FOR_REVIEW");
    const decided = candidates.filter((item) => item.status !== "READY_FOR_REVIEW");
    const cards = open.map((item) => `<form class="scope-candidate" data-scope-candidate="${safe(item.id)}" data-revision="${safe(item.revision)}">
        <div class="scope-candidate__head"><span class="status-chip">${safe(customerScopeKinds[item.kind])}</span><strong>${safe(item.proposal.name)}</strong>
          ${item.proposal.hsCode ? `<small>资料编码 ${safe(item.proposal.hsCode)}</small>` : ""}${item.proposal.destination ? `<small>${safe(item.proposal.destination)}</small>` : ""}</div>
        <div class="scope-candidate__source"><small>来源：${safe(item.filename)}</small>${customerScopeSource(item)}</div>
        ${item.flags.length ? `<ul class="scope-candidate__flags">${item.flags.map((flag) => `<li>${safe(customerScopeFlags[flag] || flag)}</li>`).join("")}</ul>` : ""}
        ${canEdit ? `<fieldset class="scope-candidate__fields"><legend class="sr-only">采用时写入的内容</legend>${customerScopeFields(item, records)}</fieldset>
        <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">采用</button>
          <input name="note" maxlength="500" placeholder="不采用的原因（可选）" aria-label="不采用的原因"><button class="button button--secondary" type="button" data-scope-reject>不采用</button></div>
        <p class="scope-candidate__feedback" role="status"></p>` : "<small>由企业管理员或项目协调人决定是否采用。</small>"}
      </form>`).join("");
    const upload = canEdit && data.capabilities?.evidenceUpload ? `<form id="customerScopeUploadForm" class="scope-upload" data-scope-upload>
        <label>资料种类<select name="declaredDocumentType">${Object.entries(customerScopeDocuments).map(([key, label]) => `<option value="${key}">${safe(label)}</option>`).join("")}</select></label>
        <label>原文件（PDF、XLSX、TXT、CSV，最多 3 MiB）<input name="scopeFile" type="file" accept=".pdf,.xlsx,.jpg,.jpeg,.png,.txt,.csv" required></label>
        <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">上传，由 Agent 识别</button></div>
        <p id="customerScopeUploadFeedback" role="status"></p></form>` : "";
    const fileList = files.length ? `<ul class="scope-files">${files.map((item) => `<li><strong>${safe(item.filename)}</strong> · ${safe(customerScopeDocuments[item.declaredDocumentType] || "资料")} · ${safe(fileState(item))}</li>`).join("")}</ul>` : "";
    // Files still being checked, parsed or read: the page refreshes itself until they settle.
    const pending = files.some((item) => ["QUEUED", "RUNNING"].includes(item.scanStatus) || (item.scanStatus === "CLEAN" && ["QUEUED", "RUNNING"].includes(item.parseStatus))
      || (agentOn && item.parseStatus === "SUCCEEDED" && (!extraction.get(item.id) || ["QUEUED", "RUNNING"].includes(extraction.get(item.id).status))));
    return `<section class="panel scope-agent" aria-labelledby="customerScopeTitle"${pending ? " data-scope-pending" : ""}><div class="panel-head"><div><h2 id="customerScopeTitle">Agent 候选 · 年度范围</h2>
        <small>上传报关单、发运台账、产品清单、BOM、采购发票或外发加工单，Agent 读出产品、前体和外协工序，标明出处；采用后才写入。${agentOn ? "" : "Agent 识别尚未开启：资料会先保存，开启后自动识别。"}</small></div>
        <span class="status-chip ${open.length ? "warn" : ""}">${open.length ? `${open.length} 条待处理` : "暂无待处理候选"}</span></div>
      ${upload}${fileList}${cards ? `<div class="scope-candidates">${cards}</div>` : ""}
      ${decided.length ? `<p class="workbench-quiet">已处理 ${decided.length} 条：采用 ${decided.filter((item) => item.status === "ACCEPTED").length} 条，不采用 ${decided.filter((item) => item.status === "REJECTED").length} 条。</p>` : ""}
    </section>`;
  }

  function customerPrecursorOptions(records, projectId, facilityId, basis) {
    const made = new Set(records.filter((record) => record.projectId === projectId && record.kind === "production_link" && record.facilityId === facilityId).map((record) => record.productId));
    const options = new Map();
    for (const product of records.filter((record) => record.kind === "product" && made.has(record.id))) for (const { cnCode, sourcing, supplier = "", country = "", producer = "" } of product.precursors || []) {
      if (["DIRECT_SEE", "EMBEDDED_ALLOCATION"].includes(basis) && sourcing !== "PURCHASED") continue;
      const precursor = { cnCode, sourcing, supplier, country, producer };
      const productRecordId = basis === "ISSUED_QUANTITY" ? product.id : null;
      options.set(JSON.stringify({ productRecordId, precursor }), `${productRecordId ? `${customerProductLabel(product)} ← ` : ""}${customerPrecursorLabel(precursor)}`);
    }
    return [...options].map(([value, label]) => ({ value, label }));
  }
  const customerPrecursorLines = (item) => item.outsourcedStep ? `<small>${safe(customerStepLabel(item.outsourcedStep))}</small>${item.sourceLocators?.allocation ? `<small>本企业 ${safe(item.sourceLocators.allocation.ownBase)} ／ 总 ${safe(item.sourceLocators.allocation.totalBase)} ${safe(customerBaseUnits[item.sourceLocators.allocation.baseUnit])}</small>` : ""}` : !customerDataItems[item.dataItemCode]?.perPrecursor ? "" : `${item.precursor ? `<small>${safe(customerPrecursorLabel(item.precursor))}</small>` : ""}<small>${safe(customerBasisLabels[item.outputBasis])} · 单据 ${safe(item.documentRef)}</small>${item.verification ? `<small>第三方核查：${safe(item.verification.verifier)} · ${safe(item.verification.reportNo)}${item.verification.outdated ? "（报告已更正）" : ""}</small>` : ""}`;
  const customerUnverified = (item) => Boolean(customerDataItems[item.dataItemCode]?.verified) && (!item.verification || item.verification.outdated);
  const customerProductLabel = (item) => `${item.name}${item.variant ? ` · ${item.variant}` : ""} · CN ${item.cnCode}`;
  const customerItemLabel = (code) => customerDataItems[code]?.label || "数据";
  const customerAmount = (item) => `<strong>${safe(item.rawValue)} ${safe(item.rawUnit)}</strong>${Number(item.value) !== Number(String(item.rawValue).replace(/,/g, "")) ? `<small>= ${safe(Number(item.value).toLocaleString("en-US", { maximumFractionDigits: 6 }))} ${safe(item.unit)}</small>` : ""}<small>${safe(item.periodStart)} 至 ${safe(item.periodEnd)}</small>`;

  function customerPrecursorRow(item = {}) {
    const purchased = item.sourcing !== "OWN";
    return `<fieldset class="customer-precursor-row" data-precursor-row><legend>前体</legend>
      <label>前体 CN 码<input name="cnCode" inputmode="numeric" maxlength="10" required value="${safe(item.cnCode || "")}"></label>
      <label>来源<select name="sourcing"><option value="PURCHASED" ${purchased ? "selected" : ""}>外购</option><option value="OWN" ${purchased ? "" : "selected"}>自产</option></select></label>
      <label data-precursor-purchased ${purchased ? "" : "hidden"}>供应商<input name="supplier" maxlength="120" value="${safe(item.supplier || "")}" ${purchased ? "required" : ""}></label>
      <label data-precursor-purchased ${purchased ? "" : "hidden"}>原产国（可稍后补充）<input name="country" maxlength="60" value="${safe(item.country || "")}"></label>
      <label data-precursor-purchased ${purchased ? "" : "hidden"}>实际生产厂（供应商不是生产厂时填写）<input name="producer" maxlength="120" value="${safe(item.producer || "")}"></label>
      <label>单耗 吨/吨（可稍后补充）<input name="consumption" inputmode="decimal" maxlength="10" value="${safe(item.consumption || "")}"></label>
      <button class="text-button" type="button" data-precursor-remove>移除</button></fieldset>`;
  }

  function customerPrecursorForm(data, project, products) {
    const canEdit = project?.status === "SETUP_DRAFT" && data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role));
    if (!canEdit || !products.length) return "";
    return `<section class="customer-portal__panel customer-portal__next" aria-labelledby="customerPrecursorTitle"><div><h2 id="customerPrecursorTitle">前体与同 CN 产品</h2>
      <p>同一 CN 码的产品，只要前体不同就要单独列出，产量和后续核算分别进行。前体的 CN 码、来源、供应商、原产国或实际生产厂任一不同，即为不同前体。</p></div>
      <form id="customerPrecursorForm">
        <label class="customer-portal__wide-field">操作<select name="target">${products.map((item) => `<option value="${safe(item.id)}">编辑：${safe(customerProductLabel(item))}</option>`).join("")}${products.map((item) => `<option value="new:${safe(item.id)}">新增同 CN 产品：${safe(item.name)} · CN ${safe(item.cnCode)}</option>`).join("")}</select></label>
        <label class="customer-portal__wide-field">区分名称<input name="variant" maxlength="60" placeholder="例如：外购甲厂方坯"></label>
        <label class="customer-portal__wide-field">产品性质<select name="origin"><option value="OWN">本厂生产</option><option value="RESALE">外购转售（不计入本厂排放）</option></select></label>
        ${data.capabilities?.precursorSuggest ? `<details class="customer-portal__wide-field"><summary>不清楚前体？先推算</summary>
          <label>工艺说明（可选）<textarea name="productionRoute" rows="2" maxlength="400" placeholder="例如：外购方坯，加热后热轧"></textarea></label>
          <p>系统会把 CN 码、商品目录描述和上面的说明发送给模型服务。请勿填写企业、供应商名称或联系方式。结果是典型工艺的推算，须由企业核对；单耗仅供参考，不会自动填入。</p>
          <button class="button button--secondary" type="button" data-precursor-suggest>推算前体</button><div data-precursor-suggestions role="status"></div></details>` : ""}
        <div class="customer-portal__wide-field" data-precursor-rows></div>
        <div class="customer-portal__form-actions"><button class="button button--secondary" type="button" data-precursor-add>添加前体</button><button class="button button--primary" type="submit">保存</button></div>
      </form><p id="customerPrecursorFeedback" role="status"></p></section>`;
  }

  const customerEstimateIssues = { RESALE_PRODUCT: "外购转售品", SECTOR_NOT_SUPPORTED: "目前只支持钢铁和铝", OUTPUT_MISSING: "缺少产量", OUTPUT_NOT_QUALIFIED: "产量不是合格品产量", FUEL_STATUS_UNKNOWN: "未说明厂内是否有燃料燃烧",
    FUEL_CONTRADICTION: "已声明无燃料，但有燃料数据", FUEL_FACTOR_NOT_APPROVED: "有燃料数据，但排放因子尚未由 Lumino 专家确定", PRECURSORS_NOT_LISTED: "未列出前体", OWN_PRECURSOR_NOT_SUPPORTED: "自产前体暂不支持",
    PRECURSOR_QUANTITY_MISSING: "缺少前体数量", PRECURSOR_ISSUE_MISSING: "该产品缺少领用量", ALLOCATION_NOT_POSSIBLE: "前体用于多个产品，缺少产量或单耗，无法分摊", PRECURSOR_OUTSIDE_OUTPUT_PERIOD: "前体单据日期不在产量期间内",
    SEVERAL_DECLARATIONS: "有多份供应商声明", DECLARATION_PERIOD: "供应商声明没有覆盖产量期间", ORIGIN_UNKNOWN: "前体原产国未填写或无法识别", DEFAULT_NOT_AVAILABLE: "默认值表没有该原产国与编码", OUTSOURCED_STATUS_UNKNOWN: "未说明是否有外协工序",
    OUTSOURCED_REVIEW: "其他外协工序是否计入须由专业人员判断", OUTSOURCED_FUEL_NOT_SUPPORTED: "外协工序使用天然气以外的燃料，暂不支持", OUTSOURCED_ENERGY_UNKNOWN: "外协工序用能方式不清楚", OUTSOURCED_GAP: "外协工序缺少用气数据，登记为缺口（不按零处理）",
    OUTSOURCED_MIXED_BASIS: "同一外协工序混用了批次计量与比例分摊", OUTSOURCED_FACTOR_NOT_APPROVED: "已有外协用气数据，但排放因子尚未由 Lumino 专家确定",
    OUTSOURCED_TOTALS_DIFFER: "同一外协账单的期间、总量或分摊依据不一致", OUTSOURCED_OVER_ALLOCATED: "各产品分摊量合计超过外协厂总量", OUTSOURCED_OUTSIDE_OUTPUT_PERIOD: "外协用气期间不在产量期间内", OUTSOURCED_PERIOD_GAP: "外协用气没有覆盖全部产量期间",
    COST_YEAR_NOT_SUPPORTED: "目前只提供 2026 年的免费配额与证书成本", BENCHMARK_MISSING: "法规基准表没有该编码", PRODUCTION_ROUTE_NEEDED: "该编码的基准取决于本厂工艺路线，暂不支持", SUPPLIER_ALLOCATION_MISSING: "供应商声明没有经核查的免费配额数值", SUPPLIER_ALLOCATION_MISMATCH: "供应商的排放与免费配额不是同一声明、核查报告或期间", PRECURSOR_ROUTE_UNKNOWN: "无法确定前体的默认工艺路线", FUEL_ALLOCATION_OUTPUT_MISSING: "同一设施有产品缺少产量，燃料排放无法按产量分摊", FUEL_NOT_SELECTED: "有燃料数据但没有选用于本年度", };
  const customerEstimateNotes = { FUEL_BY_OUTPUT: "设施的燃料排放按产量分摊到该设施的各产品；排放因子由 Lumino 专家确定并注明出处。", INTERNAL_ONLY: "内部测算，不是经核查的排放结果，不能用于申报。", DIRECT_ONLY: "只计直接排放。", OUTSOURCED_NOT_INCLUDED: "不含外协工序（如喷涂）的排放，可能偏低。", OUTSOURCED_AS_DECLARED: "外协工序以企业声明为准：热浸镀锌计入，电镀不计入，用电工序只计间接排放故不计入。", STOCK_CHANGE_NOT_INCLUDED: "按采购量或入库量计算，未扣除库存变化。", PARTIAL_YEAR: "产量未覆盖全年。",
    COST_PER_TONNE: "证书成本按每吨产品、各季度已公布价格分别列出，适用哪一季取决于进口时间；未扣除原产国已付碳价，未考虑进口商 50 吨豁免。", LISTED_PRECURSORS_ONLY: "免费配额只含已列出的前体，厂内中间产品未单独计入，可能偏低。" };

  function customerStepRow(item = {}) {
    const options = (labels, value) => Object.entries(labels).map(([key, label]) => `<option value="${key}" ${key === value ? "selected" : ""}>${label}</option>`).join("");
    return `<fieldset class="customer-precursor-row" data-step-row><legend>外协工序</legend><label>工序<select name="step">${options(customerStepLabels, item.step || "COATING")}</select></label>
      <label>外协厂<input name="contractor" minlength="2" maxlength="120" required value="${safe(item.contractor || "")}"></label><label>主要用能<select name="energy">${options(customerEnergyLabels, item.energy || "UNKNOWN")}</select></label>
      <button class="text-button" type="button" data-step-remove>移除</button></fieldset>`;
  }

  function customerOutsourcedForm(links, products, facilities) {
    const label = (link) => `${products.get(link.productId) || "产品待核对"} · ${facilities.get(link.facilityId) || "设施待核对"}`;
    const summary = links.map((link) => `<li>${safe(label(link))}：${!link.outsourced ? "未说明" : link.outsourced.length ? link.outsourced.map((row) => `${safe(customerStepLabel(row))}（${safe(customerEnergyLabels[row.energy])}）`).join("、") : "已声明没有外协工序"}</li>`).join("");
    return `<section class="customer-portal__panel customer-portal__next" aria-labelledby="customerOutsourcedTitle"><div><h2 id="customerOutsourcedTitle">外协工序</h2><p>按产品说明是否有委托外厂的工序。没有也要声明；用天然气的工序还需收集外协厂用气资料。</p></div><ul>${summary}</ul>
      <form id="customerOutsourcedForm"><label class="customer-portal__wide-field">产品与设施<select name="link">${links.map((link) => `<option value="${safe(link.id)}">${safe(label(link))}</option>`).join("")}</select></label>
        <div class="customer-portal__wide-field" data-step-rows></div><div class="customer-portal__form-actions"><button class="button button--secondary" type="button" data-step-add>添加外协工序</button><button class="button button--primary" type="submit">声明没有外协工序</button></div></form></section>`;
  }

  // 03: the outsourcing statement belongs to the scope, on the products page.
  function customerScopeOutsourced(data, project, records) {
    const canEdit = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && project?.status === "SETUP_DRAFT";
    const links = records.filter((record) => record.kind === "production_link");
    if (!canEdit || !links.length) return "";
    const facilities = new Map(records.filter((record) => record.kind === "facility").map((record) => [record.id, record.name]));
    const products = new Map(records.filter((record) => record.kind === "product").map((record) => [record.id, customerProductLabel(record)]));
    return customerOutsourcedForm(links, products, facilities);
  }

  function customerEstimate(state, snapshot, canEdit, facilities, fuelRows) {
    const result = state.estimate;
    const button = canEdit && snapshot ? `<button class="button button--primary" type="button" data-cbam-estimate="${safe(snapshot.id)}" ${snapshot.current ? "" : "disabled"}>按最新快照测算</button>` : "";
    const number = (value) => safe(Number(value).toLocaleString("en-US", { maximumFractionDigits: 4 }));
    const source = { VERIFIED_SUPPLIER: "已核查声明", EU_DEFAULT: "欧盟默认值（含加价）" };
    const cost = (item) => item.certificates === null || item.certificates === undefined ? "" : `<br><small>免费配额 ${number(item.sefa ?? item.allocation.sefa)}，每吨产品需 ${number(item.certificates)} 张证书；${item.costs.map((row) => `${safe(row.quarter)} 约 ${safe(row.perTonne.toFixed(2))} 欧元（${safe(row.price)} 欧元／张）`).join("，")}</small>`;
    const issueText = (list) => list.map((issue) => `${safe(customerEstimateIssues[issue.code] || issue.code)}${issue.detail ? `（${safe(issue.detail.step ? customerStepLabel(issue.detail) : customerPrecursorLabel(issue.detail))}）` : ""}`).join("；");
    const products = (result?.products || []).map((item) => `<li><strong>${safe(customerProductLabel(item))}</strong> · ${safe(facilities.get(item.facilityRecordId) || "设施待核对")}：${item.see === null ? `未计算` : `${number(item.see)} 吨 CO₂e／吨`}
      ${item.issues.length ? `<br><small>${issueText(item.issues)}</small>` : ""}
      ${item.see === null ? "" : item.precursors.map((line) => `<br><small>${safe(customerPrecursorLabel(line))}：${number(line.quantity)} 吨（${safe(customerBasisLabels[line.basis])}${line.allocated ? `，按产量×单耗分摊 ${number(line.share * 100)}%` : ""}）× ${number(line.value)}（${safe(source[line.source])}）</small>`).join("")}${cost(item)}${item.allocation?.issues.length ? `<br><small>未计算免费配额与成本：${issueText(item.allocation.issues)}</small>` : ""}</li>`).join("");
    const byCn = (result?.byCn || []).filter((item) => item.products > 1).map((item) => `<li>${safe(facilities.get(item.facilityRecordId) || "设施待核对")} · CN ${safe(item.cnCode)}：${item.see === null ? "有产品未计算，不给出加权值" : `按产量加权 ${number(item.see)} 吨 CO₂e／吨（${safe(item.products)} 个产品）${cost(item)}`}</li>`).join("");
    const notes = (result?.notes || ["INTERNAL_ONLY"]).map((code) => customerEstimateNotes[code]).join("");
    // The Lumino expert's review of this snapshot and estimate; an older one does not count.
    const review = state.review?.current ? state.review : null;
    const reviewTime = review ? new Date(review.createdAt).toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    const reviewNote = !result ? "" : review?.decision === "APPROVED" ? `<p class="estimate-review is-ok">Lumino 专家 ${safe(review.reviewer)} 已于 ${safe(reviewTime)} 复核签字。</p>`
      : review?.decision === "RETURNED" ? `<p class="estimate-review is-warn">Lumino 专家 ${safe(review.reviewer)} 退回：${safe(review.comment)}。请修改后重新锁定快照并测算。</p>`
        : '<p class="estimate-review">等待 Lumino 专家复核。</p>';
    return `<section class="customer-portal__panel customer-cbam-snapshot" aria-labelledby="customerEstimateTitle"><div class="customer-master__head"><h2 id="customerEstimateTitle">单位产品隐含排放与证书成本（内部测算）</h2>${button}</div>
      <p>${notes}</p>${reviewNote}${snapshot && !snapshot.current ? "<p>输入已变化，请先锁定新的快照。</p>" : ""}${fuelRows ? `<h3>厂内燃料</h3><ul>${fuelRows}</ul>` : ""}${products ? `<h3>测算结果</h3><ul>${products}</ul>` : ""}${byCn ? `<h3>同 CN 码加权</h3><ul>${byCn}</ul>` : ""}
      ${result ? `<p><small>数据包：${safe(result.dataPack)} · 测算人 ${safe(result.createdBy)} · ${safe(String(result.createdAt).slice(0, 10))} · 校验码 ${safe(result.sha256.slice(0, 16))}…</small></p>` : ""}</section>`;
  }

  function customerCbamInputs(data, project, records, view = "data") {
    const state = (data.cbam || []).find((item) => item.projectId === project?.id);
    if (!state) return "";
    const canEdit = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && ["SETUP_DRAFT", "ACTIVE"].includes(project.status);
    const facilities = new Map(records.filter((record) => record.kind === "facility").map((record) => [record.id, record.name]));
    const products = new Map(records.filter((record) => record.kind === "product").map((record) => [record.id, customerProductLabel(record)]));
    const links = records.filter((record) => record.kind === "production_link");
    const isLinked = (item) => links.some((link) => link.facilityId === item.facilityRecordId && (!item.productRecordId || link.productId === item.productRecordId));
    const productLine = (item) => item.productRecordId ? `<small>${safe(products.get(item.productRecordId) || "产品待核对")}</small>${item.outputBasis && !item.precursor ? `<small>${safe(customerBasisLabels[item.outputBasis])}</small>` : ""}` : "";
    const facts = (data.usage?.facts || []).filter((fact) => facilities.has(fact.facilityRecordId));
    const bound = new Set(state.bindings.map((item) => item.factId));
    const amount = (item) => `<small class="shared-type">${safe(customerItemLabel(item.dataItemCode))} · 第 ${safe(item.revision)} 版</small>${customerAmount(item)}`;
    // Each row says what the filters need: facility, item, the quarters it covers, its status.
    const quartersOf = (item) => { const from = Math.ceil(Number(String(item.periodStart).slice(5, 7)) / 3); const to = Math.ceil(Number(String(item.periodEnd).slice(5, 7)) / 3); return Array.from({ length: Math.max(1, to - from + 1) }, (_, i) => from + i).join(" "); };
    const row = (item, chip, actions, status) => `<tr class="shared-row" data-usage-row data-facility="${safe(item.facilityRecordId)}" data-item="${safe(item.dataItemCode)}" data-quarters="${safe(quartersOf(item))}" data-status="${safe(status)}"><td data-label="用量">${amount(item)}</td><td data-label="设施"><strong>${safe(facilities.get(item.facilityRecordId) || "设施待核对")}</strong>${productLine(item)}${customerPrecursorLines(item)}</td>
      <td data-label="CBAM 使用">${chip}</td><td data-label="操作"><div class="customer-usage__actions">${canEdit ? actions : ""}</div></td></tr>`;
    const boundRows = state.bindings.map((item) => {
      const latest = facts.find((fact) => fact.id === item.factId);
      const outdated = item.revision !== item.latestRevision;
      return { item, status: outdated ? "OUTDATED" : "USED", html: row(item, statusChip(outdated ? `已更正为第 ${safe(item.latestRevision)} 版` : !item.linked ? "设施未关联出口产品" : "已用于本年度", outdated || !item.linked ? "warn" : ""),
        `${outdated && latest ? `<button class="text-button" type="button" data-cbam-bind="${safe(item.factId)}" data-cbam-version="${safe(latest.versionId)}" data-cbam-replaces="${safe(item.id)}">改用第 ${safe(item.latestRevision)} 版</button>` : ""}<button class="text-button" type="button" data-cbam-withdraw="${safe(item.id)}">移除</button>`, outdated ? "OUTDATED" : "USED") };
    });
    const freeRows = facts.filter((fact) => !bound.has(fact.id)).map((fact) => ({ item: fact, status: "FREE", html: row(fact, statusChip(customerUnverified(fact) ? "未核查，不能用于核算" : isLinked(fact) ? "已确认，未使用" : "设施未关联出口产品", "warn"),
      isLinked(fact) && !customerUnverified(fact) ? `<button class="text-button" type="button" data-cbam-bind="${safe(fact.id)}" data-cbam-version="${safe(fact.versionId)}">用于 ${safe(project.year)} CBAM</button>` : "", "FREE") }));
    // Grouped for checking: facility → item → product (and precursor), months in order, with
    // the year and quarters of what is in use, the months not yet covered, and what is unused.
    const groupKey = (item) => [facilities.get(item.facilityRecordId) || "设施待核对", customerItemLabel(item.dataItemCode), item.productRecordId ? products.get(item.productRecordId) || "产品待核对" : "", item.precursor ? customerPrecursorLabel(item.precursor) : ""].join(" · ").replace(/( · )+$/, "");
    const groups = new Map();
    for (const entry of [...boundRows, ...freeRows]) groups.set(groupKey(entry.item), [...(groups.get(groupKey(entry.item)) || []), entry]);
    const fmt = (value) => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 3 });
    const year = Number(project.year);
    const groupRows = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, "zh-CN")).map(([key, entries]) => {
      entries.sort((a, b) => String(a.item.periodStart).localeCompare(String(b.item.periodStart)));
      const used = entries.filter((entry) => entry.status === "USED");
      const unit = used[0]?.item.unit || entries[0].item.unit || "";
      const total = used.reduce((sum, entry) => sum + Number(entry.item.value || 0), 0);
      const byQuarter = [1, 2, 3, 4].map((quarter) => used.filter((entry) => quartersOf(entry.item) === String(quarter)).reduce((sum, entry) => sum + Number(entry.item.value || 0), 0));
      const months = new Set();
      for (const entry of used) {
        const start = new Date(`${entry.item.periodStart}T00:00:00Z`); const end = new Date(`${entry.item.periodEnd}T00:00:00Z`);
        for (let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1)); d <= end; d.setUTCMonth(d.getUTCMonth() + 1)) if (d.getUTCFullYear() === year) months.add(d.getUTCMonth() + 1);
      }
      // Annual items and documents dated on one day (issue slips, invoices) have no months to cover.
      const annual = customerDataItems[entries[0].item.dataItemCode]?.annual || customerDataItems[entries[0].item.dataItemCode]?.perPrecursor;
      const missing = annual ? [] : Array.from({ length: 12 }, (_, i) => i + 1).filter((m) => !months.has(m));
      const free = entries.length - used.length;
      const summary = used.length ? `已选用合计 ${fmt(total)} ${safe(unit)}${customerDataItems[entries[0].item.dataItemCode]?.annual ? "" : `（${byQuarter.map((value, i) => `Q${i + 1} ${fmt(value)}`).join(" · ")}）`}` : "尚未选用";
      return `<tr class="usage-group" data-usage-group><th colspan="4"><strong>${safe(key)}</strong><span>${summary}</span>
        ${missing.length && used.length ? `<span class="usage-group__gap">缺 ${missing.length === 12 ? "全年" : missing.map((m) => `${m} 月`).join("、")}</span>` : ""}${free ? `<span class="usage-group__free">另有 ${free} 条未选用</span>` : ""}</th></tr>${entries.map((entry) => entry.html).join("")}`;
    }).join("");
    const filterOptions = (values) => [...new Map(values).entries()].map(([value, label]) => `<option value="${safe(value)}">${safe(label)}</option>`).join("");
    const listed = [...boundRows, ...freeRows].map((entry) => entry.item);
    const usageFilters = listed.length > 8 ? `<div class="usage-filters" data-usage-filters>
      <label>设施<select data-usage-filter="facility"><option value="">全部</option>${filterOptions(listed.map((item) => [item.facilityRecordId, facilities.get(item.facilityRecordId) || "设施待核对"]))}</select></label>
      <label>数据项<select data-usage-filter="item"><option value="">全部</option>${filterOptions(listed.map((item) => [item.dataItemCode, customerItemLabel(item.dataItemCode)]))}</select></label>
      <label>季度<select data-usage-filter="quarter"><option value="">全部</option>${[1, 2, 3, 4].map((q) => `<option value="${q}">Q${q}</option>`).join("")}</select></label>
      <label>状态<select data-usage-filter="status"><option value="">全部</option><option value="USED">已选用</option><option value="FREE">未使用</option><option value="OUTDATED">已更正待改用</option></select></label></div>` : "";
    const coverage = state.coverage.map((item) => `<li>${safe(facilities.get(item.facilityRecordId) || "设施待核对")} · ${safe(customerItemLabel(item.dataItemCode))}${item.productRecordId ? ` · ${safe(products.get(item.productRecordId) || "产品待核对")}` : ""}：已覆盖 ${safe(item.coveredDays)} / ${safe(item.daysInYear)} 天</li>`).join("");
    const precursorUse = (state.precursorUse || []).map((item) => `<li>${safe(facilities.get(item.facilityRecordId) || "设施待核对")}${item.productRecordId ? ` · ${safe(products.get(item.productRecordId) || "产品待核对")}` : ""} · ${safe(customerPrecursorLabel(item.precursor))} · ${safe(customerBasisLabels[item.basis])}：${item.total ? `${safe(Number(item.total).toLocaleString("en-US", { maximumFractionDigits: 6 }))} 吨（${safe(item.documents)} 条）` : "缺少"}</li>`).join("");
    const gapNote = (item) => {
      const sum = (basis) => (item.totals.find((entry) => entry.basis === basis)?.values || []).reduce((total, value) => total + Number(value.total), 0);
      const used = sum(item.basis);
      const gaps = item.totals.filter((entry) => entry.basis !== item.basis && Math.abs(sum(entry.basis) - used) > used * 0.02);
      return gaps.length ? `，与${gaps.map((entry) => customerBasisLabels[entry.basis]).join("、")}相差超过 2%，请核对库存或补齐单据` : "";
    };
    const precursorQuantity = (state.precursorQuantity || []).map((item) => `<li>${safe(facilities.get(item.facilityRecordId) || "设施待核对")} · ${safe(customerPrecursorLabel(item.precursor))}：${item.basis ? `按${safe(customerBasisLabels[item.basis])}${item.needsAllocation ? "，用于多个产品，须提供领料单才能分到产品" : ""}${item.missingProducts.length ? `，${safe(item.missingProducts.map((id) => products.get(id) || "产品待核对").join("、"))}缺少领用量` : ""}${gapNote(item)}` : "缺少"}</li>`).join("");
    const supplierEmissions = (state.supplierEmissions || []).map((item) => `<li>${safe(facilities.get(item.facilityRecordId) || "设施待核对")} · ${safe(customerPrecursorLabel(item.precursor))}：${item.values.length ? item.values.map((entry) => `${safe(Number(entry.value))} ${safe(entry.unit)}（${safe(entry.periodStart)} 至 ${safe(entry.periodEnd)}，已核查）`).join("；") : "缺少已核查的声明"}；免费配额：${item.allocations?.length ? item.allocations.map((entry) => `${safe(Number(entry.value))} ${safe(entry.unit)}`).join("；") : "缺少"}</li>`).join("");
    const lock = canEdit ? `<button class="button button--primary" type="button" data-cbam-snapshot ${state.ready && !state.snapshots[0]?.current ? "" : "disabled"}>锁定输入快照</button>` : "";
    // Production and precursors over different quarters: complete them, or lock with a reason.
    const mismatchLines = (state.periodMismatches || []).map((item) => `<li>${safe(facilities.get(item.facilityRecordId) || "设施待核对")} · ${safe(products.get(item.productRecordId) || "产品待核对")}：产量覆盖 ${safe(item.production.join("、") || "无")}，前体覆盖 ${safe(item.precursor.join("、") || "无")}</li>`).join("");
    const periodPanel = state.blockers?.includes("PERIOD_MISMATCH") ? `<div class="period-mismatch"><h3>前体与产量的季度不一致</h3><ul>${mismatchLines}</ul>
      <p>单位嵌入排放 = 前体用量 ÷ 产量，两者须覆盖相同的季度，否则结果偏低或偏高。请补齐缺少的季度；如确需先锁定（例如先出季度包），写明原因，原因会写入快照和交付包。</p>
      ${canEdit ? `<form class="period-mismatch__form" data-period-accept="${safe(project.id)}"><label>仍要锁定的原因<textarea name="reason" rows="2" maxlength="500" required placeholder="例如：Q2 领料单尚未归档，先出 Q1–Q2 季度包，年底补齐"></textarea></label>
        <div class="customer-portal__form-actions"><button class="button button--secondary" type="submit">写明原因，允许锁定</button></div><p role="status"></p></form>` : ""}</div>`
      : state.periodException ? `<p class="period-mismatch__accepted">前体与产量的季度不一致，已由 ${safe(state.periodException.acceptedBy)} 说明原因：${safe(state.periodException.reason)}</p>` : "";
    const hint = !state.bindings.length ? "先选择要用于本年度 CBAM 的数据。" : state.blockers?.includes("PERIOD_MISMATCH") ? "前体与产量覆盖的季度不一致，见下方。" : state.blockers?.includes("MIXED_OUTPUT_BASIS") ? "同一产品混用了不同产量口径，请只保留一种。" : state.blockers?.includes("VERIFICATION_OUTDATED") ? "供应商声明的核查报告已更正，请重新确认后再锁定。" : state.blockers?.includes("OVERLAPPING_SUPPLIER_VALUES") ? "同一前体有多个期间重叠的供应商数值，请只保留一个。" : state.blockers?.includes("ALLOCATION_OUTDATED") ? "外协分摊依据的用能记录已被更正，请重新录入。" : state.blockers?.includes("OUTSOURCED_TOTALS_DIFFER") ? "同一外协账单的期间、总量或分摊依据不一致，请核对。" : state.blockers?.includes("OUTSOURCED_OVER_ALLOCATED") ? "各产品分摊量合计超过外协厂总量，请核对。" : state.blockers?.length ? "同 CN 码的产品须分别列出前体后才能锁定。" : !state.ready ? "有数据已更正，或设施与产品的关系已变化，处理后才能锁定。"
      : state.snapshots[0]?.current ? "当前输入与最新快照一致。" : "输入已变化，可锁定新的快照。";
    const snapshots = state.snapshots.map((item) => `<li><strong>快照 ${safe(item.revision)}</strong> · ${safe(item.inputs.length)} 条数据 · ${safe(item.createdBy)} · ${safe(String(item.createdAt).slice(0, 10))} · ${item.current ? "与当前输入一致" : "旧输入，内容保持不变"}<br><small>校验码 ${safe(item.sha256.slice(0, 16))}…</small></li>`).join("");
    const current = state.snapshots[0];
    const fuelRows = records.filter((record) => record.kind === "facility" && links.some((link) => link.facilityId === record.id)).map((record) => {
      const none = record.noFuelYear === project.year;
      const recorded = facts.some((fact) => fact.facilityRecordId === record.id && customerDataItems[fact.dataItemCode]?.fuel);
      const action = !canEdit || project.status !== "SETUP_DRAFT" || (recorded && !none) ? "" : `<button class="text-button" type="button" data-cbam-nofuel="${safe(record.id)}" data-state="${none ? "withdraw" : "declare"}">${none ? "撤回声明" : "声明厂内无燃料燃烧"}</button>`;
      return `<li>${safe(record.name)}：${none ? "已声明本年度厂内无燃料燃烧" : recorded ? "已有燃料数据" : "未说明"} ${action}</li>`;
    }).join("");
    const estimateView = customerEstimate(state, current, canEdit, facilities, fuelRows);
    // The results and cost tabs show the estimate itself: each product's embedded emissions and certificate cost.
    if (view === "results") return realResultsView(customerPortalData, project, state, estimateView);
    if (view === "cost") return realCostView(customerPortalData, project, state);
    const bindable = canEdit ? facts.filter((fact) => !bound.has(fact.id) && isLinked(fact) && !customerUnverified(fact)) : [];
    const bindBatch = bindable.length > 1 ? `<div class="batch-bar"><button class="button button--primary" type="button" data-cbam-bind-all="${safe(JSON.stringify(bindable.map((fact) => [fact.id, fact.versionId])))}">全部用于 ${safe(project.year)} CBAM（${bindable.length} 条已确认数据）</button></div>` : "";
    const table = groupRows ? `${bindBatch}${usageFilters}<section class="ds-table shared-list shared-list--assets customer-usage" aria-label="CBAM 数据输入"><table><thead><tr><th>数据</th><th>设施</th><th>CBAM 使用</th><th></th></tr></thead><tbody>${groupRows}</tbody></table></section>` : "";
    // Fuel is declared per facility, before or without any confirmed data.
    if (!table && !snapshots) return fuelRows ? `<p class="workbench-quiet">尚无已确认的季度数据。上传的资料由 Agent 读出数值，经具名确认后列在这里。</p>
      <section class="customer-portal__panel customer-cbam-snapshot" aria-labelledby="customerFuelTitle"><h2 id="customerFuelTitle">厂内燃料</h2>
      <p>有燃料燃烧（锅炉、烘干、发电机、火焰切割等）就上传账单或台账；没有的，由企业管理员具名声明。</p><ul>${fuelRows}</ul></section>` : "";
    return `${table}<section class="customer-portal__panel customer-cbam-snapshot" aria-labelledby="customerCbamSnapshotTitle"><div class="customer-master__head"><h2 id="customerCbamSnapshotTitle">输入快照</h2>${lock}</div>
      <p>${hint}快照固定数据版本、产品、设施与生产关系，供后续核算使用；之后的更正不会改变旧快照。快照不是排放结果。</p>${periodPanel}${coverage ? `<ul>${coverage}</ul>` : ""}${precursorUse ? `<h3>前体数量</h3><p>只统计已选用于本年度的数据。采购、入库与领用分开列示，不相加；采购量不等于实际消耗量。</p><ul>${precursorUse}</ul><p>用于核算的口径：优先领用量，其次入库量，最后采购量。</p><ul>${precursorQuantity}</ul>` : ""}${supplierEmissions ? `<h3>供应商排放声明</h3><p>只有附第三方核查报告的声明可用于核算；缺少时，测算采用欧盟默认值。</p><ul>${supplierEmissions}</ul>` : ""}${snapshots ? `<ul>${snapshots}</ul>` : ""}</section>${estimateView}`;
  }

  function renderTenantCbamDetails(data, project, records, counts, productTab, dataTab) {
    const org = safe(data.tenant.name);
    const year = safe(project?.year || "待建立");
    const products = records.filter((record) => record.kind === "product");
    const facilities = records.filter((record) => record.kind === "facility");
    const links = records.filter((record) => record.kind === "production_link");
    const scopeAction = '<button class="text-button" type="button" data-customer-view="setup">查看或补充项目范围 →</button>';
    // What the scope confirmation says about the page as a whole.
    const scopeConfirmation = (data.scope?.states || []).find((item) => item.projectId === project?.id)?.confirmation;
    const scopeLabel = scopeConfirmation?.current ? [`第 ${scopeConfirmation.revision} 版已确认`, ""] : scopeConfirmation ? ["确认后有改动", "warn"] : ["范围草稿", "warn"];

    // The year at a glance: where each stage stands and which version of each record counts.
    const progress = project ? window.LuminoCbamProgress.cbamProgress(data, project.id) : null;
    const when = (value) => (value ? new Date(value).toLocaleDateString("zh-CN") : "");
    const scope = (data.scope?.states || []).find((item) => item.projectId === project?.id);
    const plan = (data.monitoringPlan || []).find((item) => item.projectId === project?.id);
    const cbam = (data.cbam || []).find((item) => item.projectId === project?.id);
    const verification = (data.verification || []).find((item) => item.projectId === project?.id)?.case;
    const versions = project ? [
      ["年度范围", scope?.confirmation ? `第 ${scope.confirmation.revision} 版 · ${scope.confirmation.confirmedBy} ${when(scope.confirmation.confirmedAt)}${scope.confirmation.current ? "" : " · 已有改动，待重新确认"}` : "尚未确认", "products"],
      ["监测计划", plan?.signed ? `第 ${plan.signed.revision} 版已签收 · ${plan.signed.decidedBy}${plan.signed.current ? "" : " · 范围有改动，修订中"}` : plan?.published ? `第 ${plan.published.revision} 版 · ${{ PUBLISHED: "待签收", CHANGES_REQUESTED: "已要求修改" }[plan.published.status] || plan.published.status}` : "Lumino 起草中", "cbam-deliverables"],
      ["输入快照", cbam?.snapshots?.[0] ? `第 ${cbam.snapshots[0].revision} 版 · ${when(cbam.snapshots[0].createdAt)}${cbam.snapshots[0].current ? "" : " · 输入已变化"}` : "尚未锁定", "data-calculation"],
      ["内部测算", cbam?.estimate ? `已完成 · ${when(cbam.estimate.createdAt)}` : "尚未测算", "data-calculation"],
      ["专家复核", cbam?.review?.current ? `${cbam.review.decision === "APPROVED" ? "已签字" : "已退回"} · ${cbam.review.reviewer}` : cbam?.estimate ? "等待复核" : "—", "data-calculation"],
      ["交付包", cbam?.review?.current && cbam.review.decision === "APPROVED" ? (cbam.approval?.current ? `可下载 · 已由 ${cbam.approval.approvedBy} 批准` : "可下载 · 待审批人批准") : "专家签字后可下载", "cbam-deliverables"],
      ["第三方核查", verification ? (verification.status === "CLOSED" ? `结论：${{ VERIFIED: "通过", VERIFIED_WITH_COMMENTS: "通过（附意见）", NOT_VERIFIED: "未通过" }[verification.conclusion]} · 报告 ${verification.reportRef}` : `进行中 · ${verification.verifier}`) : "尚未发起", "cbam-deliverables"],
    ] : [];
    const stageRows = (progress?.stages || []).map((stage) => `<li><span>${safe(stage.id)} ${safe(stage.title)}</span><small>${safe(stage.summary)}</small>${statusChip({ DONE: "已完成", OPEN: "待处理", WAITING: "等待", OFFLINE: "线下进行" }[stage.state], stage.state === "DONE" ? "" : "warn")}</li>`).join("");
    document.querySelector('[data-customer-view-panel="annual"]').innerHTML = `
      ${pageHeader(`${org} / CBAM`, `${year} 年度项目`, `<div class="head-actions">${project && realIsEditor(data) && typeof customerNextYear === "function" && customerNextYear() === Number(project.year) + 1 ? `<button class="button button--secondary button--sm" type="button" data-customer-view="new-year">新建 ${Number(project.year) + 1} 年度 →</button>` : ""}${statusChip(progress ? `${progress.phases.done}/5 阶段已完成${progress.phases.current ? ` · 当前：${progress.phases.current.title}` : ""}` : "待建立", progress?.next ? "warn" : "")}</div>`)}
      <section class="annual-real">
        ${project ? `<section class="panel"><div class="panel-head"><div><h2>当前版本</h2><small>每项只看最新有效的一版；之后的改动需要重新确认、复核或签收。</small></div></div>
          <table class="data-table annual-versions"><tbody>${versions.map(([name, value, view]) => `<tr><th scope="row">${safe(name)}</th><td>${safe(value)}</td><td><button class="text-button" type="button" data-customer-view="${view}">查看 →</button></td></tr>`).join("")}</tbody></table></section>
        ${realAnnualCards(data, project, records, progress)}`
          : systemStatePanel({ title: "尚未建立年度项目", reason: "先确认企业与年度，再进入 CBAM 项目。", primary: { label: "建立年度项目", attrs: 'data-customer-view="setup"' } })}
      </section>`;

    const productRows = products.map((record) => `<div class="prod-row"><div class="prod-row__name"><strong>${safe(record.name)}</strong><small>${safe(record.variant || "企业已登记")}</small></div>
      <span class="prod-row__cn">${safe(record.cnCode)}</span><div class="prod-row__cfg"><span>${links.filter((link) => link.productId === record.id).map((link) => facilities.find((facility) => facility.id === link.facilityId)?.name || "设施待核对").map(safe).join("、") || "生产设施待关联"}</span><small>${(record.precursors || []).length ? record.precursors.map((item) => safe(`${item.sourcing === "OWN" ? "自产" : item.supplier} ${item.cnCode}`)).join("；") : "前体待补充"}</small></div><div class="prod-row__scope">${statusChip(scopeLabel[0], scopeLabel[1])}</div></div>`).join("");
    const facilityRows = facilities.map((record) => `<div class="prod-fac"><div class="prod-fac__top"><strong>${safe(record.name)}</strong>${statusChip("已登记")}</div><small class="prod-fac__code">${safe(record.location)}</small><span class="prod-fac__proc">关联 ${links.filter((link) => link.facilityId === record.id).length} 项产品</span></div>`).join("");
    const productContent = productTab === "products"
      ? `${customerScopeConfirmation(data, project, records)}${customerScopeSection(data, project, records)}<section class="panel prod-table"><div class="panel-head"><div><h2>出口欧盟的产品与 CN 编码</h2><small>报关归类仍需企业具名核对。</small></div></div>
          <div class="prod-table__head" aria-hidden="true"><span>产品</span><span>CN Code</span><span>生产配置</span><span>状态</span></div>
          <div class="prod-table__body">${productRows || '<p class="workbench-quiet">尚未登记产品 CN 码。</p>'}</div></section>${customerPrecursorForm(data, project, products)}
          <div data-customer-slot="links"></div>${customerScopeOutsourced(data, project, records)}`
      : productTab === "facilities"
        ? `<section class="panel prod-facilities"><div class="panel-head"><div><h2>生产设施与路线</h2><small>前体 → 本厂工序与外协 → 出口产品；不在本年度范围的设施也列出</small></div></div>${realFacilityRoutes(records) || facilityRows || '<p class="workbench-quiet">尚未登记生产设施。</p>'}</section>`
        : (project && realScopeHistory(data, project)) || systemStatePanel({ title: "尚无导入与变更记录", reason: "产品与设施的变更记录会随正式导入和确认形成。", primary: { label: "查看项目范围", attrs: 'data-customer-view="setup"' } });
    document.querySelector('[data-customer-view-panel="products"]').innerHTML = `
      ${pageHeader(`${org} / CBAM`, "产品与设施", `<div class="head-actions">${project ? window.LuminoTenantAgent?.button("03") || "" : ""}${statusChip(`${year} · ${scopeLabel[0]}`, scopeLabel[1])}</div>`)}
      ${cbamSectionTabs([["products", "产品与 CN 编码"], ["facilities", "设施与生产路线"], ["changes", "导入与变更记录"]], productTab, "产品与设施内部页面", "products")}
      <section class="prod-page" aria-label="产品与设施"><p class="prod-intro">本页只显示当前企业已保存的产品、设施和生产关系。</p>${productContent}${scopeAction}</section>`;

    const dataReason = !links.length ? "先在“产品与设施”页建立产品与实际生产设施的关系，再准备季度活动数据。"
      : `已建立 ${links.length} 条生产关系。上传的资料由 Agent 读出数值，经具名确认后列在这里。`;
    // Where the calculation stands, for the page header.
    const calcLabel = !cbam?.snapshots?.[0] ? ["尚未核算", "warn"] : !cbam.snapshots[0].current ? ["输入已变化，待重新锁定", "warn"] : !cbam.estimate ? ["快照已锁定，待测算", "warn"]
      : cbam.review?.current && cbam.review.decision === "APPROVED" ? ["测算已经专家签字", ""] : cbam.review?.current ? ["专家已退回", "warn"] : ["已测算，待专家复核", "warn"];
    const dataTitle = { data: "尚无已确认的季度数据", results: "尚无正式计算结果", cost: "尚无成本情景" }[dataTab];
    const inputs = customerCbamInputs(data, project, records, dataTab);
    document.querySelector('[data-customer-view-panel="data-calculation"]').innerHTML = `
      ${pageHeader(`${org} / CBAM`, "数据与核算", `<div class="head-actions">${project ? window.LuminoTenantAgent?.button("06") || "" : ""}${statusChip(`${year} · ${calcLabel[0]}`, calcLabel[1])}</div>`)}
      ${cbamSectionTabs([["data", "材料与数据"], ["results", "计算结果"], ["cost", "成本情景"]], dataTab, "数据与核算内部页面", "data-calculation")}
      <p id="customerCbamFeedback" role="status"></p>${dataTab === "data" && project ? realDataOverview(data, project) : ""}${inputs || systemStatePanel({ title: dataTitle, reason: dataTab === "data" ? dataReason : "锁定输入快照并完成测算后，这里显示每个产品的隐含排放和证书成本。", primary: { label: "返回当前工作", attrs: 'data-customer-view="cbam"' } })}
      ${dataTab === "data" ? '<details class="manual-plans"><summary>补建材料计划（监测计划中没有的资料）</summary><div data-customer-slot="plans"></div></details>' : ""}`;

    // The signed estimate's deliverable; editors and approvers may download it.
    const signed = (data.cbam || []).find((item) => item.projectId === project?.id);
    const canDownload = data.user?.roles?.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const deliverableRow = signed?.review?.current && signed.review.decision === "APPROVED" && signed.snapshots?.[0] ? `<tr class="shared-row">
        <td data-label="服务"><span class="mono">CBAM</span></td>
        <td data-label="交付物"><strong>CBAM 交付包</strong><small>排放数据通报草稿与计算底稿 · 快照第 ${safe(signed.snapshots[0].revision)} 版</small></td>
        <td data-label="接收方 · 更新"><small>Lumino 专家 ${safe(signed.review.reviewer)} 签字 · ${safe(new Date(signed.review.createdAt).toLocaleString("zh-CN", { hour12: false }))}</small></td>
        <td data-label="状态">${!signed.snapshots[0].current ? statusChip("数据已更正，待重新签字", "warn") : signed.approval?.current ? statusChip(`已由 ${signed.approval.approvedBy} 批准`) : statusChip("待审批人批准", "warn")}</td>
        <td>${canDownload ? `<button class="text-button" type="button" data-cbam-deliverable="${safe(project.id)}">下载 Excel</button>` : "<small>由管理员、协调人或审批人下载</small>"}</td></tr>` : "";
    document.querySelector('[data-customer-view-panel="cbam-deliverables"]').innerHTML = `
      <div class="cbam-reports" data-template="T2">${pageHeader(`${org} / CBAM`, "报告与交付", statusChip(`${year} · ${deliverableRow ? "交付包可下载" : "尚无交付物"}`, deliverableRow ? "" : "warn"))}
        <section class="ds-table shared-list shared-list--deliverables cbam-reports__table" aria-label="CBAM 交付物"><table><thead><tr><th>服务</th><th>交付物</th><th>接收方 · 更新</th><th>状态</th><th></th></tr></thead>
          <tbody>${project ? realDeliverableRows(data, project, { service: true }) : ""}</tbody></table></section>
        <p class="deliverable-legend">状态顺序：未就绪 → 专家签字 → 审批人批准 → 发给进口商。记录“已发出”不等于进口商已接收。</p>
        ${deliverableRow ? customerDeliverableApproval(data, project, signed) : ""}
        ${customerVerificationSection(data, project, records)}
      </div>`;
  }

  // 04: the monitoring plan. Shared by the customer's delivery page and the expert page.
  const planStatus = { DRAFT: ["起草中", "warn"], PUBLISHED: ["待签收", "warn"], CHANGES_REQUESTED: ["已要求修改", "warn"], SIGNED: ["已签收", ""] };
  const planFrequency = { QUARTERLY: "每季度", ANNUAL: "每年" };
  function monitoringPlanHtml(plan, { editable = false, projectId = "" } = {}) {
    const when = (value) => (value ? new Date(value).toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
    const sections = plan.content.sections.map((section) => {
      if (section.id !== "data") return `<section class="plan-section"><h4>${safe(section.title)}</h4><ul>${section.lines.map((line) => `<li>${safe(line)}</li>`).join("")}</ul></section>`;
      const rows = section.items.map((item) => editable
        ? `<tr data-plan-item="${safe(item.key)}" data-original="${safe(JSON.stringify({ method: item.method, frequency: item.frequency, owner: item.owner || "", note: item.note || "" }))}"><td>${safe(item.facilityName)}</td><td><strong>${safe(item.title)}</strong><small>${safe(item.documents.join("、"))}</small></td>
            <td><textarea name="method" rows="2" maxlength="500">${safe(item.method)}</textarea></td>
            <td><select name="frequency">${Object.entries(planFrequency).map(([key, label]) => `<option value="${key}" ${key === item.frequency ? "selected" : ""}>${label}</option>`).join("")}</select></td>
            <td><input name="owner" maxlength="60" value="${safe(item.owner)}" placeholder="如：生产部"></td><td><input name="note" maxlength="300" value="${safe(item.note)}"></td>
            <td><button class="text-button" type="button" data-plan-save="${safe(projectId)}">保存修改</button></td></tr>`
        : `<tr><td>${safe(item.facilityName)}</td><td><strong>${safe(item.title)}</strong><small>${safe(item.documents.join("、") || "—")}</small></td><td>${safe(item.method)}</td>
            <td>${safe(planFrequency[item.frequency])}</td><td>${safe(item.owner || "待指定")}</td><td>${safe(item.note || "")}</td></tr>`).join("");
      return `<section class="plan-section"><h4>${safe(section.title)}</h4><div class="plan-table"><table class="data-table"><thead><tr><th>设施</th><th>材料与单据</th><th>方法</th><th>频率</th><th>负责人</th><th>备注</th>${editable ? "<th></th>" : ""}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
    }).join("");
    const comments = (plan.comments || []).map((item) => `<li><strong>${item.side === "LUMINO" ? "Lumino" : "企业"} · ${safe(item.author)} · ${safe(item.section)}</strong> <small>${safe(when(item.at))}</small><br>${safe(item.text)}</li>`).join("");
    const [label, tone] = planStatus[plan.status];
    return `<div class="plan-head">${statusChip(`第 ${plan.revision} 版 · ${label}`, tone)}<small>编制 ${safe(plan.preparedBy)}${plan.publishedAt ? ` · 发布 ${safe(when(plan.publishedAt))}` : ""}${plan.decidedAt ? ` · ${plan.status === "SIGNED" ? "签收" : "要求修改"} ${safe(plan.decidedBy)} ${safe(when(plan.decidedAt))}` : ""}${plan.current === false ? " · 年度范围已有改动" : ""}</small></div>
      ${plan.decisionNote ? `<p class="estimate-review is-warn">修改要求：${safe(plan.decisionNote)}</p>` : ""}${sections}
      ${comments ? `<section class="plan-section"><h4>批注</h4><ul class="verification-history">${comments}</ul></section>` : ""}`;
  }

  function customerMonitoringPlanSection(data, project) {
    const state = (data.monitoringPlan || []).find((item) => item.projectId === project?.id);
    const plan = state?.published;
    if (!plan) return `<section class="panel verification-panel"><div class="panel-head"><h2>监测计划</h2></div><p class="workbench-quiet">${state?.drafting ? "Lumino 正在起草监测计划，发布后在这里审阅、批注和签收。" : "年度范围确认后，Lumino 会起草监测计划。"}</p></section>`;
    const roles = data.user?.roles || [];
    const canSign = roles.some((role) => ["customer_admin", "customer_owner"].includes(role)) && plan.status === "PUBLISHED" && plan.current;
    const sectionOptions = plan.content.sections.map((section) => `<option>${safe(section.title)}</option>`).join("");
    return `<section class="panel verification-panel" aria-labelledby="customerPlanTitle"><div class="panel-head"><div><h2 id="customerPlanTitle">监测计划</h2>
        <small>说明本年度收集哪些材料、怎么收集、由谁负责。签收后系统按计划建立材料计划。</small></div></div>
      ${monitoringPlanHtml(plan)}
      ${plan.status === "PUBLISHED" ? `<form class="plan-comment" data-plan-comment="${safe(project.id)}"><label>批注位置<select name="section"><option>全文</option>${sectionOptions}</select></label>
        <label>批注<textarea name="text" rows="2" maxlength="2000" required></textarea></label><div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">提交批注</button></div></form>` : ""}
      ${canSign ? `<form class="plan-decide" data-plan-decide="${safe(project.id)}" data-sha="${safe(plan.contentSha256)}"><label>说明（要求修改时必填）<input name="note" maxlength="1000"></label>
        <div class="customer-portal__form-actions"><button class="button button--primary" type="button" data-plan-decision="sign">以我的名义签收第 ${safe(plan.revision)} 版</button><button class="button button--secondary" type="button" data-plan-decision="request_changes">要求修改</button></div>
        <p class="scope-candidate__feedback" role="status"></p></form>` : ""}
    </section>`;
  }

  // 09: third-party verification. Shared by the customer's delivery page and the expert page.
  const verificationSeverity = { NON_CONFORMITY: "不符合项", MISSTATEMENT: "错报", RECOMMENDATION: "改进建议" };
  const verificationConclusion = { VERIFIED: "核查通过", VERIFIED_WITH_COMMENTS: "核查通过（附意见）", NOT_VERIFIED: "核查未通过" };
  const verificationStatus = { OPEN: ["待回复", "warn"], ANSWERED: ["已回复，待核查机构关闭", ""], CLOSED: ["已关闭", ""] };
  function verificationFindings(current, { bindings = [], facilities = new Map(), canRespond = false, lumino = false, projectId = "" } = {}) {
    const binding = (id) => { const item = bindings.find((row) => row.id === id); return item ? `${customerItemLabel(item.dataItemCode)} · ${facilities.get(item.facilityRecordId) || ""} · ${item.rawValue} ${item.rawUnit} · ${item.periodStart}` : ""; };
    const when = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    return current.findings.map((item) => {
      const [label, tone] = verificationStatus[item.status];
      const open = current.status === "OPEN" && item.status !== "CLOSED";
      return `<article class="verification-finding" data-finding="${safe(item.id)}" data-project="${safe(projectId)}">
        <div class="scope-candidate__head"><span class="status-chip ${tone}">${safe(label)}</span><strong>${safe(item.ref)} · ${safe(verificationSeverity[item.severity])}</strong></div>
        <p>${safe(item.text)}</p>${item.bindingId ? `<small>涉及数据：${safe(binding(item.bindingId))}</small>` : ""}
        ${item.history.length ? `<ul class="verification-history">${item.history.map((event) => `<li><strong>${event.kind === "CLOSED" ? "核查机构关闭" : event.side === "LUMINO" ? "Lumino 回复" : "企业回复"} · ${safe(event.author)}</strong> <small>${safe(when(event.at))}</small><br>${safe(event.text)}</li>`).join("")}</ul>` : ""}
        ${open && canRespond ? `<div class="verification-reply"><textarea rows="2" maxlength="2000" aria-label="回复 ${safe(item.ref)}" placeholder="${lumino ? "Lumino 的说明，或核查机构关闭的依据（如邮件日期）" : "说明情况；需要补充资料时请先上传，再在这里写明文件名"}"></textarea>
          <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="button" data-finding-action="respond">回复</button>${lumino ? '<button class="button button--secondary button--sm" type="button" data-finding-action="close">记录核查机构已关闭</button>' : ""}</div>
          <p class="scope-candidate__feedback" role="status"></p></div>` : ""}
      </article>`;
    }).join("") || '<p class="workbench-quiet">核查机构尚未提出发现。</p>';
  }

  // 08: a named approver releases the signed version to the importer; sending is still done outside.
  function customerDeliverableApproval(data, project, cbam) {
    const when = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
    if (!cbam.snapshots[0].current) return `<section class="panel deliverable-approval"><div class="panel-head"><h2>批准发给进口商</h2>${statusChip("数据已变化", "warn")}</div>
      <p>快照第 ${safe(cbam.snapshots[0].revision)} 版之后数据有更正${cbam.approval?.current ? `，${safe(cbam.approval.approvedBy)} 批准的这一版不再是最新数据` : ""}。请重新锁定快照、测算并经 Lumino 专家签字后再批准；在此之前不要把这一版发给进口商。</p></section>`;
    if (cbam.approval?.current) {
      // Approved, then sent: the coordinator records to whom and on which day.
      const sent = cbam.approval.dispatches || [];
      const canRecord = (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
      const known = [...new Set((data.cbam || []).flatMap((item) => (item.approval?.dispatches || []).map((row) => row.importer)))];
      const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
      const list = sent.length ? `<ul class="deliverable-dispatch__list">${sent.map((row) => `<li>${safe(row.sentOn)} 发给 <strong>${safe(row.importer)}</strong>${row.note ? `：${safe(row.note)}` : ""} · ${safe(row.recordedBy)} 记录</li>`).join("")}</ul>` : "";
      const form = canRecord ? `<form class="deliverable-dispatch__form account-form" data-deliverable-dispatch="${safe(project.id)}">
          <label>进口商<input name="importer" maxlength="200" required list="customerImporters" placeholder="例如：NordWerk GmbH"><datalist id="customerImporters">${known.map((name) => `<option value="${safe(name)}">`).join("")}</datalist></label>
          <label>发出日期<input name="sentOn" type="date" required max="${today}" value="${today}"></label>
          <label>说明（可选）<input name="note" maxlength="500" placeholder="例如：邮件发给采购 Anna"></label>
          <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">${sent.length ? "再记录一个进口商" : "记录已发出"}</button></div><p role="status"></p></form>`
        : `<p class="workbench-quiet">由项目协调人或企业管理员发给进口商并记录。</p>`;
      return `<section class="panel deliverable-approval deliverable-dispatch"><div class="panel-head"><h2>批准发给进口商</h2>${statusChip(sent.length ? `已发给 ${sent.length} 家进口商` : "已批准，待发出", sent.length ? "" : "warn")}</div>
      <p>快照第 ${safe(cbam.snapshots[0].revision)} 版交付包已由 ${safe(cbam.approval.approvedBy)} 于 ${safe(when(cbam.approval.createdAt))} 批准${cbam.approval.note ? `：${safe(cbam.approval.note)}` : ""}。${sent.length ? "" : "请下载后发给进口商（邮件等方式），再在这里记下发给了谁、哪天发的。"}</p>
      ${list}${form}</section>`;
    }
    const canApprove = (data.user?.roles || []).some((role) => (cbam.approvalRoles || []).includes(role));
    return `<section class="panel deliverable-approval"><div class="panel-head"><h2>批准发给进口商</h2>${statusChip("待批准", "warn")}</div>
      <p>先下载交付包，核对产品、数量和测算结果。批准后由项目协调人发给进口商；数据或测算之后有改动，需要重新批准。</p>
      ${canApprove ? `<form class="deliverable-approval__form" data-deliverable-approve="${safe(project.id)}" data-review="${safe(cbam.review.id)}">
        <label>说明（可选）<textarea name="note" rows="2" maxlength="1000" placeholder="例如：已与销售核对出口数量"></textarea></label>
        <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">以我的名义批准</button></div><p role="status"></p></form>`
        : `<p class="workbench-quiet">由审批人${(cbam.approvalRoles || []).includes("customer_admin") ? "、负责人或企业管理员" : "或负责人"}批准。</p>`}</section>`;
  }

  function customerVerificationSection(data, project, records) {
    const current = (data.verification || []).find((item) => item.projectId === project?.id)?.case;
    const cbam = (data.cbam || []).find((item) => item.projectId === project?.id);
    const signed = cbam?.review?.current && cbam.review.decision === "APPROVED";
    if (!current) return `<section class="panel verification-panel"><div class="panel-head"><h2>第三方核查</h2></div><p class="workbench-quiet">${!signed ? "最新测算经 Lumino 专家签字后，才会提交第三方核查。" : (cbam.snapshots?.[0]?.coverage || []).every((line) => line.coveredDays >= line.daysInYear) ? "Lumino 将把交付包和证据索引提交给核查机构，发起核查后这里显示核查机构提出的问题。" : "年度核查要等全年数据齐全并经专家签字；在此之前可以下载季度交付包。"}</p></section>`;
    const roles = data.user?.roles || [];
    const canRespond = roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canDownload = roles.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const facilities = new Map(records.filter((record) => record.kind === "facility").map((record) => [record.id, record.name]));
    const head = current.status === "CLOSED" ? `${verificationConclusion[current.conclusion]} · 报告 ${current.reportRef}（${current.reportDate}）` : `核查进行中 · ${current.verifier}`;
    const stale = !(cbam?.snapshots?.[0]?.id === current.snapshotId && cbam?.estimate?.sha256 === current.estimateSha256);
    return `<section class="panel verification-panel" aria-labelledby="customerVerificationTitle"><div class="panel-head"><div><h2 id="customerVerificationTitle">第三方核查</h2>
        <small>${safe(current.verifier)} · 送核查快照第 ${safe(current.snapshotRevision)} 版 · ${safe(current.openedBy)} 于 ${safe(String(current.openedAt).slice(0, 10))} 发起</small></div>
        ${statusChip(head, current.status === "CLOSED" && current.conclusion !== "NOT_VERIFIED" ? "" : "warn")}</div>
      ${canDownload && (!stale || current.packageFrozen) ? `<div class="action-bar"><button class="button button--secondary button--sm" type="button" data-verification-package="${safe(project.id)}">下载核查资料包（Excel）</button></div>` : ""}
      ${stale && current.status === "OPEN" ? '<p class="estimate-review is-warn">送核查后快照或测算已变化，请联系 Lumino 重新签字并发起核查。</p>' : ""}
      <div class="verification-findings">${verificationFindings(current, { bindings: cbam?.bindings || [], facilities, canRespond, projectId: project.id })}</div></section>`;
  }

  // The ten stages and the one next step, worked out from saved data (cbam-progress.js).
  function renderTenantCbamWork(data, project) {
    const progress = window.LuminoCbamProgress.cbamProgress(data, project?.id);
    const next = progress.next;
    const labels = { DONE: ["已完成", "pass"], OPEN: ["待处理", "fail"], WAITING: ["等待前一步", "blocked"], OFFLINE: ["线下进行", "blocked"] };
    const go = (view, label, focus = "") => `<button class="button button--primary" type="button" data-customer-view="${safe(view)}" data-focus="${safe(focus || "")}">${safe(label)} <span aria-hidden="true">→</span></button>`;
    const personal = customerPersonalNext(progress);
    const shown = personal.task || personal.company;
    const companyLine = personal.task && personal.company ? `<small class="next-action__company">企业整体：${safe(personal.company.title)}，由${safe(personal.company.who)}处理。</small>` : "";
    const cbamNext = shown ? `<section class="next-action" aria-labelledby="customerCbamNextTitle">
      <div class="next-action__copy"><small class="next-action__kicker">${personal.task && personal.company ? "你的下一步" : "下一步"} · ${safe(shown.phaseTitle || shown.stageTitle)}</small>
        <strong id="customerCbamNextTitle">${safe(shown.title)}</strong><span>${safe(shown.detail)}${personal.task ? "" : ` 由${safe(shown.who)}处理。`}</span>${companyLine}</div>
      ${personal.task ? go(shown.view, "去处理", shown.focus) : ""}
    </section>` : `<section class="next-action" aria-labelledby="customerCbamNextTitle"><div class="next-action__copy"><small class="next-action__kicker">下一步</small>
        <strong id="customerCbamNextTitle">${progress.phases.done === progress.phases.list.length ? `${safe(project?.year || "")} 年度已全部完成` : "系统内的步骤已完成"}</strong><span>${progress.phases.done === progress.phases.list.length ? "已经专家签字、第三方核查并发给进口商。第二年沿用今年的产品、设施和前体，只需确认变化。" : "后续阶段由 Lumino 在线下推进，完成后会在这里更新。"}</span></div>
        ${progress.phases.done === progress.phases.list.length && realIsEditor(data) && typeof customerNextYear === "function" && customerNextYear() === Number(project?.year) + 1 ? `<button class="button button--primary" type="button" data-customer-view="new-year">准备 ${Number(project.year) + 1} 年度 <span aria-hidden="true">→</span></button>` : ""}</section>`;
    const otherYears = customerOtherYears(data, project);
    if (project) {
      $("#customerCbamWorkFrame").innerHTML = cbamWorkPageMarkup({
        org: data.tenant.name,
        aside: `<div class="head-actions">${window.LuminoTenantAgent?.button(next?.stageId || "") || ""}${statusChip(`${project.year} · ${progress.phases.current ? progress.phases.current.title : "全年完成"}`, next ? "warn" : "")}</div>`,
        nextAction: cbamNext + otherYears,
        board: realCbamWorkBoard(data, project, progress),
      });
      return;
    }
    const rows = progress.stages.map((stage) => {
      const [label, tone] = labels[stage.state];
      const more = stage.tasks.slice(1).map((item) => `<small>· ${safe(item.title)}</small>`).join("");
      return `<li class="stage-gate-row stage-gate-row--${tone}" data-cbam-stage="${safe(stage.id)}"><span>${safe(stage.id)}</span>
        <div><strong>${safe(stage.title)}</strong><small>${safe(stage.summary)} · ${safe(stage.state === "OPEN" && stage.tasks[0]?.who ? `由${stage.tasks[0].who}处理` : stage.owner)}</small>${more}</div><em>${label}</em></li>`;
    }).join("");
    const done = progress.stages.filter((stage) => stage.state === "DONE").length;
    const board = `<section class="stage-gate-panel" aria-label="CBAM 服务流程">
      <header><p class="eyebrow">服务流程 · 00–09</p><h2>${safe(project?.year || "")} 年度进度</h2></header>
      <p class="stage-gate-summary"><strong>${done}/${progress.stages.length}</strong> 已完成${next ? ` · 当前：${safe(next.stageId)} ${safe(next.stageTitle)}` : ""}。标“线下进行”的阶段暂由 Lumino 在系统外完成，不影响其他步骤。</p>
      <ol>${rows}</ol></section>`;
    $("#customerCbamWorkFrame").innerHTML = cbamWorkPageMarkup({
      org: data.tenant.name,
      aside: `<div class="head-actions">${window.LuminoTenantAgent?.button(next?.stageId || "") || ""}${statusChip(`${project?.year || "待建立"} · ${next ? `${next.stageId} ${next.stageTitle}` : "系统内步骤已完成"}`, next ? "warn" : "")}</div>`,
      nextAction: cbamNext + otherYears,
      board,
    });
  }

  // Shared by the upload panel and the asset list. "Parsed" means readable with
  // source locations; values still need a named person to confirm them.
  // Why the Agent did not read a file, or part of one, in the words of the person who must act.
  const customerReadReasons = { FACILITY_CONFLICT: "文件里出现了其他设施", FACILITY_UNRESOLVED: "有工作表看不出属于哪个设施", PERIOD_OUTSIDE_REQUEST: "有数值超出这项材料计划的期间",
    NO_USAGE_FOUND: "没有找到用量", SOURCE_MISMATCH: "读出的数值与原文对不上", BASIS_NOT_STATED: "没写明是合格品、总产量还是出口量（或领用、入库、采购）", PRODUCT_UNRESOLVED: "对不上已登记的产品",
    DOCUMENT_NO_UNPROVEN: "缺少单据号", TOTAL_ROW: "只有合计或小计行", UNIT_UNSUPPORTED: "单位不明确", UNIT_SCALED: "单位带有倍数（如万吨），请核对", UNIT_ROW_MISMATCH: "数值与单位不在同一行",
    PERIOD_UNCLEAR: "期间不清楚", PERIOD_ROW_MISMATCH: "数值与期间不在同一行", METRIC_NOT_PROVEN: "看不出是哪种能源", RETURN_OR_VOID_DOCUMENT: "含退货、冲红或作废单据",
    DOCUMENT_TYPE_UNSUPPORTED: "这类单据不能证明这项数据", DUPLICATE_DOCUMENT_LINE: "同一单据行重复", MODEL_OUTPUT_INVALID: "读取结果无效", SHEET_MISMATCH: "引用跨了工作表", NUMBER_FORMAT_UNSUPPORTED: "数字格式无法识别" };
  const customerReadReason = (code) => {
    const plain = String(code || "").replace(/^PARTIAL_/, "");
    return `${customerReadReasons[plain] || "无法可靠读取"}${["FACILITY_CONFLICT", "PERIOD_OUTSIDE_REQUEST"].includes(plain) ? "；如果这份资料覆盖多个设施或季度，请作废后重新上传并按“全年 / 多个设施”归类" : ""}`;
  };

  // usage (optional): once values are read from the file, say where they stand.
  function customerEvidenceStatusLabel(item, usage = null) {
    const evidenceId = item.evidenceId || item.id;
    const confirmed = (usage?.facts || []).filter((fact) => fact.evidenceId === evidenceId).length;
    const pending = (usage?.candidates || []).filter((candidate) => candidate.evidenceId === evidenceId).length;
    const reading = (usage?.extractions || []).find((job) => job.evidenceId === evidenceId);
    const partial = reading?.status === "SUCCEEDED" && String(reading.errorCode || "").startsWith("PARTIAL_") ? `部分工作表未读：${customerReadReason(reading.errorCode)}` : "";
    if (item.scanStatus === "CLEAN" && (confirmed || pending)) return [confirmed ? `已确认 ${confirmed} 条数值` : "", pending ? `${pending} 条数值待确认` : "", partial].filter(Boolean).join(" · ");
    if (item.scanStatus === "CLEAN" && reading?.status === "NEEDS_MANUAL_REVIEW" && reading.errorCode) return `Agent 未能读出数值：${customerReadReason(reading.errorCode)}`;
    if (item.scanErrorCode === "OBJECT_INTEGRITY_MISMATCH" || item.parseErrorCode === "OBJECT_INTEGRITY_MISMATCH") return "文件校验失败，请重新上传";
    const scan = { QUEUED: "等待安全检查", RUNNING: "安全检查中", REJECTED: "安全检查未通过", FAILED: "安全检查失败" };
    if (item.scanStatus !== "CLEAN") return scan[item.scanStatus] || scan.QUEUED;
    const reasons = { EMPTY_CONTENT: "文件没有可读内容", UNSUPPORTED_ENCODING: "编码无法识别", BINARY_CONTENT: "不是文本文件",
      MALFORMED_CSV: "表格结构不完整", AMBIGUOUS_DELIMITER: "分隔符无法确定", TOO_LARGE: "内容超出处理上限", UNSUPPORTED_FORMAT: "格式暂不支持",
      IMAGE_NO_TEXT: "图片不做文字识别，请对照原件补录", SCANNED_PAGE: "扫描件不做文字识别，请对照原件补录", PAGE_WITHOUT_TEXT: "有页面没有文字，请对照原件补录", INVISIBLE_TEXT: "含不可见文字，请对照原件补录",
      ROTATED_TEXT: "含旋转文字，请对照原件补录", OVERLAPPING_TEXT: "文字重叠，请对照原件补录", UNREADABLE_TEXT: "文字无法还原，请对照原件补录", FORM_FIELDS: "含表单填写内容，请对照原件补录",
      HIDDEN_CONTENT: "含隐藏的工作表、行列或图层，请取消隐藏后重新上传", NUMBER_FORMAT_UNSUPPORTED: "有单元格显示值与实际值不一致，请改为普通数字后重新上传", ERROR_CELLS: "有公式错误单元格", FORMULA_WITHOUT_VALUE: "公式没有保存结果，请用表格软件保存后重新上传",
      DATE_INVALID: "日期单元格不正确", ENCRYPTED_FILE: "文件已加密，请去除密码后重新上传", MALFORMED_FILE: "文件结构不完整", PARSE_TIMEOUT: "处理超时" };
    if (item.parseStatus === "NEEDS_MANUAL_REVIEW") return `需人工处理 · ${reasons[item.parseErrorCode] || "无法自动解析"}`;
    return ({ QUEUED: "等待解析", RUNNING: "解析中", SUCCEEDED: item.skippedSheets?.length ? `已解析 · 未读取的工作表：${item.skippedSheets.map((sheet) => `${safe(sheet.name)}（${reasons[sheet.code] || "无法读取"}）`).join("、")}` : "已解析 · 内容待核对", FAILED: "解析失败 · 原件已保存" })[item.parseStatus]
      || "安全检查通过 · 内容待核验";
  }

  function customerEvidenceStatusTone(item) {
    if (["REJECTED", "FAILED"].includes(item.scanStatus) || item.parseStatus === "FAILED") return "danger";
    return item.scanStatus === "CLEAN" && item.parseStatus !== "NEEDS_MANUAL_REVIEW" ? "" : "warn";
  }

  function customerMasterSection(data, project) {
    if (!project) return "";
    const masters = data.masters || [];
    const canEdit = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const editable = canEdit && project.status === "SETUP_DRAFT";
    const facts = data.usage?.facts || [];
    const years = (data.projects || []).map((item) => item.year);
    const nextYear = [2026, 2027].find((year) => !years.includes(year));
    const choice = `<label>当前年度<select data-customer-project>${(data.projects || []).map((item) => `<option value="${safe(item.id)}" ${item.id === project.id ? "selected" : ""}>${safe(item.year)} 年度</option>`).join("")}</select></label>`;
    const create = canEdit && nextYear ? `<button class="button button--secondary" type="button" data-customer-new-year="${nextYear}">新建 ${nextYear} 年度</button>` : "";
    const missing = masters.filter((item) => !item.uses.some((use) => use.projectId === project.id));
    const all = editable && missing.length > 1 ? `<button class="button button--secondary" type="button" data-master-reuse="${missing.slice(0, 50).map((item) => safe(item.id)).join(",")}">全部加入 ${safe(project.year)} 年度（${Math.min(missing.length, 50)}）</button>` : "";
    const rows = masters.map((item) => {
      const use = item.uses.find((entry) => entry.projectId === project.id);
      const usage = item.kind === "facility" ? facts.filter((fact) => fact.facilityMasterId === item.id).length : 0;
      const behind = use && use.versionId !== item.versionId;
      const action = !editable ? "" : !use ? `<button class="text-button" type="button" data-master-reuse="${safe(item.id)}">加入 ${safe(project.year)} 年度</button>`
        : behind ? `<button class="text-button" type="button" data-master-adopt="${safe(use.recordId)}" data-master-version="${safe(item.versionId)}">采用第 ${safe(item.revision)} 版</button>` : "";
      return `<tr class="shared-row"><td data-label="主档"><small class="shared-type">${item.kind === "product" ? "产品" : "生产设施"} · 第 ${safe(item.revision)} 版</small><strong>${safe(item.name)}</strong><small>${safe(item.kind === "product" ? `${item.variant ? `${item.variant} · ` : ""}CN ${item.cnCode}` : item.location)}</small></td>
        <td data-label="使用年度"><strong>${item.uses.map((entry) => `${safe(entry.year)}（第 ${safe(entry.revision)} 版）`).join("、") || "未使用"}</strong>${usage ? `<small>已确认数据 ${usage} 条</small>` : ""}</td>
        <td data-label="当前年度">${statusChip(!use ? "未加入" : behind ? "有新版" : "已加入", use && !behind ? "" : "warn")}</td>
        <td data-label="操作"><div class="customer-usage__actions">${action}</div></td></tr>`;
    }).join("");
    return `<section class="customer-portal__panel customer-master" aria-labelledby="customerMasterTitle"><div class="customer-master__head"><h2 id="customerMasterTitle">企业主档</h2>${choice}${create}${all}</div>
      <p>产品与设施可在不同年度复用。加入新年度只复用主档信息，不复制用量、材料和生产关系；同名或同 CN 码的记录不会自动合并。</p></section>
      ${rows ? `<section class="ds-table shared-list shared-list--assets customer-usage" aria-label="企业主档"><table><thead><tr><th>主档</th><th>使用年度</th><th>当前年度</th><th></th></tr></thead><tbody>${rows}</tbody></table></section>` : ""}`;
  }

  function customerUsageSection(data) {
    const usage = data.usage || { candidates: [], facts: [] };
    const roles = data.user?.roles || [];
    const canConfirm = roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canReject = canConfirm || roles.includes("customer_contrib");
    const origin = (item) => (item.origin === "MANUAL" ? `补录 · ${safe(item.enteredBy)}` : "系统提取");
    const source = (item) => item.sourceLocators?.manual ? `录入说明：${safe(item.sourceLocators.manual.note)}` : ["quantity", "unit", "period", "metric", "material", "document", "supplier", "product"].map((key) => item.sourceLocators?.[key]).filter(Boolean)
      .filter((place, index, all) => all.findIndex((other) => other.ref === place.ref && other.quote === place.quote) === index)
      .map((place) => `${place.sheet ? `工作表「${safe(place.sheet)}」` : place.page ? `第 ${safe(place.page)} 页` : ""}第 ${safe(place.line)} 行「${safe(place.quote)}」`).join("<br>");
    const amount = customerAmount;
    const candidateRows = usage.candidates.map((item) => {
      const conflicts = item.conflictingFactIds || [];
      const notes = [item.outdated ? "原文件已有更正版，不能确认" : "", item.flags?.includes("FACILITY_NOT_STATED") ? "文件未写明设施名称，请核对" : "",
        item.flags?.includes("PRECURSOR_MATCHED") ? "前体由系统匹配，请核对物料和供应商" : "", item.flags?.includes("PRECURSOR_UNRESOLVED") || item.flags?.includes("PRODUCT_UNRESOLVED") ? "请选择对应的前体" : "",
        conflicts.length === 1 ? (item.documentRef ? "该单据已有确认的数据" : "该期间已有确认的数据") : conflicts.length > 1 ? "与多条已确认数据重叠，请退回" : ""].filter(Boolean);
      const attrs = `data-candidate-id="${safe(item.id)}" data-candidate-revision="${safe(item.revision)}"`;
      const confirm = canConfirm && !item.outdated && conflicts.length < 2
        ? `<button class="text-button" type="button" data-candidate-decision="confirm" ${attrs} ${conflicts.length ? `data-replaces-fact="${safe(conflicts[0])}"` : ""}>${conflicts.length ? "作为更正确认" : "确认数据"}</button>` : "";
      let choose = "";
      if (customerDataItems[item.dataItemCode]?.perPrecursor && item.origin === "MODEL" && canConfirm && !item.outdated) {
        const options = customerPrecursorOptions(data.records || [], item.projectId, item.facilityRecordId, item.outputBasis);
        const current = item.precursor && JSON.stringify({ productRecordId: item.productRecordId, precursor: { cnCode: item.precursor.cnCode, sourcing: item.precursor.sourcing, supplier: item.precursor.supplier, country: item.precursor.country, producer: item.precursor.producer || "" } });
        choose = options.length ? `<label class="customer-usage__choice">对应前体<select data-candidate-choice data-supplier="${safe(item.sourceLocators?.supplier?.quote || "")}"><option value="">请选择</option>${options.map((option) => `<option value="${safe(option.value)}" ${option.value === current ? "selected" : ""}>${safe(option.label)}</option>`).join("")}</select></label>` : "<small>请先在产品中列出前体</small>";
      }
      if (customerDataItems[item.dataItemCode]?.verified && canConfirm && !item.outdated) {
        const request = (data.assets || []).find((asset) => asset.evidenceId === item.evidenceId)?.materialRequestId;
        const replacedReports = new Set((data.assets || []).map((asset) => asset.supersedesEvidenceId).filter(Boolean));
        const reports = (data.assets || []).filter((asset) => asset.materialRequestId === request && asset.declaredDocumentType === "VERIFICATION_REPORT" && asset.scanStatus === "CLEAN" && !replacedReports.has(asset.evidenceId));
        choose += `<label class="customer-usage__choice">第三方核查报告<select data-verification-report><option value="">没有，仅存档</option>${reports.map((asset) => `<option value="${safe(asset.evidenceId)}">${safe(asset.filename)}</option>`).join("")}</select></label>
          <label class="customer-usage__choice" data-verification-field hidden>核查机构<input data-verification-verifier maxlength="120"></label><label class="customer-usage__choice" data-verification-field hidden>核查报告编号<input data-verification-no maxlength="60"></label>`;
      }
      if (customerDataItems[item.dataItemCode]?.gasVolume && canConfirm && !item.outdated) choose += `<label class="customer-usage__choice">气体计量温度（以表具或账单为准）<select data-volume-reference><option value="">不清楚</option>${Object.entries(customerVolumeReferences).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>`;
      const reject = canReject ? `<button class="text-button" type="button" data-candidate-decision="reject" ${attrs}>退回</button>` : "";
      return `<tr class="shared-row"><td data-label="用量"><small class="shared-type">${safe(customerItemLabel(item.dataItemCode))} · 待确认 · ${origin(item)}</small>${amount(item)}</td>
        <td data-label="设施 · 文件"><strong>${safe(item.facilityName)}</strong>${item.productRecordId ? `<small>${safe(customerProductLabel({ name: item.productName, variant: item.productVariant, cnCode: item.productCn }))}${item.outputBasis && !item.documentRef ? ` · ${safe(customerBasisLabels[item.outputBasis])}` : ""}</small>` : ""}${customerPrecursorLines(item)}<small>${safe(item.filename)}</small></td>
        <td data-label="原文"><small>${source(item)}</small></td>
        <td data-label="状态">${statusChip(notes.join("；") || "待具名确认", "warn")}</td><td data-label="操作"><div class="customer-usage__actions">${choose}${confirm}${reject}</div></td></tr>`;
    }).join("");
    const factRowOf = (item) => `<tr class="shared-row"><td data-label="用量"><small class="shared-type">${safe(customerItemLabel(item.dataItemCode))} · 已确认 · 第 ${safe(item.revision)} 版 · ${origin(item)}</small>${amount(item)}${customerDataItems[item.dataItemCode]?.gasVolume ? `<small>计量温度：${safe(customerVolumeReferences[item.volumeReference] || "未说明")}</small>` : ""}</td>
      <td data-label="设施 · 文件"><strong>${safe(item.facilityName)}</strong>${item.productRecordId ? `<small>${safe(customerProductLabel({ name: item.productName, variant: item.productVariant, cnCode: item.productCn }))}${item.outputBasis && !item.documentRef ? ` · ${safe(customerBasisLabels[item.outputBasis])}` : ""}</small>` : ""}${customerPrecursorLines(item)}<small>${safe(item.filename)}</small></td>
      <td data-label="原文"><small>${source(item)}</small></td>
      <td data-label="状态">${customerUnverified(item) ? statusChip("已确认 · 未核查，不能用于核算", "warn") : statusChip("已具名确认")}</td><td data-label="确认"><small>${safe(item.confirmedBy)} · ${safe(String(item.confirmedAt).slice(0, 10))}</small></td></tr>`;
    // Values the Agent read with nothing to warn about may be confirmed together, by name.
    const clean = canConfirm ? usage.candidates.filter((item) => item.origin === "MODEL" && !item.outdated && !(item.conflictingFactIds || []).length && !customerDataItems[item.dataItemCode]?.verified
      && (item.flags || []).every((flag) => flag === "PRECURSOR_MATCHED")
      && (!item.flags?.includes("PRECURSOR_MATCHED") || [item.precursor?.supplier, item.precursor?.producer].some((name) => name && (item.sourceLocators?.supplier?.quote || "").includes(name)))) : [];
    const batch = clean.length > 1 ? `<div class="batch-bar"><button class="button button--primary" type="button" data-candidate-all="${safe(JSON.stringify(clean.map((item) => [item.id, item.revision])))}">全部确认（${clean.length} 条无警示的 Agent 读数）</button>
      <small>${usage.candidates.length - clean.length ? `另有 ${usage.candidates.length - clean.length} 条有提示或为补录，需逐条核对。` : "每条都有原文出处，可在下表核对。"}</small></div>` : "";
    // Confirmed values are folded per file: what still needs a person stays on top.
    const byFile = new Map();
    for (const item of usage.facts) byFile.set(item.filename || "文件", [...(byFile.get(item.filename || "文件") || []), item]);
    const factRows = [...byFile.values()].length ? "x" : "";
    const factGroups = [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b, "zh-CN")).map(([file, items]) => `<details class="usage-file"><summary>${safe(file)} · 已确认 ${items.length} 条</summary>
      <section class="ds-table shared-list shared-list--assets customer-usage"><table><thead><tr><th>数据</th><th>设施 · 文件</th><th>原文</th><th>状态</th><th></th></tr></thead><tbody>${items.sort((x, y) => String(x.periodStart).localeCompare(String(y.periodStart))).map(factRowOf).join("")}</tbody></table></section></details>`).join("");
    const list = !candidateRows && !factRows ? "" : `${batch}${candidateRows ? `<section class="ds-table shared-list shared-list--assets customer-usage" aria-label="待确认数据"><table><thead><tr><th>数据</th><th>设施 · 文件</th><th>原文</th><th>状态</th><th></th></tr></thead><tbody>${candidateRows}</tbody></table></section>` : ""}
      ${factGroups ? `<section class="usage-files" aria-label="已确认数据"><h3>已确认数据 · ${usage.facts.length} 条，按文件</h3>${factGroups}</section>` : ""}`;
    return list + (canReject ? customerUsageForm(data) : "");
  }

  function customerUsageForm(data) {
    const assets = data.assets || [];
    const replaced = new Set(assets.map((asset) => asset.supersedesEvidenceId).filter(Boolean));
    const choices = assets.filter((asset) => customerDataItems[asset.dataItemCode] && asset.scanStatus === "CLEAN" && !replaced.has(asset.evidenceId));
    if (!choices.length) return "";
    // Returned values first: the reason is shown above the form, and that file is chosen.
    const returned = (data.usage?.returned || []).filter((item) => choices.some((asset) => asset.evidenceId === item.evidenceId));
    const firstReturned = returned.find((item) => item.enteredBySelf) || returned[0];
    choices.sort((a, b) => Number(b.evidenceId === firstReturned?.evidenceId) - Number(a.evidenceId === firstReturned?.evidenceId));
    const returnedNotes = returned.length ? `<div class="usage-returned" role="status"><strong>被退回、待重新录入 · ${returned.length}</strong><ul>${returned.map((item) => `<li>${safe(item.filename)}：${safe(item.rawValue)} ${safe(item.rawUnit || "")}（${safe(item.periodStart)} 至 ${safe(item.periodEnd)}）${item.enteredBySelf ? "，你录入的" : item.enteredBy ? `，${safe(item.enteredBy)} 录入` : ""}。${safe(item.decidedBy)} 退回：${safe(item.note)}</li>`).join("")}</ul></div>` : "";
    const options = choices.map((asset) => `<option value="${safe(asset.evidenceId)}" data-period="${safe(asset.requestedPeriod)}" data-item="${safe(asset.dataItemCode)}" data-facility="${safe(asset.facilityRecordId)}" data-project="${safe(asset.projectId)}" data-document="${safe(asset.declaredDocumentType)}">${safe(customerItemLabel(asset.dataItemCode))} · ${safe(asset.facilityName)} · ${safe(asset.requestedPeriod)} · ${safe(asset.filename)}</option>`).join("");
    return `<details class="customer-portal__panel customer-portal__next customer-usage-entry" ${returned.length ? "open" : ""}><summary>补录数据（系统未能识别时）${returned.length ? ` · ${returned.length} 条被退回` : ""}</summary>${returnedNotes}
      <p>数据以上传的原文件为准，由系统识别后交企业核对。只有系统未能识别时，才对照原文件补录；补录后仍需企业管理员或负责人确认。</p>
      <form id="customerUsageForm">
        <label class="customer-portal__wide-field">依据的资料<select name="evidenceId" required>${options}</select></label>
        <label class="customer-portal__wide-field" data-usage-doctype hidden>资料种类（上传时未选，这里补选）<select name="documentType" disabled></select></label>
        <label class="customer-portal__wide-field" data-usage-facility hidden>这个数值属于哪个设施<select name="facilityId"></select></label>
        <label class="customer-portal__wide-field" data-usage-product hidden>产品<select name="productRecordId"></select></label>
        <label class="customer-portal__wide-field" data-usage-basis hidden>口径（由企业声明）<select name="outputBasis"></select></label>
        <label class="customer-portal__wide-field" data-usage-step hidden>外协工序<select name="stepChoice"></select></label>
        <label data-usage-share hidden>外协厂加工总量<input name="totalBase" inputmode="decimal" autocomplete="off"></label>
        <label data-usage-share hidden>其中本企业该产品<input name="ownBase" inputmode="decimal" autocomplete="off"></label>
        <label data-usage-share hidden>分摊依据<select name="baseUnit"><option value="PIECES">件数</option><option value="T">重量（吨）</option><option value="KG">重量（千克）</option><option value="M2">喷涂面积（平方米）</option></select></label>
        <label data-usage-share hidden>用能原始记录或账单<select name="supportEvidence"></select></label>
        <label class="customer-portal__wide-field" data-usage-precursor hidden>对应前体<select name="precursorChoice"></select></label>
        <label class="customer-portal__wide-field" data-usage-precursor hidden>单据号<input name="documentRef" maxlength="60" autocomplete="off"></label>
        <p class="customer-portal__wide-field" id="customerUsageEvidenceHint" role="status" hidden></p>
        <div class="customer-portal__wide-field usage-preview-bar"><button class="text-button" type="button" data-usage-preview>查看原件 →</button><small>扫描件、照片对照原件录入</small></div>
        <div class="customer-portal__wide-field usage-preview" id="customerUsagePreview" hidden></div>
        <label class="customer-portal__wide-field">按月录入（可选，每行“月份 数值”，如 2026-07 13,300）<textarea name="monthly" rows="3" placeholder="2026-07 13,300&#10;2026-08 13,200"></textarea></label>
        <label>数值<input name="value" inputmode="decimal" autocomplete="off" required placeholder="例如 1,234.50"></label>
        <label>单位<select name="unit" required></select></label>
        <label>起始日期<input name="periodStart" type="date" required></label>
        <label>截止日期<input name="periodEnd" type="date" required></label>
        <label class="customer-portal__wide-field">在原文件中的位置<textarea name="sourceNote" rows="2" minlength="2" maxlength="300" required placeholder="例如：第 2 页合计行"></textarea></label>
        <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">提交待确认</button></div>
      </form><p id="customerUsageFeedback" role="status"></p></details>`;
  }

  function renderTenantGlobalPages(data, project, projectRecords, links) {
    // This person's work, then the material checklist for everyone who uploads.
    const plans = customerPlanFiles(data, project);
    const progress = project ? window.LuminoCbamProgress.cbamProgress(data, project.id) : null;
    const canUpload = (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_contrib"].includes(role));
    const all = project ? customerMineAll(data, project) : [];
    const mine = customerMineList(all, 30);
    const mineCount = all.length;
    const waiting = progress?.next && !progress.next.canAct ? `企业整体的下一步：${progress.next.title}，由${progress.next.who}处理。` : "";
    // As in the demo: mine, waiting on others, done.
    const others = (progress?.stages || []).filter((stage) => stage.state === "OPEN").flatMap((stage) => stage.tasks.filter((item) => !item.canAct && !item.optional));
    const done = (progress?.stages || []).filter((stage) => stage.state === "DONE");
    const mineSection = `<section class="ds-card customer-portal__panel"><h2>等你处理的 · ${mineCount}</h2>${mine || `<p>${safe(project ? `现在没有需要你做的事。${waiting}` : tenantNextStep(data, project).detail)}</p>`}</section>
      ${others.length ? `<section class="ds-card customer-portal__panel"><h2>等待他人 · ${others.length}</h2><ul class="approval-history">${others.map((item) => `<li>${statusChip(item.phaseTitle, "locked")}<span>${safe(item.title)} · 由${safe(item.who)}处理</span></li>`).join("")}</ul></section>` : ""}
      ${done.length ? `<details class="ds-card customer-portal__panel task-done"><summary><h2>已完成 · ${done.length}</h2></summary><ul class="approval-history">${done.map((stage) => `<li>${statusChip("已完成")}<span>${safe(stage.title)} · ${safe(stage.summary)}</span></li>`).join("")}</ul></details>` : ""}`;
    const planRows = plans.map((item) => { const [label, tone] = customerPlanStatus(data, item); return `<tr class="shared-row"><td data-label="资料"><strong>${safe(item.record.title)}</strong></td>
      <td data-label="状态">${statusChip(label, tone)}</td>
      <td data-label="操作">${canUpload ? `<button class="text-button" type="button" data-customer-plan-upload="${safe(item.record.id)}">${item.files ? "再传一份" : "去上传"}</button>` : ""}</td></tr>`; }).join("");
    const planSection = plans.length ? `<section class="ds-table shared-list account-list plan-checklist" aria-label="材料清单"><table><thead><tr><th>材料清单 · ${plans.length} 项（按监测计划）</th><th>状态</th><th></th></tr></thead><tbody>${planRows}</tbody></table></section>
      <p class="muted">${canUpload ? "不知道属于哪一项时，也可以在 CBAM 当前工作直接上传，交给 Agent 判断。" : "资料由企业管理员、负责人或资料员上传。"}</p>` : "";
    document.querySelector('[data-customer-view-panel="tasks"]').innerHTML = listPageShell({
      meta: `${safe(data.tenant.name)} / 我的任务`, title: "我的任务", aside: statusChip(`${mineCount} 项等你处理`, mineCount ? "warn" : ""),
      body: `${mineSection}${planSection}`,
    });

    const evidenceAssets = data.assets || [];
    const documentLabels = { UNCLASSIFIED: "文件种类待确认", ENERGY_INVOICE: "上传者声明：能源账单", METER_RECORD: "上传者声明：仪表读数", USAGE_LEDGER: "上传者声明：用量台账", PRODUCTION_RECORD: "上传者声明：排产或生产记录", CUSTOMS_EXPORT: "上传者声明：海关出口单据", PURCHASE_INVOICE: "上传者声明：采购发票", GOODS_RECEIPT: "上传者声明：入库单", MATERIAL_ISSUE: "上传者声明：生产领料单", CONTRACTOR_BATCH_RECORD: "上传者声明：外协厂批次计量记录", CONTRACTOR_CONFIRMATION: "上传者声明：外协厂年度数据确认函", SUPPLIER_DECLARATION: "上传者声明：供应商排放声明", VERIFICATION_REPORT: "上传者声明：第三方核查报告", SHIPMENT_LEDGER: "上传者声明：发运台账", PRODUCT_LIST: "上传者声明：产品清单", BILL_OF_MATERIALS: "上传者声明：物料清单", OUTSOURCING_ORDER: "上传者声明：外发加工单", OTHER: "上传者声明：其他资料" };
    // Voided uploads: kept for audit, not used.
    const voided = (data.voidedEvidence || []).filter((item) => item.projectId === project?.id);
    const voidedNote = voided.length ? `<details class="customer-portal__panel voided-evidence"><summary>已作废的文件 · ${voided.length}</summary><ul>${voided.map((item) => `<li>${safe(item.filename)} · ${safe(item.voidedBy)} 于 ${safe(new Date(item.voidedAt).toLocaleString("zh-CN", { hour12: false }))} 作废：${safe(item.reason)}</li>`).join("")}</ul></details>` : "";
    const evidenceRows = evidenceAssets.map((asset) => `<tr class="shared-row"><td data-label="资产"><small class="shared-type">原始证据 · ${safe(asset.classLabel)}</small><strong>${safe(asset.filename)}</strong><small>${safe(documentLabels[asset.declaredDocumentType] || documentLabels.UNCLASSIFIED)}</small></td>
      <td data-label="期间 · 责任"><strong>${safe(asset.facilityName)} · 收资期间 ${safe(asset.requestedPeriod)}</strong><small>文件实际覆盖期仍待核验</small></td>
      <td data-label="服务使用"><span class="mono">CBAM 收资</span></td><td data-label="状态">${statusChip(customerEvidenceStatusLabel(asset, data.usage), customerEvidenceStatusTone(asset))}</td>
      <td data-label="操作">${asset.scanStatus === "FAILED" && asset.scanErrorCode !== "OBJECT_INTEGRITY_MISMATCH" && data.capabilities?.evidenceUpload
        ? `<button class="text-button" type="button" data-customer-evidence-retry="${safe(asset.evidenceId)}">重试检查</button>`
        : `<button class="text-button" type="button" data-customer-evidence-download="${safe(asset.evidenceId)}" ${data.capabilities?.evidenceUpload && asset.scanStatus === "CLEAN" ? "" : "disabled"}>${data.capabilities?.evidenceUpload && asset.scanStatus === "CLEAN" ? "下载" : "暂不可下载"}</button>`}</td></tr>`).join("");
    const assetRecords = projectRecords.filter((record) => ["product", "facility"].includes(record.kind));
    const confirmation = (data.scope?.states || []).find((item) => item.projectId === project?.id)?.confirmation;
    const scopeChip = confirmation?.current ? statusChip(`第 ${confirmation.revision} 版已确认`) : statusChip(confirmation ? "确认后有改动" : "范围草稿", "warn");
    const scopeRows = assetRecords.map((record) => `<tr class="shared-row"><td data-label="资产"><small class="shared-type">${record.kind === "product" ? "项目产品范围" : "项目设施范围"}</small><strong>${safe(record.name)}</strong><small>${safe(record.kind === "product" ? `CN ${record.cnCode}` : record.location)}</small></td>
      <td data-label="期间 · 责任"><strong>${safe(project?.year || "待建立")} 年度</strong><small>${safe(data.tenant.name)}</small></td>
      <td data-label="服务使用"><span class="mono">CBAM</span></td><td data-label="状态">${scopeChip}</td>
      <td data-label="操作"><button class="text-button" type="button" data-customer-view="setup" data-customer-setup-step="${record.kind}">查看 →</button></td></tr>`).join("");
    const assetEmpty = `<tr class="shared-empty-row"><td colspan="5">${systemStatePanel({ title: "尚无资料或项目范围", reason: "进入 CBAM 项目设置后，可选择产品 CN 码并登记生产设施。上传资料后，原始证据会列在这里。", primary: { label: "前往项目设置", attrs: 'data-customer-view="setup"' } })}</td></tr>`;
    document.querySelector('[data-customer-view-panel="assets"]').innerHTML = listPageShell({
      meta: `${safe(data.tenant.name)} / 数据资产`, title: "数据资产", aside: statusChip(`${evidenceAssets.length} 份原始证据 · ${assetRecords.length} 项项目范围`),
      body: `<p id="customerAssetsFeedback" role="status"></p>${customerMasterSection(data, project)}${customerUsageSection(data)}<section class="ds-table shared-list shared-list--assets" aria-label="数据资产列表"><table><thead><tr><th>资产</th><th>期间 · 责任</th><th>服务使用</th><th>状态</th><th></th></tr></thead><tbody>${evidenceRows + scopeRows || assetEmpty}</tbody></table></section>${voidedNote}`,
    });

    document.querySelector('[data-customer-view-panel="deliverables"]').innerHTML = listPageShell({
      meta: `${safe(data.tenant.name)} / 交付中心`, title: "交付中心", aside: statusChip(`${(data.projects || []).length * 3} 项交付物 · ${(data.projects || []).length} 个年度`),
      body: `<section class="ds-table shared-list shared-list--deliverables" aria-label="交付文件列表"><table><thead><tr><th>服务</th><th>交付物</th><th>接收方 · 更新</th><th>状态</th><th></th></tr></thead><tbody>${[...(data.projects || [])].sort((a, b) => Number(b.year) - Number(a.year)).map((item) => realDeliverableRows(data, item, { service: true })).join("") || `<tr class="shared-empty-row"><td colspan="5">${systemStatePanel({ title: "暂无交付文件", reason: "正式文件会在数据确认、核算与复核后形成。", primary: { label: "查看 CBAM 项目", attrs: 'data-customer-view="cbam"' } })}</td></tr>`}</tbody></table></section>`,
    });

  }

  function renderCustomerSecondary() {
    if (state.page === "services") return renderServices();
    if (state.page === "programs") return renderPrograms();
    if (state.page === "contributor-work") return renderContributorWork();
    if (state.page === "approvals") return renderApprovals();
    if (state.page === "roadmap") return renderRoadmap();
    if (state.page === "service-start") return renderServiceStart();
    if (state.page === "annual-project") return renderAnnualProject();
    if (state.page === "data-calculation") return renderDataCalculation();
    if (state.page === "onboarding") { state.page = "annual-project"; return renderAnnualProject(); }
    if (state.page === "monitoring-plan") return renderMonitoringPlan();
    if (state.page === "products") return renderProducts();
    if (state.page === "data") { state.cbamDataView = "data"; state.page = "data-calculation"; return renderDataCalculation(); }
    if (state.page === "results") { state.cbamDataView = "results"; state.page = "data-calculation"; return renderDataCalculation(); }
    if (state.page === "deliverables") return renderDeliverables();
    if (state.page === "team") return renderTeam();
    if (state.page === "annual-setup") return renderAnnualSetup();
    if (state.page === "org-settings") return renderOrganizationSettings();
    if (state.page === "workflow-governance") return renderWorkflowGovernance();
  }

  function renderServiceStart() {
    const activation = workflowEngine.get("AUTH-CBAM-2027-001");
    const status = activation?.status || "DRAFT";
    const order = ["DRAFT", "PENDING_LUMINO_APPROVAL", "PENDING_CUSTOMER_CONFIRMATION", "ACTIVE"];
    const current = Math.max(0, order.indexOf(status));
    const labels = ["启动单已创建", "Lumino 服务授权", "客户线上确认", "服务已启动"];
    const steps = labels.map((label, index) => `<li class="${index < current ? "is-done" : index === current ? "is-current" : ""}"><span>${index < current ? "✓" : String(index + 1).padStart(2, "0")}</span><strong>${safe(label)}</strong></li>`).join("");
    const canConfirm = ["customer_owner", "customer_admin"].includes(state.role) && roleConfig[state.role].name === activation?.owner;
    const action = status === "PENDING_CUSTOMER_CONFIRMATION" && canConfirm
      ? '<button class="button button--primary" type="button" data-activation-action="confirm">周岚 · 确认并启动 2027 服务</button>'
      : status === "PENDING_CUSTOMER_CONFIRMATION"
        ? '<span class="status-chip warn">等待周岚线上确认</span>'
      : status === "ACTIVE"
        ? '<button class="button button--primary" type="button" data-activation-action="continue">创建 2027 年度项目 →</button>'
        : '<span class="status-chip warn">等待 Lumino 处理</span>';
    $("#main").innerHTML = `
      ${pageHeader("华星钢铁有限公司 / CBAM", "服务启动", statusChip(status === "ACTIVE" ? "已启动" : "待客户确认", status === "ACTIVE" ? "" : "warn"))}
      <section class="activation-shell" aria-label="CBAM 服务启动授权">
        <ol class="activation-steps" aria-label="服务启动进度">${steps}</ol>
        <div class="activation-layout">
          <article class="activation-scope ds-card">
            <header><div><small>AUTH-CBAM-2027-001 · Rev ${activation?.revision || 1}</small><h2>确认允许系统开展的年度与范围</h2></div>${statusChip("Lumino 已授权")}</header>
            <dl>
              <div><dt>客户主体</dt><dd>华星钢铁有限公司</dd></div>
              <div><dt>服务年度</dt><dd>2027</dd></div>
              <div><dt>服务范围</dt><dd>年度范围、季度数据、计算与报告</dd></div>
              <div><dt>客户负责人</dt><dd>周岚 · 企业管理员</dd></div>
              <div><dt>Lumino 负责人</dt><dd>林晓 · 客户成功</dd></div>
              <div><dt>授权用途</dt><dd>允许创建年度项目并启动本年度收资</dd></div>
            </dl>
            <p class="activation-scope__note">合同签署不等于系统激活。只有完成本次线上确认后，系统才允许创建 2027 年度项目。</p>
            <footer>${action}</footer>
          </article>
        </div>
      </section>`;
  }

  function renderAnnualProject() {
    if (state.year !== "2027") return renderEstablishedAnnualProject();
    if (cbamGoldenPath.stage("p01").state !== "done") return renderServiceStart();
    const stage = cbamGoldenPath.stage("p02");
    if (stage.state !== "done") return renderCbamOnboarding();
    const snapshot = cbamGoldenPath.snapshot();
    const annual = window.LuminoAnnualProjectView.buildAnnualProjectView({ workflow: workflowEngine, year: state.year, quarter: state.quarter, organizationName: state.organization.name });
    const scopeStage = cbamGoldenPath.stage("p03");
    const planStage = cbamGoldenPath.stage("p04");
    const scopeLabel = scopeStage.state === "done" ? "已确认" : "待确认";
    const planLabel = planStage.state === "done" ? "已签收" : planStage.state === "waiting_human" ? `等待 ${planStage.assignee}` : "待制备";
    const requestLabel = annual.materialRequests.awaitingConfirmation
      ? `${annual.materialRequests.awaitingConfirmation} 项待确认`
      : annual.materialRequests.returned
        ? `${annual.materialRequests.returned} 项待重交`
        : annual.materialRequests.confirmed
          ? `${annual.materialRequests.confirmed} 项已确认`
          : annual.materialRequests.count ? `${annual.materialRequests.count} 项首轮材料` : "待生成首轮清单";
    $("#main").innerHTML = `
      ${pageHeader(`${safe(annual.organizationName)} / CBAM`, `${safe(annual.year)} 年度项目`, `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.("协助本年度收资") || ""}${statusChip(annual.project.statusLabel)}</div>`)}
      <section class="annual-project-shell annual-started">
        <header class="annual-project-summary ds-card"><div><small>${safe(annual.project.id)} · Rev ${annual.project.revision}</small><h2>年度项目已建立，三项工作同步推进</h2><p>产品和 CN Code 年度确认、监测方法制备与首轮材料采集可以并行；正式计算和交付前再完成受控确认。</p></div><button class="button button--secondary" type="button" data-page="roadmap">查看完整全年流程 →</button></header>
        <section class="annual-parallel ds-card" aria-label="本年度并行工作">
          <header><div><small>本年度并行工作</small><h2>先收集事实，再逐步收敛范围与方法</h2></div><span>目标封存：${safe(annual.targetCloseLabel)}</span></header>
          <div class="annual-parallel__rows">
            <article><div><small>年度主档确认</small><strong>产品、CN Code 与设施范围</strong><p>引用上一年度受控版本，仅确认新增、停用和变化。</p></div><span class="status-chip ${scopeStage.state === "done" ? "" : "warn"}">${scopeLabel}</span><button class="text-button" type="button" data-page="products">处理年度变化 →</button></article>
            <article><div><small>监测方法</small><strong>${safe(annual.monitoringPlan.id)} · Rev ${annual.monitoringPlan.revision}</strong><p>与数据采集同步维护；数据发现可以触发方法修订。</p></div><span class="status-chip ${planStage.state === "done" ? "" : "warn"}">${safe(planLabel)}</span><button class="text-button" type="button" data-page="monitoring-plan">查看监测计划 →</button></article>
            <article><div><small>首轮材料与协作</small><strong>${safe(annual.materialRequests.period)} 数据与证明材料</strong><p>从材料请求开始收集与核对数据；E-02 天然气账单可在本地预览中使用模型提取。</p></div><span class="status-chip ${annual.materialRequests.count ? "" : "warn"}">${safe(requestLabel)}</span><button class="text-button" type="button" data-page="data-calculation">进入材料与数据 →</button></article>
          </div>
        </section>
        <p class="annual-crossyear-note">${safe(annual.year)} 申报年度通常在 ${safe(annual.closeYear)} 年完成全年关账、报告、核查与整改；年度归属不会因自然年切换而改变。${annual.importer ? ` 首个计划交付对象：${safe(annual.importer)}。` : ""}</p>
      </section>`;
  }

  function renderEstablishedAnnualProject() {
    const annual = window.LuminoAnnualProjectView.buildAnnualProjectView({ workflow: workflowEngine, year: state.year, quarter: state.quarter, organizationName: state.organization.name });
    const locked = annual.project.locked;
    const status = annual.project.statusLabel;
    const tone = locked ? "locked" : "";
    const scopeText = locked ? "年度范围已随快照锁定" : `${annual.scope.includedCount} 项纳入 · ${annual.scope.excludedCount} 项排除`;
    const planText = `${annual.monitoringPlan.id} · Rev ${annual.monitoringPlan.revision}`;
    const quarterLabel = locked ? "Q1–Q4 已完成" : annual.project.status === "COLLECTING" ? `${annual.currentPeriod} 数据采集中` : annual.project.statusLabel;
    const scopeStatusLabel = locked ? "已锁定" : `Rev ${annual.scope.revision} · ${annual.scope.status === "IN_SCOPE" ? "已确认" : "待确认"}`;
    const planStatusLabel = ({ DRAFT: "草稿", GENERATED: "待复核", VALIDATED: "复核中", INTERNAL_REVIEW: "待签收", APPROVED: "当前适用", LOCKED: "已锁定", AMENDMENT_REQUIRED: "待修订" })[annual.monitoringPlan.status] || annual.monitoringPlan.status;
    const planTone = ["DRAFT", "GENERATED", "VALIDATED", "INTERNAL_REVIEW", "AMENDMENT_REQUIRED"].includes(annual.monitoringPlan.status) ? "warn" : tone;
    const lifecycle = annual.lifecycle.map((item) => `<li class="is-${item.state}"><span></span><div><strong>${safe(item.label)}</strong><small>${safe(item.timing)}</small></div></li>`).join("");
    const statusControl = locked
      ? statusChip(status, tone)
      : `<details class="annual-status">
          <summary class="status-chip">${safe(status)}<span aria-hidden="true">⌄</span></summary>
          <div class="annual-status__popover" role="status">
            <header><strong>${safe(annual.year)} 申报年度</strong><small>目标封存：${safe(annual.targetCloseLabel)}</small></header>
            <ol>${lifecycle}</ol>
          </div>
        </details>`;
    const intakeRequest = annual.materialRequests.items.find((item) => item.period === state.quarter);
    const intakeFact = currentIntakeFact(intakeRequest?.id);
    const intakeLabel = intakeRequest
      ? `E-02 天然气材料：${({ AWAITING_CONFIRMATION: "待确认", RETURNED: "待重交", CONFIRMED: "已确认", SUBMITTED: "提取中" })[intakeRequest.status] || "待上传"}${intakeFact ? ` · ${intakeFact.metadata.value} ${intakeFact.metadata.unit}` : ""}`
      : "";
    $("#main").innerHTML = `
      ${pageHeader(`${safe(annual.organizationName)} / CBAM`, `${safe(annual.year)} 年度项目`, statusControl)}
      <section class="annual-project-shell annual-established">
        <header class="annual-est-overview ds-card">
          <div class="annual-est-overview__lead">
            <div><small>${safe(annual.project.id)} · Rev ${annual.project.revision}</small>${statusChip(locked ? "只读快照" : "年度执行上下文", tone)}</div>
            <h2>${locked ? "年度资料已封存，可追溯查看" : "季度收资与监测方法同步推进"}</h2>
            <p>${locked ? "范围、监测方法和交付记录保持原版本，不会被后续年度修改。" : "产品范围、CN Code 与监测计划按变化持续确认；数据发现可以触发方法修订，正式结果在关账后形成。"}</p>
          </div>
          <div class="annual-est-overview__actions">
            ${locked ? '<button class="button button--secondary" type="button" data-page="deliverables">查看封存交付物</button>' : '<button class="button button--primary" type="button" data-page="work">进入当前工作 →</button>'}
            <button class="text-button" type="button" data-page="roadmap">查看完整全年流程</button>
          </div>
          <dl class="annual-est-overview__facts">
            <div><dt>申报年度</dt><dd>${safe(annual.year)}</dd></div>
            <div><dt>当前工作</dt><dd>${safe(quarterLabel)}</dd></div>
            <div><dt>${locked ? "封存时间" : "目标封存"}</dt><dd>${safe(annual.targetCloseLabel)}</dd></div>
            <div><dt>${locked ? "交付状态" : "下一里程碑"}</dt><dd>${safe(annual.nextMilestone)}</dd></div>
          </dl>
        </header>

        ${locked ? "" : `<p class="annual-crossyear-note"><strong>跨年度执行：</strong>${safe(annual.year)} 年数据在 ${safe(annual.closeYear)} 年关账并形成年度材料包；核查 Finding 可能要求补证、重算和修订交付，项目不会在 ${safe(annual.year)} 年 12 月 31 日自动结束。</p>${intakeLabel ? `<p class="annual-crossyear-note">${safe(intakeLabel)} · <button class="text-button" type="button" data-page="data-calculation">查看材料与数据 →</button></p>` : ""}`}

        <div class="annual-established__body">
          <article class="annual-scope ds-card">
            <header><div><small>产品与年度范围</small><h2>${scopeText}</h2></div>${statusChip(scopeStatusLabel, tone)}</header>
            <div class="annual-scope__metrics">
              <div><strong>${annual.scope.includedCount}</strong><span>纳入产品</span></div>
              <div><strong>${annual.scope.excludedCount}</strong><span>排除产品</span></div>
              <div><strong>${annual.scope.facilityCount}</strong><span>生产设施</span></div>
            </div>
            <div class="annual-scope__version"><div><small>引用的受控版本</small><strong>产品、CN Code、设施与生产路线 · Rev ${annual.scope.revision}</strong></div><span>${locked ? "快照保持不变" : "变更需先预览影响"}</span></div>
            <footer><p>${locked ? "该年度引用的主档版本保持不变。" : "产品与 CN Code 引用受控版本；年度内按变化确认，不阻断首轮材料采集。"}</p><button class="text-button" type="button" data-page="products">查看产品与范围 →</button></footer>
          </article>

          <aside class="annual-foundation ds-card">
            <section class="annual-plan">
              <header><div><small>监测计划</small><h2>${planText}</h2></div>${statusChip(planStatusLabel, planTone)}</header>
              <p>${locked ? "数据项、来源、责任人与受控默认值路径。" : "与数据采集同步维护；数据异常和新证据可以触发受控修订。"}</p>
              <button class="text-button" type="button" data-drawer="record-detail" data-drawer-label="${safe(annual.year)} 年度监测计划" data-drawer-status="${safe(planStatusLabel)}" data-drawer-description="该计划是年度项目的基础文件；完整受控文件同时可在报告与交付中查看。">查看监测计划 →</button>
            </section>
            <section class="annual-team">
              <header><small>项目团队</small><strong>职责已分离</strong></header>
              <ul>${annual.members.map((member) => `<li><span>${safe(member.name.slice(0, 1))}</span><div><strong>${safe(member.name)}</strong><small>${safe(member.role)}</small></div></li>`).join("")}</ul>
            </section>
          </aside>
        </div>
      </section>`;
  }

  function cbamSectionTabs(items, current, label, tenantView = "") {
    return `<nav class="cbam-section-tabs" aria-label="${safe(label)}">${items.map(([id, text]) => `<button type="button" class="${current === id ? "is-active" : ""}" ${tenantView ? `data-customer-tab="${safe(tenantView)}:${safe(id)}"` : `data-cbam-section="${safe(id)}"`} aria-current="${current === id ? "page" : "false"}">${safe(text)}</button>`).join("")}</nav>`;
  }

  function renderDataCalculation() {
    const view = ["data", "results", "cost"].includes(state.cbamDataView) ? state.cbamDataView : "data";
    if (view === "data") renderData();
    else renderResults();
    const title = $("#main .page-head h1");
    if (title) title.textContent = "数据与核算";
    const head = $("#main .page-head");
    head?.insertAdjacentHTML("afterend", cbamSectionTabs([["data", "材料与数据"], ["results", "计算结果"], ["cost", "成本情景"]], view, "数据与核算内部页面"));
  }

  function renderCbamOnboarding() {
    const stage = cbamGoldenPath.stage("p02");
    const annualCase = cbamGoldenPath.snapshot().annualCase;
    if (stage.state === "done") {
      $("#main").innerHTML = `
        ${pageHeader(`${safe(state.organization.name)} / CBAM`, `${safe(annualCase?.year || state.year)} 年度项目`, statusChip("已创建"))}
        <section class="onboarding-complete ds-card" role="status"><small>${safe(annualCase?.id || `CASE-CBAM-${state.year}`)} · Rev ${annualCase?.revision || 1}</small><h2>年度项目与收资工作已启动</h2><p>产品范围、监测计划和首轮材料将并行推进；尚未形成正式计算结果或对外交付。</p><div><button class="button button--secondary" type="button" data-page="annual-project">查看年度项目</button><button class="button button--primary" type="button" data-page="products">处理年度变化 →</button></div></section>`;
      return;
    }
    const draft = annualCase?.metadata?.wizardDraft || {};
    const step = Math.min(5, Math.max(1, Number(annualCase?.metadata?.wizardStep) || 1));
    const selectedProducts = Array.isArray(draft.products) ? draft.products : ["HRC", "HDG"];
    const productChecked = (code) => selectedProducts.includes(code) ? " checked" : "";
    const labels = ["起点", "交付与进口商", "产品候选", "项目角色", "确认创建"];
    const progress = labels.map((label, index) => `<li class="${index + 1 === step ? "is-current" : index + 1 < step ? "is-done" : ""}"><span>${String(index + 1).padStart(2, "0")}</span><strong>${safe(label)}</strong></li>`).join("");
    const panels = {
      1: `<fieldset><legend>从哪里开始？</legend><label class="onboarding-choice"><input type="radio" name="startingPoint" value="new" checked><span><strong>从零开始</strong><small>首次建立 2027 年度项目；不复制 2026 的年度数值。</small></span></label><label class="onboarding-choice is-disabled"><input type="radio" disabled><span><strong>继承上一年度</strong><small>本次可用结构将在 p10 继承闭环中处理。</small></span></label></fieldset>`,
      2: `<div class="onboarding-fields"><label><span>交付节奏</span><select name="cadence"><option value="quarterly" ${draft.cadence === "annual" ? "" : "selected"}>季度数据包 + 年度报告</option><option value="annual" ${draft.cadence === "annual" ? "selected" : ""}>年度交付</option></select></label><label><span>主要欧盟进口商</span><input name="importer" value="${safe(draft.importer || "NordWerk GmbH")}" required></label><label><span>第一交付期</span><input name="firstDeadline" value="${safe(draft.firstDeadline || "2027-04-30")}" type="date" required></label></div>`,
      3: `<fieldset><legend>哪些产品进入候选？</legend><div class="onboarding-product-list"><label><input type="checkbox" name="products" value="HRC"${productChecked("HRC")}><span><strong>热轧非合金钢卷</strong><small>CN 7208 39 00 · 上海一厂</small></span></label><label><input type="checkbox" name="products" value="HDG"${productChecked("HDG")}><span><strong>热镀锌板</strong><small>CN 7210 49 00 · 生产配置待确认</small></span></label><label><input type="checkbox" name="products" value="CRC"${productChecked("CRC")}><span><strong>冷轧薄板</strong><small>2027 年尚无出口欧盟计划</small></span></label></div></fieldset>`,
      4: `<div class="onboarding-role-grid"><article><small>项目协调</small><strong>${safe(roleConfig.customer_owner.name)}</strong><span>客户确认与签收</span></article><article><small>制备专家</small><strong>${safe(roleConfig.expert.name)}</strong><span>监测计划与方法</span></article><article><small>独立复核</small><strong>${safe(roleConfig.reviewer.name)}</strong><span>不可由制备人替代</span></article><article><small>客户成功</small><strong>${safe(roleConfig.ops.name)}</strong><span>启动与进度协调</span></article></div>`,
      5: `<div class="onboarding-summary"><p>确认后将创建年度项目、启动首轮材料收集并启用 Agent；不会生成正式计算结果或外发交付。</p><dl><div><dt>年度</dt><dd>${safe(annualCase?.year || state.year)}</dd></div><div><dt>进口商</dt><dd>${safe(draft.importer || "NordWerk GmbH")}</dd></div><div><dt>候选产品</dt><dd>${safe((draft.products || ["HRC", "HDG"]).join(" / "))}</dd></div><div><dt>后续工作</dt><dd>范围、监测计划与数据采集并行</dd></div></dl></div>`,
    };
    $("#main").innerHTML = `
      ${pageHeader(`${safe(state.organization.name)} / CBAM`, `创建 ${safe(annualCase?.year || state.year)} 年度项目`, statusChip(`第 ${step} / 5 步`, "warn"))}
        <section class="onboarding-shell"><ol class="onboarding-progress" aria-label="年度项目向导进度">${progress}</ol><form id="cbamOnboardingForm" class="onboarding-panel" data-step="${step}"><header><small>5 步 · 可保存草稿</small><h2>${safe(labels[step - 1])}</h2><p>你负责确认业务事实；监测方法由 Lumino 专家制备和独立复核。</p></header>${panels[step]}<footer><button class="button button--secondary" type="button" data-onboarding-action="save-exit">保存并返回</button><span></span>${step > 1 ? '<button class="button button--secondary" type="button" data-onboarding-action="prev">上一步</button>' : ""}<button class="button button--primary" type="button" data-onboarding-action="${step === 5 ? "create" : "next"}">${step === 5 ? "创建项目并启动收资" : "保存并继续"}</button></footer></form></section>`;
  }

  function renderMonitoringPlan() {
    const snapshot = cbamGoldenPath.snapshot();
    const stage = cbamGoldenPath.stage("p04");
    const invitationStage = cbamGoldenPath.stage("p05");
    const plan = snapshot.monitoringPlan;
    const stateLabels = { DRAFT: "草稿 · 待制备", GENERATED: "制备完成 · 待复核", VALIDATED: "复核中", INTERNAL_REVIEW: "待客户签收", APPROVED: "已签收" };
    const items = [
      ["E-01", "外购电力", "月度电费单 + 电表读数", "孙悦", "按实测"],
      ["E-02", "天然气", "计量表 + 结算单", "孙悦", "按实测"],
      ["P-01", "产量", "生产月报 + 发运对账", "刘倩", "按实测"],
      ["C-01", "焦炭消耗", "领用台账 + 碳含量", "王晨", "专家判断"],
      ["PR-01", "外购钢坯前体", "供应商数据或受控默认值", "王晨", "专家判断"],
      ["S-01", "发运数量", "报关单 + 发运台账", "刘倩", "对账"],
      ["F-01", "设施边界", "上海一厂生产配置", "周岚", "年度确认"],
      ["D-01", "默认值使用记录", "使用理由 + 复核意见", "李娜", "受控路径"],
    ];
    const rows = items.map((item) => `<tr><td><code>${item[0]}</code></td><td><strong>${item[1]}</strong></td><td>${item[2]}</td><td>${item[3]}</td><td>${item[4]}</td></tr>`).join("");
    let action = `<span class="status-chip locked">等待 ${safe(stage.assignee || "前置步骤")}</span>`;
    if (plan?.status === "DRAFT" && state.role === "expert") action = '<button class="button button--primary" type="button" data-monitoring-action="prepare">王晨 · 制备确认 8 项</button>';
    if (plan?.status === "GENERATED" && state.role === "reviewer") action = '<button class="button button--primary" type="button" data-monitoring-action="review">李娜 · 独立复核并发布</button>';
    if (plan?.status === "INTERNAL_REVIEW" && ["customer_owner", "customer_admin"].includes(state.role)) action = '<button class="button button--primary" type="button" data-monitoring-action="sign">周岚 · 签收监测计划</button>';
    if (stage.state === "done") action = `<span class="status-chip">已签收 · 与收资同步维护</span>`;
    $("#main").innerHTML = `
      ${pageHeader("华星钢铁有限公司 / CBAM", "监测计划", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${statusChip(stateLabels[plan?.status] || stage.state, ["DRAFT", "GENERATED", "VALIDATED", "INTERNAL_REVIEW"].includes(plan?.status) ? "warn" : "")}</div>`)}
      <section class="monitoring-status ds-card" role="status"><div><small>MP-CBAM-2027-R1 · Rev ${plan?.revision || 1}</small><strong>王晨制备 → 李娜独立复核 → 周岚签收</strong><span>显示视角不会取得他人的确认权限。</span></div>${action}</section>
      <section class="panel monitoring-plan"><div class="panel-head"><div><h2>3 · 数据项与监测方法</h2><span>8 项 · 2 项需专家判断 · 1 项客户批注</span></div></div><div class="monitoring-table-wrap"><table class="data-table"><thead><tr><th>编号</th><th>数据项</th><th>来源与证据</th><th>负责人</th><th>方法</th></tr></thead><tbody>${rows}</tbody></table></div></section>
      <section class="monitoring-comment"><strong>客户批注 · 周岚</strong><p>北方特钢如无法提供实测前体数据，请在计划中明确默认值使用条件和需保留的书面记录。</p></section>
      ${stage.state === "done" ? `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">开通设置 · 最后一步</small><strong>${invitationStage.state === "done" ? "邀请草稿已生成" : "生成成员与供应商邀请草稿"}</strong><span>本原型只生成待人工执行的草稿，不发送邮件、不开通账号。</span></div>${invitationStage.state === "done" ? '<button class="button button--secondary" type="button" data-page="org-settings">查看待执行草稿 →</button>' : '<button class="button button--primary" type="button" data-monitoring-action="draft-invitations">生成邀请草稿 →</button>'}</section>` : ""}`;
  }

  function renderWorkflowGovernance() {
    const flows = Object.entries(workflowStates).map(([id, flow]) => workflowCard(id, flow)).join("");
    const annual = workflowEngine.deriveAnnualCycle({ year: state.year });
    const annualLabels = { SCOPING: "范围确认", COLLECTING: "数据收集中", INTERNAL_REVIEW: "内部复核中", IN_VERIFICATION: "核查中", VERIFIED: "已核查", LOCKED: "已锁定" };
    const auditRows = workflowEngine.events().filter((item) => item.actor !== "SYSTEM_SEED").slice(0, 8).map((item) => `<tr><td>${safe(new Date(item.at).toLocaleString("zh-CN", { hour12: false }))}</td><td><strong>${safe(item.objectId)}</strong><small>${safe(item.type)}</small></td><td>${safe(item.from ? `${workflowStateLabel(item.from)} → ${workflowStateLabel(item.to)}` : workflowStateLabel(item.to))}</td><td>${safe(item.actor)}</td><td>${safe(item.reason)}</td><td>Rev ${item.objectRevision}</td></tr>`).join("");
    $("#main").innerHTML = `
      ${pageHeader("OBJECT STATES & RESPONSIBILITY", "状态与责任", statusChip(annualLabels[annual.status] || annual.status, annual.blockers.length ? "warn" : "ok"))}
      ${objectContext([["企业", state.organization.name], ["年度", state.year], ["当前季度", state.quarter], ["服务订单", state.year === "2026" ? "SO-2026-018 · Rev 2" : state.year === "2025" ? "SO-2025-002 · 已结案" : "待关联 2027 范围"]])}
      <div class="responsibility-notice"><strong>不要把“项目进行中”当作唯一状态。</strong><p>季度交付、设施年度排放报告、核查、进口商接收和 Lumino 履约可以并行推进。每个对象维护自己的状态、负责人和版本。</p></div>
      <section class="workflow-grid">${flows}</section>
      <section class="panel wide-panel"><div class="panel-head"><div><h2>审计时间线</h2><span>只追加；展示最近 8 条用户或系统迁移</span></div>${statusChip(`${annual.blockers.length} 个开放阻塞`, annual.blockers.length ? "warn" : "ok")}</div><table class="data-table"><thead><tr><th>时间</th><th>对象</th><th>变更</th><th>操作者</th><th>理由</th><th>版本</th></tr></thead><tbody>${auditRows || '<tr><td colspan="6">尚无用户发起的状态变更。</td></tr>'}</tbody></table></section>
      <section class="panel wide-panel"><div class="panel-head"><div><h2>年度聚合规则</h2><span>Annual Cycle 只读显示，不反向覆盖子对象</span></div></div><table class="data-table"><thead><tr><th>年度显示</th><th>聚合条件</th><th>不代表</th><th>责任方</th></tr></thead><tbody><tr><td><strong>数据收集中</strong></td><td>至少一个开放季度包处于收集中</td><td>年度报告已生成</td><td>项目协调人</td></tr><tr><td><strong>年度制备中</strong></td><td>设施年度数据齐备，报告尚未锁定</td><td>核查已通过</td><td>制备专家</td></tr><tr><td><strong>核查中</strong></td><td>至少一个设施已送核查且未完成</td><td>所有设施均已核查</td><td>第三方核查员</td></tr><tr><td><strong>交付完成</strong></td><td>所有约定接收方均确认收到对应版本</td><td>欧盟申报人已完成法定申报</td><td>运营 + 接收方</td></tr></tbody></table></section>`;
  }

  function renderServices() {
    const admin = state.role === "customer_admin";
    $("#main").innerHTML = `
      ${pageHeader("SERVICE ENTITLEMENTS", admin ? "服务与订单" : "我的服务", statusChip("SO-2026-018 · 履约中"))}
      <section class="service-hero"><div><small>LUMINO SERVICE ORDER</small><h2>2026 年度 CBAM 全流程服务</h2><p>合同 CT-2025-044 · 华星钢铁有限公司 · 2025-11-01 至 2027-03-31</p></div><div><small>服务负责人</small><strong>林晓 · 客户运营</strong><span>王晨 · 制备专家 / 李娜 · 独立复核</span></div></section>
      <div class="content-split service-layout">
        <section class="panel"><div class="panel-head"><div><h2>订单覆盖范围</h2><span>客户确认版本 · Rev 2</span></div>${admin ? '<button class="button button--secondary" type="button" data-drawer="service-scope">申请变更</button>' : ""}</div><dl class="scope-grid"><div><dt>申报年度</dt><dd>2026</dd></div><div><dt>设施</dt><dd>2 座</dd></div><div><dt>产品</dt><dd>4 类 / 7 个配置</dd></div><div><dt>欧盟进口商</dt><dd>3 家</dd></div><div><dt>服务模块</dt><dd>建档、核算、监测计划、核查支持、交付</dd></div><div><dt>SLA</dt><dd>专业问题 2 个工作日</dd></div></dl></section>
        <aside class="panel"><div class="panel-head"><h2>约定交付物</h2></div><ol class="compact-checklist"><li><span>↻</span><div><strong>季度进口商数据包</strong><small>Q1–Q4 · 按进口商范围生成</small></div></li><li><span>✓</span><div><strong>年度监测计划</strong><small>草稿 Rev 3 · 准备复核</small></div></li><li><span>→</span><div><strong>年度排放报告与核查包</strong><small>全年数据完成后生成并核查</small></div></li></ol></aside>
      </div>
      ${admin ? `<section class="panel wide-panel order-governance"><div class="panel-head"><div><h2>订单治理</h2><span>暂停、终止、验收和范围变更均保留版本与理由</span></div></div><div class="governance-actions"><button class="button button--secondary" type="button" data-staff-action="已提交暂停服务申请，等待运营评估影响">申请暂停</button><button class="button button--secondary" type="button" data-drawer="service-scope">申请范围变更</button><button class="button button--secondary" type="button" data-staff-action="已打开服务订单验收清单">查看验收条件</button><button class="text-button danger-link" type="button" data-staff-action="已提交终止服务申请，正式终止前不会撤销当前访问">申请终止服务</button></div></section>` : ""}
      <section class="panel wide-panel"><div class="panel-head"><div><h2>出口订单与发运覆盖</h2><span>业务订单不会与 Lumino 服务订单混用</span></div><button class="text-button" type="button" data-drawer="shipping-import">导入发运台账</button></div><table class="data-table"><thead><tr><th>进口商</th><th>申报期间</th><th>发运批次</th><th>产品覆盖</th><th>数量状态</th><th>数据范围</th></tr></thead><tbody><tr><td><strong>NordWerk GmbH</strong><small>德国</small></td><td>2026 Q1–Q3</td><td>18</td><td>热轧卷、镀层板</td><td><span class="record-state ok">已对账</span></td><td>仅本进口商可见交付包</td></tr><tr><td><strong>EuroFab S.r.l.</strong><small>意大利</small></td><td>2026 Q2–Q3</td><td>7</td><td>型钢</td><td><span class="record-state warn">缺 1 批数量</span></td><td>仅本进口商可见交付包</td></tr></tbody></table></section>`;
  }

  function renderPrograms() {
    const nextYearRow = state.yearCreated ? `<tr><td><strong>2028</strong></td><td><span class="status-chip warn">变化确认</span></td><td>待关联</td><td>周岚</td><td>结构待确认</td><td><button class="text-button" type="button" data-action="enter-program" data-year="2028">进入年度工作</button></td></tr>` : "";
    $("#main").innerHTML = `
      ${pageHeader("ANNUAL PROGRAMS & SERVICE", "年度与订单", `<div class="head-actions"><button class="button button--secondary" type="button" data-page="services">查看服务订单</button>${actionButton("创建新年度", "primary", 'data-action="open-year-setup"')}</div>`)}
      <section class="annual-overview" aria-label="年度状态总览"><article><small>2025</small><strong>完整年度</strong><span>Q1–Q4、排放报告、核查和交付均已完成</span></article><article class="current"><small>2026</small><strong>当前执行年度</strong><span>Q1、Q2 已完成 · Q3 进行中 · Q4 未开始</span></article><article><small>2027</small><strong>待开始 · 可准备</strong><span>可确认范围、产品变化和监测方法</span></article></section>
      <section class="panel wide-panel"><div class="panel-head"><div><h2>华星钢铁 CBAM Program</h2><span>三个年度覆盖完整、进行中与待开始状态</span></div></div><table class="data-table program-table"><thead><tr><th>年度</th><th>当前阶段</th><th>服务订单</th><th>项目协调人</th><th>数据状态</th><th>可执行动作</th></tr></thead><tbody>${nextYearRow}<tr><td><strong>2027</strong></td><td><span class="status-chip warn">待开始 · 可准备</span></td><td>待关联 2027 服务范围</td><td>周岚</td><td>年度范围 8%</td><td><button class="text-button" type="button" data-action="enter-program" data-year="2027">进入年度准备</button></td></tr><tr><td><strong>2026</strong></td><td><span class="status-chip">Q3 数据采集中</span></td><td>SO-2026-018</td><td>周岚</td><td>Q1、Q2 完成 · Q3 68%</td><td><button class="text-button" type="button" data-action="enter-program" data-year="2026">继续年度工作</button></td></tr><tr><td><strong>2025</strong></td><td><span class="status-chip locked">完整归档</span></td><td>SO-2025-002</td><td>周岚</td><td>Q1–Q4 及年度文件完成</td><td><button class="text-button" type="button" data-action="enter-program" data-year="2025">查看完整档案</button></td></tr></tbody></table></section>`;
  }

  function renderContributorWork() {
    $("#main").innerHTML = `
      ${pageHeader(`${state.year} · ASSIGNED TO ME`, "分配给我的工作", statusChip("仅显示上海一厂范围"))}
      <div class="privacy-band"><strong>你当前是数据贡献者</strong><span>可以回答和上传自己负责的材料；无法查看其他设施、完整报告或成员权限。</span></div>
      <section class="panel task-focus"><div><small>${state.quarter} · 今天到期 · 约 3 分钟</small><h2>请上传上海一厂 ${quarterMeta[state.quarter].endMonth}天然气账单</h2><p>模型模式识别文字版账单的用量、账期和设施；结果须经原文校验与人工确认。</p></div><button class="button button--primary" type="button" data-action="mock-upload">上传账单</button></section>
      <section class="panel wide-panel"><div class="panel-head"><h2>我的任务</h2><span>2 项</span></div><div class="record-list"><article class="record"><span class="record-code">GAS</span><div><strong>${quarterMeta[state.quarter].endMonth}天然气账单</strong><p>${state.year} ${state.quarter} · 上海一厂 · 今天到期</p></div><span class="record-state warn">待上传</span></article><article class="record"><span class="record-code">LINE</span><div><strong>确认热轧线 2 是否检修</strong><p>只需回答实际发生的情况</p></div><span class="record-state">待回答</span></article></div></section>`;
  }

  function renderApprovals() {
    const queueItems = `
      <button type="button" class="stack-row active" data-drawer="record-detail" data-drawer-label="默认值并行路径" data-drawer-object="AP-2026-014" data-drawer-status="等待内部审批" data-drawer-action="批准并记录理由"><span>风险路径 · 今天</span><strong>供应商数据未返回，是否暂用默认值？</strong><small>影响 37% 总排放 · 不影响继续采集</small></button>
      <button type="button" class="stack-row" data-drawer="record-detail" data-drawer-label="NordWerk Communication Package" data-drawer-object="2026 Q1–Q3 · 2 个产品" data-drawer-status="待审批交付范围"><span>交付范围 · 周五</span><strong>NordWerk Communication Package</strong><small>2 个产品 · 2026 Q1–Q3</small></button>`;
    const decisionPoints = `
      <li><span>¥</span><div><strong>当前成本影响</strong><small>较目标情景约增加 ¥230k</small></div></li>
      <li><span>✓</span><div><strong>可以撤回</strong><small>供应商数据通过核查后创建新计算版本</small></div></li>
      <li><span>→</span><div><strong>批准后</strong><small>锁定本路径快照；Finding 保持开放，实测返回后可开新版本</small></div></li>`;
    $("#main").innerHTML = reviewSuiteShell({
      meta: `${state.year} · INTERNAL APPROVAL`,
      title: "待我审批",
      aside: statusChip("2 项等待决定", "warn"),
      note: "批准只记录路径决定，不会关闭 Finding，也不会覆盖已锁定的历史计算。",
      queueTitle: "审批队列",
      queueMeta: "<span>按成本与交付影响排序</span>",
      queueItems,
      decisionKicker: "DECISION AP-2026-014",
      decisionTitle: "默认值并行路径",
      decisionLead: "批准后，团队会继续向供应商索取实测数据，同时以保守默认值维持当前进度。",
      decisionPoints,
      approveLabel: "批准并记录理由",
      approveAttrs: 'data-workflow-transition="APPROVED" data-object-id="AP-2026-014"',
      rejectLabel: "退回补充",
      rejectAttrs: 'data-workflow-transition="REJECTED" data-object-id="AP-2026-014"',
    });
  }

  /**
   * 全年流程数据（对齐原型 v3：5 阶段 stepper + 详情 + 关键日期）
   * status: done | cur | todo
   */
  function cbamRoadmapModel() {
    const y = Number(state.year);
    const year = String(state.year);
    const stLbl = {
      done: { label: "已完成", chip: "ok", bar: "done", sc: "done" },
      cur: { label: "进行中", chip: "warn", bar: "cur", sc: "cur" },
      todo: { label: "未开始", chip: "locked", bar: "todo", sc: "todo" },
    };

    let sts;
    if (year === "2025") sts = ["done", "done", "done", "done", "done"];
    else if (year === "2027") sts = ["cur", "todo", "todo", "todo", "todo"];
    else sts = ["done", "done", "cur", "todo", "todo"];

    const doneAt = year === "2025"
      ? ["2025-01-15 确认", "2025-02-10 锁定", "Q1–Q4 均已回执", "2026-02-26 锁定", "2026-04-30 交付并封存"]
      : ["2026-01-12 确认", "2026-02-03 锁定", "", "", ""];
    const curTxt = year === "2027"
      ? ["可以开始确认 2027 范围", "", "", "", ""]
      : ["", "", `${state.quarter === "Q3" ? "Q3 采集中" : state.quarter} · Q3 截止 10 月 31 日`, "", ""];

    const stages = [
      {
        n: "01", t: "年度范围", when: `${y} 年 1 月`,
        d: "确认申报关系、出口欧盟的产品与 CN Code、涉及的工厂。产品与设施是跨年度主档，年度项目只引用。",
        who: "你 · Lumino 专家",
        outs: ["申报关系：NordWerk GmbH", "产品范围 · CN 7208 39 00", "设施：上海一厂"],
        gate: "上一年度封存后开始",
      },
      {
        n: "02", t: "监测计划", when: `${y} 年 1–2 月`,
        d: "每类数据用什么方法、从哪里来、由谁负责；与首轮收资并行维护，数据发现可触发方法修订。",
        who: "王晨 制备 · 李娜 复核 · 你确认",
        outs: [`监测计划 MP-${y} v2`, "数据源分工 9 项", "默认值使用规则"],
        gate: "需要年度范围确认",
      },
      {
        n: "03", t: "季度数据循环", when: `${y} Q1–Q4`,
        d: "每季度重复：材料请求 → 上传与 Agent 提取 → 你确认 → 计算与复核 → 数据包共享给进口商并回执。",
        who: "你 · 数据贡献者 · Lumino 专家",
        quarters: true,
        gate: "年度项目启动后即可收资；正式计算前需确认范围与方法版本",
      },
      {
        n: "04", t: "年度排放报告", when: `${y + 1} 年 1–2 月`,
        d: "汇总四个季度已锁定的计算，形成年度排放与隐含排放报告，附前体与默认值使用说明。",
        who: "王晨 制备 · 李娜 复核 · 内部审批人批准",
        outs: ["年度排放报告", "前体与默认值使用说明", "证据清单"],
        gate: "需要 Q4 数据包回执",
      },
      {
        n: "05", t: "核查与交付", when: `${y + 1} 年 3–4 月`,
        d: "第三方核查员审阅报告与证据并出具结论，之后交付进口商用于其年度申报，年度项目随之封存。",
        who: "Veritas Climate 核查 · 你确认交付",
        outs: ["核查结论", "交付 NordWerk GmbH", "年度快照封存"],
        gate: "需要年度报告锁定",
      },
    ];

    const curIdx = Math.max(0, sts.indexOf("cur"));
    const sel = state.roadStage != null && state.roadStage >= 0 && state.roadStage <= 4
      ? state.roadStage
      : curIdx;

    const stageCards = stages.map((g, i) => {
      const k = sts[i];
      const meta = stLbl[k];
      return {
        ...g,
        i,
        k,
        st: meta.label,
        chip: meta.chip,
        bar: meta.bar,
        sc: meta.sc,
        selected: i === sel,
      };
    });

    const g = stages[sel];
    const k = sts[sel];
    const meta = stLbl[k];
    const metaK = k === "done" ? "完成" : k === "cur" ? "当前" : "开始条件";
    const metaV = k === "done"
      ? (doneAt[sel] || "已完成")
      : k === "cur"
        ? (curTxt[sel] || "进行中")
        : g.gate;

    let quarters = [];
    if (g.quarters) {
      if (year === "2026") {
        quarters = [
          { q: "Q1", st: "已回执", chip: "ok", d: "4 月 28 日 NordWerk 回执", live: true },
          { q: "Q2", st: "已回执", chip: "ok", d: "8 月 2 日 NordWerk 回执", live: true },
          { q: "Q3", st: "采集中", chip: "warn", d: "截止 10 月 31 日交付", live: true },
          { q: "Q4", st: "未开始", chip: "locked", d: "2027 年 1 月 1 日开启", live: false },
        ];
      } else if (year === "2025") {
        quarters = ["Q1", "Q2", "Q3", "Q4"].map((q) => ({ q, st: "已回执", chip: "ok", d: "已封存", live: false }));
      } else {
        quarters = ["Q1", "Q2", "Q3", "Q4"].map((q) => ({ q, st: "未开始", chip: "locked", d: "年度项目创建后开启收资", live: false }));
      }
    }

    const outsLabel = k === "done" ? "产出" : "将产出";
    const outs = (g.outs || []).map((t) => ({
      t,
      done: k === "done",
    }));

    /* 阶段动作：与原型一致 — 未开始阶段不显示主按钮 */
    let btn = null;
    if (sel === 0) btn = { label: "产品与工厂 →", page: "products" };
    else if (sel === 1 && k !== "todo") btn = { label: "查看监测计划", action: "plan-toast" };
    else if (sel === 2 && year === "2026") btn = { label: "季度数据 →", page: "data" };
    else if ((sel === 3 || sel === 4) && year === "2025") btn = { label: "报告与交付 →", page: "deliverables" };

    let dates;
    if (year === "2025") {
      dates = [
        { d: "2026-02-26", t: "年度排放报告锁定", hot: false },
        { d: "2026-04-30", t: "交付 NordWerk，年度封存", hot: false },
        { d: "之后", t: "如需更正，创建更正修订", hot: false },
      ];
    } else if (year === "2027") {
      dates = [
        { d: "2027-01", t: "确认 2027 年度范围", hot: true },
        { d: "2027-02", t: "更新监测计划", hot: false },
        { d: "2027-04-30", t: "Q1 数据包交付", hot: false },
      ];
    } else {
      dates = [
        { d: "10 月 31 日", t: "Q3 数据包交付 NordWerk", hot: true },
        { d: "2027-01-01", t: "Q4 数据采集开始", hot: false },
        { d: "2027-01-31", t: "Q4 数据包交付", hot: false },
        { d: "2027-02-28", t: "年度排放报告锁定", hot: false },
        { d: "2027-03", t: "第三方核查", hot: false },
        { d: "2027-04-30", t: "年度交付，2026 封存", hot: false },
      ];
    }

    return {
      year,
      sel,
      curIdx,
      stageCards,
      detail: {
        n: g.n,
        when: g.when,
        t: g.t,
        d: g.d,
        who: g.who,
        st: meta.label,
        chip: meta.chip,
        metaK,
        metaV,
        hasQ: !!g.quarters,
        quarters,
        hasOuts: !g.quarters,
        outsLabel,
        outs,
        btn,
      },
      dates,
    };
  }

  function renderRoadmap() {
    const model = cbamRoadmapModel();
    const org = state.organization?.name || "华星钢铁有限公司";
    const chip = statusChip(
      years[state.year]?.short || `${state.year}`,
      years[state.year]?.chip === "warn" ? "warn" : years[state.year]?.chip === "locked" ? "locked" : ""
    );

    const stageNav = model.stageCards.map((r) => `
      <button type="button" class="road-stage${r.selected ? " is-selected" : ""} is-${r.sc}" data-road-stage="${r.i}" aria-pressed="${r.selected}" ${r.selected ? 'aria-current="step"' : ""}>
        <span class="road-stage__meta"><span class="road-stage__n">${r.n}</span><span class="road-stage__st">${safe(r.st)}</span></span>
        <strong class="road-stage__title">${safe(r.t)}</strong>
        <small class="road-stage__when">${safe(r.when)}</small>
      </button>`).join("");

    const detail = model.detail;
    const quarterRows = detail.hasQ
      ? detail.quarters.map((q) => {
        const activeQ = q.live && state.quarter === q.q;
        /* 只用 data-quarter，避免与通用 [data-page] 抢先处理导致未切季度 */
        const attrs = q.live
          ? `data-quarter="${q.q}" data-page-target="data" type="button"`
          : `type="button" disabled aria-disabled="true"`;
        return `
          <button class="road-q${activeQ ? " is-active" : ""}${q.live ? "" : " is-disabled"}" ${attrs}>
            <b class="road-q__q">${q.q}</b>
            <span class="road-q__d">${safe(q.d)}</span>
            <span class="status-chip ${q.chip === "ok" ? "" : q.chip}">${safe(q.st)}</span>
            <span class="road-q__go">${q.live ? "季度数据 →" : ""}</span>
          </button>`;
      }).join("")
      : "";

    const outRows = detail.hasOuts
      ? `<div class="road-outs">
          <small>${safe(detail.outsLabel)}</small>
          ${detail.outs.map((x) => `
            <span class="road-out${x.done ? " is-done" : ""}">
              <span class="road-out__mark" aria-hidden="true">${x.done ? "✓" : ""}</span>
              <span>${safe(x.t)}</span>
            </span>`).join("")}
        </div>`
      : "";

    let btnHtml = "";
    if (detail.btn) {
      if (detail.btn.page) {
        btnHtml = `<div class="road-detail__foot"><button type="button" class="button button--secondary" data-page="${detail.btn.page}">${safe(detail.btn.label)}</button></div>`;
      } else if (detail.btn.action) {
        btnHtml = `<div class="road-detail__foot"><button type="button" class="button button--secondary" data-road-action="${detail.btn.action}">${safe(detail.btn.label)}</button></div>`;
      }
    }

    const dateRows = model.dates.map((d) => `
      <div class="road-date${d.hot ? " is-hot" : ""}">
        <b>${safe(d.d)}</b>
        <span>${safe(d.t)}</span>
      </div>`).join("");

    $("#main").innerHTML = `
      ${pageHeader(`${safe(org)} / CBAM`, "全年流程", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${chip}</div>`)}
      <section class="road-page" aria-label="全年流程">
        <nav class="road-stages" aria-label="五个阶段">${stageNav}</nav>
        <div class="road-body">
          <article class="road-detail panel">
            <header class="road-detail__head">
              <div class="road-detail__eyebrow">
                <small>阶段 ${detail.n} · ${safe(detail.when)}</small>
                <span class="status-chip ${detail.chip === "ok" ? "" : detail.chip}">${safe(detail.st)}</span>
              </div>
              <strong class="road-detail__title">${safe(detail.t)}</strong>
              <p class="road-detail__desc">${safe(detail.d)}</p>
            </header>
            <dl class="road-detail__kv">
              <div><dt>负责</dt><dd>${safe(detail.who)}</dd></div>
              <div><dt>${safe(detail.metaK)}</dt><dd>${safe(detail.metaV)}</dd></div>
            </dl>
            ${quarterRows ? `<div class="road-qs" role="list">${quarterRows}</div>` : ""}
            ${outRows}
            ${btnHtml}
          </article>
          <aside class="road-dates panel">
            <div class="panel-head"><h2>关键日期</h2></div>
            <div class="road-dates__list">${dateRows}</div>
            <p class="road-dates__note">进口商的年度申报由进口商完成，截止日期以欧盟规定为准。</p>
          </aside>
        </div>
      </section>`;
  }

  function cbamDataModel() {
    const request = currentIntakeRequest();
    const candidate = currentIntakeCandidate();
    const gasFact = currentIntakeFact();
    const gasEvidence = gasFact
      ? intakeEvidenceStore.get({ evidenceId: gasFact.metadata.evidenceId, tenantId: intakeTenantId, actor: intakeActor() })
      : currentIntakeEvidence(candidate);
    const powerAsset = assetRegistry.get("REC-HX-POWER-2026Q3");
    const powerEvidence = assetRegistry.get("EVD-HX-POWER-2026Q3");
    const energyDone = Boolean(gasFact);
    const energyReview = Boolean(candidate);
    const outputDone = Boolean(state.outputConfirmed);
    const fndOk = Boolean(state.findingResolved);
    const tone = (label, kind) => {
      if (kind === "ok") return { state: label, tone: "", go: "详情" };
      if (kind === "warn") return { state: label, tone: "warn", go: kind === "warn" && label.includes("待确认") ? "核对 →" : "查看" };
      if (kind === "danger") return { state: label, tone: "danger", go: label.includes("缺") ? "上传 →" : "处理 →" };
      return { state: label, tone: "locked", go: label.includes("补充") ? "上传 →" : "查看" };
    };
    const powerSt = powerAsset
      ? { ...tone("演示参考", "warn"), src: powerEvidence?.payload.fileName || "演示种子", v: `${powerAsset.payload.originalValue} ${powerAsset.payload.originalUnit}`, vc: "", open: "" }
      : { ...tone("缺材料", "danger"), src: "未上传", v: "—", vc: "is-muted", open: 'data-action="mock-upload"' };
    const gasSt = energyDone
      ? { ...tone("已确认", "ok"), src: gasEvidence?.filename || gasFact.metadata.evidenceId, v: `${gasFact.metadata.value} ${gasFact.metadata.unit}`, vc: "", open: "" }
      : energyReview
        ? { ...tone("待确认", "warn"), go: "核对 →", src: gasEvidence?.filename || candidate.evidenceId, v: `${candidate.proposedPatch.originalValue} ${candidate.proposedPatch.originalUnit}`, vc: "is-warn", open: 'data-drawer="extract-energy"' }
        : { ...tone(request?.metadata?.intakeStatus === "RETURNED" ? "待重交" : "缺材料", "danger"), go: "上传 →", src: request?.metadata?.intakeStatus === "RETURNED" ? "提取失败" : "未上传", v: "—", vc: "is-muted", open: 'data-action="mock-upload"' };
    const outSt = outputDone
      ? { ...tone("已确认", "ok"), src: "生产月报 7–9 月.xlsx", v: "38,400 t", vc: "", open: "" }
      : { ...tone("待确认", "warn"), go: "核对 →", src: "Agent 提取 · 生产月报 7–9 月", v: "38,400 t", vc: "is-warn", open: 'data-drawer="extract-output"' };
    const preSt = fndOk
      ? { ...tone("默认值 · 复核中", "warn"), go: "查看", src: "EU 默认值表 3", v: "1.85 tCO₂e/t", vc: "is-warn", open: 'data-action="resolve-finding"' }
      : { ...tone("缺口 · 逾期 3 天", "danger"), go: "处理 →", src: "北方特钢 · 未提供", v: "—", vc: "is-muted", open: 'data-action="resolve-finding"' };
    const dieselSt = state.dieselDone
      ? { ...tone("已确认", "ok"), src: "叉车柴油台账 Q3", v: "6.2 t", vc: "", open: "" }
      : { ...tone("建议补充", "locked"), go: "上传 →", src: "未提供", v: "—", vc: "is-muted", open: 'data-action="mock-upload"' };

    const mk = (id, cat, name, req, st) => ({
      id, cat, name, req, src: st.src, v: st.v, state: st.state, tone: st.tone, go: st.go, vc: st.vc || "",
      attrs: st.open || `data-drawer="cbam-data-item" data-item-id="${id}"`,
      danger: st.tone === "danger",
    });

    const groups = [
      {
        id: "output", label: "产量", note: "计算分母",
        items: [
          mk("out-qty", "产量", "热轧非合金钢卷 · Q3 产量", "必填 · 按产品", outSt),
          mk("out-cn", "产量", "产品 CN Code", "必填 · 产品主档", { ...tone("已确认", "ok"), src: "产品主档 v2", v: "7208 39 00", vc: "", open: "" }),
        ],
      },
      {
        id: "energy", label: "能源", note: "直接与间接排放",
        items: [
          mk("en-power", "能源", "购入电力", "必填 · 按月", powerSt),
          mk("en-gas", "能源", "天然气 · E-02", "必填 · 季度汇总", gasSt),
          mk("en-diesel", "能源", "厂内运输柴油", "可选 · Agent 建议补充", dieselSt),
        ],
      },
      {
        id: "ship", label: "发运", note: "出口至欧盟",
        items: [
          mk("ship-nord", "发运", "发往 NordWerk GmbH", "必填 · 按进口商", { ...tone("已确认", "ok"), src: "发运台账 Q3", v: "12,000 t", vc: "", open: "" }),
          mk("ship-docs", "发运", "报关与提单", "证明材料", { ...tone("已确认", "ok"), src: "3 份文件", v: "3 份", vc: "", open: "" }),
        ],
      },
      {
        id: "pre", label: "前体", note: "钢坯隐含排放",
        items: [
          mk("pre-emiss", "前体", "钢坯实测排放 · 北方特钢", "必填 · 或受控默认值", preSt),
          mk("pre-qty", "前体", "钢坯采购量", "必填", { ...tone("已确认", "ok"), src: "采购台账 Q3", v: "41,000 t", vc: "", open: "" }),
        ],
      },
    ];
    const cat = state.dataCat || "all";
    const all = groups.flatMap((g) => g.items);
    const sum = (items) => {
      const bad = items.filter((i) => i.tone === "danger").length;
      const pend = items.filter((i) => i.tone === "warn").length;
      const done = items.filter((i) => i.state === "已确认").length;
      if (bad) return { state: `${bad} 项缺失`, tone: "danger" };
      if (pend) return { state: `${pend} 项待确认`, tone: "warn" };
      if (done === items.length) return { state: "已齐全", tone: "" };
      return { state: "处理中", tone: "locked" };
    };
    const cats = [{ id: "all", label: "全部", items: all }, ...groups].map((g) => ({
      id: g.id,
      label: g.label,
      count: `${g.items.filter((i) => i.state === "已确认").length} / ${g.items.length}`,
      ...sum(g.items),
      on: cat === g.id,
    }));
    const done = all.filter((i) => i.state === "已确认").length;
    const flow = [
      { n: "1", t: `企业事实 · ${done}/${all.length} 已确认`, d: "提取候选由你确认，原文件不可修改", ok: true },
      { n: "2", t: "Q3 计算 Run", d: !fndOk ? "被前体缺口阻塞" : !energyDone || !outputDone ? "等待能源与产量确认" : "可以运行 · 生成新版本", ok: false },
      { n: "3", t: "NordWerk 数据包", d: "10 月 31 日 · 共享后等待回执", ok: false },
    ];
    return {
      groups: groups.filter((g) => cat === "all" || g.id === cat),
      cats,
      flow,
      next: !energyDone
        ? { kicker: "本季度数据 · 下一步", title: energyReview ? "核对 Q3 天然气用量" : "上传 E-02 天然气账单", desc: energyReview ? `${candidate?.extractionMode === "model_gateway" ? "模型" : "本地规则"}已生成天然气用量候选，确认后写入演示事实。` : "选择 E-02 材料请求，上传 TXT、CSV 或文字版 PDF；模型提取结果需人工确认。", label: energyReview ? "去核对" : "上传材料", attrs: energyReview ? 'data-drawer="extract-energy"' : 'data-action="mock-upload"' }
        : !outputDone
          ? { kicker: "本季度数据 · 下一步", title: "确认 Q3 产量提取结果", desc: "产量确认后用于计算分母，并更新发往欧盟的数量口径。", label: "去确认", attrs: 'data-drawer="extract-output"' }
          : !fndOk
            ? { kicker: "本季度数据 · 下一步", title: "处理前体排放数据缺口", desc: "选择受控默认值或继续等待供应商，才能解锁 Q3 计算。", label: "选择处理路径", attrs: 'data-action="resolve-finding"' }
            : { kicker: "本季度数据 · 下一步", title: "去计算与成本重新计算", desc: "能源、产量与前体路径已确认，可锁定输入生成 Run-0418。", label: "去计算", attrs: 'data-page="results"' },
    };
  }

  function renderData() {
    const profile = annualProfile();
    const org = state.organization?.name || "华星钢铁";
    const chip = statusChip(`${state.year} · ${years[state.year]?.short || profile.position}`, years[state.year]?.chip === "warn" ? "warn" : years[state.year]?.chip === "locked" ? "locked" : "");
    if (state.role === "customer_contrib") {
      $("#main").innerHTML = `
        ${pageHeader(`${org} / CBAM`, "我的材料", statusChip("上海一厂 · 限定范围"))}
        <div class="privacy-band"><strong>最小可见范围</strong><span>这里仅显示分配给你的设施与材料。其他设施、供应商和完整计算结果保持隐藏。</span></div>
        <section class="panel wide-panel"><div class="panel-head"><h2>${state.quarter} 我负责的材料</h2><button class="button button--primary" type="button" data-action="mock-upload">上传材料</button></div><div class="record-list"><article class="record"><span class="record-code">BILL</span><div><strong>上海一厂电力账单 · ${quarterMeta[state.quarter].months}</strong><p>已解析 3/3 · 等待项目协调人确认</p></div><span class="record-state ok">已上传</span></article><article class="record"><span class="record-code">GAS</span><div><strong>上海一厂天然气账单 · ${quarterMeta[state.quarter].endMonth}</strong><p>今天到期</p></div><span class="record-state warn">待上传</span></article></div></section>`;
      return;
    }
    if (profile.mode !== "active" || state.year !== "2026") {
      $("#main").innerHTML = `
        <div class="cbam-data" data-template="T2">
          ${pageHeader(`${org} / CBAM`, "季度数据", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${chip}</div>`)}
          <section class="cbam-work__state" aria-label="年度季度数据">
            <strong>${state.year === "2025" ? "2025 年度季度数据已封存" : `${state.year} 年度尚无季度数据`}</strong>
            <p>${state.year === "2025" ? "Q1–Q4 数据已随年度快照锁定，只读查看；更正需在「当前工作」创建更正修订。" : "季度数据会在该年度 Q1 开始后逐季产生，不从上一年度复制。"}</p>
            <div class="cbam-work__state-actions">
              <button class="button button--secondary" type="button" data-action="enter-program" data-year="2026">切换到 2026 · Q3</button>
            </div>
          </section>
        </div>`;
      return;
    }

    const model = cbamDataModel();
    $("#main").innerHTML = `
      <div class="cbam-data" data-template="T2">
        ${pageHeader(`${org} / CBAM`, "季度数据", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${chip}<button class="button button--secondary" type="button" data-action="mock-upload">上传材料</button></div>`)}
        ${goldenPathBanner("p06")}
        <div class="cbam-data__cats" role="tablist" aria-label="数据类别">
          ${model.cats.map((c) => `
            <button type="button" role="tab" class="cbam-data__cat ${c.on ? "is-on" : ""}" aria-selected="${c.on}" data-data-cat="${safe(c.id)}">
              <span><strong>${safe(c.label)}</strong><small>${safe(c.count)}</small></span>
              <em class="${c.tone}"><i aria-hidden="true"></i>${safe(c.state)}</em>
            </button>`).join("")}
        </div>
        <div class="cbam-data__body">
          <section class="cbam-data__table ds-card" aria-label="季度数据项">
            <div class="cbam-data__head" role="row">
              <span>数据项</span><span>来源</span><span>Q3 数值</span><span>状态</span><span></span>
            </div>
            ${model.groups.map((g) => `
              <div class="cbam-data__group">
                <div class="cbam-data__group-head"><span>${safe(g.label)}</span><small>${safe(g.note)}</small></div>
                ${g.items.map((d) => `
                  <button type="button" class="cbam-data__row ${d.danger ? "is-danger" : ""}" ${d.attrs}>
                    <span class="cbam-data__name"><strong>${safe(d.name)}</strong><small>${safe(d.req)}</small></span>
                    <span class="cbam-data__src" title="${safe(d.src)}">${safe(d.src)}</span>
                    <span class="cbam-data__val ${d.vc}">${safe(d.v)}</span>
                    <span class="status-chip ${d.tone}">${safe(d.state)}</span>
                    <span class="cbam-work__go">${safe(d.go)}</span>
                  </button>`).join("")}
              </div>`).join("")}
          </section>
          <aside class="cbam-data__aside" aria-label="确认后流向">
            <section class="cbam-data__flow">
              <strong>确认后流向</strong>
              <ol>${model.flow.map((f) => `
                <li>
                  <span class="${f.ok ? "is-ok" : ""}">${safe(f.n)}</span>
                  <div><b>${safe(f.t)}</b><small>${safe(f.d)}</small></div>
                </li>`).join("")}</ol>
            </section>
            <p class="cbam-data__note">季度数据不跨年度复制。切换到 Q1、Q2 可查看已回执的数据包；产品、设施与 CN Code 在「产品与工厂」维护。</p>
          </aside>
        </div>
        ${nextAction(model.next.kicker, model.next.title, model.next.desc, model.next.label, model.next.attrs)}
      </div>`;
  }

  function cbamProductCatalog() {
    const fromAssets = {};
    assetRegistry.catalog({ tenantId: "TNT-0018", role: state.role, type: "product" }).forEach((asset) => {
      const key = asset.payload?.uiKey || asset.payload?.internalCode?.toLowerCase() || asset.id;
      fromAssets[key] = {
        code: asset.payload?.internalCode || asset.id,
        name: asset.name,
        cn: asset.payload?.cnLabel || (asset.payload?.cnCodes?.length ? `CN ${asset.payload.cnCodes.join(" / ")}` : "CN Code 待确认"),
        summary: asset.payload?.summary || "生产配置待完善",
        scope: asset.payload?.scopeYears || ["2026"],
        assetId: asset.id,
        versionId: asset.versionId,
        status: asset.status,
      };
    });
    return {
      hrc: fromAssets.hrc || { code: "HRC-01", name: "热轧非合金钢卷", cn: "CN 待确认", summary: "待同步资产池", scope: ["2026"] },
      coated: fromAssets.coated || { code: "CTS-01", name: "镀层钢板", cn: "CN 待确认", summary: "待同步资产池", scope: ["2026"] },
      section: fromAssets.section || { code: "SEC-01", name: "型钢", cn: "CN 待确认", summary: "待同步资产池", scope: ["2026"] },
      wire: fromAssets.wire || { code: "WRD-01", name: "非合金钢盘条", cn: "CN 待确认", summary: "待同步资产池", scope: ["2026"] },
      cold: { code: "CRS-02", name: "冷轧非合金钢板", cn: state.productCnCodes.length ? `CN ${state.productCnCodes.join(" / ")} · 候选待确认` : "CN Code 尚未设置 · 可由 Agent 建议", summary: "尚未添加生产配置", scope: state.productYears },
      ...fromAssets,
    };
  }

  function cbamFacilityOptions() {
    return assetRegistry.catalog({ tenantId: "TNT-0018", role: state.role, type: "facility" });
  }

  /**
   * 产品与工厂（对齐原型 v3）
   * — 出口产品范围表 + 生产配置流程链 + 设施卡
   */
  function cbamProductsModel() {
    const year = String(state.year);
    const pd = state.prodDec || {};
    const locked = year === "2025";
    const scopeLabel = `${year} 范围`;

    const PRODS = [
      { id: "p1", name: "热轧非合金钢卷", cn: "7208 39 00", fac: "上海一厂", route: "热轧", pre: "钢坯 · 北方特钢", qty: "46,800 t", src: "发运台账 · 报关单 42 份" },
      { id: "p2", name: "冷轧薄板", cn: "7209 17 90", fac: "上海一厂", route: "酸洗冷轧", pre: "热轧卷 · 厂内", qty: "0 t", src: "报关单 11 份 · 均发往东南亚" },
      { id: "p3", name: "热镀锌板", cn: "7210 49 00", fac: "上海一厂", route: "热镀锌（待确认）", pre: "冷轧卷 · 厂内", qty: "180 t", src: "9 月报关单 1 份 · 首次出现", cand: true },
    ];

    const rows = PRODS.map((p) => {
      const dec = locked ? null : pd[p.id];
      const ask = Boolean(p.cand) && !dec && !locked;
      let stateLabel;
      let chip;
      if (dec === "in") {
        stateLabel = p.cand ? "已纳入 · 专家确认中" : "纳入";
        chip = "ok";
      } else if (dec === "out") {
        stateLabel = "不纳入 · 已记录理由";
        chip = "locked";
      } else if (p.id === "p1") {
        stateLabel = locked ? "纳入 · 已封存" : "纳入";
        chip = "ok";
      } else if (p.id === "p2") {
        stateLabel = "不纳入 · 无出口欧盟";
        chip = "locked";
      } else {
        stateLabel = "待判断";
        chip = "warn";
      }
      return {
        ...p,
        ask,
        settled: !ask,
        stateLabel,
        chip,
        pending: ask,
        drawerDesc: `生产设施：${p.fac}，工序：${p.route}；前体：${p.pre}。近 12 个月出口欧盟 ${p.qty}，来源：${p.src}。产品主档跨年度使用，修改会生成新版本；已锁定的季度计算继续引用旧版本。`,
      };
    });

    const nIn = PRODS.filter((p) => {
      if (locked) return p.id === "p1";
      return pd[p.id] === "in" || (!pd[p.id] && p.id === "p1");
    }).length;
    const prodCount = `${nIn} 项在 ${year} 范围 · ${PRODS.length} 项已识别`;

    const intro = year === "2025"
      ? "2025 年度引用的产品与生产配置已随年度快照封存，以下为当前主档，供对照。"
      : year === "2027"
        ? "产品与设施是跨年度主档。确认 2027 范围前，以下显示当前主档与待继承项；修改会生成新版本。"
        : "产品与设施是跨年度主档，2026 年度项目引用其中的产品与生产配置。修改会生成新版本，已锁定的季度计算不受影响。";

    const pendingP3 = !pd.p3 && year === "2026";
    const agentNote = pendingP3
      ? "9 月 18 日的报关单出现 CN 7210 49 00（热镀锌板，180 t），不在 2026 年度范围内。纳入后需要补充镀锌工序的能源数据；如果是贸易转口，请选择不纳入。"
      : null;

    const node = (k, t, kind) => {
      const kinds = {
        pre: { kind: "pre" },
        proc: { kind: "proc" },
        prod: { kind: "prod" },
        out: { kind: "out" },
        pend: { kind: "pend" },
      };
      return { k, t, ...(kinds[kind] || kinds.proc) };
    };
    const withArrows = (list) => list.map((n, i) => ({ ...n, arrow: i < list.length - 1 }));
    const p3in = !locked && pd.p3 === "in";
    const p3out = !locked && pd.p3 === "out";
    const routes = [
      {
        t: "热轧线",
        note: "天然气与电力在加热炉、轧机分别计量",
        nodes: withArrows([
          node("前体 · 外购", "钢坯 · 北方特钢", "pre"),
          node("工序", "加热炉 + 热轧", "proc"),
          node("CBAM · 7208", "热轧非合金钢卷", "prod"),
        ]),
      },
      {
        t: "冷轧与镀锌线",
        note: "共用电力，需按产线分摊",
        nodes: withArrows([
          node("前体 · 厂内", "热轧卷", "pre"),
          node("工序", "酸洗 + 冷轧", "proc"),
          node("不在范围 · 7209", "冷轧薄板", "out"),
          node("工序", "热镀锌", "proc"),
          node(
            p3in ? "CBAM · 7210" : p3out ? "不在范围 · 7210" : "候选 · 7210",
            "热镀锌板",
            p3in ? "prod" : p3out ? "out" : "pend"
          ),
        ]),
      },
    ];

    const facRows = [
      {
        name: "上海一厂",
        code: "FAC-HX-SH01 · v4",
        proc: "热轧、酸洗冷轧、热镀锌",
        scope: "CBAM 与 PCF 共用此主档",
        st: year === "2027" ? "继承主档 · 待确认" : "在范围",
        chip: year === "2027" ? "warn" : "ok",
      },
      {
        name: "无锡二厂",
        code: "FAC-HX-WX02 · v2",
        proc: "精整与仓储",
        scope: "不生产出口欧盟产品",
        st: "不在范围",
        chip: "locked",
      },
    ];

    return {
      year,
      locked,
      scopeLabel,
      intro,
      prodCount,
      rows,
      agentNote,
      routes,
      facRows,
      nextPending: pendingP3,
    };
  }

  function renderProducts() {
    const model = cbamProductsModel();
    const productView = ["products", "facilities", "changes"].includes(state.cbamProductView) ? state.cbamProductView : "products";
    const org = state.organization?.name || "华星钢铁有限公司";
    const chip = statusChip(
      years[state.year]?.short || `${state.year}`,
      years[state.year]?.chip === "warn" ? "warn" : years[state.year]?.chip === "locked" ? "locked" : ""
    );

    const productRows = model.rows.map((p) => `
      <div class="prod-row${p.pending ? " is-pending" : ""}">
        <div class="prod-row__name">
          <button type="button" class="prod-row__link"
            data-drawer="record-detail"
            data-drawer-eyebrow="产品主档 · CN ${safe(p.cn)}"
            data-drawer-label="${safe(p.name)}"
            data-drawer-object="${safe(p.fac)} · ${safe(p.route)}"
            data-drawer-status="${safe(p.stateLabel)}"
            data-drawer-description="${safe(p.drawerDesc)}">${safe(p.name)}</button>
          <small><b>${safe(p.qty)}</b> · ${safe(p.src)}</small>
        </div>
        <span class="prod-row__cn">${safe(p.cn)}</span>
        <div class="prod-row__cfg">
          <span>${safe(p.fac)} · ${safe(p.route)}</span>
          <small>前体：${safe(p.pre)}</small>
        </div>
        <div class="prod-row__scope">
          ${p.ask ? `
            <button type="button" class="button button--primary button--sm" data-prod-decide="in" data-prod-id="${p.id}">纳入范围</button>
            <button type="button" class="button button--secondary button--sm" data-prod-decide="out" data-prod-id="${p.id}">不纳入</button>
          ` : `<span class="status-chip ${p.chip === "ok" ? "" : p.chip}">${safe(p.stateLabel)}</span>`}
        </div>
      </div>`).join("");

    const routeBlocks = model.routes.map((rt) => `
      <div class="prod-route">
        <div class="prod-route__head">
          <strong>${safe(rt.t)}</strong>
          <small>${safe(rt.note)}</small>
        </div>
        <div class="prod-route__nodes">
          ${rt.nodes.map((n) => `
            <span class="prod-node is-${n.kind}">
              <small>${safe(n.k)}</small>
              <span>${safe(n.t)}</span>
            </span>
            ${n.arrow ? '<span class="prod-node__arrow" aria-hidden="true">→</span>' : ""}
          `).join("")}
        </div>
      </div>`).join("");

    const facBlocks = model.facRows.map((f) => `
      <div class="prod-fac">
        <div class="prod-fac__top">
          <strong>${safe(f.name)}</strong>
          <span class="status-chip ${f.chip === "ok" ? "" : f.chip}">${safe(f.st)}</span>
        </div>
        <small class="prod-fac__code">${safe(f.code)}</small>
        <span class="prod-fac__proc">${safe(f.proc)}</span>
        <span class="prod-fac__scope">${safe(f.scope)}</span>
      </div>`).join("");

    const agentBar = model.agentNote
      ? `<div class="prod-agent" role="note"><b>AGENT</b><span>${safe(model.agentNote)}</span></div>`
      : "";

    const onboardingP02 = state.year === "2027" ? cbamGoldenPath.stage("p02") : null;
    const onboardingP03 = state.year === "2027" ? cbamGoldenPath.stage("p03") : null;
    const next = model.locked
      ? ""
      : onboardingP02 && onboardingP02.state !== "done"
        ? nextAction("当前任务 · 年度项目", "先完成 5 步年度项目向导", "年度项目创建后才能确认本年引用的产品与设施。", "继续创建", 'data-page="onboarding"', "primary")
      : onboardingP03 && onboardingP03.state !== "done"
        ? nextAction("当前任务 · 2027 年度范围", "确认产品、设施与排除理由", "将热轧卷和热镀锌板纳入候选，冷轧薄板保留排除理由。", "确认年度范围", 'data-onboarding-action="confirm-scope"', "primary")
      : state.year === "2027"
        ? nextAction("下一步 · 监测计划", "年度范围已确认", "王晨制备、李娜独立复核后，由周岚签收。", "查看监测计划", 'data-page="monitoring-plan"', "secondary")
      : model.nextPending
        ? nextAction(
          "当前任务 · 产品范围",
          "判断热镀锌板是否纳入 2026",
          "Agent 从 9 月报关单识别出新 CN。纳入需补镀锌能源数据；贸易转口可选不纳入。",
          "查看待判断项",
          'data-prod-scroll="pending"',
          "secondary"
        )
        : nextAction(
          "当前任务 · 范围已核对",
          "继续季度数据采集",
          "产品与生产配置范围明确后，按监测计划收集本季材料。",
          "前往季度数据",
          'data-page="data"',
          "secondary"
        );

    $("#main").innerHTML = `
      ${pageHeader(`${safe(org)} / CBAM`, "产品与设施", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${chip}</div>`)}
      ${cbamSectionTabs([["products", "产品与 CN 编码"], ["facilities", "设施与生产路线"], ["changes", "导入与变更记录"]], productView, "产品与设施内部页面")}
      <section class="prod-page" aria-label="产品与设施">
        <p class="prod-intro">${safe(model.intro)}</p>

        <section class="panel prod-table" ${productView === "products" ? "" : "hidden"}>
          <div class="panel-head">
            <div><h2>出口欧盟的产品与 CN 编码</h2><small>Agent 建议和已确认值分开显示；确认后才进入受控版本。</small></div>
            <button class="button button--secondary" type="button" data-cbam-section="changes">导入 Excel</button>
          </div>
          <div class="prod-table__head" aria-hidden="true">
            <span>产品 · 近 12 月出口欧盟</span>
            <span>CN Code</span>
            <span>生产配置 · 前体</span>
            <span>${safe(model.scopeLabel)}</span>
          </div>
          <div class="prod-table__body">${productRows}</div>
          ${agentBar}
        </section>

        <div class="prod-split" ${productView === "facilities" ? "" : "hidden"}>
          <section class="panel prod-routes">
            <div class="panel-head">
              <h2>生产配置 · 上海一厂</h2>
              <small>决定排放如何归属到产品</small>
            </div>
            ${routeBlocks}
          </section>
          <section class="panel prod-facilities">
            <div class="panel-head">
              <h2>设施</h2>
              <button type="button" class="text-button" data-prod-action="facilities">企业设置中管理 →</button>
            </div>
            ${facBlocks}
          </section>
        </div>
        <section class="product-change-shell" ${productView === "changes" ? "" : "hidden"}>
          <article class="product-import ds-card">
            <header><div><small>Excel 导入 · 先比对后写入</small><h2>产品与 CN Code 批量维护</h2></div><button class="button button--primary" type="button" data-product-import>选择 Excel 文件</button></header>
            <p>支持产品内部编号、产品名称、CN Code、设施和生产路线。导入不会直接覆盖主档，而是先生成逐字段差异。</p>
            <div class="product-import__rules"><span>模板版本：CBAM-PRODUCT-v2</span><span>确认权限：关务负责人 / 企业管理员</span><span>锁定年度：不追溯改写</span></div>
          </article>
          <article class="product-diff ds-card">
            <header><div><small>IMP-CBAM-2027-004 · 待确认</small><h2>最近一次导入差异</h2></div>${statusChip("3 项待确认", "warn")}</header>
            <div class="product-diff__head"><span>产品</span><span>当前受控值</span><span>导入/Agent 提议</span><span>影响</span></div>
            <div class="product-diff__row"><strong>热镀锌板</strong><span>产品名称：热镀锌板</span><span>名称：连续热镀锌钢板</span><em>显示名称变更</em></div>
            <div class="product-diff__row"><strong>热镀锌板</strong><span>CN 7210 49 00</span><span>Agent 候选：7210 49 00<small>依据：报关品名与镀层说明</small></span><em>不改变已锁定年度</em></div>
            <div class="product-diff__row"><strong>冷轧薄板</strong><span>设施待确认</span><span>上海一厂 · 冷轧路线</span><em>影响 2027 范围门禁</em></div>
            <footer><button class="button button--secondary" type="button" data-drawer="record-detail" data-drawer-label="导入差异与影响预览" data-drawer-status="待具名确认" data-drawer-description="正式确认会生成新的受控产品版本；2025 和 2026 锁定快照不会被改写。">查看完整影响</button><button class="button button--primary" type="button" data-product-confirm disabled>由关务负责人确认 3 项</button></footer>
          </article>
          <p class="product-change-note">Agent 可以提出 CN Code 候选与依据，但不能替代具名关务人员或企业管理员确认。</p>
        </section>
        ${next}
      </section>`;
  }

  function cbamCalcStatus() {
    const energyDone = state.uploadAdded && state.factConfirmed;
    const outputDone = Boolean(state.outputConfirmed);
    if (state.findingResolved && energyDone && outputDone) return "current";
    if (energyDone && outputDone && !state.findingResolved) return "blocked";
    return "partial";
  }

  function renderResults() {
    const profile = annualProfile();
    const org = state.organization?.name || "华星钢铁";
    const chip = statusChip(`${state.year} · ${years[state.year]?.short || profile.position}`, years[state.year]?.chip === "warn" ? "warn" : years[state.year]?.chip === "locked" ? "locked" : "");
    if (profile.mode !== "active" || state.year !== "2026") {
      $("#main").innerHTML = `
        <div class="cbam-results" data-template="T5">
          ${pageHeader(`${org} / CBAM`, "计算与成本", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${chip}</div>`)}
          <section class="cbam-work__state" aria-label="年度计算结果">
            <strong>${state.year === "2025" ? "2025 计算结果已锁定在年度快照中" : `${state.year} 尚无计算结果`}</strong>
            <p>计算结果随年度切换；2025 的计算版本已锁定，2027 尚无计算。可切换到 2026 · Q3 查看当前演示情景。</p>
            <div class="cbam-work__state-actions">
              <button class="button button--secondary" type="button" data-action="enter-program" data-year="2026">切换到 2026 · Q3</button>
            </div>
          </section>
        </div>`;
      return;
    }

    const st = cbamCalcStatus();
    const pathLabels = { parallel: "供应商请求 + 默认值并行", supplier: "等待供应商实测数据", conservative: "本期采用保守默认值" };
    const decisionPanel = state.findingChoiceOpen && !state.findingResolved ? `<section class="panel decision-panel"><div class="decision-copy"><small>PATH DECISION · GAP-PRE-004</small><h2>钢坯数据暂时怎么处理？</h2><p>这项决定只影响当前计算版本，不会停止向供应商索取实测数据，也可以在新证据通过后撤回。</p></div><div class="decision-options" role="group" aria-label="选择数据处理路径"><button type="button" class="decision-option ${state.dataPathChoice === "parallel" ? "selected" : ""}" data-path-choice="parallel" aria-pressed="${state.dataPathChoice === "parallel"}"><strong>建议：两条路径并行</strong><span>先用默认值保持进度，同时继续追踪供应商数据</span></button><button type="button" class="decision-option ${state.dataPathChoice === "supplier" ? "selected" : ""}" data-path-choice="supplier" aria-pressed="${state.dataPathChoice === "supplier"}"><strong>等待供应商数据</strong><span>结果更完整，但当前核算和交付会继续等待</span></button><button type="button" class="decision-option ${state.dataPathChoice === "conservative" ? "selected" : ""}" data-path-choice="conservative" aria-pressed="${state.dataPathChoice === "conservative"}"><strong>本期使用默认值</strong><span>最快形成结果，预计证书成本最高</span></button></div><div class="decision-footer"><button class="button button--secondary" type="button" data-action="close-path-choice">暂不决定</button><button class="button button--primary" type="button" data-action="confirm-data-path" ${state.dataPathChoice ? "" : "disabled"}>确认${state.dataPathChoice ? `：${pathLabels[state.dataPathChoice]}` : "处理路径"}</button></div></section>` : "";

    const energyDone = state.uploadAdded && state.factConfirmed;
    const outputDone = Boolean(state.outputConfirmed);
    const blockers = [
      energyDone
        ? { k: "Q3 能源用量", d: "已确认", done: true, go: "", attrs: "", diff: "电力 v2 → v3", mark: "✓", danger: false }
        : state.uploadAdded
          ? { k: "Q3 能源用量", d: "待你确认", done: false, go: "去确认 →", attrs: 'data-page="data"', diff: "", mark: "", danger: false }
          : { k: "Q3 能源用量", d: "未上传", done: false, go: "去处理 →", attrs: 'data-page="data"', diff: "", mark: "", danger: false },
      outputDone
        ? { k: "Q3 产量", d: "已确认", done: true, go: "", attrs: "", diff: "预估 38,000 → 38,400 t", mark: "✓", danger: false }
        : { k: "Q3 产量", d: "Agent 已提取，待你确认", done: false, go: "去确认 →", attrs: 'data-drawer="extract-output"', diff: "", mark: "", danger: false },
      state.findingResolved
        ? { k: "前体排放", d: "受控默认值 · 专家复核中", done: true, go: "", attrs: "", diff: "默认值 1.85", mark: "✓", danger: false }
        : { k: "前体排放", d: "缺口未处理，计算无法运行", done: false, go: "去处理 →", attrs: 'data-action="resolve-finding"', diff: "", mark: "!", danger: true },
    ];
    const runMeta = {
      partial: {
        id: "Run-0412", state: "预估 · 数据未齐", tone: "warn",
        title: "Q3 数据尚未齐全，当前为预估结果",
        desc: "Run-0412 基于 10 月 15 日的电力 v2 与预估产量。完成下列确认后即可重新计算。",
        top: "ink", btn: null,
      },
      blocked: {
        id: "Run-0412", state: "被阻塞", tone: "danger",
        title: "前体缺口未处理，无法运行新计算",
        desc: "能源与产量已确认。先为前体排放选择处理路径，计算才能锁定全部输入。",
        top: "danger",
        btn: { label: "选择处理路径", attrs: 'data-action="resolve-finding"', primary: true },
      },
      current: {
        id: "Run-0418", state: "当前 · 专家复核中", tone: "",
        title: "Q3 计算已更新",
        desc: "结果已提交 Lumino 专家王晨复核，复核通过后写入 Q3 数据包。",
        top: "green",
        btn: { label: "去完成数据包", attrs: 'data-page="work"', primary: false },
      },
    }[st];
    const fresh = st === "current";
    const ind = fresh ? "0.38" : "0.37";
    const scenarios = [
      { name: "纯默认值", tag: "参考口径", tone: "locked", applied: false, pending: false, d: "0.30", i: "0.45", p: "1.85", total: "2.60" },
      { name: "前体默认 + 自身实测", tag: "当前适用", tone: "", applied: true, pending: false, d: "0.21", i: ind, p: "1.85", total: (0.21 + Number(ind) + 1.85).toFixed(2) },
      { name: "全链路实测", tag: "需供应商数据", tone: "warn", applied: false, pending: true, d: "0.21", i: ind, p: "1.52", total: (0.21 + Number(ind) + 1.52).toFixed(2) },
    ];
    const price = 82.32;
    const exportT = 12000;
    const cost = (total) => {
      const v = Number(total) * exportT * price;
      return `€${(v / 10000).toFixed(1)} 万`;
    };
    const baseCost = Number(scenarios[0].total) * exportT * price;
    const scenarioRows = [
      ["直接排放", "tCO₂e / t 产品", scenarios.map((c) => ({ t: Number(c.d).toFixed(2) }))],
      ["间接排放 · 电力", "tCO₂e / t 产品", scenarios.map((c) => ({ t: Number(c.i).toFixed(2), note: c.name === "纯默认值" ? "" : (fresh ? "电力 v3" : "电力 v2 · 已过期"), noteWarn: !fresh && c.name !== "纯默认值" }))],
      ["前体排放 · 钢坯", "tCO₂e / t 产品", scenarios.map((c) => ({ t: Number(c.p).toFixed(2), note: c.pending ? "待核查 · 供应商估计值" : "EU 默认值表 3", noteWarn: c.pending }))],
      ["隐含排放合计", "tCO₂e / t 产品", scenarios.map((c) => ({ t: c.total })), true],
      ["Q3 出口隐含排放", "tCO₂e · × 12,000 t", scenarios.map((c) => ({ t: Math.round(Number(c.total) * exportT).toLocaleString("en-US") })), false],
      ["预估证书成本", "€82.32 / tCO₂e", scenarios.map((c, i) => {
        const v = Number(c.total) * exportT * price;
        const delta = v - baseCost;
        return { t: cost(c.total), note: i === 0 ? "基准" : `较默认 −€${(Math.abs(delta) / 10000).toFixed(1)} 万`, noteWarn: c.pending, noteOk: !c.pending && i > 0 };
      }), true],
    ];

    const runHistory = [
      ...(fresh ? [{ id: "Run-0418", t: "Q3 正式输入 · 电力 v3、产量 v1、前体默认值", d: "今天 · 周岚 发起", state: "当前 · 复核中", tone: "" }] : []),
      { id: "Run-0412", t: "Q3 中期 · 电力 v2、产量预估", d: "10 月 15 日 · 周岚 发起", state: fresh ? "已被替代" : "预估", tone: fresh ? "locked" : "warn" },
      { id: "Run-0405", t: "Q3 首次预估 · 仅 7 月数据", d: "9 月 30 日 · Agent 自动", state: "已被替代", tone: "locked" },
    ];

    $("#main").innerHTML = `
      <div class="cbam-results" data-template="T5">
        ${pageHeader(`${org} / CBAM`, "计算与成本", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${chip}</div>`)}
        ${goldenPathBanner("p07")}
        ${decisionPanel}
        <section class="cbam-run ${runMeta.top === "danger" ? "cbam-run--danger" : runMeta.top === "green" ? "cbam-run--ok" : ""}" aria-label="当前计算版本">
          <div class="cbam-run__head">
            <div class="cbam-run__copy">
              <span class="cbam-run__meta"><small>当前计算版本</small><b>${runMeta.id}</b><span class="status-chip ${runMeta.tone}">${runMeta.state}</span></span>
              <strong>${runMeta.title}</strong>
              <span>${runMeta.desc}</span>
            </div>
            ${runMeta.btn ? `<button class="button button--${runMeta.btn.primary ? "primary" : "secondary"}" type="button" ${runMeta.btn.attrs}>${runMeta.btn.label}<span aria-hidden="true">→</span></button>` : ""}
          </div>
          ${st === "current" ? "" : `<ul class="cbam-run__blockers">${blockers.map((r) => `
            <li>
              <button type="button" class="cbam-run__blocker" ${r.attrs || "disabled"}>
                <span class="cbam-run__dot ${r.done ? "is-done" : r.danger ? "is-danger" : ""}" aria-hidden="true">${safe(r.mark)}</span>
                <span class="cbam-run__blocker-copy"><strong>${safe(r.k)}</strong><small>${safe(r.d)}</small></span>
                <span class="cbam-run__diff">${safe(r.diff)}</span>
                <span class="cbam-work__go">${safe(r.go)}</span>
              </button>
            </li>`).join("")}</ul>`}
        </section>

        <section class="cbam-scenario ds-card" aria-label="三情景对比">
          <header class="ds-card__head">
            <h2>三情景同口径对比 · 热轧非合金钢卷 · 出口 12,000 t</h2>
            <span>${fresh ? "基于 Run-0418" : "基于 Run-0412 · 输入已更新，数值可能变化"}</span>
          </header>
          <div class="cbam-scenario__grid" role="table">
            <div class="cbam-scenario__corner" role="columnheader">口径</div>
            ${scenarios.map((c) => `<div class="cbam-scenario__colhead ${c.applied ? "is-applied" : ""}" role="columnheader"><strong>${safe(c.name)}</strong><span class="status-chip ${c.tone}">${safe(c.tag)}</span></div>`).join("")}
            ${scenarioRows.map(([k, unit, cells, emph]) => `
              <div class="cbam-scenario__label ${emph ? "is-emph" : ""}" role="rowheader"><span>${safe(k)}</span><small>${safe(unit)}</small></div>
              ${cells.map((cell, i) => `<div class="cbam-scenario__cell ${scenarios[i].applied ? "is-applied" : ""} ${emph ? "is-emph" : ""}" role="cell"><strong>${safe(cell.t)}</strong>${cell.note ? `<small class="${cell.noteWarn ? "is-warn" : cell.noteOk ? "is-ok" : ""}">${safe(cell.note)}</small>` : ""}</div>`).join("")}
            `).join("")}
          </div>
          <p class="cbam-scenario__note">证书价格采用 2026 Q3 €82.32 / tCO₂e（季度价格），未扣除免费配额与原产国已付碳价。演示数据，不构成报价或合规结论。“待核查”数值依赖尚未确认的供应商数据。</p>
        </section>

        <div class="cbam-results__bottom">
          <section class="cbam-history ds-card" aria-label="计算版本记录">
            <header class="ds-card__head"><h2>计算版本记录</h2><span>新计算生成新版本，不覆盖旧结果</span></header>
            <ul class="cbam-history__list">${runHistory.map((h) => `
              <li>
                <button type="button" class="cbam-history__row" data-drawer="calc-run-detail" data-run-id="${safe(h.id)}" aria-label="查看 ${safe(h.id)} 详情">
                  <b>${safe(h.id)}</b>
                  <span><strong>${safe(h.t)}</strong><small>${safe(h.d)}</small></span>
                  <span class="status-chip ${h.tone}">${safe(h.state)}</span>
                </button>
              </li>`).join("")}</ul>
          </section>
          <aside class="cbam-results__aside" aria-label="页面说明">
            <strong>这一页回答什么</strong>
            <p>当前数据下 Q3 隐含排放是多少、换一种数据路径成本差多少。正式结果需经 Lumino 专家复核后进入数据包。</p>
          </aside>
        </div>
      </div>`;
  }

  function cbamDeliverableGroups() {
    const locked = annualProfile().mode === "archived";
    const planned = annualProfile().mode === "planned";
    const packageObject = workflowEngine.get("PKG-2026-Q3-NORDWERK");
    const packageLabels = { COLLECTING: ["草稿 · 未就绪", "locked"], READY_FOR_REVIEW: ["待复核", "warn"], APPROVED: ["生成中", "warn"], PACKAGE_READY: ["已就绪 · 待共享", "warn"], SHARED: ["已共享 · 待回执", "warn"], ACKNOWLEDGED: ["已回执", ""], FROZEN: ["已封存", ""] };
    const q3State = locked ? ["已回执", ""] : (packageLabels[packageObject?.status] || ["草稿 · 未就绪", "locked"]);
    const quarterly = planned ? [
      { id: "q1", name: `${state.year} Q1 数据包 · 热轧非合金钢卷`, code: "尚未生成", to: "NordWerk GmbH", when: "范围确认后生成", state: "未开始", tone: "locked", go: "详情", dim: true },
    ] : [
      { id: "q3", name: "2026 Q3 数据包 · 热轧非合金钢卷", code: `PKG-2026-Q3-NORDWERK · Rev ${packageObject?.revision || 1}`, to: "NordWerk GmbH · Anna", when: locked ? "已回执" : "本原型不执行对外发送", state: q3State[0], tone: q3State[1], go: packageObject?.status === "PACKAGE_READY" ? "查看待共享版本 →" : "详情", mine: packageObject?.status === "PACKAGE_READY" && !locked },
      { id: "q2", name: "2026 Q2 数据包 · 热轧非合金钢卷", code: "PKG-2026-Q2-NORDWERK · Rev 2", to: "NordWerk GmbH · Anna", when: "8 月 4 日回执", state: "已回执", tone: "", go: "详情" },
      { id: "q1", name: "2026 Q1 数据包 · 热轧非合金钢卷", code: "PKG-2026-Q1-NORDWERK · Rev 1", to: "NordWerk GmbH · Anna", when: "4 月 26 日回执", state: "已回执", tone: "", go: "详情" },
      { id: "q4", name: "2026 Q4 数据包 · 热轧非合金钢卷", code: "PKG-2026-Q4-NORDWERK", to: "NordWerk GmbH", when: "Q4 开始后生成", state: "未开始", tone: "locked", go: "详情", dim: true },
    ];
    const annual = locked ? [
      { id: "aer25", name: "2025 年度排放报告", code: "AER-2025 · Amendment R0", to: "Veritas Climate · 已核查", when: "2026-04-30 锁定", state: "已锁定 · 已核查", tone: "", go: "详情" },
      { id: "ver25", name: "设施核查报告", code: "VER-2025-SH01 · Rev 1", to: "Veritas Climate", when: "2026-04-22", state: "已核查", tone: "", go: "详情" },
    ] : planned ? [
      { id: "mp26", name: `${state.year} 年度监测计划`, code: "尚未生成", to: "内部", when: "范围确认后", state: "未开始", tone: "locked", go: "详情", dim: true },
    ] : [
      { id: "mp26", name: "2026 年度监测计划", code: "MP-2026 · Rev 3", to: "内部 · 已适用", when: "本年度方法已建立", state: "当前适用", tone: "", go: "详情" },
      { id: "aer26", name: "2026 年度排放报告", code: "AER-2026 · 尚未生成", to: "Veritas Climate · 核查", when: "Q4 数据确认后开始", state: "未开始", tone: "locked", go: "详情", dim: true },
      { id: "ver26", name: "设施核查报告", code: "尚未生成", to: "第三方核查员", when: "年度报告批准后", state: "未开始", tone: "locked", go: "详情", dim: true },
    ];
    return [
      { label: "季度数据包 · 发给进口商", note: "每季度一份，按进口商", rows: quarterly },
      { label: "年度报告与核查", note: "年度申报由欧盟申报人完成", rows: annual },
    ];
  }

  function renderDeliverables() {
    const profile = annualProfile();
    const org = state.organization?.name || "华星钢铁";
    const chip = statusChip(`${state.year} · ${years[state.year]?.short || profile.position}`, years[state.year]?.chip === "warn" ? "warn" : years[state.year]?.chip === "locked" ? "locked" : "");
    const groups = cbamDeliverableGroups();
    const states = [
      ["草稿", "locked"],
      ["已就绪", "warn"],
      ["已共享 · 待回执", "warn"],
      ["已回执", ""],
    ];
    $("#main").innerHTML = `
      <div class="cbam-reports" data-template="T2">
        ${pageHeader(`${org} / CBAM`, "报告与交付", `<div class="head-actions">${window.LuminoAgentRuntime?.agentPageAction?.() || ""}${chip}</div>`)}
        ${goldenPathBanner("p08")}
        <p class="shared-legend cbam-reports__legend" role="note">
          <span class="cbam-reports__legend-label">数据包状态</span>
          ${states.map(([t, tone], i) => `<span class="cbam-reports__state"><i class="${tone === "warn" ? "is-warn" : tone === "locked" ? "is-muted" : "is-ok"}"></i>${t}${i < states.length - 1 ? "<em>→</em>" : ""}</span>`).join("")}
          <span class="cbam-reports__legend-note">已共享 ≠ 已接收；回执由进口商确认后才出现</span>
        </p>
        <section class="ds-table shared-list shared-list--deliverables cbam-reports__table" aria-label="CBAM 交付物">
          <table>
            <colgroup><col class="shared-col--svc"><col class="shared-col--main"><col class="shared-col--recipient"><col class="shared-col--state"><col class="shared-col--go"></colgroup>
            <thead><tr><th>服务</th><th>交付物</th><th>接收方 · 更新</th><th>状态</th><th></th></tr></thead>
            <tbody>
              ${groups.map((g) => `
                <tr class="cbam-reports__group"><td colspan="5"><span>${safe(g.label)}</span><small>${safe(g.note)}</small></td></tr>
                ${g.rows.map((d) => `
                  <tr class="shared-row ${d.mine ? "is-mine" : ""} ${d.dim ? "is-dim" : ""}" data-drawer="${d.mine ? "cbam-package" : "cbam-deliv-detail"}" data-deliv-id="${safe(d.id)}" tabindex="0" role="button">
                    <td data-label="服务"><span class="shared-code">CBAM</span></td>
                    <td data-label="交付物"><strong>${safe(d.name)}</strong><small class="mono">${safe(d.code)}</small></td>
                    <td data-label="接收方 · 更新"><strong>${safe(d.to)}</strong><small>${safe(d.when)}</small></td>
                    <td data-label="状态"><span class="status-chip ${d.tone}">${safe(d.state)}</span></td>
                    <td data-label="操作" class="shared-row__go">${safe(d.go)}</td>
                  </tr>`).join("")}
              `).join("")}
            </tbody>
          </table>
        </section>
        <p class="shared-footnote">交付物由本频道的计算版本生成；锁定后只读，更正生成新修订号。</p>
      </div>`;
  }

  function renderTeam() {
    const admin = state.role === "customer_admin";
    const invitationDraft = cbamGoldenPath.snapshot().invitationDraft;
    const draftPeople = invitationDraft?.metadata?.people || [];
    const draftRows = draftPeople.map((person) => {
      const supplier = person.includes("北方特钢");
      return `<tr><td><strong>${safe(person)}</strong><small>${supplier ? "供应商共享空间提议" : "待补充并核对邮箱"}</small></td><td>${supplier ? "供应商" : "数据贡献者"}</td><td>${supplier ? "北方特钢 · 前体请求" : "2027 · 上海一厂 · 分配给自己的请求"}</td><td>p05 最小权限草稿</td><td><span class="record-state warn">草稿 · 未发送</span></td></tr>`;
    }).join("");
    const invitedRows = state.invitedMembers.map((member) => `<tr><td><strong>${safe(member.email.split("@")[0])}</strong><small>${safe(member.email)}</small></td><td>${safe(member.role)}</td><td>${safe(member.scope)}</td><td>企业管理员邀请</td><td><span class="record-state warn">等待接受 · ${safe(member.expiresAt)}</span></td></tr>`).join("");
    $("#main").innerHTML = `
      ${pageHeader("ORGANIZATION & ACCESS", admin ? "成员与授权" : "团队与权限", admin ? actionButton("邀请成员", "primary", 'data-action="invite-member"') : statusChip("项目范围只读"))}
      <div class="permission-summary"><div><small>企业成员</small><strong>${12 + state.invitedMembers.length}</strong></div><div><small>待执行草稿</small><strong>${draftPeople.length}</strong></div><div><small>待接受邀请</small><strong>${state.invitedMembers.length}</strong></div><p>权限按企业、年度、设施和数据敏感级别共同计算。草稿未发送、未开通账号。</p></div>
      <section class="panel wide-panel"><div class="panel-head"><h2>项目成员</h2><button class="text-button" type="button" data-drawer="permission-audit">查看权限审计</button></div><table class="data-table"><thead><tr><th>成员</th><th>角色</th><th>数据范围</th><th>授权来源</th><th>状态</th></tr></thead><tbody>
        <tr><td><strong>周岚</strong><small>zhou.lan@huaxing.cn</small></td><td>企业管理员 / 协调人</td><td>全部年度 · 全部设施</td><td>企业级角色</td><td><span class="record-state ok">有效</span></td></tr>
        <tr><td><strong>陈浩</strong><small>生产部</small></td><td>数据贡献者</td><td>2026 · 上海一厂</td><td>任务 + 设施范围</td><td><span class="record-state warn">2 项待办</span></td></tr>
        <tr><td><strong>王晨</strong><small>Lumino 制备专家</small></td><td>制备专家</td><td>SO-2026-018 · 2026</td><td>服务订单授权</td><td><span class="record-state ok">2027-03 到期</span></td></tr>
        <tr><td><strong>李娜</strong><small>Lumino 复核中心</small></td><td>独立复核专家</td><td>待复核快照</td><td>工作包 WP-REV-03</td><td><span class="record-state ok">有效</span></td></tr>
        <tr><td><strong>NordWerk GmbH</strong><small>欧盟进口商</small></td><td>外部接收方</td><td>2025 · 已分享产品范围</td><td>交付分享授权</td><td><span class="record-state">只读</span></td></tr>${draftRows}${invitedRows}
      </tbody></table></section>
      <div class="security-note"><strong>最小权限原则</strong><p>商务和运营默认看不到 BOM、供应商价格与原始凭证；管理员临时访问客户内容必须说明原因并写入审计。</p><button class="text-button" type="button" data-drawer="permission-audit">查看权限矩阵 →</button></div>`;
  }

  function renderOrganizationSettings() {
    if (!canManageOrganization()) {
      state.page = defaultPages[state.role];
      render();
      toast("只有企业管理员可以维护长期主档。");
      return;
    }
    state.currentService = null;
    const section = settingsNavItems.some(([id]) => id === state.settingsSection) ? state.settingsSection : "members";
    state.settingsSection = section;
    const seededFacilities = cbamFacilityOptions().map((facility) => ({
      code: facility.payload?.internalCode || facility.id,
      name: facility.name,
      activity: facility.payload?.activity || "生产活动待补充",
      status: facility.payload?.operationalStatus || (facility.status === "CONFIRMED" ? "在用" : "待确认"),
      assetId: facility.id,
      versionId: facility.versionId,
    }));
    const facilities = [...seededFacilities, ...state.facilities];
    const facilityRows = facilities.map((facility) => `<article class="record"><span class="record-code">${safe(facility.code)}</span><div><strong>${safe(facility.name)}</strong><p>${safe(facility.activity || "生产活动待补充")}${facility.assetId ? ` · ${safe(facility.assetId)}` : ""}</p></div><button class="record-state ${facility.status === "在用" ? "ok" : "warn"}" type="button" data-drawer="record-detail" data-drawer-label="${safe(facility.name)}" data-drawer-object="${safe(facility.versionId || `设施 ${facility.code}`)}" data-drawer-status="${safe(facility.status)}" data-drawer-description="查看设施版本、生产活动、年度引用和数据源。">查看</button></article>`).join("");
    const invitationDraft = cbamGoldenPath.snapshot().invitationDraft;
    const draftPeople = invitationDraft?.metadata?.people || [];
    const draftRows = draftPeople.map((person) => {
      const supplier = person.includes("北方特钢");
      return `<tr><td><strong>${safe(person)}</strong><small>${supplier ? "供应商共享空间提议" : "待补充并核对邮箱"}</small></td><td>${supplier ? "供应商" : "数据贡献者"}</td><td>${supplier ? "北方特钢 · 前体请求" : "上海一厂 · 分配给自己的请求"}</td><td><span class="record-state warn">草稿 · 未发送</span></td></tr>`;
    }).join("");
    const invitedRows = state.invitedMembers.map((member) => `<tr><td><strong>${safe(member.email.split("@")[0])}</strong><small>${safe(member.email)}</small></td><td>${safe(member.role)}</td><td>${safe(member.scope)}</td><td><span class="record-state warn">邀请中 · ${safe(member.expiresAt)}</span></td></tr>`).join("");
    const orgAsset = assetRegistry.get("ORG-HX-001");
    const titles = {
      org: "企业信息",
      facilities: "设施",
      members: "成员与角色",
      services: "服务与订单",
      security: "安全与登录",
      audit: "审计记录",
    };
    const asides = {
      org: actionButton("编辑企业资料", "primary", 'data-action="toggle-org-edit"'),
      facilities: actionButton("新建设施", "primary", 'data-drawer="new-facility"'),
      members: actionButton("邀请成员", "primary", 'data-action="invite-member"'),
      services: actionButton("查看年度与订单", "secondary", 'data-page="programs"'),
      security: statusChip("演示策略", "warn"),
      audit: actionButton("打开权限矩阵", "secondary", 'data-drawer="permission-audit"'),
    };
    const bodies = {
      org: `
        <div class="master-data-note"><div><strong>长期主档，不绑死某个年度</strong><p>企业信息写入资产池；年度项目引用当时有效版本，修改不会覆盖已锁定年度。</p></div><span class="status-chip">主档完整度 91%</span></div>
        <article class="panel master-section"><div class="panel-head"><div><h2>法定主体</h2><span>${safe(orgAsset?.versionId || "ORG-HX-001")} · 当前有效</span></div><span class="record-state ok">已验证</span></div>
          <dl class="master-fields"><div><dt>法定名称</dt><dd>${safe(state.organization.name)}</dd></div><div><dt>统一社会信用代码</dt><dd>${safe(state.organization.code)}</dd></div><div><dt>注册地址</dt><dd>${safe(state.organization.address)}</dd></div><div><dt>企业管理员</dt><dd>周岚 · zhoulan@huaxing-steel.cn</dd></div></dl>
        </article>`,
      facilities: `
        <article class="panel master-section"><div class="panel-head"><div><h2>生产设施</h2><span>企业数据资产 · ${facilities.length} 座</span></div><button class="text-button" type="button" data-drawer="new-facility">＋ 新建设施</button></div>
          <div class="record-list">${facilityRows || systemStatePanel({ code: "empty", title: "还没有设施", reason: "新建设施后，才能纳入年度范围与材料请求。", primary: { label: "新建设施", attrs: 'data-drawer="new-facility"' } })}</div>
        </article>`,
      members: `
        <div class="permission-summary"><div><small>企业成员</small><strong>${12 + state.invitedMembers.length}</strong></div><div><small>待执行草稿</small><strong>${draftPeople.length}</strong></div><div><small>待接受邀请</small><strong>${state.invitedMembers.length}</strong></div><p>草稿不是已发送邀请或已开通账号；实际执行前仍需核对邮箱和最小权限范围。</p></div>
        <section class="panel wide-panel"><div class="panel-head"><h2>成员与角色</h2><button class="text-button" type="button" data-drawer="permission-audit">查看权限审计</button></div>
          <table class="data-table"><thead><tr><th>成员</th><th>角色</th><th>可见范围</th><th>状态</th></tr></thead><tbody>
            <tr><td><strong>周岚</strong><small>zhoulan@huaxing-steel.cn</small></td><td>企业管理员</td><td>全部服务与设置</td><td><span class="record-state ok">已启用</span></td></tr>
            <tr><td><strong>赵海峰</strong><small>zhaohf@huaxing-steel.cn</small></td><td>内部审批人</td><td>待审批报告与结果摘要</td><td><span class="record-state ok">已启用</span></td></tr>
            <tr><td><strong>陈浩</strong><small>chenhao@huaxing-steel.cn</small></td><td>数据贡献者</td><td>CBAM · 上海一厂材料请求</td><td><span class="record-state ok">已启用</span></td></tr>
            <tr><td><strong>王晨</strong><small>Lumino 制备专家</small></td><td>服务团队</td><td>SO-2026-018 · 制备范围</td><td><span class="record-state ok">订单授权</span></td></tr>
            ${draftRows}${invitedRows}
          </tbody></table>
        </section>`,
      services: `
        <article class="panel master-section"><div class="panel-head"><div><h2>服务与订单</h2><span>跨年度履约视图</span></div></div>
          <div class="responsibility-grid">
            <div><small>CBAM</small><strong>SO-2026-018</strong><span>2026 Q3 进行中 · 林晓负责</span></div>
            <div><small>PCF</small><strong>试点订单</strong><span>热轧非合金钢卷 · 核算声明</span></div>
            <div><small>合同窗口</small><strong>CT-2025-044</strong><span>至 2027-03-31</span></div>
          </div>
          <footer class="pcf-card__actions" style="margin-top:var(--space-md)"><p>范围变更走申请，不会立即覆盖当前服务订单。</p>${actionButton("申请范围变更", "secondary", 'data-drawer="service-scope"')}${actionButton("打开年度与订单", "primary", 'data-page="programs"')}</footer>
        </article>`,
      security: `
        <article class="panel master-section"><div class="panel-head"><div><h2>安全与登录</h2><span>企业策略 · 演示</span></div></div>
          <dl class="master-fields">
            <div><dt>SSO 域名</dt><dd>huaxing-steel.cn · 模拟企业 IdP</dd></div>
            <div><dt>密码登录</dt><dd>允许非 SSO 域名使用 Lumino 密码</dd></div>
            <div><dt>会话时长</dt><dd>14 天保持登录 · 闲置 8 小时需重新验证</dd></div>
            <div><dt>二次验证</dt><dd>本轮原型不做 MFA；正式产品见后续工单</dd></div>
          </dl>
          <p class="settings-shell__hint">保存策略会写入审计；不会静默改变已登录会话的权限边界。</p>
          <div class="action-bar">${actionButton("保存策略（演示）", "primary", 'data-staff-action="企业登录策略已记录到审计"')}</div>
        </article>`,
      audit: `
        <article class="panel master-section"><div class="panel-head"><div><h2>审计记录</h2><span>最近 7 天</span></div><button class="text-button" type="button" data-drawer="permission-audit">完整权限矩阵</button></div>
          <table class="data-table"><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>对象</th></tr></thead><tbody>
            <tr><td>今天 09:18</td><td>周岚</td><td>邀请成员</td><td>sunyue@huaxing-steel.cn</td></tr>
            <tr><td>昨天 16:42</td><td>周岚</td><td>更新企业主档</td><td>ORG-HX-001 · Rev 4</td></tr>
            <tr><td>10 月 8 日</td><td>系统</td><td>SSO 域名校验通过</td><td>huaxing-steel.cn</td></tr>
          </tbody></table>
        </article>`,
    };
    $("#main").innerHTML = settingsShell({
      title: titles[section] || "企业设置",
      aside: asides[section] || "",
      section,
      body: bodies[section] || bodies.members,
    });
  }

  function renderAnnualSetup() {
    if (!canCreateYear()) {
      state.page = defaultPages[state.role];
      render();
      toast("只有企业管理员可以创建新年度。");
      return;
    }
    $("#main").innerHTML = `
      ${pageHeader("NEW ANNUAL COMPLIANCE CYCLE", "创建 2028 年度", statusChip("尚未创建", "warn"))}
      <section class="year-setup"><div class="year-step active"><span>01</span><div><small>基线年度</small><strong>使用 2027 的结构，不复制年度数值</strong><p>设施、产品和工艺作为待确认建议带入；产量、能耗、采购量和核算结果不会复制。</p></div></div><div class="year-step"><span>02</span><div><small>变化确认</small><strong>Agent 将询问今年发生了什么变化</strong><p>新增产品、生产线、供应商、外包工序和能源类型会单独确认。</p></div></div><div class="year-step"><span>03</span><div><small>新年度规则</small><strong>重新解析 2028 Rulepack 与报告模板</strong><p>默认值、benchmark、必填字段和交付模板全部按新年度生成。</p></div></div></section>
      <section class="panel inheritance-panel"><div class="panel-head"><div><h2>2027 → 2028 继承清单</h2><span>继承的是可复用结构；年度事实和结论始终重新取得</span></div><span class="status-chip">创建前预览</span></div><div class="inheritance-table"><div class="inheritance-row"><strong>企业、设施、产品、CN Code 候选</strong><span>引用当前有效主档，作为待确认结构</span><em class="inherit yes">可继承</em></div><div class="inheritance-row"><strong>工艺、供应商、职责与数据源映射</strong><span>复制为新年度草稿，Agent 逐项询问变化</span><em class="inherit review">继承后确认</em></div><div class="inheritance-row"><strong>监测方法章节</strong><span>复制为新修订草稿，必须经专家年度复核</span><em class="inherit review">继承后复核</em></div><div class="inheritance-row"><strong>季度产量、能耗、采购与发运数据</strong><span>不得跨年度复制，按 Q1–Q4 重新采集</span><em class="inherit no">不继承</em></div><div class="inheritance-row"><strong>默认值、证书价格、核算结果与批准状态</strong><span>按 2028 Rulepack 重新计算，不沿用历史结论</span><em class="inherit no">不继承</em></div><div class="inheritance-row"><strong>年度报告、核查包与 Findings</strong><span>保留历史只读快照，新年度创建独立版本</span><em class="inherit no">不继承</em></div></div><div class="year-setup-actions"><button class="button button--secondary" type="button" data-page="programs">取消</button><button class="button button--primary" type="button" data-action="create-year">创建年度并返回年度列表</button></div></section>`;
  }
