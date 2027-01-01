"use strict";






  function cbamWorkPageMarkup({ org, aside = "", before = "", nextAction = "", stateCard = "", board = "" }) {
    return `<div class="cbam-work" data-template="T1">
      ${pageHeader(`${safe(org)} / CBAM`, "项目总览", aside)}
      ${before}${nextAction}${stateCard}${board}
    </div>`;
  }

  // The home page answers "what do I do now" for this person, from the same 00-09 progress.
  const customerCanCreateProject = (data) => (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
  // Who creates the year, by name, for those who cannot.
  const customerProjectCreators = (data) => (data.team || []).filter((member) => member.roles.some((role) => ["customer_admin", "customer_owner"].includes(role))).map((member) => member.name).join("或") || "企业管理员";
  const customerScopedContributor = (data) => (data.user?.roles || []).includes("customer_contrib")
    && !(data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
  const customerEnterpriseProgress = (data, project) => (data.enterpriseProgress || []).find((item) => item.projectId === project?.id);
  // A scoped contributor does not receive the estimate, approval or plan, so the delivery
  // centre shows the enterprise's phase from the server and says who handles deliverables.
  function contributorDeliverablesBody(data) {
    const years = [...(data.projects || [])].sort((a, b) => Number(b.year) - Number(a.year)).map((project) => {
      const summary = customerEnterpriseProgress(data, project);
      const phase = summary ? `${summary.phaseTitle}（${summary.phasesDone}/${summary.phasesTotal} 阶段已完成）` : "进度待同步";
      const next = summary?.nextTitle ? `${summary.nextTitle}${summary.nextWho ? ` · 由${summary.nextWho}处理` : ""}` : "";
      return `<li><strong>${safe(project.year)} 年度 CBAM</strong><span>当前：${safe(phase)}</span>${next ? `<small>${safe(next)}</small>` : ""}</li>`;
    }).join("");
    return `<section class="ds-card contributor-deliverables" aria-label="企业交付进度"><header class="ds-card__head"><h2>交付由项目协调人和审批人处理</h2>
      <span>交付包、监测计划和核查报告不在资料员的权限范围内，这里只显示企业整体进度。</span></header>
      ${years ? `<ul class="contributor-deliverables__years">${years}</ul>` : "<p>企业还没有建立年度项目。</p>"}
      <p><button class="text-button" type="button" data-customer-view="tasks">查看分配给我的材料 →</button></p></section>`;
  }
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
    if (customerScopedContributor(data)) {
      const summary = customerEnterpriseProgress(data, project);
      const company = summary ? `企业整体：${summary.phaseTitle} · ${summary.nextTitle}${summary.nextWho ? `，由${summary.nextWho}处理` : ""}。` : "";
      const mine = window.LuminoCbamProgress.cbamProgress(data, project.id).mine?.[0];
      if (mine) return { title: mine.title, detail: `${mine.phaseTitle} · ${mine.detail.replace(/。+$/, "")}。${company}`, view: mine.view, label: "去处理", focus: mine.focus, setupStep: mine.setupStep };
      if (!customerPlanFiles(data, project).length) return { title: "等待项目协调人分配材料", detail: `当前没有分配给你的材料。${company}`, view: "tasks", label: "查看任务" };
      return { title: "当前没有需要你处理的材料", detail: company || "分配给你的材料会显示在任务页。", view: "tasks", label: "查看任务" };
    }
    const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
    const { task, company } = customerPersonalNext(progress);
    if (!task && !company) return project.sealedAt
      ? { title: `${project.year} 年度已封存`, detail: "数据只读，封存包可随时下载；需要修改时在年度项目中开启更正版本。", view: "cbam-deliverables", label: "查看封存包" }
      : { title: "系统内的步骤已完成", detail: "后续阶段由 Lumino 在线下推进，完成后会在 CBAM 项目总览中更新。", view: "cbam", label: "查看进度" };
    if (task) return { title: task.title, detail: `${task.phaseTitle} · ${task.detail}`, view: task.view, label: "去处理", focus: task.focus, setupStep: task.setupStep };
    // Nothing of theirs in this year: their work in another year comes first.
    const elsewhere = customerMineAll(data, project).find((item) => item.other);
    if (elsewhere) return { title: `${elsewhere.year} 年度：${elsewhere.title}`, detail: `${elsewhere.phaseTitle} · ${elsewhere.detail}`, view: elsewhere.view, label: `去 ${elsewhere.year} 年度处理`, focus: elsewhere.focus, setupStep: elsewhere.setupStep, switchTo: elsewhere.projectId };
    return { title: `${company.phaseTitle}：${company.title}`, detail: `由${company.who}处理，现在没有需要你做的事。`, view: "cbam", label: "查看进度" };
  }

  // Other years with work still open, so a new year does not hide the old one.
  function customerOtherYears(data, project) {
    // This person's own work in that year comes first; otherwise the enterprise's next step.
    const items = (data.projects || []).filter((item) => item.id !== project?.id).map((item) => {
      const progress = window.LuminoCbamProgress.cbamProgress(data, item.id);
      const summary = customerEnterpriseProgress(data, item);
      const own = progress.mine?.[0];
      const next = customerScopedContributor(data) ? own || (summary && summary.phasesDone < summary.phasesTotal ? { title: `${summary.phaseTitle} · ${summary.nextTitle}` } : null) : own || progress.next;
      return { project: item, next, mine: Boolean(own) };
    }).filter((item) => item.next);
    return items.length ? `<div class="other-years">${items.map(({ project: other, next, mine }) => `<p><strong>${safe(other.year)} 年度${mine ? "有等你处理的事" : "还有未完成的事"}：</strong>${safe(next.title)}
      <button class="text-button" type="button" data-customer-switch-project="${safe(other.id)}">切换到 ${safe(other.year)} 年度 →</button></p>`).join("")}</div>` : "";
  }

  // Material plans people collect for (not the scope or unfiled inboxes), with how many current files each has.
  function customerPlanFiles(data, project) {
    const replaced = new Set((data.evidence || []).map((item) => item.supersedesEvidenceId).filter(Boolean));
    const voided = new Set((data.voidedEvidence || []).map((item) => item.id));
    const assignedOnly = (data.user?.roles || []).includes("customer_contrib")
      && !(data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const signed = (data.monitoringPlan || []).find((item) => item.projectId === project?.id)?.signed;
    const defaultDocuments = Boolean(signed?.current && signed.content?.sections.find((section) => section.id === "data")?.items.some((item) => item.request && item.dataItemCode === "SCOPE_DOCUMENTS"));
    return (data.records || []).filter((record) => record.kind === "material_request" && record.projectId === project?.id
      && record.dataItemCode !== "UNFILED_DOCUMENTS" && (assignedOnly || record.dataItemCode !== "SCOPE_DOCUMENTS" || defaultDocuments))
      .map((record) => ({ record, files: (data.evidence || []).filter((item) => item.materialRequestId === record.id && !replaced.has(item.id) && !voided.has(item.id)).length }))
      // Facility, then period, then item: the order people look for them in.
      .sort((a, b) => String(a.record.title).localeCompare(String(b.record.title), "zh-CN"));
  }
  const customerPlanLine = ({ record, files }) => `${record.title} · ${files ? `已上传 ${files} 个文件` : "待上传"}`;
  function customerDeadline(dueDate, today, completeLabel = "") {
    if (!dueDate) return ["未设置期限", "muted"];
    // A sealed year has no deadlines left to chase.
    if (completeLabel === "SEALED") return [`${dueDate} · 年度已封存`, "muted"];
    if (completeLabel) return [`${dueDate} · ${completeLabel}`, "ok"];
    const days = Math.round((Date.parse(`${dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
    if (days < 0) return [`逾期 ${-days} 天 · ${dueDate}`, "danger"];
    if (days <= 7) return [days === 0 ? `今天到期 · ${dueDate}` : `${days} 天后到期 · ${dueDate}`, "warn"];
    return [`${dueDate} 到期`, ""];
  }
  const customerDeadlineForm = (project, kind, targetId, dueDate, label) => `<form class="deadline-form" data-customer-deadline="${safe(project.id)}" data-kind="${kind}" data-target="${safe(targetId)}">
    <label class="sr-only" for="deadline-${safe(targetId)}">${safe(label)}的截止日期</label><input id="deadline-${safe(targetId)}" name="dueDate" type="date" min="${safe(project.year)}-01-01" max="${safe(Number(project.year) + 2)}-12-31" value="${safe(dueDate || "")}">
    <button class="text-button" type="submit">保存期限</button><span role="status"></span></form>`;
  // Where a material plan stands for the people who upload: nothing yet, read and waiting
  // for a named confirmation, or confirmed.
  // Months each material plan still lacks, worked out once per loaded workspace.
  const customerPlanGapCache = new WeakMap();
  function customerPlanGaps(data, projectId) {
    const cached = customerPlanGapCache.get(data)?.get(projectId);
    if (cached) return cached;
    const progress = typeof window !== "undefined" && projectId ? window.LuminoCbamProgress?.cbamProgress(data, projectId) : null;
    const gaps = new Map((progress?.stages || []).flatMap((stage) => stage.tasks).flatMap((task) => task.gaps || []).map((entry) => [entry.requestId, entry]));
    if (!customerPlanGapCache.has(data)) customerPlanGapCache.set(data, new Map());
    customerPlanGapCache.get(data).set(projectId, gaps);
    return gaps;
  }
  function customerPlanStatus(data, { record, files }) {
    if (record.dataItemCode === "SCOPE_DOCUMENTS") return files ? [`已上传 ${files} 份，待核对申报数量`, "warn"] : ["待上传申报凭证", "warn"];
    if (customerSupportItems[record.dataItemCode]) return files ? [`已归档 ${files} 份，待逐项核对`, "warn"] : ["待上传业务原件", "warn"];
    const ids = new Set((data.evidence || []).filter((item) => item.materialRequestId === record.id).map((item) => item.id));
    const facts = (data.usage?.facts || []).filter((fact) => ids.has(fact.evidenceId));
    const candidates = (data.usage?.candidates || []).filter((item) => ids.has(item.evidenceId));
    const returned = (data.usage?.returned || []).filter((item) => ids.has(item.evidenceId));
    if (!files) return record.dataItemCode === "PRECURSOR_SEE" ? ["可选 · 待上传", "muted"] : ["待上传", "warn"];
    if (returned.length) return [`被退回：${returned[0].note}`, "danger"];
    // "Confirmed" means the plan's months are there, not just one value (the ledger's rule).
    const gap = customerPlanGaps(data, record.projectId).get(record.id);
    const months = gap ? [...new Set(gap.missing.map((item) => Number(item.month.slice(5))))].sort((a, b) => a - b) : [];
    if (facts.length && !candidates.length && months.length) return [`已确认部分，缺 ${months.join("、")} 月`, "warn"];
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
    const projects = (data.projects || []).filter((item) => !item.sealedAt)
      .sort((a, b) => Number(b.id === project?.id) - Number(a.id === project?.id) || Number(b.year) - Number(a.year));
    // Returned to them first, then work that can be finished now, then ongoing uploads, then optional.
    const rank = (task) => (task.returnedToMe ? 0 : task.optional ? 3 : task.ongoing ? 2 : 1);
    return projects.flatMap((item, order) => (window.LuminoCbamProgress.cbamProgress(data, item.id).mine || [])
      .map((task, index) => ({ ...task, projectId: item.id, year: String(item.year), other: item.id !== project?.id, order: order * 100 + index })))
      .sort((a, b) => rank(a) - rank(b) || a.order - b.order);
  }
  const customerTaskAttrs = (item) => item.other
    ? `data-customer-switch-project="${safe(item.projectId)}" data-then-view="${safe(item.view)}" data-then-focus="${safe(item.focus || "")}"${item.setupStep ? ` data-then-step="${safe(item.setupStep)}"` : ""}`
    : `data-customer-view="${safe(item.view)}" data-focus="${safe(item.focus || "")}"${item.setupStep ? ` data-customer-setup-step="${safe(item.setupStep)}"` : ""}`;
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
    const summary = customerEnterpriseProgress(data, project);
    const scoped = customerScopedContributor(data);
    const dueMaterials = customerPlanFiles(data, project).filter((item) => !item.files && item.record.dueDate)
      .map((item) => customerDeadline(item.record.dueDate, data.today, false)[1]);
    const packVersions = new Map((data.quarterExportPacks || []).filter((item) => item.projectId === project?.id)
      .map((item) => [`${item.importerId}:${item.quarter}`, item]));
    const duePacks = (data.deliveryPlans || []).filter((item) => item.projectId === project?.id && item.dueDate
      && !packVersions.get(`${item.importerId}:${item.quarter}`)?.versionId)
      .map((item) => customerDeadline(item.dueDate, data.today, false)[1]);
    const overdueCount = project?.sealedAt ? 0 : [...dueMaterials, ...duePacks].filter((tone) => tone === "danger").length;
    const soonCount = [...dueMaterials, ...duePacks].filter((tone) => tone === "warn").length;
    const deadlineNotice = !data.tenant?.isDemo && (overdueCount || soonCount)
      ? `<section class="ds-card customer-portal__panel" role="status"><strong>收资与资料包期限：${overdueCount ? `${overdueCount} 项已逾期` : ""}${overdueCount && soonCount ? " · " : ""}${soonCount ? `${soonCount} 项 7 天内到期` : ""}</strong>
        <p>材料上传和季度资料包准备的期限由企业负责人设置。进入“我的任务”查看材料，或进入“报告与交付”查看季度计划。</p></section>` : "";
    const nextAction = `${deadlineNotice}<section class="next-action" aria-labelledby="workbenchFocusTitle">
      <div class="next-action__copy"><small class="next-action__kicker">下一步 · CBAM</small><strong id="workbenchFocusTitle">${safe(step.title)}</strong><span>${safe(step.detail)}</span></div>
      <button class="button button--primary" type="button" ${step.switchTo ? customerTaskAttrs({ other: true, projectId: step.switchTo, view: "cbam", focus: "" }) : `data-customer-view="cbam"`}>${project ? "查看项目总览" : safe(step.label)} <span aria-hidden="true">→</span></button>
    </section>${customerOtherYears(data, project)}`;
    const queuePreview = customerMineList(customerMineAll(data, project)) || `<p class="workbench-quiet">${project ? "现在没有需要你做的事。轮到你时会列在这里。" : step.detail}</p>`;
    const meta = project ? scoped ? `${project.year} · CBAM 年度项目` : `${project.year} · ${counts.product} 项产品 · ${counts.facility} 座设施` : "待建立年度项目";
    const serviceCards = `<button class="workbench-service-card" type="button" data-customer-view="cbam">
      <span class="workbench-service-card__top"><span class="mono workbench-service-card__code">CBAM · 已开通</span><span class="workbench-service-card__meta">${safe(meta)}</span></span>
      <strong>${safe(serviceRegistry.cbam.name)}</strong>
      <span class="workbench-service-card__foot"><span>${safe(!project ? "从企业年度项目开始" : scoped && summary ? `企业整体：${summary.phaseTitle} · ${summary.nextTitle}` : (() => { const next = window.LuminoCbamProgress?.cbamProgress(data, project.id)?.next; return next ? `当前：${next.phaseTitle} · ${next.title}` : "全年已完成"; })())}</span><span class="workbench-service-card__go">进入频道 →</span></span>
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
  const customerSupportItems = {
    RAW_RECEIPT: { label: "原材料采购与入库", types: ["PURCHASE_INVOICE", "GOODS_RECEIPT"] },
    RAW_BALANCE: { label: "原料库存、退料与边角料对账", types: ["USAGE_LEDGER", "MATERIAL_ISSUE"] },
    FINISHED_MOVEMENT: { label: "成品入库、出库与出口", types: ["PRODUCTION_RECORD", "SHIPMENT_LEDGER", "CUSTOMS_EXPORT"] },
    OUTSOURCED_MOVEMENT: { label: "外协发出、回厂与损耗", types: ["OUTSOURCING_ORDER", "CONTRACTOR_BATCH_RECORD"] },
    ELECTRICITY_FLOW: { label: "电力购入、自发自用与外送", types: ["ENERGY_INVOICE", "METER_RECORD", "USAGE_LEDGER"] },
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
    if (customerSupportItems[code]) return customerSupportItems[code].types;
    const item = customerDataItems[code];
    if (!item) return [];
    const support = { PRECURSOR_SEE: ["VERIFICATION_REPORT"], OUTSOURCED_GAS_NM3: ["ENERGY_INVOICE"] }[code] || [];
    return item.evidence ? [...Object.keys(item.evidence), ...support] : ["ENERGY_INVOICE", "METER_RECORD", "USAGE_LEDGER"];
  }
  const customerFilingTargets = () => [...Object.keys(customerDataItems), ...Object.keys(customerSupportItems), "SCOPE_DOCUMENTS"];
  const customerFilingLabel = (code) => (code === "SCOPE_DOCUMENTS" ? "年度范围资料" : customerSupportItems[code]?.label || customerItemLabel(code));
  function customerFilingTypeOptions(code, selected) {
    if (!code) return '<option value="">先选资料类型</option>';
    return customerFilingTypes(code).map((type) => `<option value="${type}" ${type === selected ? "selected" : ""}>${safe(customerFilingDocuments[type] || type)}</option>`).join("");
  }

  // Editors may void a file no confirmed value or adopted scope item came from.
  function customerCanVoid(data, evidence) {
    const editor = data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role));
    return Boolean(editor && !(data.projects || []).find((project) => project.id === evidence.projectId)?.sealedAt
      && !(data.usage?.facts || []).some((fact) => fact.evidenceId === evidence.id)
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
    const canEdit = !project.sealedAt && data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && ["SETUP_DRAFT", "ACTIVE"].includes(project.status);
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
      customerDataItems[proposal.dataItemCode]?.annual || customerSupportItems[proposal.dataItemCode] || proposal.dataItemCode === "SCOPE_DOCUMENTS" || proposal.span === "YEAR" ? "全年" : proposal.quarter ? `Q${proposal.quarter}` : "季度待选"].join(" · ");
    const cards = files.map((item) => {
      const options = proposals(item.id);
      const first = options[0]?.proposal || {};
      // Without a proposal nothing is preselected: a wrong default is easy to confirm unread.
      const target = first.dataItemCode || "";
      const annual = customerDataItems[target]?.annual || customerSupportItems[target] || target === "SCOPE_DOCUMENTS";
      const uses = options.map((option, index) => `<li><label><input type="radio" name="candidateId" value="${safe(option.id)}" ${index === 0 ? "checked" : ""}
          data-filing-use='${safe(JSON.stringify(option.proposal))}'> ${safe(label(option.proposal))}</label>
          ${Object.values(option.sourceLocators).map((locator) => `<small class="scope-source">${safe(where(locator))}：“${safe(locator.quote)}”</small>`).join("")}
          ${option.flags.length ? `<ul class="scope-candidate__flags">${option.flags.map((flag) => `<li>${safe(customerFilingFlags[flag] || flag)}</li>`).join("")}</ul>` : ""}</li>`).join("");
      const fields = canEdit ? `<fieldset class="scope-candidate__fields"><legend class="sr-only">归入的材料计划</legend>
          <label>资料类型<select name="dataItemCode" data-filing-item required><option value="">请选择</option>${customerFilingTargets().map((code) => `<option value="${code}" ${code === target ? "selected" : ""}>${safe(customerFilingLabel(code))}</option>`).join("")}</select></label>
          <label>单据种类<select name="documentType" required>${customerFilingTypeOptions(target, first.documentType)}</select></label>
          <label data-filing-span ${customerYearSpanItems(target) ? "" : "hidden"}>覆盖期间<select name="span"><option value="QUARTER" ${first.span === "YEAR" ? "" : "selected"}>单个季度</option><option value="YEAR" ${first.span === "YEAR" ? "selected" : ""}>全年（多个季度）</option></select></label>
          <label>生产设施<select name="facilityId" required><option value="">请选择</option>${facilities.map((record) => `<option value="${safe(record.id)}" ${record.id === first.facilityRecordId ? "selected" : ""}>${safe(record.name)}</option>`).join("")}<option value="ALL" ${first.facilityRecordId === "ALL" ? "selected" : ""} ${first.span === "YEAR" && !customerSupportItems[target] ? "" : "disabled"}>多个设施（按工作表判断）</option></select></label>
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
    const canEdit = !project.sealedAt && data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && ["SETUP_DRAFT", "ACTIVE"].includes(project.status);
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
    const canEdit = !project.sealedAt && data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && ["SETUP_DRAFT", "ACTIVE"].includes(project.status);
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
  const customerAmount = (item) => `<strong>${safe(item.rawValue)} ${safe(customerUnitText(item.rawUnit))}</strong>${Number(item.value) !== Number(String(item.rawValue).replace(/,/g, "")) ? `<small>= ${safe(Number(item.value).toLocaleString("en-US", { maximumFractionDigits: 6 }))} ${safe(customerUnitText(item.unit))}</small>` : ""}<small>${safe(item.periodStart)} 至 ${safe(item.periodEnd)}</small>`;

  function customerPrecursorRow(item = {}) {
    const purchased = item.sourcing !== "OWN";
    return `<fieldset class="customer-precursor-row" data-precursor-row><legend>前体</legend>
      <label>前体 CN 码<input name="cnCode" inputmode="numeric" maxlength="10" list="customerCnOptions" required value="${safe(item.cnCode || "")}"></label>
      <label>来源<select name="sourcing"><option value="PURCHASED" ${purchased ? "selected" : ""}>外购</option><option value="OWN" ${purchased ? "" : "selected"}>自产</option></select></label>
      <label data-precursor-purchased ${purchased ? "" : "hidden"}>供应商<input name="supplier" maxlength="120" value="${safe(item.supplier || "")}" ${purchased ? "required" : ""}></label>
      <label data-precursor-purchased ${purchased ? "" : "hidden"}>原产国（可稍后补充）<input name="country" maxlength="60" value="${safe(item.country || "")}"></label>
      <label data-precursor-purchased ${purchased ? "" : "hidden"}>实际生产厂（供应商不是生产厂时填写）<input name="producer" maxlength="120" value="${safe(item.producer || "")}"></label>
      <label>单耗 吨/吨（可稍后补充）<input name="consumption" inputmode="decimal" maxlength="10" value="${safe(item.consumption || "")}"></label>
      <button class="text-button" type="button" data-precursor-remove>移除</button></fieldset>`;
  }

  const customerEstimateIssues = { RESALE_PRODUCT: "外购转售品", SECTOR_NOT_SUPPORTED: "目前只支持钢铁和铝", OUTPUT_MISSING: "缺少产量", OUTPUT_NOT_QUALIFIED: "产量不是合格品产量", FUEL_STATUS_UNKNOWN: "未说明厂内是否有燃料燃烧",
    FUEL_CONTRADICTION: "已声明无燃料，但有燃料数据", FUEL_FACTOR_NOT_APPROVED: "有燃料数据，但排放因子尚未由 Lumino 专家确定", PRECURSORS_NOT_LISTED: "未列出前体", OWN_PRECURSOR_NOT_SUPPORTED: "自产前体暂不支持",
    QUANTITY_MISSING: "缺少申报数量", SUPPLIER_DECLARATION_MISSING: "全实际值要求该前体有本年度经核查的供应商声明",
    PRECURSOR_QUANTITY_MISSING: "缺少前体数量", PRECURSOR_ISSUE_MISSING: "该产品缺少领用量", ALLOCATION_NOT_POSSIBLE: "前体用于多个产品，缺少产量或单耗，无法分摊", PRECURSOR_OUTSIDE_OUTPUT_PERIOD: "前体单据日期不在产量期间内",
    SEVERAL_DECLARATIONS: "有多份供应商声明", DECLARATION_PERIOD: "供应商声明没有覆盖产量期间", ORIGIN_UNKNOWN: "前体或产品原产国未填写或无法识别", DEFAULT_NOT_AVAILABLE: "默认值表没有该原产国与编码", OUTSOURCED_STATUS_UNKNOWN: "未说明是否有外协工序",
    OUTSOURCED_REVIEW: "其他外协工序是否计入须由专业人员判断", OUTSOURCED_FUEL_NOT_SUPPORTED: "外协工序使用天然气以外的燃料，暂不支持", OUTSOURCED_ENERGY_UNKNOWN: "外协工序用能方式不清楚", OUTSOURCED_GAP: "外协工序缺少用气数据，登记为缺口（不按零处理）",
    OUTSOURCED_MIXED_BASIS: "同一外协工序混用了批次计量与比例分摊", OUTSOURCED_FACTOR_NOT_APPROVED: "已有外协用气数据，但排放因子尚未由 Lumino 专家确定",
    OUTSOURCED_TOTALS_DIFFER: "同一外协账单的期间、总量或分摊依据不一致", OUTSOURCED_OVER_ALLOCATED: "各产品分摊量合计超过外协厂总量", OUTSOURCED_OUTSIDE_OUTPUT_PERIOD: "外协用气期间不在产量期间内", OUTSOURCED_PERIOD_GAP: "外协用气没有覆盖全部产量期间",
    COST_YEAR_NOT_SUPPORTED: "目前只提供 2026 年的免费配额与证书成本", BENCHMARK_MISSING: "法规基准表没有该编码", PRODUCTION_ROUTE_NEEDED: "该编码的基准取决于本厂工艺路线，暂不支持", DEFAULT_ROUTE_UNKNOWN: "无法确定成品默认值对应的工艺路线与免费配额", SUPPLIER_ALLOCATION_MISSING: "供应商声明没有经核查的免费配额数值", SUPPLIER_ALLOCATION_MISMATCH: "供应商的排放与免费配额不是同一声明、核查报告或期间", PRECURSOR_ROUTE_UNKNOWN: "无法确定前体的默认工艺路线", FUEL_ALLOCATION_OUTPUT_MISSING: "同一设施有产品缺少产量，燃料排放无法按产量分摊", FUEL_NOT_SELECTED: "有燃料数据但没有选用于本年度", };
  const customerEstimateNotes = { FUEL_BY_OUTPUT: "设施的燃料排放按产量分摊到该设施的各产品；排放因子由 Lumino 专家确定并注明出处。", INTERNAL_ONLY: "内部测算，不是经核查的排放结果，不能用于申报。", DIRECT_ONLY: "只计直接排放。", DEFAULT_GOODS: "成品采用欧盟默认值，须留存报关、原产地与数量凭证；不会生成企业实测排放报告。", OUTSOURCED_NOT_INCLUDED: "不含外协工序（如喷涂）的排放，可能偏低。", OUTSOURCED_AS_DECLARED: "外协工序以企业声明为准：热浸镀锌计入，电镀不计入，用电工序只计间接排放故不计入。", STOCK_CHANGE_NOT_INCLUDED: "按采购量或入库量计算，未扣除库存变化。", PARTIAL_YEAR: "产量未覆盖全年。",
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
    const canEdit = !project?.sealedAt && data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && ["SETUP_DRAFT", "ACTIVE"].includes(project?.status);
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
    const products = (result?.products || []).map((item) => `<li><strong>${safe(customerProductLabel(item))}</strong> · ${item.method === "EU_DEFAULT" ? `成品欧盟默认值 · ${safe(item.country || "原产国待确认")} · ${safe(item.quantityTonnes || "—")} 吨申报数量` : safe(facilities.get(item.facilityRecordId) || "设施待核对")}：${item.see === null ? `未计算` : `${number(item.see)} 吨 CO₂e／吨`}
      ${item.issues.length ? `<br><small>${issueText(item.issues)}</small>` : ""}
      ${item.see === null ? "" : item.precursors.map((line) => `<br><small>${safe(customerPrecursorLabel(line))}：${number(line.quantity)} 吨（${safe(customerBasisLabels[line.basis])}${line.allocated ? `，按产量×单耗分摊 ${number(line.share * 100)}%` : ""}）× ${number(line.value)}（${safe(source[line.source])}）</small>`).join("")}${cost(item)}${item.allocation?.issues?.length ? `<br><small>未计算免费配额与成本：${issueText(item.allocation.issues)}</small>` : item.allocation?.issue ? `<br><small>未计算免费配额与成本：${safe(customerEstimateIssues[item.allocation.issue] || item.allocation.issue)}</small>` : ""}</li>`).join("");
    const byCn = (result?.byCn || []).filter((item) => item.products > 1).map((item) => `<li>${safe(facilities.get(item.facilityRecordId) || "设施待核对")} · CN ${safe(item.cnCode)}：${item.see === null ? "有产品未计算，不给出加权值" : `按产量加权 ${number(item.see)} 吨 CO₂e／吨（${safe(item.products)} 个产品）${cost(item)}`}</li>`).join("");
    const notes = (result?.notes || ["INTERNAL_ONLY"]).map((code) => customerEstimateNotes[code]).join("");
    // The Lumino expert's review of this snapshot and estimate; an older one does not count.
    const review = state.review?.current ? state.review : null;
    const reviewTime = review ? new Date(review.createdAt).toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
    const reviewNote = !result ? "" : review?.decision === "APPROVED" ? `<p class="estimate-review is-ok">Lumino 复核人 ${safe(review.reviewer)} 已于 ${safe(reviewTime)} ${review.independentReview === false ? `签字（未独立复核；原因：${safe(review.samePersonReason)}）` : review.independentReview === true ? "独立复核签字" : "复核签字（历史版本未记录独立性）"}。</p>`
      : review?.decision === "RETURNED" ? `<p class="estimate-review is-warn">Lumino 复核人 ${safe(review.reviewer)} 退回：${safe(review.comment)}。请修改后重新锁定快照并测算。</p>`
        : `<p class="estimate-review">${state.estimatePreparation ? `制备专家 ${safe(state.estimatePreparation.preparedBy)} 已提交，等待复核人处理。` : "等待制备专家核对并提交复核。"}</p>`;
    return `<section class="customer-portal__panel customer-cbam-snapshot" aria-labelledby="customerEstimateTitle"><div class="customer-master__head"><h2 id="customerEstimateTitle">单位产品隐含排放与证书成本（内部测算）</h2>${button}</div>
      <p>${notes}</p>${reviewNote}${snapshot && !snapshot.current ? "<p>输入已变化，请先锁定新的快照。</p>" : ""}${fuelRows ? `<h3>厂内燃料</h3><ul>${fuelRows}</ul>` : ""}${products ? `<h3>测算结果</h3><ul>${products}</ul>` : ""}${byCn ? `<h3>同 CN 码加权</h3><ul>${byCn}</ul>` : ""}
      ${result ? `<p><small>数据包：${safe(result.dataPack)} · 测算人 ${safe(result.createdBy)} · ${safe(String(result.createdAt).slice(0, 10))} · 校验码 ${safe(result.sha256.slice(0, 16))}…</small></p>` : ""}</section>`;
  }

  const customerUnitText = (unit) => ({ Nm3: "Nm³", "万Nm3": "万 Nm³", t: "吨", kg: "千克", "万t": "万吨" }[unit] || unit || "");
  // ---- The data ledger (2026-12-15) ----
  // One place for the year's data: each group is one thing the deliverable needs (facility ×
  // item × product or precursor), with twelve month cells — in use, waiting for you, missing.
  // Uploading and entering by hand are both ways to add; they start from the group, and a
  // cell opens the panel where the original sits beside the values.
  const LEDGER_MONTHLY = new Set(["NATURAL_GAS_NM3", "PRODUCTION_T", "ANTHRACITE_T", "BITUMINOUS_T", "COAL_T", "COKE_T", "DIESEL_L", "LPG_T"]);
  function customerLedgerGroups(data, project, records, state) {
    const facilities = new Map(records.filter((record) => record.kind === "facility").map((record) => [record.id, record.name]));
    const products = new Map(records.filter((record) => record.kind === "product").map((record) => [record.id, record]));
    const links = records.filter((record) => record.kind === "production_link");
    const year = Number(project.year);
    const facts = (data.usage?.facts || []).filter((fact) => facilities.has(fact.facilityRecordId));
    // A data contributor does not see the year's selection: to them a confirmed value is done.
    const contributorView = !(data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    // Scoped contributors receive only their assigned requests and evidence. Never turn
    // another person's quarter into a missing month in the contributor's ledger.
    const assignedMonths = new Map();
    if (contributorView) for (const request of records.filter((record) => record.kind === "material_request" && record.projectId === project.id)) {
      const key = `${request.facilityId}|${request.dataItemCode}`;
      const months = assignedMonths.get(key) || new Set();
      if (request.period === String(year)) for (let month = 1; month <= 12; month += 1) months.add(month);
      else {
        const quarter = new RegExp(`^${year}-Q([1-4])$`).exec(String(request.period || ""));
        if (quarter) for (let month = Number(quarter[1]) * 3 - 2; month <= Number(quarter[1]) * 3; month += 1) months.add(month);
      }
      assignedMonths.set(key, months);
    }
    const bound = contributorView ? new Set(facts.map((fact) => fact.id)) : new Set((state?.bindings || []).map((item) => item.factId));
    const candidates = (data.usage?.candidates || []).filter((item) => item.projectId === project.id);
    const precursorLabel = (precursor) => (precursor ? customerPrecursorLabel(precursor) : "");
    const stepLabel = (step) => step ? customerStepLabel(step) : "";
    const keyOf = (facilityId, item, productId, precursor, step) => [facilityId, item, item === "PRODUCTION_T" || item === "OUTSOURCED_GAS_NM3" ? productId || "" : "", precursorLabel(precursor), stepLabel(step)].join("|");
    const groups = new Map();
    const ensure = (facilityId, item, productId = null, precursor = null, step = null) => {
      const key = keyOf(facilityId, item, productId, precursor, step);
      if (!groups.has(key)) {
        const product = productId && (item === "PRODUCTION_T" || item === "OUTSOURCED_GAS_NM3") ? products.get(productId) : null;
        groups.set(key, { key, facilityId, item, productId: product ? productId : null, precursor, step,
          label: [facilities.get(facilityId) || "设施待核对", item === "PRECURSOR_T" && precursor ? "" : customerItemLabel(item), product ? customerProductLabel(product) : "", precursorLabel(precursor), stepLabel(step)].filter(Boolean).join(" · "),
          annual: Boolean(customerDataItems[item]?.annual), optional: item === "PRECURSOR_SEE", byDocument: Boolean(customerDataItems[item]?.perPrecursor) && item !== "PRECURSOR_SEE", facts: [], candidates: [] });
      }
      return groups.get(key);
    };
    // What the plan asks for, even before anything is uploaded.
    for (const request of records.filter((record) => record.kind === "material_request" && customerDataItems[record.dataItemCode] && links.some((link) => link.facilityId === record.facilityId))) {
      if (request.dataItemCode === "PRODUCTION_T") for (const link of links.filter((entry) => entry.facilityId === request.facilityId)) ensure(request.facilityId, "PRODUCTION_T", link.productId);
      else if (["PRECURSOR_T", "PRECURSOR_SEE"].includes(request.dataItemCode)) {
        for (const link of links.filter((entry) => entry.facilityId === request.facilityId)) for (const { cnCode, sourcing, supplier = "", country = "", producer = "" } of products.get(link.productId)?.precursors || []) {
          if (request.dataItemCode === "PRECURSOR_SEE" && sourcing !== "PURCHASED") continue;
          ensure(request.facilityId, request.dataItemCode, null, { cnCode, sourcing, supplier, country, producer });
        }
      } else if (request.dataItemCode !== "OUTSOURCED_GAS_NM3") ensure(request.facilityId, request.dataItemCode);
    }
    // Keep every required product, precursor and outsourced step visible even
    // before its material plan exists. Production must always appear.
    for (const link of links) {
      ensure(link.facilityId, "PRODUCTION_T", link.productId);
      for (const precursor of products.get(link.productId)?.precursors || []) {
        ensure(link.facilityId, "PRECURSOR_T", null, precursor);
        if (precursor.sourcing === "PURCHASED") ensure(link.facilityId, "PRECURSOR_SEE", null, precursor);
      }
      for (const step of link.outsourced || []) {
        if (step.energy === "NATURAL_GAS" && ["COATING", "HEAT_TREATMENT", "BLASTING", "GALVANIZING"].includes(step.step))
          ensure(link.facilityId, "OUTSOURCED_GAS_NM3", link.productId, null, step);
      }
    }
    for (const fact of facts) ensure(fact.facilityRecordId, fact.dataItemCode, fact.productRecordId, fact.precursor, fact.outsourcedStep).facts.push(fact);
    for (const candidate of candidates) ensure(candidate.facilityRecordId, candidate.dataItemCode, candidate.productRecordId, candidate.precursor, candidate.outsourcedStep).candidates.push(candidate);
    const monthsOf = (entry) => {
      const out = [];
      const start = new Date(`${entry.periodStart}T00:00:00Z`); const end = new Date(`${entry.periodEnd}T00:00:00Z`);
      for (let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1)); d <= end; d.setUTCMonth(d.getUTCMonth() + 1)) if (d.getUTCFullYear() === year) out.push(d.getUTCMonth() + 1);
      return out;
    };
    for (const group of groups.values()) {
      const cells = Array.from({ length: 12 }, () => "missing");
      const rank = { missing: 0, free: 1, pending: 2, used: 3 };
      const mark = (months, status) => { for (const month of months) if (rank[status] > rank[cells[month - 1]]) cells[month - 1] = status; };
      for (const fact of group.facts) mark(monthsOf(fact), bound.has(fact.id) ? "used" : "free");
      for (const candidate of group.candidates) mark(monthsOf(candidate), "pending");
      if (contributorView) {
        const assigned = assignedMonths.get(`${group.facilityId}|${group.item}`);
        group.assigned = Boolean(assigned?.size);
        for (let month = 1; month <= 12; month += 1) if (!assigned?.has(month)) cells[month - 1] = "unassigned";
      }
      group.cells = cells;
      group.used = group.facts.filter((fact) => bound.has(fact.id));
      group.unit = group.used[0]?.unit || group.facts[0]?.unit || customerDataItems[group.item]?.units?.[0]?.[0] || "";
      group.total = group.used.reduce((sum, fact) => sum + Number(fact.value || 0), 0);
      group.missing = group.annual || group.byDocument ? [] : cells.map((status, index) => (status === "missing" ? index + 1 : null)).filter(Boolean);
      group.done = group.item === "PRECURSOR_SEE" ? ["DIRECT_SEE", "EMBEDDED_ALLOCATION"].every((basis) => group.used.some((fact) => fact.outputBasis === basis)) && !group.candidates.length
        : group.annual || group.byDocument ? group.used.length > 0 && !group.candidates.length : !group.missing.length && !group.candidates.length && !cells.includes("free");
      // Odd periods are pointed out: one day of production, or a value outside the year.
      const warn = (entry, text) => ({ text, evidenceId: entry.evidenceId, month: Number(entry.periodStart.slice(5, 7)), confirmed: Boolean(entry.versionId) });
      group.warnings = [...group.facts, ...group.candidates].filter((entry) => LEDGER_MONTHLY.has(group.item) && entry.periodStart === entry.periodEnd).map((entry) => warn(entry, `${entry.periodStart} 只有 1 天`));
      // A monthly figure ten times off the others is most likely a typing error.
      if (LEDGER_MONTHLY.has(group.item)) {
        const perMonth = [...group.facts, ...group.candidates].map((entry) => ({ entry, value: Number(entry.value || 0) / Math.max(1, monthsOf(entry).length) })).filter((item) => item.value > 0);
        const sorted = perMonth.map((item) => item.value).sort((a, b) => a - b);
        const median = sorted[Math.floor(sorted.length / 2)];
        if (sorted.length >= 3) { for (const item of perMonth) if (item.value > median * 10 || item.value < median / 10) group.warnings.push(warn(item.entry, `${item.entry.periodStart.slice(5)} 的 ${item.entry.rawValue} 与其它月份相差 10 倍以上`)); }
        else if (sorted.length === 2 && sorted[1] > sorted[0] * 10) {
          const high = perMonth.find((item) => item.value === sorted[1]);
          group.warnings.push(warn(high.entry, `${high.entry.periodStart.slice(5)} 的 ${high.entry.rawValue} 是其它月份的 10 倍以上`));
        }
      }
      group.free = group.facts.filter((fact) => !bound.has(fact.id)).length;
    }
    const order = { PRODUCTION_T: 0, NATURAL_GAS_NM3: 1, PRECURSOR_T: 3, PRECURSOR_SEE: 4, OUTSOURCED_GAS_NM3: 5 };
    return [...groups.values()].filter((group) => !contributorView || group.assigned)
      .sort((a, b) => (order[a.item] ?? 2) - (order[b.item] ?? 2) || a.label.localeCompare(b.label, "zh-CN"));
  }
  const LEDGER_CELL = { used: ["已用于本年度", "is-used"], pending: ["待你确认", "is-pending"], free: ["已确认，未用于本年度", "is-free"], missing: ["缺", "is-missing"] };
  function customerLedger(data, project, records, state, canEdit) {
    const groups = customerLedgerGroups(data, project, records, state);
    if (!groups.length) return "";
    const legacyFindings = ((data.monitoringPlan || []).find((item) => item.projectId === project.id)?.findings || [])
      .filter((item) => ["PRECURSOR_T", "PRECURSOR_SEE", "OUTSOURCED_GAS_NM3"].includes(item.dataItemCode)
        && !item.precursorKey && !item.stepKey);
    const contributorOnly = !(data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const canAdd = !project.sealedAt && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_contrib"].includes(role));
    const fmt = (value) => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 3 });
    const open = groups.filter((group) => !group.done && !group.optional);
    const pending = groups.reduce((sum, group) => sum + group.candidates.length, 0);
    // Groups missing the same months are said once: "常州工厂 · 产量（3 个产品）缺 4–5 月".
    const gaps = new Map();
    for (const group of open.filter((entry) => entry.missing.length)) {
      const span = group.missing.length === 12 ? "全年" : customerMonthRanges(group.missing);
      const head = group.productId ? group.label.split(" · ").slice(0, 2).join(" · ") : group.label;
      const key = `${head}|${span}`;
      gaps.set(key, { head, span, label: gaps.get(key)?.label || group.label, count: (gaps.get(key)?.count || 0) + 1 });
    }
    const missingLines = [...gaps.values()].slice(0, 3).map((gap) => (gap.count > 1 ? `${gap.head}（${gap.count} 个产品）缺 ${gap.span}` : `${gap.label} 缺 ${gap.span}`));
    const unprovided = open.filter((group) => !group.missing.length && !group.candidates.length && !group.used.length && !group.facts.length);
    const otherMissing = unprovided.slice(0, 2).map((group) => `${group.label} 待提供`);
    const readyToUse = open.filter((group) => !group.missing.length && !group.candidates.length && group.facts.length && !group.used.length);
    const otherReady = readyToUse.slice(0, 2).map((group) => `${group.label} 已确认，待选用于本年度`);
    const otherFree = open.filter((group) => !readyToUse.includes(group)).reduce((sum, group) => sum + group.free, 0);
    const stages = typeof window !== "undefined" ? window.LuminoCbamProgress?.cbamProgress(data, project.id)?.stages || [] : [];
    const before = contributorOnly ? [] : [["03", "确认年度范围"], ["04", "签收监测计划"]].filter(([id]) => (stages.find((stage) => stage.id === id)?.state || "DONE") !== "DONE").map(([, label]) => label);
    const todo = contributorOnly ? [...missingLines, ...otherMissing, ...(pending ? [`${pending} 条等协调人确认`] : [])]
      : [...before, ...missingLines, ...otherMissing, ...otherReady, ...(pending ? [`${pending} 条待你确认`] : []), ...(otherFree ? [`另有 ${otherFree} 条已确认但未用于本年度`] : [])];
    const headline = project.sealedAt ? "本年度已封存，数据只读；需要修改时，由企业管理员或项目协调人开启更正版本。"
      : contributorOnly ? (todo.length ? `我负责的材料还差：${todo.join("；")}。缺的月份请上传原件或对照原件填写。` : "分配给你的材料都已齐。")
      : !todo.length ? "本年度需要的数据都已齐，可以锁定快照并测算。"
      : `还差：${todo.join("；")}${gaps.size > 3 || unprovided.length > 2 || readyToUse.length > 2 ? " 等" : ""}。全年补齐后测算才完整；已用于本年度的数据也可以先锁定快照出季度包。`;
    const monthCell = (group, status, index) => status === "unassigned"
      ? `<span class="ledger-cell is-unassigned" data-portal-tooltip="${index + 1} 月 · 未分配给我" aria-label="${index + 1} 月未分配给我">${index + 1}</span>`
      : group.byDocument && status === "missing"
        ? `<button type="button" class="ledger-cell is-none" data-ledger-open="${safe(group.key)}" data-month="${index + 1}" data-portal-tooltip="${index + 1} 月 · 这个月没有单据" aria-label="${index + 1} 月没有单据">${index + 1}</button>`
        : `<button type="button" class="ledger-cell ${LEDGER_CELL[status][1]}" data-ledger-open="${safe(group.key)}" data-month="${index + 1}" data-portal-tooltip="${index + 1} 月 · ${LEDGER_CELL[status][0]}" aria-label="${index + 1} 月 ${LEDGER_CELL[status][0]}">${index + 1}</button>`;
    const strip = (group) => group.annual || group.item === "PRECURSOR_SEE"
      ? `<button type="button" class="ledger-cell ledger-cell--year ${LEDGER_CELL[group.used.length ? "used" : group.candidates.length ? "pending" : group.facts.length ? "free" : "missing"][1]}" data-ledger-open="${safe(group.key)}" data-portal-tooltip="全年">全年</button>`
      : group.cells.map((status, index) => monthCell(group, status, index)).join("");
    const rows = groups.map((group) => {
      const summary = group.item === "PRECURSOR_SEE" && group.used.length ? [
        ["DIRECT_SEE", "排放声明"], ["EMBEDDED_ALLOCATION", "免费配额"]].map(([basis, label]) => `${label}：${group.used.filter((fact) => fact.outputBasis === basis).map((fact) => `${fmt(Number(fact.value))} ${safe(customerDataItems[group.item]?.units?.find(([key]) => key === fact.unit)?.[1]?.split("（")[0] || fact.unit)}`).join("、") || "缺少"}`).join("；")
        : group.used.length ? `${contributorOnly ? "我负责的材料已确认" : "已用"} ${fmt(group.total)} ${safe(customerDataItems[group.item]?.units?.find(([key]) => key === group.unit)?.[1]?.split("（")[0] || group.unit)}` : "尚无数据";
      const status = group.done ? statusChip(group.byDocument ? `${group.used.length} 张单据` : "已齐", "") : group.item === "PRECURSOR_SEE" && group.used.length && !group.candidates.length ? statusChip("声明数值待补齐", "warn") : project.sealedAt ? statusChip("已封存", "")
        : group.optional && !group.candidates.length ? statusChip(group.facts.length ? "已确认，尚未用于核算" : "可补充核查声明", "")
        : group.free && !group.candidates.length && !group.missing.length ? statusChip(`${group.free} 条未用于本年度`, "warn") : group.candidates.length ? statusChip(`待确认 ${group.candidates.length} 条`, "warn")
        : group.missing.length ? statusChip(`缺 ${group.missing.length === 12 ? "全年" : `${group.missing.length} 个月`}`, "warn") : group.byDocument && !group.facts.length ? statusChip("待上传单据", "warn") : statusChip("待处理", "warn");
      return `<li class="ledger-group${group.done ? " is-done" : ""}" data-ledger-group="${safe(group.key)}">
        <div class="ledger-group__name"><strong>${safe(group.label)}</strong><small>${summary}${group.warnings.length ? ` · ${group.warnings.map((warning) => `<span class="ledger-warn">${safe(warning.text)}，请核对</span>${canEdit ? ` <button class="text-button" type="button" data-ledger-open="${safe(group.key)}" data-ledger-evidence-id="${safe(warning.evidenceId || "")}" data-month="${safe(warning.month)}">${warning.confirmed ? "更正" : "去核对"}</button>` : ""}`).join("；")}${project.sealedAt ? " · 已封存，请先开启更正版本" : ""}` : ""}</small></div>
        <div class="ledger-strip" role="group" aria-label="${safe(group.label)} 各月">${strip(group)}</div>
        <div class="ledger-group__status">${status}</div>
        <div class="ledger-group__actions">${canAdd ? `<button class="text-button" type="button" data-ledger-open="${safe(group.key)}" data-ledger-mode="upload">上传资料</button><button class="text-button" type="button" data-ledger-open="${safe(group.key)}">${group.candidates.length ? (contributorOnly ? "查看提交" : "核对确认") : "手动补录"}</button>${canEdit ? `<button class="text-button" type="button" data-ledger-open="${safe(group.key)}" data-ledger-mode="finding">记录异常</button>` : ""}` : `<button class="text-button" type="button" data-ledger-open="${safe(group.key)}">查看</button>`}</div></li>`;
    }).join("");
    return `<section class="ledger" data-ledger aria-label="本年度数据总账">
      <div class="ledger__head"><div><h2>${contributorOnly ? "我负责的材料" : "本年度数据"}</h2><p class="ledger__headline">${safe(headline)}</p></div>
        <div class="ledger__legend">${contributorOnly ? `<span class="ledger-cell is-used"></span>已确认<span class="ledger-cell is-pending"></span>待协调人确认<span class="ledger-cell is-unassigned"></span>未分配给我` : `<span class="ledger-cell is-used"></span>已用于本年度<span class="ledger-cell is-pending"></span>待你确认<span class="ledger-cell is-free"></span>已确认未用`}<span class="ledger-cell is-missing"></span>缺<span class="ledger-cell is-none"></span>无单据（前体按单据计）</div></div>
      ${legacyFindings.length ? `<p class="ledger__note">有 ${legacyFindings.length} 条历史异常未记录具体前体或外协工序，无法安全归到某一行；请对照原件在对应行重新登记，旧记录仍保留供核查。</p>` : ""}
      <ul class="ledger__groups">${rows}</ul>
      ${(data.usage?.voidedFacts || []).some((item) => item.projectId === project.id) ? `<details class="ledger-voided"><summary>已作废的数值记录</summary><ul>${data.usage.voidedFacts.filter((item) => item.projectId === project.id).map((item) => `<li>${safe(item.filename)} · ${safe(customerItemLabel(item.dataItemCode))} · ${safe(item.rawValue)} ${safe(item.rawUnit)}（${safe(item.periodStart)} 至 ${safe(item.periodEnd)}）· ${safe(item.voidedBy)} 作废：${safe(item.reason)}${customerFactVersionHistory(item.factId, data.usage?.factVersions)}</li>`).join("")}</ul></details>` : ""}
      <p class="ledger__note">${project.sealedAt ? "点任一格可查看原件和已确认的数据。" : contributorOnly ? "这里只显示分配给你的材料和季度；灰色月份未分配给你，不代表企业全年缺数据。点任一格或“上传资料 / 手动补录”，对照原件上传或填写；提交后由企业管理员或项目协调人确认。" : `点任一格或“上传资料 / 手动补录”，在右侧对照原件处理；确认后直接用于 ${safe(project.year)} 年度 CBAM 核算。补录须对应已上传的原件。`}</p></section>
      <aside class="ledger-panel" data-ledger-panel hidden aria-label="对照原件处理"></aside>`;
  }
  const customerMonthRanges = (months) => {
    const parts = [];
    for (let i = 0; i < months.length; i += 1) {
      let j = i;
      while (j + 1 < months.length && months[j + 1] === months[j] + 1) j += 1;
      parts.push(i === j ? `${months[i]} 月` : `${months[i]}–${months[j]} 月`);
      i = j;
    }
    return parts.join("、");
  };
  function customerFactVersionHistory(factId, versions = []) {
    const items = (versions || []).filter((item) => item.factId === factId).sort((a, b) => a.revision - b.revision);
    return items.length > 1 ? `<details class="uf-version-history"><summary>查看 ${items.length} 个历史版本</summary><ol>${items.map((item) => `<li>第 ${safe(item.revision)} 版 · ${safe(item.rawValue)} ${safe(item.rawUnit)} · ${safe(item.periodStart)} 至 ${safe(item.periodEnd)}${item.origin === "MANUAL" && item.enteredBy ? ` · ${safe(item.enteredBy)}${item.revision > 1 ? " 更正" : " 录入"}` : ""} · ${safe(item.confirmedBy)} 确认 · ${safe(item.filename)}${item.note ? ` · 原因：${safe(item.note)}` : ""}</li>`).join("")}</ol></details>` : "";
  }
  function customerFactCorrection(project, fact, canCorrect, versions = []) {
    const history = customerFactVersionHistory(fact.id, versions);
    if (!canCorrect || !fact.versionId) return `${history}${project.sealedAt ? `<small>年度已封存，需先开启更正版本。</small>` : ""}`;
    const units = customerDataItems[fact.dataItemCode]?.units || [];
    return `${history}<details class="uf-correction"><summary>更正或作废</summary>
      <form data-fact-correction data-project-id="${safe(project.id)}" data-fact-id="${safe(fact.id)}" data-version-id="${safe(fact.versionId)}">
        <p>对照原件修改；保存后旧版本仍可追溯。若这条数据根本不应存在，请填原因后作废。</p>
        <label>数值<input name="value" inputmode="decimal" value="${safe(fact.rawValue)}" required></label>
        <label>单位<select name="unit" required>${units.map(([key, label]) => `<option value="${safe(key)}" ${key === fact.rawUnit || key.replace("3", "³") === fact.rawUnit ? "selected" : ""}>${safe(label)}</option>`).join("")}</select></label>
        <label>起始日期<input name="periodStart" type="date" value="${safe(fact.periodStart)}" required></label>
        <label>截止日期<input name="periodEnd" type="date" value="${safe(fact.periodEnd)}" required></label>
        <label class="uf-correction__reason">原因<textarea name="reason" minlength="2" maxlength="500" required placeholder="说明为什么更正或作废，供后续核查"></textarea></label>
        <div class="uf-correction__actions"><button class="button button--secondary button--sm" type="submit">保存更正</button><button class="text-button" type="button" data-fact-void>作废这条数据</button></div><p role="status"></p>
      </form></details>`;
  }
  // Precursor documents (purchase, receipt, issue slips) are one row per document, not per month.
  function customerPrecursorCard(data, project, file, request) {
    const records = (data.records || []).filter((record) => record.projectId === project.id);
    const item = customerDataItems.PRECURSOR_T;
    const bases = item.evidence[file.declaredDocumentType] || ["PURCHASED_QUANTITY", "RECEIVED_QUANTITY", "ISSUED_QUANTITY"];
    const roles = data.user?.roles || [];
    const canConfirm = !project.sealedAt && roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canEnter = !project.sealedAt && (canConfirm || roles.includes("customer_contrib"));
    const optionsBy = Object.fromEntries(bases.map((basis) => [basis, customerPrecursorOptions(records, project.id, request.facilityId, basis)]));
    const choiceOf = (entry) => entry.precursor ? JSON.stringify({ productRecordId: entry.outputBasis === "ISSUED_QUANTITY" ? entry.productRecordId || null : null,
      precursor: { cnCode: entry.precursor.cnCode, sourcing: entry.precursor.sourcing, supplier: entry.precursor.supplier || "", country: entry.precursor.country || "", producer: entry.precursor.producer || "" } }) : "";
    const basis = (data.usage?.candidates || []).find((entry) => entry.evidenceId === file.id)?.outputBasis || bases[0];
    const select = (current) => `<select data-uf-precursor ${canEnter ? "" : "disabled"}><option value="">请选择</option>${(optionsBy[basis] || []).map((option) => `<option value="${safe(option.value)}" ${option.value === current ? "selected" : ""}>${safe(option.label)}</option>`).join("")}</select>`;
    const byDate = (a, b) => String(a.periodStart).localeCompare(String(b.periodStart));
    const pending = (data.usage?.candidates || []).filter((entry) => entry.evidenceId === file.id).sort(byDate);
    const done = (data.usage?.facts || []).filter((entry) => entry.evidenceId === file.id).sort(byDate);
    const row = (entry) => `<tr class="uf-row" data-uf-row data-kind="precursor" data-candidate-id="${safe(entry?.id || "")}" data-revision="${safe(entry?.revision ?? "")}" data-read="${safe(entry?.rawValue || "")}" data-read-date="${safe(entry?.periodStart || "")}" data-label="${safe(entry?.documentRef || "新单据")}">
      <td data-label="日期"><input type="date" data-uf-date value="${safe(entry?.periodStart || "")}" min="${safe(project.year)}-01-01" max="${safe(project.year)}-12-31" ${canEnter ? "" : "disabled"}></td>
      <td data-label="单据号"><input data-uf-docref maxlength="60" value="${safe(entry?.documentRef || "")}" placeholder="原件上的单据号" ${canEnter && !entry ? "" : entry ? "readonly" : "disabled"}></td>
      <td data-label="前体">${select(entry ? choiceOf(entry) : "")}</td>
      <td data-label="数量"><input data-uf-value inputmode="decimal" value="${safe(entry?.rawValue || "")}" placeholder="对照原件填写" ${canEnter ? "" : "disabled"}>${entry ? `<small class="uf-source">${entry.origin === "MANUAL" ? `${safe(entry.enteredBy || "")} 录入，待确认` : `Agent 读出${entry.sourceLocators?.quantity ? ` · 第 ${safe(entry.sourceLocators.quantity.line)} 行「${safe(entry.sourceLocators.quantity.quote)}」` : ""}`}</small>` : ""}</td></tr>`;
    const doneRows = done.map((fact) => `<tr class="uf-row is-done"><td data-label="日期">${safe(fact.periodStart)}</td><td data-label="单据号">${safe(fact.documentRef || "")}</td><td data-label="前体">${safe(fact.precursor ? customerPrecursorLabel(fact.precursor) : "")}</td>
      <td data-label="数量"><strong>${safe(Number(String(fact.rawValue).replace(/,/g, "")).toLocaleString("zh-CN", { maximumFractionDigits: 20 }))}</strong> ${safe(customerUnitText(fact.rawUnit))}<small class="uf-source">✓ ${safe(fact.confirmedBy)} 已确认${fact.revision > 1 ? ` · 第 ${safe(fact.revision)} 版（${safe(fact.correctionReason || "已更正")}）` : ""}</small>${customerFactCorrection(project, fact, canConfirm, data.usage?.factVersions)}</td></tr>`).join("");
    const who = data.user?.name || "你";
    return `<details class="uf-card${/^(image\/|application\/pdf)/.test(file.mediaType || "") ? "" : " uf-card--sheet"}" data-uf-card data-evidence-id="${safe(file.id)}" data-project-id="${safe(project.id)}" data-media="${safe(file.mediaType || "")}" data-filename="${safe(file.filename)}" data-options="${safe(JSON.stringify(optionsBy))}" open>
      <summary class="uf-card__head"><div><strong>${safe(request.title || "前体单据")}</strong><small>${safe(file.filename)}</small></div>${pending.length ? statusChip(`读出 ${pending.length} 条待确认`, "warn") : statusChip(`已确认 ${done.length} 张单据`, "")}</summary>
      <div class="uf-card__body"><div class="uf-original" data-uf-original><p class="muted">正在打开原件…</p></div>
        <div class="uf-values"><div class="uf-shared">
          <label>单据口径（整份一次）<select data-uf-basis data-uf-precursor-basis ${canEnter ? "" : "disabled"}>${bases.map((key) => `<option value="${key}" ${key === basis ? "selected" : ""}>${safe(customerBasisLabels[key])}</option>`).join("")}</select></label>
          <label>单位<select data-uf-unit ${canEnter ? "" : "disabled"}>${item.units.map(([key, label]) => `<option value="${safe(key)}">${safe(label)}</option>`).join("")}</select></label></div>
          <table class="uf-table uf-table--docs"><thead><tr><th>日期</th><th>单据号</th><th>前体</th><th>数量</th></tr></thead>
            <tbody>${pending.map(row).join("")}${doneRows}${canEnter ? row(null) : ""}</tbody></table>
          ${canEnter ? `<button class="text-button" type="button" data-uf-add-row>＋ 再加一张单据</button>
          <p class="uf-hint">一张单据一行；前体从产品已登记的前体中选择。空着的行不会提交。</p>
          <div class="uf-actions">${canConfirm ? `<button class="button button--primary" type="button" data-uf-submit="confirm">以 ${safe(who)} 的名义确认并用于 ${safe(project.year)} 年度</button>` : `<button class="button button--primary" type="button" data-uf-submit="enter">提交给协调人确认</button>`}<p class="uf-result" role="status" data-uf-result></p></div>` : ""}
        </div></div></details>`;
  }

  // The panel beside the ledger: the group's files as tabs, the chosen file's original and
  // values, and an upload for the quarter that has no file yet.
  function customerLedgerPanel(data, project, key, { month = null, evidenceId = null, mode = null } = {}) {
    const records = (data.records || []).filter((record) => record.projectId === project.id);
    const state = (data.cbam || []).find((item) => item.projectId === project.id);
    const group = customerLedgerGroups(data, project, records, state).find((entry) => entry.key === key);
    if (!group) return "";
    const year = String(project.year);
    const requests = records.filter((record) => record.kind === "material_request" && record.facilityId === group.facilityId && record.dataItemCode === group.item);
    const evidence = data.evidence || [];
    const replaced = new Set(evidence.map((item) => item.supersedesEvidenceId).filter(Boolean));
    const periodOf = (file) => requests.find((request) => request.id === file.materialRequestId)?.period;
    const ours = evidence.filter((item) => requests.some((request) => request.id === item.materialRequestId) && !replaced.has(item.id))
      .sort((a, b) => String(periodOf(a)).localeCompare(String(periodOf(b))));
    const files = ours.filter((item) => item.scanStatus === "CLEAN");
    // Still being checked or read: said plainly, so an upload does not seem to vanish.
    const reading = new Map((data.usage?.extractions || []).map((item) => [item.evidenceId, item.status]));
    const busy = ours.filter((item) => item.scanStatus !== "CLEAN" || ["QUEUED", "RUNNING"].includes(reading.get(item.id)));
    const pendingFile = files.find((file) => group.candidates.some((candidate) => candidate.evidenceId === file.id));
    // Opened without a month: the file waiting for confirmation, else the first missing month's quarter.
    const focusMonth = month || (group.byDocument || evidenceId || pendingFile ? null : group.missing[0] || null);
    const quarter = focusMonth ? `${year}-Q${Math.ceil(Number(focusMonth) / 3)}` : null;
    const chosen = files.find((file) => file.id === evidenceId)
      || (quarter ? files.find((file) => periodOf(file) === quarter) : pendingFile || files[files.length - 1]);
    const roles = data.user?.roles || [];
    const planState = (data.monitoringPlan || []).find((item) => item.projectId === project.id);
    const signedPlan = planState?.signed?.current ? planState.signed : null;
    const findingControls = (signedPlan?.content?.sections.find((section) => section.id === "controls")?.items || [])
      .filter((item) => item.facilityId === group.facilityId && ["REVIEW", "CORRECTION"].includes(item.code)
        && item.applicability === "APPLICABLE" && item.reviewed);
    // A month belongs to its quarter's plan (or the year's); never to another quarter's.
    const target = quarter ? requests.find((request) => request.period === quarter) || requests.find((request) => request.period === year)
      : (chosen && requests.find((request) => request.id === chosen.materialRequestId)) || requests.find((request) => !files.some((file) => file.materialRequestId === request.id)) || requests[0];
    const canPlan = !project.sealedAt && roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const quarterNo = quarter ? Number(quarter.slice(-1)) : null;
    const canAdd = !project.sealedAt && roles.some((role) => ["customer_admin", "customer_owner", "customer_contrib"].includes(role));
    const showUpload = canAdd && target && (mode === "upload" || !chosen || (quarter && !files.some((file) => periodOf(file) === quarter)));
    const busyNote = busy.length ? `<p class="ledger-busy">${busy.map((file) => `「${safe(file.filename)}」${file.scanStatus !== "CLEAN" ? "正在安全检查" : "Agent 正在读取"}`).join("；")}，完成后会出现在这里，读出的数值等你核对。</p>` : "";
    const upload = showUpload ? `<form class="ledger-upload" data-ledger-upload-form data-request-id="${safe(target.id)}">
        <strong>${files.some((file) => file.materialRequestId === target.id) ? "再传一份原件" : "上传原件"} · ${safe(target.title || target.period)}</strong><small>上传后 Agent 会读出数值，读不出的在这里对照原件填写。补录须对应已上传的原件。</small>
        <div class="ledger-upload__row">${(() => {
          // The same kinds the upload form asks for, so the upload is not refused out of sight.
          const kinds = customerFilingTypes(group.item);
          return kinds.length > 1 ? `<label>资料种类<select name="kind" data-ledger-kind data-kinds="${safe(kinds.join(","))}"></select></label>` : "";
        })()}<label class="file-pick"><input type="file" name="file" accept=".pdf,.png,.jpg,.jpeg,.xlsx,.xls,.csv" data-file-pick><span class="button button--secondary button--sm">选择原件</span><span class="file-pick__name" data-file-pick-name>未选择文件</span></label><button class="button button--primary button--sm" type="submit">上传</button></div><p role="status" data-ledger-upload-status></p></form>`
      : quarter && !target && canAdd ? `<div class="ledger-upload"><strong>${safe(quarter)} 还没有这项数据的材料计划</strong><small>先建立这个季度的材料计划，再上传原件；Agent 读出数值后在这里核对。</small>
          ${canPlan ? `<div class="ledger-upload__row"><button class="button button--primary button--sm" type="button" data-ledger-plan data-facility="${safe(group.facilityId)}" data-item="${safe(group.item)}" data-quarter="${quarterNo}">建立 ${safe(quarter)} 材料计划</button></div>` : "<small>请联系企业管理员或项目协调人建立。</small>"}<p role="status" data-ledger-upload-status></p></div>`
      : !chosen && canPlan ? `<div class="ledger-upload"><strong>还没有这项数据的材料计划</strong><small>先建立${group.annual ? "本年度" : "对应季度"}计划，再上传原件。</small>
          <button class="button button--primary button--sm" type="button" data-ledger-plan data-facility="${safe(group.facilityId)}" data-item="${safe(group.item)}" data-quarter="1">建立${group.annual ? "本年度" : "一季度"}材料计划</button><p role="status" data-ledger-upload-status></p></div>`
        : !chosen ? `<p class="muted">${project.sealedAt ? "本年度已封存，只能查看已有的数据。" : "还没有这项数据的材料计划，请联系企业管理员或项目协调人建立。"}</p>` : "";
    const tabs = files.length > 1 ? `<div class="ledger-panel__tabs" role="tablist">${files.map((file) => {
      const request = requests.find((entry) => entry.id === file.materialRequestId);
      const waiting = group.candidates.filter((candidate) => candidate.evidenceId === file.id).length;
      return `<button type="button" role="tab" class="${file.id === chosen?.id ? "is-on" : ""}" aria-selected="${file.id === chosen?.id}" data-ledger-file="${safe(file.id)}">${safe(request?.period || "")}${group.missing.some((m) => `${year}-Q${Math.ceil(m / 3)}` === request?.period) ? " · 有缺" : ""}${waiting ? ` · 待确认 ${waiting}` : ""}<small>${safe(file.filename)}</small></button>`;
    }).join("")}</div>` : "";
    let body = "";
    if (chosen) {
      const request = requests.find((entry) => entry.id === chosen.materialRequestId) || {};
      body = LEDGER_MONTHLY.has(group.item) && /^\d{4}-Q[1-4]$/.test(String(request.period)) ? customerUsageFileCards(data, project, { only: chosen.id, focusProduct: group.productId }).html
        : group.item === "PRECURSOR_T" ? customerPrecursorCard(data, project, chosen, request)
          : `<div class="uf-card ledger-panel__legacy" data-uf-card data-evidence-id="${safe(chosen.id)}" data-media="${safe(chosen.mediaType || "")}" data-filename="${safe(chosen.filename)}" open>
              <div class="uf-card__body"><div class="uf-original" data-uf-original><p class="muted">正在打开原件…</p></div>
                <div class="uf-values">${customerUsageSection(data, project, { facts: false, only: chosen.id })}</div></div></div>`;
    }
    const findingSources = [
      `<option value="GAP">缺口：尚无可确认原件或数值</option>`,
      ...group.candidates.map((item) => `<option value="CANDIDATE:${safe(item.id)}" data-product-id="${safe(item.productRecordId || "")}">待核对 · ${safe(item.filename)} · ${safe(item.rawValue)} ${safe(item.rawUnit)}</option>`),
      ...group.facts.map((item) => `<option value="FACT_VERSION:${safe(item.versionId)}" data-product-id="${safe(item.productRecordId || "")}">已确认第 ${safe(item.revision)} 版 · ${safe(item.filename)} · ${safe(item.rawValue)} ${safe(item.rawUnit)}</option>`),
    ].join("");
    const start = month ? `${year}-${String(month).padStart(2, "0")}-01` : `${year}-01-01`;
    const end = month ? new Date(Date.UTC(Number(year), Number(month), 0)).toISOString().slice(0, 10) : `${year}-12-31`;
    const precursorKey = group.precursor ? JSON.stringify([group.precursor.cnCode, group.precursor.sourcing,
      (group.precursor.supplier || "").toLowerCase(), (group.precursor.country || "").toLowerCase(), (group.precursor.producer || "").toLowerCase()]) : null;
    const stepKey = group.step ? JSON.stringify([group.step.step, group.step.contractor.toLowerCase()]) : null;
    const findings = (planState?.findings || []).filter((item) => item.facilityRecordId === group.facilityId && item.dataItemCode === group.item
      && (group.item === "PRECURSOR_T" || (item.productRecordId || null) === (group.productId || null))
      && (item.precursorKey || null) === precursorKey && (item.stepKey || null) === stepKey);
    const findingRow = (item) => {
      const voided = (data.usage?.voidedFacts || []).find((entry) => entry.factId === item.sourceFactId && entry.projectId === project.id);
      const eligible = group.facts.filter((fact) => (fact.productRecordId || null) === (item.productRecordId || null)
        && new Date(fact.confirmedAt) >= new Date(item.registeredAt)
        && fact.periodStart <= item.periodStart && fact.periodEnd >= item.periodEnd
        && (item.sourceKind === "GAP" || item.sourceKind === "CANDIDATE" && fact.sourceCandidateId === item.candidateId
          || item.sourceKind === "FACT_VERSION" && fact.id === item.sourceFactId && fact.revision > item.originalRevision));
      const outcome = { GAP: "FILLED", CANDIDATE: "CONFIRMED", FACT_VERSION: "CORRECTED" }[item.sourceKind];
      const resolution = item.resolution;
      const outcomeLabel = { FILLED: "缺口已补齐", CONFIRMED: "候选已确认", CORRECTED: "数值已更正", UNCHANGED: "核对后维持原值", VOIDED: "错误数值已作废" };
      const state = resolution ? `<small>处理结论：${safe(outcomeLabel[resolution.outcome])} · ${safe(resolution.verifiedBy)} 具名核对${resolution.resolvedFactVersionId ? ` · 采用 ${safe(resolution.resolvedValue)} ${safe(resolution.resolvedUnit)}（${safe(resolution.resolvedConfirmedBy)} 确认）` : ""}${resolution.current === false ? " · 此后数值再次变化，请登记新问题重新评估" : ""}<br>处理：${safe(resolution.actionTaken)}<br>验证：${safe(resolution.verificationNote)}${resolution.samePersonReason ? `<br>同一人复核原因：${safe(resolution.samePersonReason)}` : ""}</small>` : "";
      const choices = eligible.map((fact) => `<option value="${safe(fact.versionId)}">第 ${safe(fact.revision)} 版 · ${safe(fact.value)} ${safe(fact.unit)} · ${safe(fact.confirmedBy)}</option>`).join("");
      const samePerson = Boolean(item.registeredByUserId && item.registeredByUserId === data.user?.id);
      const form = !resolution && canPlan && (choices || item.sourceKind === "FACT_VERSION") ? `<details ${voided ? "open" : ""}><summary>登记处理与核对结论</summary><form data-control-finding-resolve="${safe(project.id)}" data-finding-id="${safe(item.id)}" data-same-person="${samePerson ? "1" : "0"}">
        ${!voided && item.sourceKind === "FACT_VERSION" && !choices ? '<p class="muted">尚无更正版本。若原值有误，请先在数值旁点击“更正”或“作废”；核对后认为原值正确，可选“维持原值”。</p>' : ""}
        <label>处理结论<select name="outcome" required>${voided ? '<option value="VOIDED">错误数值已作废</option>' : `${choices ? `<option value="${outcome}">${safe(outcomeLabel[outcome])}</option>` : ""}${item.sourceKind === "FACT_VERSION" ? '<option value="UNCHANGED">核对后维持原值</option>' : ""}`}</select></label>
        <label>确认后的数值版本<select name="factVersionId"><option value="">选择版本；维持原值时可留空</option>${choices}</select></label>
        <label>实际处理动作<textarea name="actionTaken" minlength="8" maxlength="1000" rows="2" required>${voided ? safe(`作废错误数值：${voided.reason}`) : ""}</textarea></label>
        <label>复核方法与结论<textarea name="verificationNote" minlength="8" maxlength="1000" rows="2" required></textarea></label>
        <label ${samePerson ? "" : "hidden"}>由登记人自行核对的原因<input name="samePersonReason" minlength="8" maxlength="500" ${samePerson ? "required" : ""} placeholder="请说明为何无法由另一人复核"></label>
        <button class="button button--secondary button--sm" type="submit">具名确认处理结果</button><p role="status"></p>
      </form></details>` : !resolution ? "<small>等待补齐或确认相应数值；处理结论尚未登记。</small>" : "";
      const productName = item.productRecordId && records.find((record) => record.id === item.productRecordId)?.name;
      return `<li><strong>计划第 ${safe(item.planRevision)} 版 · ${safe(item.periodStart)} 至 ${safe(item.periodEnd)}</strong>：${safe(item.description)}<br><small>${safe(item.registeredBy)} 登记${item.productRecordId ? ` · 产品 ${safe(productName || item.productRecordId)}` : ""} · ${safe(item.filename || "缺口，无原件")}${item.factVersionId || item.candidateId ? ` · ${item.candidateId ? "原读数" : "原值"} ${safe(item.originalValue)} ${safe(item.originalUnit)}${item.originalConfirmedBy ? `（${safe(item.originalConfirmedBy)} 确认）` : "（待确认）"}${item.latestVersionId && item.latestVersionId !== item.factVersionId ? `；目前第 ${safe(item.latestRevision)} 版 ${safe(item.latestValue)} ${safe(item.latestUnit)}（${safe(item.latestConfirmedBy)} 确认）` : item.factVersionId ? "；尚无更正版本" : "；尚未形成确认数值"}` : "；后续数据需再核对"}</small>${state}${form}</li>`;
    };
    const findingPanel = `<details class="ledger-finding" ${mode === "finding" ? "open" : ""}>
      <summary>本设施该数据项的异常与缺口${findings.length ? ` · ${findings.length} 条` : ""}</summary>
      <p class="muted">登记的问题会固定在已签收的监测计划版本。登记本身不表示已完成复核或纠正；补齐或更正数值后仍需具名核对。</p>
      ${findings.length ? `<ul>${findings.map(findingRow).join("")}</ul>` : ""}
      ${canPlan && findingControls.length ? `<form data-control-finding="${safe(project.id)}" data-plan-id="${safe(signedPlan.id)}" data-facility-id="${safe(group.facilityId)}" data-product-id="${safe(group.productId || "")}" data-item-code="${safe(group.item)}" data-precursor-key="${safe(precursorKey || "")}" data-step-key="${safe(stepKey || "")}">
        <label>对应监测控制<select name="controlKey" required>${findingControls.map((item) => `<option value="${safe(item.key)}">${safe(item.title)}</option>`).join("")}</select></label>
        <label>问题来源<select name="sourceRef" required>${findingSources}</select></label>
        <label>覆盖开始<input name="periodStart" type="date" value="${start}" required></label>
        <label>覆盖结束<input name="periodEnd" type="date" value="${end}" required></label>
        <label>发现的问题及拟采取的动作<textarea name="description" minlength="8" maxlength="1000" rows="3" required placeholder="例如：6 月燃气账单缺失，需向设备管理员索取原件并复核计量期间"></textarea></label>
        <button class="button button--secondary button--sm" type="submit">具名登记，交由项目核对</button><p role="status"></p>
      </form>` : `<p class="muted">监测计划签收且本设施相关控制项确认适用后，可以在这里登记。</p>`}</details>`;
    const status = group.done ? (group.byDocument ? `已确认 ${group.used.length} 张单据` : "已齐") : [group.candidates.length ? `待确认 ${group.candidates.length} 条` : "", group.missing.length ? `缺 ${group.missing.length === 12 ? "全年" : customerMonthRanges(group.missing)}` : ""].filter(Boolean).join(" · ");
    return `<div class="ledger-panel__backdrop" data-ledger-close></div><div class="ledger-panel__sheet" role="dialog" aria-modal="true" aria-label="${safe(group.label)}">
      <header class="ledger-panel__head"><div><small>本年度数据 · 对照原件处理</small><strong>${safe(group.label)}</strong><span class="${group.done ? "is-done" : ""}">${safe(status)}</span>${group.warnings.length ? `<em class="ledger-warn">${safe(group.warnings.map((warning) => warning.text).join("；"))}，请核对</em>` : ""}</div><button type="button" class="rt-close" data-ledger-close aria-label="关闭">×</button></header>
      <div class="ledger-panel__body">${tabs}${busyNote}${upload}${body}${findingPanel}</div></div>`;
  }

  function customerCbamInputs(data, project, records, view = "data") {
    const state = (data.cbam || []).find((item) => item.projectId === project?.id);
    if (!state) return "";
    const canEdit = !project.sealedAt && data.user?.roles?.some((role) => ["customer_admin", "customer_owner"].includes(role)) && ["SETUP_DRAFT", "ACTIVE"].includes(project.status);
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
      <td data-label="CBAM 使用">${chip}</td><td data-label="操作"><div class="customer-usage__actions">${canEdit ? actions : ""}<button class="text-button" type="button" data-customer-detail="fact:${safe(item.factId || item.id)}">出处</button></div></td></tr>`;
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
      const summary = used.length ? `已选用合计 ${fmt(total)} ${safe(customerUnitText(unit))}${customerDataItems[entries[0].item.dataItemCode]?.annual ? "" : `（${byQuarter.map((value, i) => `Q${i + 1} ${fmt(value)}`).join(" · ")}）`}` : "尚未选用";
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
    const defaultsOnly = records.some((item) => item.kind === "product" && item.cbamMethod === "EU_DEFAULT")
      && records.filter((item) => item.kind === "product" && item.origin !== "RESALE").every((item) => item.cbamMethod === "EU_DEFAULT");
    const hint = state.methodConfirmationRequired ? "核算方法、原产国或申报数量已变化；请先到“产品与 CN 编码”重新具名确认年度范围。" : defaultsOnly && !state.bindings.length ? "全默认值按具名确认的产品、原产国与申报数量锁定快照；无需设施实测用量。" : !state.bindings.length ? "先选择要用于本年度 CBAM 的数据。" : state.blockers?.includes("PERIOD_MISMATCH") ? "前体与产量覆盖的季度不一致，见下方。" : state.blockers?.includes("MIXED_OUTPUT_BASIS") ? "同一产品混用了不同产量口径，请只保留一种。" : state.blockers?.includes("VERIFICATION_OUTDATED") ? "供应商声明的核查报告已更正，请重新确认后再锁定。" : state.blockers?.includes("OVERLAPPING_SUPPLIER_VALUES") ? "同一前体有多个期间重叠的供应商数值，请只保留一个。" : state.blockers?.includes("ALLOCATION_OUTDATED") ? "外协分摊依据的用能记录已被更正，请重新录入。" : state.blockers?.includes("OUTSOURCED_TOTALS_DIFFER") ? "同一外协账单的期间、总量或分摊依据不一致，请核对。" : state.blockers?.includes("OUTSOURCED_OVER_ALLOCATED") ? "各产品分摊量合计超过外协厂总量，请核对。" : state.blockers?.length ? "同 CN 码的产品须分别列出前体后才能锁定。" : !state.ready ? "有数据已更正，或设施与产品的关系已变化，处理后才能锁定。"
      : state.snapshots[0]?.current ? "当前输入与最新快照一致。" : "输入已变化，可锁定新的快照。";
    const snapshots = state.snapshots.map((item) => `<li><strong>快照 ${safe(item.revision)}</strong> · ${safe(item.inputs.length)} 条数据 · ${safe(item.createdBy)} · ${safe(String(item.createdAt).slice(0, 10))} · ${item.current ? "与当前输入一致" : "旧输入，内容保持不变"}<br><small>校验码 ${safe(item.sha256.slice(0, 16))}…</small></li>`).join("");
    const current = state.snapshots[0];
    const fuelRows = records.filter((record) => record.kind === "facility" && links.some((link) => link.facilityId === record.id)).map((record) => {
      const none = record.noFuelYear === project.year;
      const recorded = facts.some((fact) => fact.facilityRecordId === record.id && customerDataItems[fact.dataItemCode]?.fuel);
      const action = !canEdit || (recorded && !none) ? "" : `<button class="text-button" type="button" data-cbam-nofuel="${safe(record.id)}" data-state="${none ? "withdraw" : "declare"}">${none ? "撤回声明" : "声明厂内无燃料燃烧"}</button>`;
      return `<li>${safe(record.name)}：${none ? "已声明本年度厂内无燃料燃烧" : recorded ? "已有燃料数据" : "未说明"} ${action}</li>`;
    }).join("");
    const estimateView = customerEstimate(state, current, canEdit, facilities, fuelRows);
    const actualGoods = records.some((record) => record.kind === "product" && record.cbamMethod === "ACTUAL");
    const mixedGoods = records.some((record) => record.kind === "product" && record.cbamMethod === "MIXED");
    const supplierHint = `只有附第三方核查报告的声明可用于核算。${actualGoods ? "全实际值产品缺少时不能计算。" : ""}${mixedGoods ? "混合方法产品缺少时采用欧盟默认值。" : ""}`;
    // The results and cost tabs show the estimate itself: each product's embedded emissions and certificate cost.
    if (view === "results") return realResultsView(customerPortalData, project, state, estimateView);
    if (view === "cost") return realCostView(customerPortalData, project, state);
    const bindable = canEdit ? facts.filter((fact) => !bound.has(fact.id) && isLinked(fact) && !customerUnverified(fact)) : [];
    const bindBatch = bindable.length > 1 ? `<div class="batch-bar"><button class="button button--primary" type="button" data-cbam-bind-all="${safe(JSON.stringify(bindable.map((fact) => [fact.id, fact.versionId])))}">全部用于 ${safe(project.year)} CBAM（${bindable.length} 条已确认数据）</button></div>` : "";
    const ledger = customerLedger(data, project, records, state, canEdit);
    const detail = groupRows ? `${bindBatch}${usageFilters}<section class="ds-table shared-list shared-list--assets customer-usage" aria-label="CBAM 数据输入"><table><thead><tr><th>数据</th><th>设施</th><th>CBAM 使用</th><th></th></tr></thead><tbody>${groupRows}</tbody></table></section>` : "";
    // Every value with its version and actions (remove, switch to a correction), folded under the ledger.
    const table = `${ledger}${detail ? `<details class="ledger-details"><summary>全部数据明细 · ${safe(facts.length)} 条（移除、改用更正版本、查看出处）</summary>${detail}</details>` : ""}`;
    // Fuel is declared per facility, before or without any confirmed data.
    if (!ledger && !detail && !snapshots && !defaultsOnly) return fuelRows ? `<p class="workbench-quiet">尚无已确认的季度数据。上传的资料由 Agent 读出数值，经具名确认后列在这里。</p>
      <section class="customer-portal__panel customer-cbam-snapshot" aria-labelledby="customerFuelTitle"><h2 id="customerFuelTitle">厂内燃料</h2>
      <p>有燃料燃烧（锅炉、烘干、发电机、火焰切割等）就上传账单或台账；没有的，由企业管理员具名声明。</p><ul>${fuelRows}</ul></section>` : "";
    return `${table}<section class="customer-portal__panel customer-cbam-snapshot" aria-labelledby="customerCbamSnapshotTitle"><div class="customer-master__head"><h2 id="customerCbamSnapshotTitle">输入快照</h2>${lock}</div>
      <p>${hint}快照固定数据版本、产品、设施与生产关系，供后续核算使用；之后的更正不会改变旧快照。快照不是排放结果。</p>${periodPanel}${coverage ? `<ul>${coverage}</ul>` : ""}${precursorUse ? `<h3>前体数量</h3><p>只统计已选用于本年度的数据。采购、入库与领用分开列示，不相加；采购量不等于实际消耗量。</p><ul>${precursorUse}</ul><p>用于核算的口径：优先领用量，其次入库量，最后采购量。</p><ul>${precursorQuantity}</ul>` : ""}${supplierEmissions ? `<h3>供应商排放声明</h3><p>${supplierHint}</p><ul>${supplierEmissions}</ul>` : ""}${snapshots ? `<ul>${snapshots}</ul>` : ""}</section>${estimateView}`;
  }

  // One yearly scope workspace for customers and assigned staff. Callers supply
  // only their authorized data and actions; the section structure stays shared.
  function projectScopeWorkspace({ year, eyebrow = "年度范围", headline, description, status, statusTone = "", counts, notice = "", action = "", current = "products", tabAttribute, tabPrefix = "", content, includeChanges = true }) {
    const tabs = [["products", "产品与 CN 编码"], ["facilities", "设施与生产路线"], ...(includeChanges ? [["changes", "导入与变更记录"]] : [])];
    return `<section class="prod-page" aria-label="产品与设施"><section class="panel prod-scope-summary" aria-label="${safe(year)} 年度范围摘要">
      <div class="prod-scope-summary__lead"><div><small>${safe(eyebrow)} · ${safe(year)}</small><strong>${safe(headline)}</strong><span>${safe(description)}</span></div>${statusChip(status, statusTone)}</div>
      <dl class="prod-scope-summary__counts">${counts.map(([label, value]) => `<div><dt>${safe(label)}</dt><dd>${safe(value)}</dd></div>`).join("")}</dl>
      ${action}${notice}</section></section>
      <nav class="cbam-section-tabs" aria-label="产品与设施内部页面">${tabs.map(([id, label]) => `<button type="button" class="${current === id ? "is-active" : ""}" ${tabAttribute}="${safe(tabPrefix + id)}" aria-current="${current === id ? "page" : "false"}">${safe(label)}</button>`).join("")}</nav>
      <section class="prod-page" aria-label="${current === "products" ? "年度产品" : current === "facilities" ? "生产设施与路线" : "导入与变更"}">${content}</section>`;
  }

  function renderTenantCbamDetails(data, project, records, counts, productTab, dataTab) {
    const org = safe(data.tenant.name);
    const year = safe(project?.year || "待建立");
    const products = records.filter((record) => record.kind === "product");
    const facilities = records.filter((record) => record.kind === "facility");
    const links = records.filter((record) => record.kind === "production_link");
    const contributorOnly = (data.user?.roles || []).includes("customer_contrib")
      && !(data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const canEditScope = project && !project.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project.status)
      && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
    // What the scope confirmation says about the page as a whole.
    const scopeConfirmation = (data.scope?.states || []).find((item) => item.projectId === project?.id)?.confirmation;
    const scopeLabel = scopeConfirmation?.current ? [`第 ${scopeConfirmation.revision} 版已确认`, ""] : scopeConfirmation ? ["确认后有改动", "warn"] : ["范围草稿", "warn"];

    // The archive lists current records and their effective versions.
    const when = (value) => (value ? new Date(value).toLocaleDateString("zh-CN") : "");
    const scope = (data.scope?.states || []).find((item) => item.projectId === project?.id);
    const plan = (data.monitoringPlan || []).find((item) => item.projectId === project?.id);
    const cbam = (data.cbam || []).find((item) => item.projectId === project?.id);
    const verification = (data.verification || []).find((item) => item.projectId === project?.id)?.case;
    const verificationCurrent = verification && cbam?.snapshots?.[0]?.current
      && cbam.snapshots[0].id === verification.snapshotId && cbam?.estimate?.sha256 === verification.estimateSha256;
    const versions = project ? [
      ["年度范围", scope?.confirmation ? `第 ${scope.confirmation.revision} 版 · ${scope.confirmation.confirmedBy} ${when(scope.confirmation.confirmedAt)}${scope.confirmation.current ? "" : " · 已有改动，待重新确认"}` : "尚未确认", "products"],
      ["监测计划", plan?.signed ? `第 ${plan.signed.revision} 版已签收 · ${plan.signed.decidedBy}${plan.signed.current ? "" : " · 范围有改动，修订中"}` : plan?.published ? `第 ${plan.published.revision} 版 · ${{ PUBLISHED: "待签收", CHANGES_REQUESTED: "已要求修改" }[plan.published.status] || plan.published.status}` : "Lumino 起草中", "plan"],
      ["输入快照", cbam?.snapshots?.[0] ? `第 ${cbam.snapshots[0].revision} 版 · ${when(cbam.snapshots[0].createdAt)}${cbam.snapshots[0].current ? "" : " · 输入已变化"}` : "尚未锁定", "data-calculation"],
      ["内部测算", cbam?.estimate ? `已完成 · ${when(cbam.estimate.createdAt)}` : "尚未测算", "data-calculation"],
      ["专家复核", cbam?.review?.current ? `${cbam.review.decision === "APPROVED" ? "已签字" : "已退回"} · ${cbam.review.reviewer}` : cbam?.estimate ? "等待复核" : "—", "data-calculation"],
      ["交付包", cbam?.approvalReturn?.current ? `审批人 ${cbam.approvalReturn.returnedBy} 已退回 · 待补充` : cbam?.review?.current && cbam.review.decision === "APPROVED" ? (cbam.approval?.current ? `可下载 · 已由 ${cbam.approval.approvedBy} 批准` : "可下载 · 待审批人批准") : "专家签字后可下载", "cbam-deliverables"],
      ["第三方核查", verification ? !verificationCurrent ? `上一版（快照第 ${verification.snapshotRevision} 版）${verification.status === "CLOSED" ? `核查${{ VERIFIED: "通过", VERIFIED_WITH_COMMENTS: "通过（附意见）", NOT_VERIFIED: "未通过" }[verification.conclusion]}` : "核查进行中"}；本版待核查` : verification.status === "CLOSED" ? `结论：${{ VERIFIED: "通过", VERIFIED_WITH_COMMENTS: "通过（附意见）", NOT_VERIFIED: "未通过" }[verification.conclusion]} · 报告 ${verification.reportRef}` : `进行中 · ${verification.verifier}` : "尚未发起", "cbam-deliverables"],
    ] : [];
    document.querySelector('[data-customer-view-panel="annual"]').innerHTML = `<div class="cbam-work cbam-roadmap">
      ${realCbamSubpageHeader(`${org} / CBAM`, `${year} 年度项目档案`, `<div class="head-actions">${project && realIsEditor(data) && typeof customerNextYear === "function" && customerNextYear() === Number(project.year) + 1 ? `<button class="button button--secondary button--sm" type="button" data-customer-view="new-year">新建 ${Number(project.year) + 1} 年度 →</button>` : ""}${project ? statusChip(project.sealedAt ? `第 ${project.revision} 版 · 已封存` : `第 ${project.revision || 1} 版 · 进行中`, project.sealedAt ? "" : "warn") : statusChip("待建立", "warn")}</div>`)}
      <section class="annual-real">
        ${project ? realAnnualCards(data, project, versions)
          : systemStatePanel({ title: "尚未建立年度项目", reason: "先确认企业与年度，再进入 CBAM 项目。", primary: { label: "建立年度项目", attrs: 'data-customer-view="setup"' } })}
      </section></div>`;

    const pendingScope = (data.scope?.candidates || []).filter((item) => item.projectId === project?.id && item.status === "READY_FOR_REVIEW");
    const scopeAction = !contributorOnly && pendingScope.length ? `<button class="text-button" type="button" data-customer-tab="products:products" data-focus="#customerScopeTitle">${pendingScope.length} 条资料候选待核对 →</button>` : "";
    const scopeNotice = `${!contributorOnly && project?.status === "ACTIVE" && !project.sealedAt ? `<p class="prod-scope-summary__impact">已启动年度如需纠正产品、设施或生产路线，${realIsEditor(data) ? "请从清单修改并说明原因；保存后按影响重新确认范围及下游版本。" : "由企业管理员或项目负责人修订并重新确认受影响版本。"}有业务引用的产品不能直接删除。</p>` : ""}
      ${!contributorOnly && scopeConfirmation && !scopeConfirmation.current ? '<p class="prod-scope-summary__impact">范围已更改；请复核监测计划、材料任务及已锁定输入快照，正式计算与交付仍按现有版本门禁执行。</p>' : ""}`;
    const calculationCurrent = Boolean(cbam?.estimate && cbam.snapshots?.[0]?.current);
    const calculationState = contributorOnly ? "由项目负责人查看" : !cbam?.estimate ? "待核算" : !calculationCurrent ? "输入已变化，待重算"
      : cbam.review?.current && cbam.review.decision === "APPROVED" ? "专家已复核" : "内部测算，待复核";
    const productRows = products.map((record, index) => { const last12 = (data.export12m || []).find((item) => item.productId === record.id && item.projectId === project.id);
      const reason = (data.productScope || []).find((item) => item.projectId === project.id && item.productId === record.id && item.decision === "INCLUDED");
      const connected = record.cbamMethod === "EU_DEFAULT" || links.some((link) => link.productId === record.id);
      const productState = record.cbamMethod === "EU_DEFAULT" ? "默认值路径" : connected ? "已关联设施" : "待关联设施";
      const results = contributorOnly ? [] : realCurrentProductResults(cbam, record.id);
      const result = results.length === 1 ? results[0] : null;
      const quantityLabel = result?.method === "EU_DEFAULT" ? "申报数量" : "合格品产量";
      const resultDetail = results.length > 1 ? results.map((row) => `${facilities.find((facility) => facility.id === row.facilityRecordId)?.name || "设施待核对"}：${row.output === null ? "数量待确认" : `${realNumber(row.output, 2)} 吨${row.method === "EU_DEFAULT" ? "申报数量" : "合格品产量"}`}，${row.see === null ? "单位排放待计算" : `${realNumber(row.see, 3)} tCO₂e/t`}`).join("；")
        : result ? `${result.output === null ? "数量待确认" : `${quantityLabel} ${realNumber(result.output, 2)} 吨`}；${result.see === null ? "单位排放待计算" : `单位嵌入排放 ${realNumber(result.see, 3)} tCO₂e/t`}` : calculationCurrent ? "本版未计算该产品" : calculationState;
      return `<details class="prod-row"><summary><span class="prod-row__name"><small class="prod-row__index">P-${String(index + 1).padStart(2, "0")}</small><strong>${safe(record.name)}</strong>${record.variant ? `<small>${safe(record.variant)}</small>` : ""}</span>
        <span class="prod-row__cn">${safe(record.cnCode)}</span><span class="prod-row__cfg">${record.cbamMethod === "EU_DEFAULT" ? "无需生产设施" : links.filter((link) => link.productId === record.id).map((link) => facilities.find((facility) => facility.id === link.facilityId)?.name || "设施待核对").map(safe).join("、") || "设施待关联"}<small>${safe(productState)}</small></span>
        <span class="prod-row__metric">${result && Number.isFinite(result.output) ? `<strong>${realNumber(result.output, 2)} t</strong><small>${quantityLabel}</small>` : `<strong>—</strong><small>${results.length > 1 ? "按设施查看" : calculationCurrent && !result ? "本版未计算" : calculationState}</small>`}</span>
        <span class="prod-row__metric">${result && Number.isFinite(result.see) ? `<strong>${realNumber(result.see, 3)}</strong><small>tCO₂e/t · ${calculationState}</small>` : `<strong>—</strong><small>${results.length > 1 ? "按设施查看" : result?.issues?.length ? "数据待补齐" : calculationCurrent && !result ? "本版未计算" : calculationState}</small>`}</span>
        <span class="prod-row__scope">${statusChip("已列入本年", "")}<span class="prod-row__more">详情 <span aria-hidden="true">⌄</span></span></span></summary>
        <div class="prod-row__detail"><dl><div><dt>产品性质 / 同码区分</dt><dd>${record.origin === "RESALE" ? "外购转售" : "本厂生产"}${record.variant ? ` · ${safe(record.variant)}` : " · 未设置区分名称"}</dd></div><div><dt>本年度核算方法</dt><dd>${safe({ EU_DEFAULT: "全默认值", MIXED: "混合：成品实测＋前体默认", ACTUAL: "全实际值" }[record.cbamMethod] || "现有实际数据路径")}</dd></div><div><dt>原产国 / 申报数量</dt><dd>${safe(record.country || "待补充")}${record.quantityTonnes ? ` · ${safe(record.quantityTonnes)} 吨` : ""}</dd></div><div><dt>前体原材料</dt><dd>${(record.precursors || []).length ? record.precursors.map((item) => safe(`${item.sourcing === "OWN" ? "自产" : item.supplier || "外购"} · CN ${item.cnCode}`)).join("；") : record.cbamMethod === "EU_DEFAULT" || record.origin === "RESALE" ? "当前路径不要求登记前体" : "待补充"}</dd></div><div><dt>本版核算结果</dt><dd>${safe(resultDetail)}${calculationCurrent && results.length ? ` · 快照第 ${safe(cbam.snapshots[0].revision)} 版` : ""}</dd></div>${contributorOnly ? "" : `<div><dt>列入本年清单的业务依据</dt><dd>${safe(reason?.reason || "尚未补充供货事实；法规适用仍须核对进口 CN 码")}</dd></div><div><dt>近 12 个月已登记出口欧盟量</dt><dd>${last12?.shipmentCount ? `${safe(last12.quantityT)} 吨` : "暂无发运记录"}</dd></div>`}</dl>${canEditScope || !contributorOnly ? `<div class="prod-row__detail-actions">${!contributorOnly ? '<button class="button button--secondary button--sm" type="button" data-customer-results>查看核算依据</button>' : ""}${canEditScope ? `<button class="button button--secondary button--sm" type="button" data-product-scope-open="${safe(record.id)}">业务依据</button><button class="button button--secondary button--sm" type="button" data-scope-product-edit="${safe(record.id)}" aria-label="修改产品资料：${safe(record.name)}">修改</button>` : ""}</div>` : ""}</div></details>`;
    }).join("");
    const facilityRows = facilities.map((record, index) => {
      const related = links.filter((link) => link.facilityId === record.id);
      const measured = realFacilityOutcome(contributorOnly ? null : cbam, links, record.id);
      const relatedNames = related.map((link) => safe(products.find((item) => item.id === link.productId)?.name || "产品待核对")).join("、");
      return `<div class="prod-fac"><div class="prod-fac__identity"><strong><span class="prod-row__index">F-${String(index + 1).padStart(2, "0")}</span>${safe(record.name)}</strong><small>${safe(record.location || "地点待补充")}</small></div>
        <div class="prod-fac__products" data-portal-tooltip="${relatedNames || "尚未关联产品"}"><strong>${relatedNames || "尚未关联产品"}</strong><small>${related.length} 项产品</small></div>
        <div class="prod-fac__metric"><strong>${measured.count ? `${realNumber(measured.output, 2)} t` : "—"}</strong><small>${measured.count ? "已测算合格品产量" : calculationState}</small></div>
        <div class="prod-fac__metric"><strong>${measured.count ? `${realNumber(measured.direct, 2)} tCO₂e` : "—"}</strong><small>${measured.count ? `${measured.count}/${measured.total} 条关系 · ${calculationState}` : calculationState}</small></div>
        <div class="prod-fac__actions">${statusChip(related.length ? "已关联" : "待关联", related.length ? "" : "warn")}${canEditScope ? `<button class="text-button" type="button" data-scope-facility-edit="${safe(record.id)}" aria-label="修改设施：${safe(record.name)}">修改</button>` : ""}${!contributorOnly ? '<button class="text-button" type="button" data-customer-results aria-label="查看设施计算依据">依据</button>' : ""}</div></div>`;
    }).join("");
    const productContent = productTab === "products"
      ? `<section class="panel prod-table"><div class="panel-head"><div><h2>本年度产品清单</h2><small>“已列入”表示本年准备其产品资料；是否受 CBAM 覆盖须以进口归类 CN 码和附件 I 核对，不能靠清单选择决定。</small></div>${canEditScope ? '<button class="button button--primary button--sm" type="button" data-scope-product-add>添加产品</button>' : ""}</div>
          ${!contributorOnly ? '<p class="prod-table__hint">新增产品请点击“添加产品”；同一 CN 码若有不同前体或供应商方案需要分别追踪，可打开现有产品的“修改”抽屉，选择“按另一前体方案新建产品”。</p>' : ""}
          <p class="prod-table__result-note">核算回显 · ${safe(calculationState)}${calculationCurrent ? ` · 快照第 ${safe(cbam.snapshots[0].revision)} 版` : ""}。产品强度仅计当前方法覆盖的直接排放；详情与依据见“计算结果”。${!contributorOnly ? '<button class="text-button" type="button" data-customer-results>查看计算结果 →</button>' : ""}</p>
          <div class="prod-table__head" aria-hidden="true"><span>产品</span><span>CN 编码</span><span>生产设施</span><span>数量</span><span>单位嵌入排放</span><span>状态 / 详情</span></div>
          <div class="prod-table__body">${productRows || '<p class="workbench-quiet">本年度还没有产品。点击“添加产品”建立清单；正式范围确认前需核对完整 CN 编码。</p>'}</div>
          ${!contributorOnly ? customerProductScope(data, project, products) : ""}</section>
          ${contributorOnly ? "" : `${!scopeConfirmation?.current ? customerScopeConfirmation(data, project, records) : ""}
          <details class="panel prod-detail-section" ${pendingScope.length ? "open" : ""}><summary><span>资料提取与待核对候选<small>${pendingScope.length ? `${pendingScope.length} 条待处理` : "查看上传资料与候选"}</small></span><span class="prod-detail-section__toggle" aria-hidden="true">展开 ⌄</span></summary>${customerScopeSection(data, project, records)}</details>`}`
      : productTab === "facilities"
        ? `<section class="panel prod-facilities"><div class="panel-head"><div><h2>本年度生产设施</h2><small>逐座核对设施边界、关联产品与核算进展。</small></div>${canEditScope ? '<button class="button button--secondary button--sm" type="button" data-scope-facility-add>登记设施</button>' : ""}</div>${facilityRows ? `<div class="prod-facilities__head" aria-hidden="true"><span>设施</span><span>关联产品</span><span>合格品产量</span><span>已计入直接排放</span><span>状态 / 操作</span></div>${facilityRows}<p class="prod-facilities__note">核算状态：${safe(calculationState)}。排放值仅含当前快照已计入的厂内燃料和外协，为部分内部测算，不等于设施总排放；若只计入部分生产关系，请在“依据”中核对。</p>` : '<p class="workbench-quiet">尚未登记生产设施。全默认值产品无需设施；其他产品请先登记实际生产设施。</p>'}</section>
          <section class="panel prod-facilities"><div class="panel-head"><div><h2>逐设施生产路线</h2><small>每条路线对应一项产品与一座设施的生产关系；图中内容只读。</small></div></div><p class="prod-route-source">产品前体、生产关系、本厂工序和外协声明由企业管理员或项目负责人登记、核对后形成路线；Agent 候选须经人采用。${canEditScope ? "修改某条路线，请点击该条旁的“修改路线”；前体请到产品资料中修改。" : "如需更正，请联系项目负责人。"}排放数值仅为该关系已计入的直接排放。</p>${realFacilityRoutes(records, contributorOnly ? null : cbam, canEditScope) || '<p class="workbench-quiet">建立产品与设施关系后，这里会显示生产路线。</p>'}</section>
          ${canEditScope ? `<dialog class="customer-product-editor customer-route-dialog" id="customerRouteDialog" aria-labelledby="customerRouteDialogTitle"><div class="drawer-head"><div><p>本年度生产关系</p><h2 id="customerRouteDialogTitle">修改生产路线</h2></div><button class="drawer-close" type="button" data-route-dialog-close aria-label="关闭路线编辑">×</button></div><div class="drawer-body"><form id="customerRouteForm" class="drawer-form"><div class="drawer-fields"><p class="drawer-intro">此处修改一条产品与设施关系的本厂工序及外协声明。保存后路线会更新；产品前体在产品资料中维护。</p><p class="customer-route-dialog__context" data-route-context hidden></p><label class="drawer-field" data-route-add-only>产品<select name="productId" required><option value="">请选择产品</option>${products.filter((item) => item.origin !== "RESALE" && item.cbamMethod !== "EU_DEFAULT").map((item) => `<option value="${safe(item.id)}">${safe(customerProductLabel(item))}</option>`).join("")}</select></label><label class="drawer-field" data-route-add-only>实际生产设施<select name="facilityId" required><option value="">请选择设施</option>${facilities.map((item) => `<option value="${safe(item.id)}">${safe(item.name)} · ${safe(item.location || "地点待补充")}</option>`).join("")}</select></label><label class="drawer-field">本厂主要工序（可稍后补充）<textarea name="processSummary" rows="3" maxlength="500" placeholder="例如：本厂冷轧；外协工序请在下方声明"></textarea></label><label class="drawer-field">外协情况<select name="outsourcedStatus"><option value="UNKNOWN">待核对，稍后说明</option><option value="NONE">没有外协工序</option><option value="YES">有外协工序</option></select><small>外协是委托其他工厂完成的工序；没有也请明确声明。</small></label><div class="customer-route-dialog__steps" data-route-step-fields hidden><div data-route-step-rows></div><button class="button button--secondary button--sm" type="button" data-route-step-add>＋ 添加外协工序</button></div><div class="customer-route-dialog__precursor" data-route-precursor-link hidden><span>前体由产品档案提供，修改前体会影响使用该产品的路线。</span><button class="text-button" type="button" data-route-product-edit>修改该产品前体 →</button></div><label class="drawer-field" data-route-reason hidden>本次修订原因<textarea name="changeReason" rows="3" minlength="10" maxlength="500" placeholder="说明更正依据和对已有数据的影响"></textarea><small>已启动年度更正需说明原因；保存会使受影响的确认和计算版本待复核。</small></label></div><p role="alert" hidden></p><div class="drawer-actions"><button class="button button--secondary" type="button" data-route-dialog-close>取消</button><button class="button button--primary" type="submit">保存修改</button></div></form></div></dialog>` : ""}`
        : `${!contributorOnly && scopeConfirmation?.current ? customerScopeConfirmation(data, project, records) : ""}${(project && realScopeHistory(data, project)) || systemStatePanel({ title: "尚无导入与变更记录", reason: "上传范围资料或具名确认后，会在这里留下处理和版本记录。", primary: { label: "查看产品清单", attrs: 'data-customer-tab="products:products"' } })}`;
    document.querySelector('[data-customer-view-panel="products"]').innerHTML = `
      ${pageHeader(`${org} / CBAM`, "产品与设施", `<div class="head-actions">${project ? window.LuminoTenantAgent?.button("03") || "" : ""}</div>`)}
      ${projectScopeWorkspace({ year, eyebrow: contributorOnly ? "我的关联范围" : "年度范围", headline: contributorOnly ? "与你的材料任务相关" : scopeConfirmation?.current ? "当前范围已确认" : scopeConfirmation ? "范围变更后待重新确认" : "范围仍在草稿中",
        description: contributorOnly ? "只展示你获指派设施对应的产品与生产关系；年度整体由项目协调人维护。" : scopeConfirmation?.current ? `第 ${scopeConfirmation.revision} 版由 ${scopeConfirmation.confirmedBy} 确认；后续更改需重新确认。` : scope?.blockers?.length ? `确认前还有 ${scope.blockers.length} 项需要处理。` : "可在产品清单核对后具名确认。",
        status: contributorOnly ? "只读 · 我的范围" : scopeLabel[0], statusTone: contributorOnly ? "locked" : scopeLabel[1],
        counts: [[contributorOnly ? "相关产品" : "年度产品", products.length], ["不同 CN 编码", new Set(products.map((item) => item.cnCode)).size], [contributorOnly ? "相关设施" : "生产设施", facilities.length], ["生产关系", links.length]],
        notice: scopeNotice, action: scopeAction, current: productTab, tabAttribute: "data-customer-tab", tabPrefix: "products:", content: productContent, includeChanges: !contributorOnly })}`;
    $("#customerProductScopeDialogBody").innerHTML = contributorOnly ? "" : customerProductScopeEditor(data, project, products);

    const dataReason = products.length && products.every((item) => item.cbamMethod === "EU_DEFAULT") ? "这些产品采用欧盟默认值。核对原产国和申报数量后，在下方锁定快照并测算；报关和数量凭证仍须留档。"
      : !links.length ? "先在“产品与设施”页建立产品与实际生产设施的关系，再准备季度活动数据。"
      : `已建立 ${links.length} 条生产关系。上传的资料由 Agent 读出数值，经具名确认后列在这里。`;
    // Where the calculation stands, for the page header.
    const calcLabel = !cbam?.snapshots?.[0] ? ["尚未核算", "warn"] : !cbam.snapshots[0].current ? ["输入已变化，待重新锁定", "warn"] : !cbam.estimate ? ["快照已锁定，待测算", "warn"]
      : cbam.review?.current && cbam.review.decision === "APPROVED" ? ["测算已经专家签字", ""] : cbam.review?.current ? ["专家已退回", "warn"] : ["已测算，待专家复核", "warn"];
    const dataTitle = { data: "尚无已确认的季度数据", results: "尚无正式计算结果", cost: "尚无成本情景" }[dataTab];
    // A data contributor sees "我的材料": the ledger of what was assigned to them, without
    // the calculation, which belongs to the coordinators.
    const inputs = contributorOnly ? (project ? customerLedger(data, project, records, cbam || null, false) : "") : customerCbamInputs(data, project, records, dataTab);
    const canPlan = !project?.sealedAt && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
    const evidence = document.querySelector('[data-customer-view-panel="data-calculation"] .customer-evidence');
    if (evidence) $("#customerCbamWorkFrame").after(evidence);
    document.querySelector('[data-customer-view-panel="data-calculation"]').innerHTML = `
      ${pageHeader(`${org} / CBAM`, contributorOnly ? "我的材料" : "数据与核算", contributorOnly ? statusChip(project?.sealedAt ? `${year} · 已封存` : `${year} · 分配给我的材料`, project?.sealedAt ? "" : "warn") : `<div class="head-actions">${project ? window.LuminoTenantAgent?.button("06") || "" : ""}${statusChip(`${year} · ${calcLabel[0]}`, calcLabel[1])}</div>`)}
      ${contributorOnly ? "" : cbamSectionTabs([["data", "材料与数据"], ["results", "计算结果"], ["cost", "成本情景"]], dataTab, "数据与核算内部页面", "data-calculation")}
      <p id="customerCbamFeedback" role="status"></p>${inputs || systemStatePanel({ title: dataTitle, reason: dataTab === "data" ? dataReason : "锁定输入快照并完成测算后，这里显示每个产品的隐含排放和证书成本。", primary: { label: "返回项目总览", attrs: 'data-customer-view="cbam"' } })}
      ${dataTab === "data" ? '<div data-real-evidence-slot></div>' : ""}
      ${dataTab === "data" && canPlan ? '<details class="manual-plans"><summary>补建材料计划（监测计划中没有的资料）</summary><div data-customer-slot="plans"></div></details>' : ""}`;

    // The signed estimate's deliverable; editors and approvers may download it.
    const signed = (data.cbam || []).find((item) => item.projectId === project?.id);
    const canDownload = data.user?.roles?.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const deliverableRow = signed?.review?.current && signed.review.decision === "APPROVED" && signed.snapshots?.[0] ? `<tr class="shared-row">
        <td data-label="服务"><span class="mono">CBAM</span></td>
        <td data-label="交付物"><strong>CBAM 交付包</strong><small>排放数据通报草稿与计算底稿 · 快照第 ${safe(signed.snapshots[0].revision)} 版</small></td>
        <td data-label="接收方 · 更新"><small>Lumino 专家 ${safe(signed.review.reviewer)} 签字 · ${safe(new Date(signed.review.createdAt).toLocaleString("zh-CN", { hour12: false }))}</small></td>
        <td data-label="状态">${!signed.snapshots[0].current ? statusChip("数据已更正，待重新签字", "warn") : signed.approvalReturn?.current ? statusChip("审批人已退回", "warn") : signed.approval?.current ? statusChip(`已由 ${signed.approval.approvedBy} 批准`) : statusChip("待审批人批准", "warn")}</td>
        <td>${canDownload ? `<button class="text-button" type="button" data-cbam-deliverable="${safe(project.id)}">下载 Excel</button>` : "<small>由管理员、协调人或审批人下载</small>"}</td></tr>` : "";
    document.querySelector('[data-customer-view-panel="cbam-deliverables"]').innerHTML = `
      <div class="cbam-reports" data-template="T2">${pageHeader(`${org} / CBAM`, "报告与交付", statusChip(`${year} · ${deliverableRow ? "交付包可下载" : "尚无交付物"}`, deliverableRow ? "" : "warn"))}
        <section class="ds-table shared-list shared-list--deliverables cbam-reports__table" aria-label="CBAM 交付物"><table><thead><tr><th>服务</th><th>交付物</th><th>接收方 · 更新</th><th>状态</th><th></th></tr></thead>
          <tbody>${project ? realDeliverableRows(data, project, { service: true }) : ""}</tbody></table></section>
        ${project ? customerDeliveryPlan(data, project) : ""}
        <p class="deliverable-legend">年度交付物状态：未就绪 → 专家签字 → 审批人批准 → 发给进口商。记录“已发出”不等于进口商已接收。</p>
        ${deliverableRow ? customerDeliverableApproval(data, project, signed) : ""}
        ${customerVerificationSection(data, project, records)}
      </div>`;
  }

  // 04: the monitoring plan. Shared by the customer's delivery page and the expert page.
  const planStatus = { DRAFT: ["起草中", "warn"], IN_REVIEW: ["待复核", "warn"], WITHDRAWN: ["已撤回", "locked"], PUBLISHED: ["待签收", "warn"], CHANGES_REQUESTED: ["已要求修改", "warn"], SIGNED: ["已签收", ""] };
  const planFrequency = { PER_BATCH: "每批", DAILY: "每日", MONTHLY: "每月", QUARTERLY: "每季度", ANNUAL: "每年", ON_CHANGE: "变更时" };
  const controlRecordTypes = { CALIBRATION_CERTIFICATE: "仪表校准证书", INTERNAL_REVIEW: "内部核对表", OUTSOURCED_CONTROL: "外协方控制记录",
    IT_CONTROL: "信息系统控制记录", CORRECTION_RECORD: "异常与纠正记录", OTHER: "其他控制记录" };
  // These are review prompts under Annex II A.5(22), never claims that a control is in place.
  const controlReviewPoints = {
    MEASUREMENT: ["计量器具与计量点台账是否完整", "校准、使用前检查及溯源记录是否可查", "无法取得校准证明时，替代交叉验证及其局限是否记录"],
    DATA_FLOW: ["原始单据到最终数值的传递步骤和责任人", "单位换算、汇总、分摊及人工转录的差错风险", "关键数值是否有独立来源可交叉核对"],
    IT_SYSTEM: ["系统权限、输入校验和修改日志", "计算表或系统版本、测试与变更审批", "备份、恢复及数据完整性检查"],
    DUTIES: ["录入、确认、复核和批准岗位是否分离", "岗位交接与代理人安排", "培训、能力及授权记录"],
    REVIEW: ["产量、领用量、采购和库存是否按口径对账", "仪表读数与账单、外协数据与原始凭证是否交叉核对", "异常阈值、复核频次及具名结论"],
    CORRECTION: ["缺失、超差和错误如何登记与追因", "保守替代数据的依据及后续补证", "更正前后值、影响范围和措施有效性验证"],
    OUTSOURCED: ["外协方数据、工序和批次归属如何取得", "外协用能或产量分摊依据如何复核", "委托方确认、异常追证和原件留存"],
    RECORDS: ["原件编号、保管位置和访问权限", "计划、图件、台账及计算表的版本关联", "保存期限、变更历史和核查调阅路径"],
  };
  const controlGroups = [["设备与系统", ["MEASUREMENT", "IT_SYSTEM"]], ["人员与数据", ["DATA_FLOW", "DUTIES", "REVIEW"]], ["异常与留痕", ["CORRECTION", "OUTSOURCED", "RECORDS"]]];
  const controlTitles = { MEASUREMENT: "计量设备质量保证", DATA_FLOW: "数据流风险评估", IT_SYSTEM: "信息系统质量保证", DUTIES: "职责分离与人员能力",
    REVIEW: "内部复核与数据验证", CORRECTION: "纠正与纠正措施", OUTSOURCED: "外包过程控制", RECORDS: "记录与文档版本管理" };
  const controlReviewHtml = (code) => `<div class="plan-control__checks"><strong>需要核对的控制点</strong><ul>${(controlReviewPoints[code] || []).map((point) => `<li>${safe(point)}</li>`).join("")}</ul><small>核对点是编制提示，须以企业实际做法、适用性和证据为准。</small></div>`;
  const missingControlFramework = () => `<div class="plan-control-framework"><div class="plan-control-framework__head"><h4>待建立的逐设施控制体系</h4><p>当前版本未逐设施登记以下 8 类控制。条目只说明下一版需要核对什么，不是本版已执行或已批准的措施。</p></div>
    ${controlGroups.map(([group, codes]) => `<section class="plan-control-group"><h5>${group}</h5><div class="plan-control-list">${codes.map((code) => `<article class="plan-control"><div class="plan-control__head"><strong>${safe(controlTitles[code])}</strong>${statusChip("待编制", "warn")}</div><details class="plan-control__detail"><summary>查看需要核对的控制点</summary>${controlReviewHtml(code)}</details></article>`).join("")}</div></section>`).join("")}</div>`;
  const planDataStages = [["SCOPE", "申报资料"], ["MATERIAL", "原料与前体"], ["PRODUCTION", "生产与合格品"],
    ["FINISHED", "成品流转"], ["OUTSOURCING", "外协往返与用能"], ["ENERGY", "能源与计量"], ["OTHER", "其他监测项"]];
  const planDataStage = (item) => item.stage || (item.dataItemCode === "SCOPE_DOCUMENTS" ? "SCOPE"
    : ["PRECURSOR_T", "PRECURSOR_SEE"].includes(item.dataItemCode) ? "MATERIAL"
    : item.dataItemCode === "PRODUCTION_T" ? "PRODUCTION"
    : item.dataItemCode === "OUTSOURCED_GAS_NM3" ? "OUTSOURCING" : item.key?.endsWith("|FUEL") ? "ENERGY" : "OTHER");
  const planDataRecordTypes = {
    RAW_RECEIPT: [["PURCHASE", "采购资料"], ["RECEIPT", "到货与入库"]],
    RAW_BALANCE: [["OPENING_STOCK", "期初库存"], ["ISSUE", "领用"], ["CLOSING_STOCK", "期末库存"], ["RETURN", "退料"], ["SCRAP", "边角料与损耗"], ["RECONCILIATION", "对账记录"]],
    FINISHED_MOVEMENT: [["FINISHED_OPENING_STOCK", "成品期初库存"], ["FINISHED_RECEIPT", "合格品入库"], ["FINISHED_DISPATCH", "成品出库"], ["CUSTOMS_EXPORT", "出口报关"], ["FINISHED_CLOSING_STOCK", "成品期末库存"], ["FINISHED_STOCK", "成品库存（未区分期初期末）"], ["RECONCILIATION", "对账记录"]],
    OUTSOURCED_MOVEMENT: [["OUTSOURCE_SEND", "外协发出"], ["OUTSOURCE_RETURN", "外协回厂"], ["OUTSOURCE_LOSS", "外协损耗"], ["RECONCILIATION", "对账记录"]],
    ELECTRICITY_FLOW: [["METER_READING", "电表读数"], ["ENERGY_INVOICE", "电费账单"], ["SELF_GENERATION", "自发自用"], ["GRID_EXPORT", "余电外送"], ["RECONCILIATION", "对账记录"]],
  };

  function monitoringLineageHtml(data, project, plan, item, canLink = false) {
    const model = typeof window !== "undefined" ? window.LuminoMonitoringLineage?.itemLineage(data, project, plan, item) : null;
    if (!model) return "";
    const labels = { PLAN_ONLY: "尚未结构化采集", SUPPORTING_FILES: "已关联原件，待核对", SUPPORTING_FACTS: "已有相关事实，计划项待核对", NOT_COLLECTED: "待取得原件", NEEDS_LINK: "原件待关联到此工序", UPLOADED: "原件已归档", NEEDS_REVIEW: "候选待人工核对",
      CONFIRMED: "事实已确认", BOUND: "已关联核算项", IN_SNAPSHOT: "已进入测算快照", CALCULATED: "已产生测算结果",
      REVIEWED_RESULT: "结果已复核", PLAN_STALE: "计划待签收或修订", SNAPSHOT_STALE: "测算快照已过期", PLAN_UNPINNED: "快照未锁定此版计划" };
    const note = model.status === "PLAN_ONLY" ? "此项目前是计划要求或辅助记录；附近的数值事实不能代替采购、库存、成品或外协流水及其对账。"
      : model.status === "SUPPORTING_FILES" ? "原件已与此计划项建立受控关联；内容、数量和对账结论仍须分别核对。"
      : model.status === "SUPPORTING_FACTS" ? "已找到相关事实，但本计划项未建立独立收资任务或对账程序；需由企业和专家核对来源及适用口径。"
      : model.status === "NEEDS_LINK" ? "设施资料包已有原件，请按外协工序和批次逐项关联；不能把另一条路线的单据视为本项证据。"
      : model.status === "PLAN_STALE" ? "当前计划未签收或年度范围已变化；现有文件和事实保留历史，但不能代表本版计划已执行。"
      : model.status === "SNAPSHOT_STALE" ? "事实或计划在快照后发生变化；需重新生成测算快照并复核。"
      : model.status === "PLAN_UNPINNED" ? "现有快照没有固定当前签收的计划版本；需重新生成测算快照。"
      : "每一步分别留存。文件上传、候选识别和事实确认都不等于已纳入测算。";
    const locator = (value) => { const found = Array.isArray(value) ? value : value ? [value] : []; return found.map((part) => {
      if (typeof part === "string") return part;
      return [part.sheet && `工作表 ${part.sheet}`, part.page && `第 ${part.page} 页`, part.row && `第 ${part.row} 行`, part.cell].filter(Boolean).join(" · ") || JSON.stringify(part);
    }).filter(Boolean).join("；"); };
    const fileRows = model.files.map((file) => `<li><div><strong>${safe(file.filename)}</strong> ${file.voided ? statusChip("已作废", "warn") : file.replaced ? statusChip("已替代", "warn") : statusChip("当前原件", "")}
      <small>原件 v${safe(file.version)} · ${safe(file.sha256 ? `SHA-256 ${file.sha256.slice(0, 16)}…` : "校验值待生成")}${file.assetVersionId ? ` · 资料版本 ${safe(file.assetVersionId)}` : ""} · ${safe(customerEvidenceStatusLabel(file, data.usage))}</small></div>
      <button class="text-button" type="button" data-customer-detail="evidence:${safe(file.id)}">原件详情</button>
      ${file.candidates.map((candidate) => `<p>${file.replaced || file.voided ? "历史候选" : "识别候选"} · ${safe(candidate.origin === "MANUAL" ? "人工录入" : "自动提取")} · ${safe(candidate.rawValue)} ${safe(candidate.rawUnit)}${locator(candidate.sourceLocators) ? ` · ${safe(locator(candidate.sourceLocators))}` : " · 来源位置待补"} · ${file.replaced || file.voided ? "原件已失效，不计入待核" : "待具名核对"}</p>`).join("")}
      ${file.facts.map((fact) => `<p>事实 v${safe(fact.revision)} · ${safe(fact.rawValue)} ${safe(fact.rawUnit)} · ${safe(fact.confirmedBy || "核对人待记录")}${fact.confirmedAt ? ` · ${safe(new Date(fact.confirmedAt).toLocaleDateString("zh-CN"))}` : ""}${locator(fact.sourceLocators) ? ` · ${safe(locator(fact.sourceLocators))}` : " · 来源位置待补"}<br><small>${fact.historical ? "原件已替代，需核对现行事实" : fact.inSnapshot ? `已进入快照 ${safe(model.snapshot?.id || "")}` : fact.binding ? `已绑定核算项 ${safe(fact.binding.id || "")}` : "尚未绑定测算"}</small></p>`).join("")}
      ${file.previousVersions.map((version) => `<p>历史事实 v${safe(version.revision)} · ${safe(version.rawValue)} ${safe(version.rawUnit)} · ${safe(version.confirmedBy || "核对人待记录")}${version.note ? ` · 更正说明：${safe(version.note)}` : ""}<br><small>保留原版本；当前计算不自动沿用</small></p>`).join("")}</li>`).join("");
    const requestRows = model.requests.map((request) => `<li><strong>${safe(request.period || "期间待核对")}</strong> · ${safe(labels[request.status] || request.status)} · ${request.fileCount} 份当前原件 · ${request.factCount} 项现行事实</li>`).join("");
    const recordTypes = planDataRecordTypes[item.dataItemCode] || [];
    const activeEvidence = new Set((data.voidedEvidence || []).map((row) => row.id));
    const choices = (data.assets || []).filter((asset) => asset.projectId === project.id && asset.facilityRecordId === item.facilityId
      && asset.scanStatus === "CLEAN" && !activeEvidence.has(asset.evidenceId)
      && !(data.assets || []).some((newer) => newer.supersedesEvidenceId === asset.evidenceId));
    const scopeLinks = (data.records || []).filter((row) => row.kind === "production_link" && row.projectId === project.id && row.facilityId === item.facilityId);
    const productIds = new Set(scopeLinks.map((row) => row.productId));
    const products = (data.records || []).filter((row) => row.kind === "product" && row.projectId === project.id && productIds.has(row.id));
    const rawSubjects = [...new Map(products.flatMap((product) => (product.precursors || []).map((row) => {
      const key = JSON.stringify([row.cnCode, row.sourcing, (row.supplier || "").toLowerCase(), (row.country || "").toLowerCase(), (row.producer || "").toLowerCase()]);
      return [key, `${row.supplier || "自产"} · CN ${row.cnCode}${row.producer ? ` · ${row.producer}` : ""}`];
    }))).entries()];
    const quantityTypes = new Set(["RECEIPT", "OPENING_STOCK", "ISSUE", "CLOSING_STOCK", "RETURN", "SCRAP",
      "FINISHED_OPENING_STOCK", "FINISHED_RECEIPT", "FINISHED_DISPATCH", "CUSTOMS_EXPORT", "FINISHED_CLOSING_STOCK"]);
    const supportRows = model.supportingLinks.map((link) => {
      const historical = Boolean(!model.planCurrent || link.voidedAt || link.versionChanged || link.replaced || link.evidenceVoided);
      const currentValues = (link.values || []).filter((value, index, values) => values.findIndex((row) => row.recordKey === value.recordKey) === index);
      const subjects = link.recordType.startsWith("FINISHED_") || link.recordType === "CUSTOMS_EXPORT"
        ? products.map((row) => [row.id, `${row.name} · CN ${row.cnCode}`]) : rawSubjects;
      const valueForm = (value, candidate = null) => `<form class="plan-control__link" data-plan-business-value="${safe(project.id)}" data-link-id="${safe(link.id)}" data-candidate-id="${safe(candidate?.id || "")}" data-record-key="${safe(value?.recordKey || "")}" data-expected-value-id="${safe(value?.id || "")}"><p>${value ? "更正此行会保留旧版本，并使相关对账结论待复核。" : candidate ? "Agent 只定位原文并提出数量；请对照原件补齐批次和日期，再由企业具名确认。候选不自动计入对账。" : "逐行核对原文；一份台账可连续记录多批次。数量不会自动进入排放核算。"}</p>
        <label>对应对象<select name="subjectKey" required><option value="">请选择${link.recordType.startsWith("FINISHED_") || link.recordType === "CUSTOMS_EXPORT" ? "产品" : "前体"}</option>${subjects.map(([key, title]) => `<option value="${safe(key)}" ${(value?.subjectKey || candidate?.subjectKey) === key ? "selected" : ""}>${safe(title)}</option>`).join("")}</select></label>
        <label>原文行、单据号或单元格<input name="sourceLocator" minlength="2" maxlength="200" required value="${safe(value?.sourceLocator || candidate?.sourceLocator || "")}" ${candidate ? "readonly" : ""} placeholder="例如：工作表 A 第 23 行 / 入库单 RK-001"></label>
        <label>批次 / 对账编号<input name="batchRef" minlength="2" maxlength="120" required value="${safe(value?.batchRef || "")}"></label><label>发生日期<input name="occurredOn" type="date" min="${safe(link.periodStart)}" max="${safe(link.periodEnd)}" required value="${safe(value?.occurredOn || (candidate && candidate.periodStart === candidate.periodEnd ? candidate.periodStart : ""))}"></label><label>数量（吨）<input name="quantityT" type="number" min="0" step="0.000001" required value="${safe(value?.quantityT ?? candidate?.quantityT ?? "")}" ${candidate ? "readonly" : ""}></label>
        ${value ? '<label>更正原因<input name="correctionReason" minlength="10" maxlength="500" required></label>' : ""}<button class="button button--secondary button--sm" type="submit">${value ? "保存此行的更正版本" : "确认这条记录"}</button><p role="status"></p></form>`;
      return `<li><div><strong>${safe(link.filename)}</strong> · ${safe((recordTypes.find(([code]) => code === link.recordType) || [null, link.recordType])[1])}
      ${historical ? statusChip("历史原件，数值不再现行", "warn") : currentValues.length ? statusChip(`${currentValues.length} 条已确认，待对账`, "warn") : statusChip("已关联，数量待核对", "warn")}<small>${safe(link.periodStart)} 至 ${safe(link.periodEnd)} · 原件范围 ${safe(link.sourceLocator)} · SHA-256 ${safe(link.evidenceSha256.slice(0, 16))}… · ${safe(link.registeredBy)} 登记${link.note ? ` · ${safe(link.note)}` : ""}${link.voidReason ? ` · 撤销原因：${safe(link.voidReason)}` : ""}</small>
      ${currentValues.map((value, index) => `<div class="plan-business-row"><p><strong>${safe(String(index + 1).padStart(2, "0"))}</strong> ${safe(value.batchRef)} · ${safe(value.occurredOn)} · ${safe(value.quantityT)} 吨</p><small>原文位置：${safe(value.sourceLocator || link.sourceLocator)} · ${safe(value.confirmedBy)} 确认 · v${safe(value.revision)}${value.sourceCandidateId ? " · 来源：Agent 候选" : ""}</small>${(link.values || []).filter((row) => row.recordKey === value.recordKey && row.id !== value.id).map((row) => `<small>历史 v${safe(row.revision)} · ${safe(row.quantityT)} 吨 · ${safe(row.correctionReason || "原始确认")}</small>`).join("")}
        ${canLink && !historical ? `<details class="plan-control__add"><summary>更正此行</summary>${valueForm(value)}</details>` : ""}</div>`).join("")}</div><button class="text-button" type="button" data-customer-detail="evidence:${safe(link.evidenceId)}">原件详情</button>
      ${(link.candidates || []).filter((candidate) => !currentValues.some((value) => value.sourceCandidateId === candidate.id)).map((candidate) => `<div class="plan-business-row"><p><strong>Agent 候选</strong> · ${safe(candidate.quantityT)} 吨 · ${safe(candidate.sourceLocator)}</p><small>原文：“${safe(candidate.quantityQuote)}”${candidate.documentQuote ? ` · 单据：“${safe(candidate.documentQuote)}”` : ""} · ${safe(candidate.periodStart)} 至 ${safe(candidate.periodEnd)} · ${safe(candidate.model)}</small>${canLink && !historical ? `<details class="plan-control__add"><summary>核对并确认此候选</summary>${valueForm(null, candidate)}</details>` : ""}</div>`).join("")}
      ${canLink && !historical && quantityTypes.has(link.recordType) ? `<details class="plan-control__add"><summary>+ 人工记录原件中的另一行</summary>${valueForm(null)}</details>` : ""}
      ${canLink && !link.voidedAt ? `<details class="plan-control__add"><summary>撤销此关联</summary><form class="plan-control__link" data-plan-data-evidence-void="${safe(project.id)}" data-link-id="${safe(link.id)}"><label>撤销原因<input name="reason" minlength="10" maxlength="500" required placeholder="说明关联错误或原件替换的原因"></label><button class="button button--secondary button--sm" type="submit">确认撤销</button><p role="status"></p></form></details>` : ""}</li>`;
    }).join("");
    const balances = model.planCurrent && ["RAW_BALANCE", "FINISHED_MOVEMENT"].includes(item.dataItemCode)
      ? (data.monitoringBusinessBalances || [])
        .filter((row) => row.projectId === project.id && row.planId === plan.id && row.facilityRecordId === item.facilityId
          && row.kind === (item.dataItemCode === "RAW_BALANCE" ? "RAW" : "FINISHED")) : [];
    const balanceNames = Object.fromEntries([...rawSubjects, ...products.map((row) => [row.id, row.name])]);
    const balanceRows = balances.map((row) => `<li><strong>${safe(balanceNames[row.subjectKey] || row.subjectKey)} · ${safe(row.batchRef)} · ${safe(row.month)}</strong>
      <p>${row.decision?.stage === "EXPERT_ACCEPT" ? "专家已核定本版来源" : row.decision?.stage === "EXPERT_RETURN" ? "专家已退回" : row.status === "DIFFERENCE" ? "发现差额或冲突" : row.status === "INCOMPLETE" ? "记录未齐" : "待专家复核"}${row.differenceT !== null ? ` · 差额 ${safe(row.differenceT)} 吨` : ""}${row.missing.length ? ` · 缺 ${safe(row.missing.map((code) => (planDataRecordTypes.RAW_BALANCE.concat(planDataRecordTypes.FINISHED_MOVEMENT).find(([key]) => key === code) || [null, code])[1]).join("、"))}` : ""}${row.exportOverDispatch ? " · 出口量大于出库量" : ""}</p>
      ${row.explanation ? `<small>企业解释 · ${safe(row.explanation.actor)}：${safe(row.explanation.note)}</small>` : ""}
      ${row.decision ? `<small>专家${row.decision.stage === "EXPERT_ACCEPT" ? "核定" : "退回"} · ${safe(row.decision.actor)}：${safe(row.decision.note)}</small>` : ""}
      ${canLink ? `<details class="plan-control__add"><summary>${row.explanation ? "补充或修改解释" : "说明差异与核对依据"}</summary><form class="plan-control__link" data-business-balance-explain="${safe(project.id)}" data-balance-key="${safe(row.key)}" data-source-hash="${safe(row.sourceHash)}"><label>企业解释<textarea name="note" rows="2" minlength="10" maxlength="1000" required placeholder="说明缺项、差额、已核对的原件或没有退料/报废的依据"></textarea></label><button class="button button--secondary button--sm" type="submit">提交给专家核定</button><p role="status"></p></form></details>` : ""}</li>`).join("");
    const balanceHtml = balances.length ? `<div class="plan-lineage__requests plan-business-balances"><strong>逐批对账</strong><p>同批次同类多张单据先合计；缺项不填零。企业说明后由专家核定当前原件版本，来源更正后旧结论失效。</p><ul>${balanceRows}</ul></div>` : "";
    const linkForm = canLink && recordTypes.length ? `<details class="plan-control__add"><summary>关联本项原始记录</summary><form class="plan-control__link" data-plan-data-evidence="${safe(project.id)}" data-plan-id="${safe(plan.id)}" data-item-key="${safe(item.key)}">
      <p>只登记原件、覆盖期间和原文位置；上传或关联不代表数量已确认，也不代表完成对账。</p><label>已上传原件<select name="assetId" required><option value="">选择本设施文件</option>${choices.map((asset) => `<option value="${safe(asset.id)}" data-version="${safe(asset.versionId)}">${safe(asset.filename)} · ${safe(asset.requestedPeriod)}</option>`).join("")}</select></label>
      <label>记录类别<select name="recordType" required><option value="">请选择</option>${recordTypes.map(([code, title]) => `<option value="${code}">${title}</option>`).join("")}</select></label><label>覆盖开始<input name="periodStart" type="date" required></label><label>覆盖结束<input name="periodEnd" type="date" required></label><label>原文位置或单据号<input name="sourceLocator" minlength="2" maxlength="200" placeholder="例如：入库台账 工作表 A 第 23 行" required></label><label>备注（选填）<input name="note" maxlength="500"></label>
      <button class="button button--secondary button--sm" type="submit" ${choices.length ? "" : "disabled"}>保存关联</button><p role="status"></p>${choices.length ? "" : '<p class="muted">请先到“材料与数据”上传本设施原件并通过安全检查。</p>'}</form></details>` : "";
    return `<details class="plan-lineage"><summary>证据链 · ${safe(labels[model.status] || model.status)} <small>${model.counts.files} 份任务原件 · ${model.counts.supportingFiles} 份补充原件 · ${model.counts.facts} 项现行事实 · ${model.counts.frozen} 项进入快照</small></summary>
      <div class="plan-lineage__body"><p>${safe(note)}</p><ol class="plan-lineage__steps"><li>计划第 ${safe(model.planRevision)} 版 · ${model.planCurrent ? "已签收且范围一致" : "待签收或范围变化"}</li><li>${model.counts.requests} 项材料任务 · ${model.counts.files} 份当前原件</li><li>${model.counts.candidates} 项待核候选 · ${model.counts.facts} 项具名确认事实</li><li>${model.counts.bound} 项绑定核算 · ${model.counts.frozen} 项固定在快照</li><li>${model.snapshot ? `快照 v${safe(model.snapshot.revision)} · ${model.snapshot.current ? "当前" : "已过期"} · ${model.snapshot.matchesPlan ? "已固定本版计划" : "未固定本版计划"}` : "尚无测算快照"}${model.estimate ? ` · ${model.estimate.reviewCurrent ? "结果已复核" : "有结果，待复核"}` : ""}</li></ol>
      ${requestRows ? `<div class="plan-lineage__requests"><strong>逐期间材料任务</strong>${model.periodGaps.length ? `<p>仍有 ${model.periodGaps.length}/${model.counts.requests} 个期间缺原件或待核对；已有测算结果不能代替这些期间的证据。</p>` : ""}<ul>${requestRows}</ul><small>${model.spec?.supporting ? "辅助资料只归档原件；逐批、逐月覆盖和对账结论需另行核对，不产生核算数量。" : "任务状态只表示有无相应原件与事实；是否覆盖整段期间仍需核对事实日期。"}</small></div>` : ""}
      ${model.files.length ? `<ul class="plan-lineage__files">${fileRows}</ul>` : "<p>暂无对应原件。计划列出的建议单据不等于已经取得证据。</p>"}
      ${balanceHtml}${model.supportingLinks.length ? `<div class="plan-lineage__requests"><strong>本项补充原件索引</strong><ul class="plan-lineage__files">${supportRows}</ul></div>` : ""}${linkForm}
      ${model.voidedFacts.length ? `<p>另有 ${model.voidedFacts.length} 项已作废事实，保留在数据总账历史中。</p>` : ""}
      <button class="text-button" type="button" data-customer-view="data-calculation">前往材料与数据 →</button></div></details>`;
  }

  function planControlProposal(plan, item) {
    const data = plan.content.sections.find((section) => section.id === "data")?.items.filter((row) => row.facilityId === item.facilityId) || [];
    const names = [...new Set(data.map((row) => row.title))].slice(0, 5).join("、") || "本设施数据项";
    const documents = [...new Set(data.flatMap((row) => row.documents || []))].slice(0, 4).join("、") || "原始记录";
    const frequencies = { PER_BATCH: "按批次", DAILY: "每日", MONTHLY: "每月", QUARTERLY: "每季度", ANNUAL: "每年", ON_CHANGE: "发生变更时" };
    const cadence = [...new Set(data.map((row) => frequencies[row.frequency]).filter(Boolean))].slice(0, 3).join("、") || "按实际流程";
    const owners = [...new Set(data.map((row) => row.owner).filter(Boolean))].slice(0, 2).join("、");
    const procedure = {
      MEASUREMENT: `建议建立${item.facilityName}的计量器具清单，对${names}对应的计量点逐一核对编号、读数及校准状态。`,
      DATA_FLOW: `建议将${names}从原始记录、汇总表到报告数值逐步对应，并核查缺月、重复及设施归属。`,
      IT_SYSTEM: `建议核对${item.facilityName}用于保存${names}的系统权限、导出、备份与修改记录。`,
      DUTIES: `建议区分${item.facilityName}的数据录入、来源核对、批准岗位，并核对实际人员能力与授权。`,
      REVIEW: `建议将${names}与${documents}按期间或批次交叉核对，记录差异及复核结论。`,
      CORRECTION: `建议对${names}的异常建立问题记录，追溯原件、保留修改前后数值并复核处理结果。`,
      OUTSOURCED: `建议核对${item.facilityName}是否存在外协；如存在，逐批核对发出、回厂、损耗和外协方单据。`,
      RECORDS: `建议将${documents}与${names}的计算、复核和修订记录按设施及期间归档并保留版本。`,
    }[item.code] || item.prompt;
    return { applicability: "UNDECIDED", procedure: `${procedure} [[实际做法待企业核对]]`,
      frequency: `计划数据收集周期：${cadence}；控制执行频次待企业核对`, ownerRole: owners ? `${owners}；控制责任岗位待企业核对` : "待企业核对责任岗位",
      record: `${documents}；[[实际记录及存放位置待企业核对]]`, reason: "" };
  }

  function monitoringPlanHtml(plan, { editable = false, projectId = "", evidenceLinks = [], assets = [], canLink = false, sectionIds = null, showHead = true, workspace = null, project = null } = {}) {
    const when = (value) => (value ? new Date(value).toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
    const sections = plan.content.sections.filter((section) => !sectionIds || sectionIds.includes(section.id)).map((section) => {
      if (section.id === "annex") return ""; // Formal chapters have their own read-only view.
      if (section.id === "controls") {
        const facilities = [...new Map(section.items.map((item) => [item.facilityId, item.facilityName]))];
        const cards = (facilityId, codes) => section.items.filter((item) => item.facilityId === facilityId && codes.includes(item.code)).map((item) => {
          const status = item.confirmed ? "专家已确认" : item.reviewed ? "内容完整 · 待确认" : item.procedure ? "待核工作稿" : "待补充与确认";
          const reviewPoints = controlReviewHtml(item.code);
          const proposal = planControlProposal(plan, item);
          const proposalHtml = !item.reviewed ? `<details class="plan-control__detail"><summary>按本设施数据链生成的待核建议</summary><p>${safe(proposal.procedure)}</p><small>建议引用 ${safe(proposal.record)}；频次、岗位、执行记录及适用性须由企业核实。此建议不代表企业已执行。</small></details>` : "";
          if (!editable) {
            const links = evidenceLinks.filter((link) => link.planId === plan.id && link.controlKey === item.key);
            const choices = assets.filter((asset) => asset.projectId === projectId && asset.scanStatus === "CLEAN"
              && !assets.some((newer) => newer.supersedesEvidenceId === asset.evidenceId));
            const index = links.length ? `<ul class="plan-control__evidence">${links.map((link) => `<li><strong>${safe(link.filename)}</strong> · ${safe(controlRecordTypes[link.recordType] || controlRecordTypes.OTHER)} · ${safe(link.periodStart)} 至 ${safe(link.periodEnd)} · ${safe(link.subject)} · ${safe(link.ownerRole)}
              <small>文件版本 ${safe(link.assetVersionId)} · ${safe(link.registeredBy)} 登记 · ${link.replaced ? "原件已被替代，保留历史关联" : "当前关联"}</small></li>`).join("")}</ul>` : "<p class=\"muted\">尚未关联执行记录。</p>";
            const form = canLink && item.applicability === "APPLICABLE" ? `<details class="plan-control__add"><summary>关联执行记录</summary><form class="plan-control__link" data-control-evidence="${safe(projectId)}" data-plan-id="${safe(plan.id)}" data-control-key="${safe(item.key)}">
              <label>已上传原件<select name="assetId" required><option value="">选择文件</option>${choices.map((asset) => `<option value="${safe(asset.id)}" data-version="${safe(asset.versionId)}">${safe(asset.filename)} · ${safe(asset.requestedPeriod)} · ${safe(asset.classLabel)}</option>`).join("")}</select></label>
              <label>记录类别<select name="recordType" required><option value="">请选择类别</option>${Object.entries(controlRecordTypes).map(([code, label]) => `<option value="${code}">${label}</option>`).join("")}</select></label>
              <label>记录覆盖开始<input name="periodStart" type="date" required></label><label>结束<input name="periodEnd" type="date" required></label>
              <label>设备或流程<input name="subject" maxlength="200" minlength="2" placeholder="例如：天然气流量计 A" required></label>
              <label>记录责任岗位<input name="ownerRole" maxlength="120" minlength="2" value="${safe(item.ownerRole)}" required></label>
              <button class="button button--secondary button--sm" type="submit" ${choices.length ? "" : "disabled"}>保存关联</button><p role="status"></p>
              ${choices.length ? "" : '<p class="muted">先到“数据与核算 → 材料与数据”上传原件并通过安全检查，再回来关联。</p>'}</form></details>` : "";
            return `<article class="plan-control"><div class="plan-control__head"><strong>${safe(item.title)}</strong>${statusChip(status, item.confirmed ? "" : "warn")}</div>
              <p class="plan-control__preview">${item.applicability === "NOT_APPLICABLE" ? `不适用：${safe(item.reason)}` : item.procedure ? safe(item.procedure) : "实际程序和适用性待核对"}</p>${proposalHtml}
              <details class="plan-control__detail"><summary>查看控制程序与核对点</summary>${item.applicability === "APPLICABLE"
                ? `<dl><div><dt>程序</dt><dd>${safe(item.procedure)}</dd></div><div><dt>频次或触发条件</dt><dd>${safe(item.frequency)}</dd></div><div><dt>责任岗位</dt><dd>${safe(item.ownerRole)}</dd></div><div><dt>形成的记录</dt><dd>${safe(item.record)}</dd></div></dl>`
                : item.applicability === "NOT_APPLICABLE" ? `<p>不适用依据：${safe(item.reason)}</p>` : item.procedure
                  ? `<p>待核建议；尚未判断适用性，不能视为已执行。</p><dl><div><dt>建议程序</dt><dd>${safe(item.procedure)}</dd></div><div><dt>建议频次</dt><dd>${safe(item.frequency)}</dd></div><div><dt>待核岗位</dt><dd>${safe(item.ownerRole)}</dd></div><div><dt>待核留痕</dt><dd>${safe(item.record)}</dd></div></dl>`
                  : "<p>尚未判断适用性，不能视为已执行。</p>"}${reviewPoints}
                ${item.applicability === "APPLICABLE" && plan.status === "SIGNED" ? `<div class="plan-control__records"><strong>执行证据索引 ${planHelpTip("执行证据", "企业上传并关联的实际执行记录。关联只建立索引，仍需具名人员核对文件内容与覆盖期间。")}</strong>${index}${form}<small>关联仅表示已归档，文件内容仍须由具名人员复核。</small></div>` : ""}</details></article>`;
          }
          return `<article class="plan-control" data-plan-control="${safe(item.key)}" data-plan-control-reviewed="${item.reviewed ? "true" : "false"}" data-proposal="${safe(JSON.stringify(proposal))}" data-original="${safe(JSON.stringify({ applicability: item.applicability, procedure: item.procedure, frequency: item.frequency, ownerRole: item.ownerRole, record: item.record, reason: item.reason }))}"><div class="plan-control__head"><strong>${safe(item.title)}</strong>${statusChip(status, item.confirmed ? "" : "warn")}</div>
            <p>${safe(item.prompt)}</p>${proposalHtml}${reviewPoints}<div class="plan-control__fields">
              <label>适用性<select name="applicability"><option value="UNDECIDED" ${item.applicability === "UNDECIDED" ? "selected" : ""}>待判断</option><option value="APPLICABLE" ${item.applicability === "APPLICABLE" ? "selected" : ""}>适用</option><option value="NOT_APPLICABLE" ${item.applicability === "NOT_APPLICABLE" ? "selected" : ""}>不适用</option></select></label>
              <label class="plan-control__wide">实际执行程序<textarea name="procedure" rows="2" maxlength="800" placeholder="说明企业实际怎样执行，不用模板代替事实">${safe(item.procedure)}</textarea></label>
              <label>频次或触发条件<input name="frequency" maxlength="120" value="${safe(item.frequency)}" placeholder="由企业实际程序确定"></label>
              <label>责任岗位<input name="ownerRole" maxlength="120" value="${safe(item.ownerRole)}" placeholder="如：能源管理员；不填人名"></label>
              <label class="plan-control__wide">形成的记录及存放位置<input name="record" maxlength="300" value="${safe(item.record)}" placeholder="如：校准证书，保存在设备台账"></label>
              <label class="plan-control__wide">不适用原因<input name="reason" maxlength="300" value="${safe(item.reason)}" placeholder="选择不适用时说明原因"></label></div>
            <div class="plan-data-editor__actions"><button class="button button--secondary button--sm" type="button" data-plan-control-save="${safe(projectId)}">保存本项</button><small>完整内容随整份计划提交确认</small></div></article>`;
        }).join("");
        return `<section class="plan-section plan-section--controls"><h4>${safe(section.title)} ${planHelpTip("质量控制项", "按设施列出应由专家核定的实际程序、岗位、频次和记录。内容完整后随整份计划提交统一确认。")}</h4><p>以下 8 类是法规控制框架，具体核对点是编制提示，不代表企业已经执行。每座设施分别判断适用性、实际程序、责任岗位与记录。</p>
          ${facilities.map(([id, name]) => { const facilityItems = section.items.filter((item) => item.facilityId === id); const reviewed = facilityItems.filter((item) => item.confirmed).length;
            return `<section class="plan-control-facility"><div class="plan-control-facility__head"><h5>${safe(name)}</h5><span>${reviewed}/${facilityItems.length} 项专家已确认</span>${editable ? '<button class="button button--secondary button--sm" type="button" data-plan-control-proposals>带入本设施待核建议</button>' : ""}</div>
              ${controlGroups.map(([label, codes]) => `<div class="plan-control-group"><h6>${label}</h6><div class="plan-control-list">${cards(id, codes)}</div></div>`).join("")}</section>`; }).join("")}</section>`;
      }
      if (["scope", "routes", "suppliers"].includes(section.id)) {
        const labels = { scope: "年度范围与判断边界", routes: "逐设施生产路线", suppliers: "前体与供应商来源" };
        const lineLabel = (line, index) => section.id === "scope" ? index ? "待专家核定" : "已登记范围" : section.id === "routes" ? line.includes(" 外协") ? "外协工序" : "生产关系" : "来源摘要";
        const routeGroups = [];
        if (section.id === "routes") for (const line of section.lines) {
          const isFacility = line.includes("生产：") && !line.includes("外协");
          if (isFacility || !routeGroups.length) routeGroups.push({ title: isFacility ? line.split("生产：")[0] : "其他产品路线", lines: [] });
          routeGroups[routeGroups.length - 1].lines.push(line);
        }
        return `<section class="plan-section plan-section--structured"><div class="plan-section__heading"><div><small>${safe(labels[section.id])}</small><h4>${safe(section.title)}</h4></div><span>${section.lines.length} 条摘要</span></div>
          ${section.id === "routes" ? `<div class="plan-route-groups">${routeGroups.map((group, index) => `<section class="plan-route-group"><div class="plan-route-group__head"><span>${String(index + 1).padStart(2, "0")}</span><h5>${safe(group.title)}</h5><small>${group.lines.length} 条路线事实</small></div><div class="plan-fact-list">${group.lines.map((line) => `<article class="plan-fact"><span>${safe(lineLabel(line, 0))}</span><p>${safe(line)}</p></article>`).join("")}</div></section>`).join("")}</div>`
            : `<div class="plan-fact-list">${section.lines.map((line, index) => `<article class="plan-fact"><span>${safe(lineLabel(line, index))}</span><p>${safe(line)}</p></article>`).join("")}</div>`}</section>`;
      }
      if (section.id !== "data") return `<section class="plan-section"><h4>${safe(section.title)}</h4><ul>${section.lines.map((line) => `<li>${safe(line)}</li>`).join("")}</ul></section>`;
      if (!editable) return `<section class="plan-section plan-section--data"><h4>${safe(section.title)} ${planHelpTip("计划数据项", "列明以后如何收集、核对和管理数据，不等于对应原件已经取得或业务数据已经核定。")}</h4><p class="plan-data-note">按环节查看计划项。实际来源和对账程序由企业提供事实、专家核定；建议原件不表示已经取得。</p>
        ${planDataStages.map(([stage, label]) => { const group = section.items.filter((item) => planDataStage(item) === stage); const missing = group.filter((item) => !item.source || !item.check).length; return group.length ? `<details class="plan-data-group"><summary class="plan-data-group__summary"><span><strong>${label}</strong><small>${group.length} 项计划内容 · ${group.filter((item) => item.request).length} 项资料收集${missing ? ` · ${missing} 项来源或核对待补` : ""}</small></span><span class="plan-data-group__toggle" aria-hidden="true"></span></summary><div class="plan-data-list">${group.map((item) => {
          const current = workspace && project && typeof window !== "undefined" ? window.LuminoMonitoringLineage?.itemLineage(workspace, project, plan, item) : null;
          const badge = current ? ({ PLAN_ONLY: "未独立采集", SUPPORTING_FILES: "原件待核", SUPPORTING_FACTS: "事实待核", NOT_COLLECTED: "待收资", UPLOADED: "原件待核", NEEDS_REVIEW: "候选待核", CONFIRMED: "事实已确认", BOUND: "已绑定核算", IN_SNAPSHOT: "已入快照", CALCULATED: "已测算", REVIEWED_RESULT: "结果已复核", PLAN_STALE: "计划待修订", SNAPSHOT_STALE: "快照已过期", PLAN_UNPINNED: "快照待更新" })[current.status] || "待核对" : "";
          return `<details class="plan-data-item"><summary class="plan-data-item__head"><span class="plan-data-item__identity"><small>${safe(item.facilityName)} · ${item.request ? "资料收集" : "来源与核对"}</small><strong>${safe(item.title)}</strong></span><span class="plan-data-item__meta"><small>${safe(planFrequency[item.frequency] || item.frequency)}</small>${badge ? `<em>${safe(badge)}</em>` : ""}</span></summary><div class="plan-data-item__body">
            <div class="plan-data-item__summary"><div><small>实际数据来源 ${planHelpTip("实际数据来源", "企业实际使用的系统、台账或计量点；缺失时由企业提供事实，专家核定后写入计划。")}</small><span>${safe(item.source || "待企业提供并由专家核对")}</span></div><div><small>责任岗位</small><span>${safe(item.owner || "待指定")}</span></div></div>
            <div class="plan-data-item__summary"><div><small>交叉核对与差异处理</small><span>${safe(item.check || "待专家确定")}</span></div><div><small>建议原件 ${planHelpTip("建议原件", "计划模板提示应核对的单据类型，不表示该原件已经上传或事实已获证实。")}</small><span>${safe((item.documents || []).join("、") || "需核对实际来源")}</span></div></div>
            <details><summary>查看监测方法与备注</summary><p>${safe(item.method)}</p>${item.note ? `<p>备注：${safe(item.note)}</p>` : ""}</details>
            ${workspace && project ? monitoringLineageHtml(workspace, project, plan, item, canLink) : ""}</div></details>`; }).join("")}</div></details>` : ""; }).join("")}</section>`;
      return `<section class="plan-section"><h4>修改数据来源与方法</h4><p class="plan-data-note">企业提交原始事实与单据；编制专家核定实际来源、参数方法和交叉核对规则。保存后提交独立复核。</p><div class="plan-data-editor">${section.items.map((item) =>
        `<article data-plan-item="${safe(item.key)}" data-plan-title="${safe(item.title)}" data-original="${safe(JSON.stringify({ method: item.method, frequency: item.frequency, owner: item.owner || "", note: item.note || "", source: item.source || "", check: item.check || "" }))}"><div class="plan-data-editor__head"><div><small>${safe(item.facilityName)} · ${item.request ? "资料收集" : "来源与核对"}</small><strong>${safe(item.title)}</strong><small>${item.confirmed ? "已随计划确认" : "待整份提交确认"}</small></div><span>${safe(planFrequency[item.frequency] || item.frequency)}</span></div>
          <div class="plan-data-editor__fields"><label>实际数据来源<textarea name="source" rows="2" maxlength="300" placeholder="如：仓库系统的逐批入库记录；需说明单据编号和计量点">${safe(item.source || "")}</textarea></label><label>交叉核对与差异处理<textarea name="check" rows="2" maxlength="500" placeholder="如：月末与领用及库存盘点核对；异常由谁调查">${safe(item.check || "")}</textarea></label><label class="plan-data-editor__wide">监测方法<textarea name="method" rows="3" maxlength="500">${safe(item.method)}</textarea></label><label>频次<select name="frequency">${Object.entries(planFrequency).map(([key, label]) => `<option value="${key}" ${key === item.frequency ? "selected" : ""}>${label}</option>`).join("")}</select></label><label>责任岗位<input name="owner" maxlength="60" value="${safe(item.owner || "")}" placeholder="如：仓管 / 生产主管"></label><label class="plan-data-editor__wide">备注<input name="note" maxlength="300" value="${safe(item.note || "")}"></label></div><div class="plan-data-editor__actions"><small>建议原件：${safe((item.documents || []).join("、") || "需核对")}</small><button class="button button--secondary button--sm" type="button" data-plan-save="${safe(projectId)}">保存本项</button><small>完整内容随整份计划提交确认</small></div></article>`).join("")}</div></section>`;
    }).join("");
    const comments = (plan.comments || []).map((item) => `<li><strong>${item.kind === "REVISION_REQUEST" ? "修订申请" : item.side === "LUMINO" ? "Lumino 批注" : "企业批注"} · ${safe(item.author)} · ${safe(item.section)}</strong> <small>${safe(when(item.at))}</small><br>${safe(item.text)}</li>`).join("");
    const [label, tone] = planStatus[plan.status];
    return `${showHead ? `<div class="plan-head">${statusChip(`第 ${plan.revision} 版 · ${label}`, tone)}<small>编制 ${safe(plan.preparedBy)}${plan.publishedAt ? ` · 发布 ${safe(when(plan.publishedAt))}` : ""}${plan.decidedAt ? ` · ${plan.status === "SIGNED" ? "签收" : "要求修改"} ${safe(plan.decidedBy)} ${safe(when(plan.decidedAt))}` : ""}${plan.current === false ? " · 年度范围已有改动" : ""}</small></div>` : ""}
      ${plan.decisionNote ? `<p class="estimate-review is-warn">修改要求：${safe(plan.decisionNote)}</p>` : ""}${sections}
      ${comments && (!sectionIds || sectionIds.includes("comments")) ? `<section class="plan-section"><h4>批注与修订申请</h4><ul class="verification-history">${comments}</ul></section>` : ""}`;
  }

  function monitoringLedgerFormsHtml(plan, { editable = false, projectId = "" } = {}) {
    const forms = plan?.ledgerFormDrafts || [];
    if (!forms.length) return "";
    const facilities = [...new Set(forms.map((form) => form.facilityName))];
    return `<section class="plan-ledger-forms" aria-label="监测台账字段与对账表">
      <div class="plan-ledger-forms__head"><div><h3>监测台账与对账表 ${planHelpTip("台账字段表", "这是计划要求企业日后记录哪些字段的受控表单结构，不是已经填入的业务台账；完整内容随整份计划提交确认。")}</h3><p>按当前设施和数据链生成字段结构，供专家核定实际系统、计量点、记录责任与对账规则。空表不代表企业已经执行；原始记录仍在“材料与数据”上传和确认。</p></div><span>${forms.filter((form) => form.confirmed).length}/${forms.length} 张专家已确认 · ${facilities.length} 座设施</span></div>
      <div class="plan-ledger-forms__list">${forms.map((form) => `<details class="plan-ledger-form"><summary><span class="plan-ledger-form__code">${safe(form.code)}</span><strong>${safe(form.title)}</strong><small>${safe(form.facilityName)} · ${form.confirmed ? "已随计划确认" : "待整份提交确认"}</small></summary>
        <div class="plan-ledger-form__body"><p><strong>关联的数据项：</strong>${safe(form.dataItems.join("、"))}</p>
        <div><strong>记录字段</strong><ol>${form.fields.map((field) => `<li>${safe(field)}</li>`).join("")}</ol></div>
        <dl><div><dt>实际来源</dt><dd>${safe(form.sources.join("；") || "待企业提供、专家核定")}</dd></div><div><dt>交叉核对</dt><dd>${safe(form.checks.join("；") || "待专家核定")}</dd></div><div><dt>责任岗位</dt><dd>${safe(form.ownerRoles.join("、") || "待企业确认")}</dd></div></dl>
        <p class="plan-ledger-form__note">${form.confirmed ? "本表字段及关联方法已由专家确认，将随签收版进入正式文件。" : "字段模板尚未写入正式文件。专家核对字段、实际来源和关联方法后，随整份计划提交确认。"}</p>
        ${editable ? `<div class="plan-ledger-form__actions"><button class="button button--secondary button--sm" type="button" data-plan-ledger-open="${safe(form.key)}">编辑字段</button><small>随整份计划提交确认</small></div><dialog class="plan-annex-dialog plan-ledger-dialog" data-plan-ledger-dialog="${safe(form.key)}" aria-label="编辑 ${safe(form.title)}"><form data-plan-ledger-form="${safe(projectId)}" data-key="${safe(form.key)}"><div class="plan-annex-dialog__head"><div><small>${safe(form.facilityName)} · ${safe(form.code)}</small><h3>编辑${safe(form.title)}字段</h3></div><button class="button button--secondary button--sm" type="button" data-plan-ledger-close>关闭</button></div><div class="plan-annex-dialog__body"><p>每行一个字段。实际来源、核对规则和责任岗位在关联的数据方法中修改；修改后随整份计划提交确认。</p><label>记录字段<textarea name="fields" rows="14" maxlength="4000" required>${safe(form.fields.join("\n"))}</textarea></label></div><div class="plan-annex-dialog__foot"><button class="button button--primary" type="submit">保存字段</button></div><p role="status"></p></form></dialog>` : ""}</div></details>`).join("")}</div></section>`;
  }

  function monitoringFlowHtml(plan) {
    const routes = plan?.processFlowDraft || [];
    if (!routes.length) return `<section class="plan-process-flow"><div class="plan-ledger-forms__head"><div><h3>工艺关系示意</h3><p>当前版本尚无可由年度范围生成的结构化路线。请核对上方文字摘要，并由专家关联受控边界图。</p></div></div></section>`;
    return `<section class="plan-process-flow" aria-label="工艺关系示意图"><div class="plan-ledger-forms__head"><div><h3>工艺关系示意图 · 待核定</h3><p>按原件线索和年度范围提出逐步路线。专家在“资料与候选”筛选并发送待核问题；企业收到后在“审核与核实”逐步回复差异及现场依据。专家核对后更新年度工序，再生成受控图。计量点、排放点和外协归属仍需现场资料核定。</p></div><span>${routes.length} 条产品路线</span></div>
      <div class="plan-process-flow__list">${routes.map((route, index) => `<figure class="plan-process-flow__route"><figcaption>${String(index + 1).padStart(2, "0")} · ${safe(route.facility)} → ${safe(route.product)}</figcaption>
        <div class="plan-process-flow__nodes"><div class="plan-process-flow__node"><small>投入 / 前体</small><strong>${route.precursors.length ? safe(route.precursors.map((item) => `CN ${item.cnCode || "待补"}`).join("、")) : "投入待核对"}</strong></div>
          ${route.steps?.length ? route.steps.map((step, stepIndex) => `<div class="plan-process-flow__node ${step.location === "OUTSIDE" ? "plan-process-flow__node--external" : ""}"><small>${step.location === "OUTSIDE" ? "设施外节点" : `设施内 · ${safe(route.facility)}`} · 第 ${stepIndex + 1} 步</small><strong>${safe(step.label)}</strong>${route.proposal ? "<span>Agent 候选 · 待双方核对</span>" : ""}</div>`).join("") : `<div class="plan-process-flow__node"><small>工序摘要</small><strong>${safe(route.process)}</strong></div>`}
          <div class="plan-process-flow__node"><small>产出</small><strong>${safe(route.product)}</strong><span>CN ${safe(route.cnCode || "待补")}</span></div></div>
        ${route.outsourced.length ? `<div class="plan-process-flow__outsourced"><strong>外协信息 · 排放归属待核</strong>${route.outsourced.map((step) => `<span>${safe(step.step || "工序待核")} · ${safe(step.contractor || "承包方待核")}</span>`).join("")}</div>` : ""}
        ${route.proposal ? `<div class="plan-process-flow__sources"><strong>候选依据</strong><ul>${[...new Set(route.steps.flatMap((step) => step.sources))].map((source) => `<li>${safe(source)}</li>`).join("")}</ul>${route.openQuestions?.length ? `<p>待双方核对：${safe(route.openQuestions.join("；"))}</p>` : ""}</div>` : ""}</figure>`).join("")}</div></section>`;
  }
  function monitoringBoundaryDraftHtml(plan) {
    const routes = plan?.processFlowDraft || [];
    if (!routes.length) return `<p class="plan-controlled-figure__missing">当前年度范围缺少可绘图的设施与产品关系，须先核对生产关系并提供现场图件。</p>`;
    return `<section class="plan-boundary-draft" aria-label="系统边界工作图"><div class="plan-boundary-draft__head"><h3>系统边界工作图 · 待核定</h3><p>虚线框表示待核对的设施范围；图中的候选步骤来自原件线索，实际排放源流、计量点、用能点及外协边界归属均未确认。</p></div><div class="plan-boundary-draft__list">${routes.map((route, index) => `<figure><figcaption>${String(index + 1).padStart(2, "0")} · ${safe(route.facility)} / ${safe(route.product)}</figcaption><div class="plan-boundary-draft__path"><div class="plan-boundary-draft__input"><small>设施外投入 / 前体</small><strong>${route.precursors.length ? safe(route.precursors.map((item) => `CN ${item.cnCode || "待核"}`).join("、")) : "投入待核"}</strong></div><span class="plan-boundary-draft__arrow" aria-hidden="true">→</span><div class="plan-boundary-draft__facility"><small>设施边界 · ${safe(route.facility)} · 待现场核定</small><div><strong>${safe(route.steps?.filter((step) => step.location !== "OUTSIDE").map((step) => step.label).join(" → ") || route.process)}</strong><span>→</span><strong>${safe(route.product)} · CN ${safe(route.cnCode || "待核")}</strong></div><p>用能点、排放源流、计量点：待企业提供并由专家核定</p></div></div>${route.steps?.some((step) => step.location === "OUTSIDE") ? `<div class="plan-boundary-draft__external"><strong>边界外步骤 · 排放归属待核</strong>${route.steps.map((step, stepIndex) => step.location === "OUTSIDE" ? `<span>第 ${stepIndex + 1} 步 · ${safe(step.label)}</span>` : "").join("")}</div>` : route.outsourced.length ? `<div class="plan-boundary-draft__external"><strong>设施外协作 · 排放归属待核</strong>${route.outsourced.map((step) => `<span>${safe(step.step || "工序待核")} · ${safe(step.contractor || "承包方待核")}</span>`).join("")}</div>` : ""}${route.proposal ? `<small>Agent 候选 · 请在第 04 章核对完整先后顺序与原件定位</small>` : ""}</figure>`).join("")}</div></section>`;
  }
  function monitoringChapterFigureHtml(plan, number, diagramFiles) {
    const diagramId = plan?.content?.sections?.find((section) => section.id === "annex")?.items?.find((row) => row.number === 13)?.diagramEvidenceId;
    const controlled = diagramId ? `<figure class="plan-controlled-figure" data-plan-controlled-figure="${safe(diagramId)}"><figcaption>第 04、13 章共用的受控系统边界与工艺流程图 · ${safe(diagramFiles.find((file) => file.id === diagramId)?.filename || "图件原件")}</figcaption><img alt="第 ${safe(number)} 章关联的受控系统边界与工艺流程图" hidden><p role="status">打开本章时加载当前计划版本关联的图件原件。</p><small>证据编号 ${safe(diagramId)} · 请对照正文核对设施、工序、前体、能源流、排放点和外协归属</small></figure>` : "";
    if (controlled) return `<div class="plan-annex-row__figure">${controlled}</div>`;
    return `<div class="plan-annex-row__figure">${number === 13 ? `<p class="plan-controlled-figure__missing">本版尚未关联受控系统边界图；下方工作图须由企业现场图件和专家判断核定。</p>${monitoringBoundaryDraftHtml(plan)}` : `${monitoringFlowHtml(plan)}<p>核对各产品路线后，请在第 13 章核对同一受控图件的系统边界与源流。</p>`}</div>`;
  }

  // The 22 Annex II A.5 topics are a review map, not a claim that the current
  // summary workbook contains a complete, approved monitoring plan.
  const monitoringTopics = [
    ["01", "版本、日期与批准", "version", "系统已有版本和具名决定；仍需正式批准页"],
    ["02", "装置与生产工艺", "scope", "已带入设施名称；设备、工序和计量点待核对"],
    ["03", "产品、CN 与功能单位", "scope", "已带入产品和 CN；功能单位、规格待补"],
    ["04", "生产流程与路线", "scope", "已有关系摘要；流程边界待专家确认"],
    ["05", "非 CBAM 商品", "scope", "待区分自产、转售及非本装置商品"],
    ["06", "免费配额基准", "scope", "待专家确定适用基准和年度来源"],
    ["07", "监测方法与计量系统", "method", "已有收集建议；逐参数方法待编制"],
    ["08", "计算因子与取样", "method", "待登记因子、取样和适用依据"],
    ["09", "排放源流", "method", "待逐工序列出源流与计量点"],
    ["10", "计算或测量方法", "method", "待写公式、单位和数据源层级"],
    ["11", "测量法排放源", "method", "待专家判断测量法是否适用及其依据"],
    ["12", "原铝 PFC", "method", "待专家判断适用或说明不适用"],
    ["13", "系统边界图", "scope", "待上传并确认受控图件"],
    ["14", "前体来源与消耗", "scope", "已有前体线索；批次、用量和声明待核"],
    ["15", "零税率燃料", "method", "待专家判断适用或说明不适用"],
    ["16", "可测量热进出", "method", "待核对热量流或说明不适用"],
    ["17", "厂内电力", "method", "待核对购入、自发自用及外送电量"],
    ["18", "间接排放实际值证据", "method", "待判断适用性及数据证明路径"],
    ["19", "进口电力实际值证据", "method", "待判断适用性及数据证明路径"],
    ["20", "废气流", "method", "待判断适用或说明不适用"],
    ["21", "碳捕集与封存", "method", "待判断适用或说明不适用"],
    ["22", "质量控制体系", "quality", "已有逐设施控制项；执行记录和具名责任待核"],
  ];
  const monitoringTopicList = (group) => {
    const topics = monitoringTopics.filter(([, , key]) => key === group);
    const enterprise = new Set(["02", "03", "14", "17"]);
    const joint = new Set(["04", "05", "13", "22"]);
    return `<details class="plan-coverage" ${topics.length === 1 ? "open" : ""}><summary>查看 ${topics.length} 项要求与待核对内容</summary><div class="plan-topic-list" aria-label="监测计划内容核对清单">${topics.map(([number, title, , note]) =>
      `<div class="plan-topic"><span class="plan-topic__number">${number}</span><strong>${title}</strong><small>${enterprise.has(number) ? "企业提供事实 · 专家核对" : joint.has(number) ? "企业与专家共同核对" : "专家判断与编制"} · ${note}</small></div>`).join("")}</div></details>`;
  };
  const planHelpTip = (label, explanation) => `<span class="portal-help-tip" tabindex="0" role="img" aria-label="${safe(label)}：${safe(explanation)}" data-tip="${safe(explanation)}"></span>`;
  function monitoringAnnexHtml(plan, group, { editable = false, projectId = "", diagramFiles = [], diagramUploadMaterialRequestId = "", audience = "customer", templateSuggestions = [] } = {}) {
    const focused = group === "all";
    const topics = focused ? monitoringTopics : monitoringTopics.filter(([, , key]) => key === group);
    const firstChapter = focused && topics.some(([number]) => number === "02") ? "02" : topics[0]?.[0];
    const items = plan?.content?.sections?.find((section) => section.id === "annex")?.items || [];
    const chineseFirst = plan?.content?.languageWorkflow === "ZH_FIRST";
    const textField = chineseFirst ? "chineseText" : "englishText";
    const workingDraft = ["DRAFT", "IN_REVIEW"].includes(plan.status);
    const legacyMessage = workingDraft
      ? "这是一份正在编制的工作稿。本章尚无专家已保存的正文；后续保存后会在这里显示，独立复核与企业确认前均非最终版。"
      : audience === "expert"
      ? "当前签收版没有结构化正式章节。请起草修订版，逐项核对企业事实并编制内容；旧版保持只读。"
      : audience === "reviewer"
        ? "当前签收版没有结构化正式章节。请等待编制专家提交修订版，再对实际内容和依据独立复核。"
        : "当前版本没有结构化正式章节。这不是你漏填或未展开；请在“版本与交付”申请修订，由编制专家补齐、独立复核后再由企业签收。";
    const rows = topics.map(([number, title, , prompt]) => {
      const item = items.find((row) => row.number === Number(number));
      const available = focused && (editable || audience === "customer" || audience === "reviewer") ? templateSuggestions.filter((row) => row.number === Number(number)) : [];
      const linkedIds = Object.values(item?.paragraphCandidateIds || {}).flat();
      const suggestion = item?.[textField] ? available.find((row) => row.source === "ASSISTED" && row.candidates?.some((candidate) => linkedIds.includes(candidate.id))) || available.find((row) => row.source === "ASSISTED") || available[0]
        : available.find((row) => row.source === "ASSISTED" && row.current !== false) || available.find((row) => row.source !== "ASSISTED") || null;
      const chapterCandidates = [...new Map(available.filter((row) => row.source === "ASSISTED")
        .flatMap((row) => row.candidates || []).map((candidate) => [candidate.id, candidate])).values()];
      const hasDraft = !item?.[textField] && Boolean(suggestion);
      const paragraphs = String(item?.[textField] || "").split(/\n\s*\n|\n/).map((text) => text.trim()).filter(Boolean);
      const paragraphCitations = item?.paragraphCandidateIds || {};
      const previewParagraphs = hasDraft ? String(suggestion[textField] || "").split(/\n\s*\n|\n/).map((text) => text.trim()).filter(Boolean) : [];
      const done = plan.annexReadiness?.missing?.every((row) => row.number !== Number(number));
      const methods = plan.content.sections.find((section) => section.id === "data")?.items || [];
      const controls = plan.content.sections.find((section) => section.id === "controls")?.items || [];
      const forms = plan.ledgerFormDrafts || [];
      const relatedReady = Number(number) === 7 ? methods.length > 0 && forms.length > 0 && methods.every((row) => row.method?.trim() && row.source?.trim() && row.check?.trim() && row.owner?.trim()) && forms.every((form) => form.fields.length && form.sources.length && form.checks.length && form.ownerRoles.length)
        : Number(number) === 22 ? controls.length > 0 && controls.every((row) => row.reviewed) : true;
      const review = plan.chapterReview?.[Number(number)];
      const canAccept = review ? review.canAccept : done && relatedReady && !item?.confirmed;
      const blockers = review?.blockers || (!done ? [hasDraft ? "核对候选，并保存本章正式正文、判断依据及证据编号" : "补齐本章正式正文、判断依据及证据编号"] : !relatedReady ? ["补齐本章关联明细"] : []);
      const label = item?.confirmed ? "专家已认可" : canAccept ? item?.applicability === "NOT_APPLICABLE" ? "不适用说明待提交" : "内容齐备 · 待提交" : done ? "关联明细待补" : item?.[textField] ? "待核工作稿" : hasDraft && suggestion.source === "ASSISTED" ? "中文候选待审" : hasDraft ? "中文模板待审" : workingDraft ? "工作稿 · 本章编制中" : items.length ? "待补充与复核" : "旧版无正式章节";
      const chapterPrompt = item?.diagramEvidenceId && Number(number) === 13 ? "已关联受控图件；请对照正文核对设施、工序、表计和外协归属" : prompt;
      const fileOptions = diagramFiles.map((file) => `<option value="${safe(file.id)}" ${file.id === item?.diagramEvidenceId ? "selected" : ""}>${safe(file.filename)} · ${safe(file.sha256?.slice(0, 12))}</option>`).join("");
      return `<article class="plan-annex-row" ${focused ? `data-plan-chapter-row="${number}" ${number === firstChapter ? "" : "hidden"}` : ""}><div class="plan-annex-row__head"><span>${number}</span><div><strong>${safe(title)}</strong><small>${safe(chapterPrompt)}</small></div>${statusChip(label, item?.confirmed ? "" : "warn")}${editable && item?.number !== 1 ? `<div class="plan-annex-row__actions"><button class="button button--secondary button--sm" type="button" data-plan-annex-open="${number}">${hasDraft ? "查看或修改本章" : blockers.length ? "补充或修改" : "修改本章"}</button>${planHelpTip("修改本章", "候选已预填在编辑面板。来源和证据均满足要求的 Agent 候选可在整份提交时统一采用；模板、缺证或有差异的内容请在这里修改或保存待核稿。")}</div>` : ""}</div>
        ${focused && editable && item?.number !== 1 ? `<div class="plan-annex-row__readiness" role="status">${item.confirmed ? "本章已认可；修改后需重新审核。" : blockers.length ? `待补 ${blockers.length} 项 · ${safe(blockers[0])}${blockers.length > 1 ? "等" : ""}。${hasDraft ? suggestion.source === "ASSISTED" ? "可尝试整份提交；若仍有缺项，再查看或修改本章。" : "打开“查看或修改本章”补齐模板缺项。" : "打开“补充或修改”。"}` : "内容齐备；可直接认可或在整份提交时一并确认。"}</div>` : ""}
        <details class="plan-annex-row__detail" ${focused ? "open" : ""}><summary>${hasDraft ? suggestion.source === "ASSISTED" ? "中文初稿 · 待专家核改" : "中文模板 · 待专家核改" : "查看本项内容"}</summary>${item?.number === 1 ? `<p>第 ${safe(plan.revision)} 版 · ${safe(plan.preparedBy || "待编制")} 编制${plan.reviewedBy ? ` · ${safe(plan.reviewedBy)} 复核` : ""}</p>` : item?.[textField] ? `<div class="plan-annex-row__body">${focused ? paragraphs.map((paragraph, index) => `<div class="plan-annex-paragraph" data-plan-paragraph="${index}"><p data-plan-paragraph-text lang="${chineseFirst ? "zh-CN" : "en"}">${safe(paragraph)}</p><button class="text-button" type="button" data-plan-candidate-open="${number}">${audience !== "expert" ? "查看本段依据" : "查看本段候选与原件"}</button><small class="plan-annex-paragraph__sources">${paragraphCitations[index]?.length ? `已关联 ${paragraphCitations[index].length} 条原件线索` : "尚未关联本段原件"}</small>${planHelpTip("本段依据", audience !== "expert" ? "查看专家登记的判断依据与证据编号。尚未关联原件的段落不能视为已获佐证。" : "打开本段正文、章节候选和原件线索。当前尚未逐段绑定的来源会明确标注，不能视为本段已获佐证。")}</div>`).join("") : `<p lang="${chineseFirst ? "zh-CN" : "en"}">${safe(item[textField])}</p>`}<small>判断依据：${safe(item.basis || "待补")} · 证据：${safe(item.evidence || "待补")}</small></div>` : hasDraft && focused ? `<div class="plan-annex-row__body plan-annex-row__body--draft"><div class="plan-annex-draft__head"><strong>${suggestion.source === "ASSISTED" ? "已有中文初稿" : "已有中文模板"}</strong><small>${audience === "reviewer" ? "供复核人提前阅读 · 尚未提交独立复核" : "供企业提前了解、专家继续核改 · 尚未计入正式正文"}</small></div>${previewParagraphs.map((paragraph, index) => `<div class="plan-annex-paragraph plan-annex-paragraph--draft" data-plan-draft-paragraph="${index}"><p data-plan-paragraph-text lang="zh-CN">${safe(paragraph)}</p><button class="text-button" type="button" data-plan-candidate-open="${number}">${audience === "customer" ? "查看本段来源说明" : "查看本段候选与原件"}</button></div>`).join("")}<small>${audience === "customer" ? "本段仍是未审核的工作内容；专家核对、修改并保存后，才会计入正式正文。" : audience === "reviewer" ? "当前仅供提前阅读；专家保存正文并提交独立复核后，才能作出复核决定。" : "中文候选须核对原件并完善缺项；内容完整后，整份提交时统一确认。"}</small></div>` : hasDraft ? `<div class="plan-annex-row__body"><strong>${suggestion.source === "ASSISTED" ? "依据原件生成的中文候选" : "基于已确认范围的中文模板"} · 尚未采用</strong><p>${safe(suggestion[textField])}</p>${suggestion.facts.length ? `<small>${suggestion.source === "ASSISTED" ? "原件定位" : "已带入的项目事实"}：${safe(suggestion.facts.join("；"))}</small>` : ""}</div>` : `<p class="muted">${items.length ? `尚未形成经专家编制的${chineseFirst ? "中文" : "英文"}内容。` : workingDraft ? "本章尚无专家已保存的正文，仍在编制中。" : "此版本未编制结构化正式章节；旧版内容仍可在上方摘要查看。"}</p>`}</details>
        ${focused && [4, 13].includes(Number(number)) ? monitoringChapterFigureHtml(plan, Number(number), diagramFiles) : ""}
        ${focused && audience !== "customer" && item?.number === 7 ? `<div class="plan-annex-row__related"><span>整份提交时一并核对 ${methods.length} 项数据方法和 ${forms.length} 张台账。</span><button class="text-button" type="button" data-plan-related-open="data,ledgers">查看关联明细 ↓</button></div>` : focused && audience !== "customer" && item?.number === 22 ? `<div class="plan-annex-row__related"><span>整份提交时一并核对 ${controls.length} 项逐设施控制。</span><button class="text-button" type="button" data-plan-related-open="controls">查看关联明细 ↓</button></div>` : ""}
        ${focused && item?.number !== 1 ? `<dialog class="plan-annex-dialog plan-candidate-dialog" data-plan-candidate-dialog="${number}" data-paragraph-citations="${safe(JSON.stringify(paragraphCitations))}" data-project="${safe(projectId)}" aria-label="${safe(title)}的${audience === "expert" ? "候选与原件" : "正文依据"}"><div class="plan-annex-dialog__head"><div><small>第 ${safe(number)} 章 · 正文依据</small><h3>${safe(title)} · ${audience !== "expert" ? "正文依据" : "候选与原件"}</h3></div><button class="button button--secondary button--sm" type="button" data-plan-candidate-close>关闭</button></div><div class="plan-annex-dialog__body"><section class="plan-candidate-dialog__selected" data-plan-selected-section hidden><div class="plan-candidate-dialog__selected-head"><h4>当前段落</h4><button class="text-button" type="button" data-plan-paragraph-expand>展开全文</button></div><p data-plan-selected-paragraph></p><small data-plan-link-status>本段尚未关联原件线索；下方显示同章候选，需逐项核对后才能关联。</small></section><p class="plan-candidate-dialog__note">${suggestion?.source === "ASSISTED" ? `同章候选由 Agent 依据原件线索起草；它们不是已获确认的段落证据。${suggestion.current === false ? "原件或已确认范围已有变化，关联前须重新核对原件。" : ""}` : suggestion ? "同章中文模板基于年度范围生成，目前没有逐份原件引用。" : audience !== "expert" ? "此处展示专家随本章登记的判断依据与证据编号；若本段没有关联原件，请在审核页提出补充要求。" : "本章没有可用的 Agent 候选；请核对专家登记的依据和证据编号。"}</p>${item?.basis || item?.evidence ? `<section><h4>专家登记的章节依据 ${planHelpTip("章节依据", "专家在章节编辑抽屉中登记的专业判断与证据编号。这里按章记录，尚未逐段绑定原件。")}</h4><p>${safe(item.basis || "尚未登记判断依据")}</p><small>证据编号：${safe(item.evidence || "尚未登记")}</small>${item.diagramEvidenceId && editable ? `<button class="text-button" type="button" data-expert-evidence="${safe(item.diagramEvidenceId)}" data-filename="受控边界图">打开受控边界图原件</button>` : ""}</section>` : audience !== "expert" ? `<p class="plan-candidate-dialog__empty">本章尚未登记可核对的判断依据或原件。请在“审核与核实”提出具体修改意见。</p>` : ""}${suggestion ? `<details class="plan-candidate-dialog__draft"><summary>查看同章中文候选 ${planHelpTip("中文候选", "供专家核对和改写的草稿；它不是已经批准的正文，也不自动证明当前段落。")}</summary><p lang="zh-CN">${safe(suggestion.chineseText)}</p></details>${suggestion.basis ? `<details class="plan-candidate-dialog__draft"><summary>查看候选起草依据</summary><p>${safe(suggestion.basis)}</p></details>` : ""}<section><h4 data-plan-candidate-heading>${suggestion.source === "ASSISTED" ? "同章原件线索" : "已带入的范围事实"}</h4><p class="plan-candidate-dialog__hint">已关联的线索优先显示；其余按正文文字相似度排序。相似匹配只是帮助查找，不能代替原件核对。${planHelpTip("候选与原件", "候选是 Agent 起草的事实表述；原件是客户上传的文件。只有专家核对原文与当前段落后，才可将线索关联到正文。")}</p>${chapterCandidates.length ? `<ol class="plan-candidate-dialog__sources" data-plan-primary-candidates>${chapterCandidates.map((candidate) => `<li><strong>${safe(candidate.fact)}</strong><p>原文：${safe(candidate.quote)}</p><small>${safe(candidate.filename)} · ${safe(candidate.sourceRef)}${candidate.current === false ? " · 来源清单已变化，须重核" : ""}</small><div class="plan-candidate-dialog__actions">${editable && Boolean(item?.[textField]) && candidate.id ? `<label class="plan-candidate-dialog__link"><input type="checkbox" data-plan-candidate-id="${safe(candidate.id)}"><span>关联本段</span></label>` : ""}${candidate.evidenceId ? `<button class="text-button" type="button" data-expert-evidence="${safe(candidate.evidenceId)}" data-filename="${safe(candidate.filename)}">打开原件</button>` : ""}</div></li>`).join("")}</ol><details class="plan-candidate-dialog__more" data-plan-more-candidates hidden><summary>查看其他同章线索</summary><ol class="plan-candidate-dialog__sources" data-plan-other-candidates></ol></details>` : `<ul class="plan-candidate-dialog__sources">${suggestion.facts.map((fact) => `<li>${safe(fact)}</li>`).join("") || "<li>尚无项目事实或原件定位</li>"}</ul>`}</section>` : ""}</div><div class="plan-annex-dialog__foot">${editable && Boolean(item?.[textField]) && chapterCandidates.some((candidate) => candidate.id) ? `<button class="button button--secondary" type="button" data-plan-candidate-link hidden>保存本段关联</button>` : ""}${editable ? `<button class="button button--primary" type="button" data-plan-candidate-edit="${number}">核对后编辑本章</button>` : ""}</div></dialog>` : ""}
        ${editable && item?.number !== 1 ? `<dialog class="plan-annex-dialog" data-plan-annex-dialog="${number}" aria-label="审核 ${safe(title)}"><form data-plan-annex-form="${safe(projectId)}" data-number="${number}"><div class="plan-annex-dialog__head"><div><small>附件 II A.5 · ${number}</small><h3>${safe(title)}</h3></div><button class="button button--secondary button--sm" type="button" data-plan-annex-close>关闭</button></div><div class="plan-annex-dialog__body"><div class="plan-chapter-review-summary"><strong>${item.confirmed ? "修改已确认章节" : blockers.length ? `待处理 ${blockers.length} 项` : "内容齐备"}</strong><p>${safe(prompt)}。核对候选与原件；内容无误可直接认可，有差异可在下方修改，事实待核时先保存待核稿。认可后仍须独立复核及企业确认。</p>${blockers.length ? `<ul>${blockers.map((reason) => `<li>${safe(reason)}</li>`).join("")}</ul>` : ""}${suggestion ? `<button class="text-button" type="button" data-plan-candidate-open="${number}">查看本章候选与原件</button>` : ""}</div>
          ${suggestion ? `<div class="plan-annex-dialog__template"><strong>${suggestion.source === "ASSISTED" ? "带原件定位的中文候选" : "范围中文模板"}已填入编辑区</strong><p>内容已预填；发现错误或缺证时在此修改。尚未核实的内容先保存工作稿并向企业核实。</p>${suggestion.facts.length ? `<small>${suggestion.source === "ASSISTED" ? "原件定位" : "范围事实"}：${safe(suggestion.facts.join("；"))}</small>` : ""}<button class="button button--secondary button--sm" type="button" data-plan-template-reset>恢复候选文字</button></div>` : ""}
          ${suggestion?.jobId && suggestion.current !== false && !item?.[textField] ? `<details class="plan-candidate-quality"><summary>候选与项目明显不符？记录原因并舍弃</summary><p>舍弃只影响这条 Agent 候选，不改动客户原件或正式章节。请区分资料不足、范围错误与候选推断错误。</p><label>偏差类型<select data-plan-quality-reason><option value="">选择原因</option><option value="客户资料不足">客户资料不足</option><option value="已确认范围有误">已确认范围有误</option><option value="原件引用或理解错误">原件引用或理解错误</option><option value="候选推断与事实不符">候选推断与事实不符</option></select></label><label>具体差异<textarea data-plan-quality-detail rows="3" maxlength="400" placeholder="指出哪项工序、设施、数据或原件不符"></textarea></label><button class="button button--secondary button--sm" type="button" data-plan-candidate-discard="${safe(suggestion.jobId)}">记录偏差并舍弃候选</button><p role="status"></p></details>` : ""}
          ${item.conditional ? `<label>适用性<select name="applicability"><option value="UNDECIDED" ${item.applicability === "UNDECIDED" ? "selected" : ""}>待判断</option><option value="APPLICABLE" ${item.applicability === "APPLICABLE" ? "selected" : ""}>适用</option><option value="NOT_APPLICABLE" ${item.applicability === "NOT_APPLICABLE" ? "selected" : ""}>不适用，须说明依据</option></select></label>` : `<input type="hidden" name="applicability" value="APPLICABLE">`}
          <label>${chineseFirst ? "中文确认稿" : "英文计划内容"} / 不适用说明<textarea name="${textField}" rows="8" maxlength="6000" placeholder="${chineseFirst ? "请写明实际装置、方法和边界；不适用时说明实际原因。" : "Describe the actual installation, method and scope in English."}" ${suggestion ? `data-plan-template-text="${safe(suggestion[textField])}"` : ""}>${safe(item[textField] || suggestion?.[textField] || "")}</textarea></label>
          <label>法规或专业判断依据<textarea name="basis" rows="3" maxlength="2000" placeholder="写明适用规则、项目判断与仍需核实的问题。">${safe(item.basis || suggestion?.basis || "")}</textarea></label>
          <label>企业事实与证据编号<textarea name="evidence" rows="3" maxlength="1000" placeholder="填写已核对的原件名称、版本和证据编号；仅有候选时请先核对。">${safe(item.evidence || (suggestion?.source === "ASSISTED" ? suggestion.facts.join("；").slice(0, 1000) : ""))}</textarea></label>
          ${item.number === 13 ? `<label>受控边界图原件（PNG/JPEG）<select name="diagramEvidenceId"><option value="">尚未关联</option>${fileOptions}</select></label>${diagramUploadMaterialRequestId ? `<div class="plan-diagram-upload" data-plan-diagram-upload="${safe(projectId)}" data-material-request="${safe(diagramUploadMaterialRequestId)}"><strong>工艺与边界图样候选</strong><p>图样依据本版年度范围绘制；若工序尚未确认，会叠加带原件定位的 Agent 候选并禁止保存受控图。企业与专家核对实际工序、计量点、排放点及外协归属后，专家才能生成并关联正式图件。</p><div class="action-bar"><button class="button button--primary button--sm" type="button" data-plan-diagram-confirm hidden>确认图样并保存</button></div><img data-plan-diagram-preview alt="待专家确认的工艺关系与系统边界图候选" hidden><p data-plan-diagram-feedback role="status">${plan.processFlowDraft?.length ? "正在生成候选；请核对装置、投入、外协、产品和待核实标记。确认前不会进入正式计划。" : "当前缺少可用的设施与产品关系，请先补齐并确认年度范围。"}</p></div>` : ""}<small>专家确认的图件通过安全检查后，在上方选择并保存本章；正式文件将校验原件哈希后嵌入。</small>` : ""}</div><div class="plan-annex-dialog__foot"><button class="button button--secondary" type="submit" value="save">保存待核稿</button><button class="button button--primary" type="submit" value="accept">${hasDraft ? "核对无误，采用并认可本章" : "核对无误，认可本章"}</button></div><p role="status"></p></form></dialog>` : ""}</article>`;
    });
    const completed = topics.filter(([number]) => plan.annexReadiness?.missing?.every((row) => row.number !== Number(number))).length;
    const savedChapters = topics.filter(([number]) => Number(number) !== 1
      && String(items.find((item) => item.number === Number(number))?.[textField] || "").trim()).length;
    const suggestions = topics.filter(([number]) => templateSuggestions.some((row) => row.number === Number(number) && !items.find((item) => item.number === Number(number))?.[textField])).length;
    const outline = focused ? `<nav class="plan-document__outline" aria-label="监测计划章节目录">${topics.map(([number, title]) => {
      const done = plan.annexReadiness?.missing?.every((row) => row.number !== Number(number));
      const chapter = items.find((item) => item.number === Number(number));
      const candidate = templateSuggestions.find((row) => row.number === Number(number) && !chapter?.[textField]);
      const canSubmit = plan.chapterReview?.[Number(number)]?.canAccept ?? done;
      return `<button type="button" data-plan-chapter="${number}" aria-current="${number === firstChapter ? "true" : "false"}" class="${number === firstChapter ? "is-active" : ""}"><span>${number} · ${safe(title)}</span><small>${number === "01" ? "系统生成" : chapter?.confirmed ? "专家已认可" : canSubmit ? "已编制 · 随提交确认" : chapter?.[textField] ? "待核工作稿" : candidate?.source === "ASSISTED" ? "中文初稿 · 待专家审核" : candidate ? "中文模板 · 待专家审核" : "待编制"}</small></button>`;
    }).join("")}</nav>` : "";
    return `<section class="plan-annex${focused ? " plan-document" : ""}"><div class="plan-annex__head"><h4>${focused ? "章节正文" : chineseFirst ? "中文确认稿内容" : "旧版正式计划内容"} ${focused ? planHelpTip("章节正文", "这里逐章阅读正式计划。Agent 候选仅供参考；专家通读整份正文与关联明细；发现问题再编辑，内容齐备时由整份提交统一确认。") : ""}</h4><span>${focused ? `${savedChapters}/21 章工作稿已保存 · 第 01 章系统生成` : `${completed}/${topics.length} 项已编制`}${suggestions ? ` · ${suggestions} 项中文候选待审` : ""}</span></div>${items.length ? "" : `<p class="plan-annex__legacy">${safe(legacyMessage)}${!workingDraft && audience === "customer" && group !== "version" ? ' <button class="text-button" type="button" data-plan-go="review">前往申请修订 →</button>' : ""}</p>`}<div class="${focused ? "plan-document__layout" : ""}">${outline}<div class="plan-annex__list">${rows.join("")}</div></div></section>`;
  }
  const monitoringTab = (key, label, body, selected = false) => `<section class="plan-tab-panel" data-plan-panel="${key}" aria-label="${label}" ${selected ? "" : "hidden"}>${body}</section>`;
  const monitoringTabs = (tabs) => `<nav class="cbam-section-tabs plan-tabs" aria-label="监测计划内部页面">${tabs.map(([key, label], index) =>
    `<button type="button" data-plan-tab="${key}" class="${index ? "" : "is-active"}" aria-current="${index ? "false" : "page"}">${label}</button>`).join("")}</nav>`;

  function monitoringDataChainCoverage(items) {
    const has = (code) => items.some((item) => item.dataItemCode === code);
    const state = (code, missing) => {
      const found = items.filter((row) => row.dataItemCode === code);
      return !found.length ? missing : found.every((item) => item.source && item.check)
        ? "计划已写明来源与对账；执行证据仍需核验" : "已列为计划项；实际来源或对账规则待补";
    };
    const precursor = has("PRECURSOR_T");
    const rows = [
      ["01", "前体采购与入库", "逐批采购、到货、称重、供应商和库存入账", precursor ? state("RAW_RECEIPT", "尚无独立入库计划项；入库单只作为前体用量的备选原件") : "本版未列前体用量；先核对适用性"],
      ["02", "前体领用与下料", "按产品、前体和生产批次记录实际领用", precursor ? state("PRECURSOR_T", "尚无领用计划项") : "本版未列前体用量；先核对适用性"],
      ["03", "库存与物料平衡", "期初、期末、退料、边角料和在制品；对照入库、领用与产出", precursor ? state("RAW_BALANCE", "尚无独立库存与物料平衡计划项") : "本版未列前体用量；先核对适用性"],
      ["04", "成品入库、产量与出库", "区分合格品产量、成品库存、发运及出口；按产品与 CN 核对", state("FINISHED_MOVEMENT", "已有产量汇总时，仍需独立核对成品出入库与出口")],
      ["05", "外协往返与用能", "逐批发出、回厂、损耗与外协方计量或分摊证据", state("OUTSOURCED_MOVEMENT", has("OUTSOURCED_GAS_NM3") ? "已有用气项，但缺外协往返计划项" : "本版未列外协往返；核对是否存在相关工序")],
      ["06", "电力与计量", "购电、自发自用、外送和计量设备证据", state("ELECTRICITY_FLOW", "尚无独立电力数据来源计划项；适用性待专家判断")],
    ];
    return `<details class="plan-data-chain" aria-label="业务数据链完整性"><summary class="plan-data-chain__head"><span><small>计划方法覆盖检查</small><strong>从原料到成品的 6 个记录环节</strong></span><span>查看覆盖与缺口</span></summary><p class="plan-data-chain__note">逐环节检查计划是否写明来源和对账；不代表原始数据已取得。</p><div class="plan-data-chain__list">${rows.map(([number, title, purpose, gap]) => `<div class="plan-data-chain__row"><span>${number}</span><div><strong>${title}</strong><small>${purpose}</small></div><p>${gap}</p></div>`).join("")}</div></details>`;
  }

  function customerMonitoringPlanSection(data, project, responsibility = "") {
    const state = (data.monitoringPlan || []).find((item) => item.projectId === project?.id);
    const isPreview = Boolean(state?.preview);
    const plan = state?.preview || state?.published;
    const when = (value) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "";
    const roles = data.user?.roles || [];
    const canEdit = !project.sealedAt && roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canSign = canEdit && !isPreview && plan?.status === "PUBLISHED" && plan.current;
    const source = `<section class="plan-source" aria-label="计划内容来源与分工"><div><small>01 · 企业事实</small><strong>客户直接维护与确认</strong><p>产品、CN、设施、前体和生产关系从年度范围带入；工艺、仪表、单据、岗位与实际控制做法仍须由企业核对。</p><button class="text-button" type="button" data-customer-view="products">查看产品与设施 →</button></div>
      <div><small>02 · Agent 候选</small><strong>提取、整理、找缺口</strong><p>Agent 可从上传的资料中提出字段和证据候选。目前尚未把候选自动写入监测计划；任何建议都需具名人员采用。</p><button class="text-button" type="button" data-customer-view="data-calculation">查看材料与数据 →</button></div>
      <div><small>03 · 专家判断</small><strong>方法、边界与批准</strong><p>Lumino 专家确定适用规则、源流、监测方法和例外处理；复核人审核。企业可对待签收版逐项批注、要求修订并签收。</p></div></section>`;
    if (!plan) return `<div class="monitoring-plan-page" aria-labelledby="customerPlanTitle"><section class="panel monitoring-plan-page__summary"><div class="panel-head"><div><h2 id="customerPlanTitle">计划准备</h2><small>${state?.drafting ? "Lumino 正在起草；发布后可逐项核对。" : "年度范围确认后，由 Lumino 编制专家起草。"}</small></div></div></section>
      ${monitoringTabs([["body", "计划正文"], ["review", "审核与核实"], ["sources", "资料与候选"], ["versions", "版本与交付"]])}
      ${monitoringTab("body", "计划正文", `<div class="plan-tab-intro"><h3>计划正文待编制</h3><p>专家正在依据已确认范围与原件编制中文计划。下列目录只表示应覆盖的内容，不表示已经完成。</p></div>${monitoringTopicList("scope")}${monitoringTopicList("method")}${monitoringTopicList("quality")}`, true)}
      ${monitoringTab("review", "审核与核实", `<div class="plan-tab-intro"><h3>当前没有待签收版本</h3><p>只有专家实际发送的核实问题才需要企业答复；发布中文版后才能审阅和确认版本。</p></div>${responsibility}`)}
      ${monitoringTab("sources", "资料与候选", `<div class="plan-tab-intro"><h3>准备生产事实与原件</h3><p>企业先核对年度范围，并通过材料与数据页补充原始资料；候选内容须由专家核对后才能写入计划。</p></div>${source}`)}
      ${monitoringTab("versions", "版本与交付", `<div class="plan-tab-intro"><h3>尚无可交付版本</h3><p>中文初稿、独立复核和企业确认均未完成。</p></div>`)}
</div>`;
    const items = plan.content.sections.find((section) => section.id === "data")?.items || [];
    const missingBusinessItems = ["RAW_RECEIPT", "RAW_BALANCE", "FINISHED_MOVEMENT"]
      .filter((code) => !items.some((item) => item.dataItemCode === code));
    const controls = plan.content.sections.find((section) => section.id === "controls")?.items || [];
    const annualRecords = (data.records || []).filter((record) => record.projectId === project.id);
    const annualProducts = annualRecords.filter((record) => record.kind === "product").length;
    const annualFacilities = annualRecords.filter((record) => record.kind === "facility").length;
    const revisions = state?.revisions?.length ? state.revisions : [{ revision: plan.revision, status: plan.status,
      preparedBy: plan.preparedBy, reviewedBy: plan.reviewedBy, decidedBy: plan.decidedBy }];
    const sectionOptions = [...monitoringTopics.map(([number, title]) => `<option>${safe(`A.5 ${number} · ${title}`)}</option>`),
      ...plan.content.sections.map((section) => `<option>${safe(section.title)}</option>`),
      ...items.map((item) => `<option>${safe(`数据项：${item.facilityName} · ${item.title}`)}</option>`),
      ...controls.map((item) => `<option>${safe(`控制项：${item.facilityName} · ${item.title}`)}</option>`)].join("");
    const status = plan.current === false ? ["范围已变更，待修订", "warn"] : isPreview
      ? [plan.status === "IN_REVIEW" ? "工作稿 · 独立复核中" : "工作稿 · 专家编制中", "warn"] : (planStatus[plan.status] || ["待处理", "warn"]);
    const actionNames = { "portal.monitoring_plan.draft": "起草版本", "portal.monitoring_plan.edit": "修改数据收集项", "portal.monitoring_plan.control.edit": "修改质量控制项", "portal.monitoring_plan.annex.edit": "编制正式计划章节",
      "portal.monitoring_plan.submit_review": "提交复核", "portal.monitoring_plan.review.approve": "复核通过并发布", "portal.monitoring_plan.review.return": "复核退回",
      "portal.monitoring_plan.comment": "提交批注", "portal.monitoring_plan.sign": "企业签收", "portal.monitoring_plan.request_changes": "企业要求修订",
      "portal.monitoring_plan.request_revision": "签收后申请修订", "portal.monitoring_plan.translation.start": "建立英文译稿",
      "portal.monitoring_plan.translation.assisted_fill": "本地辅助生成整份英文候选", "portal.monitoring_plan.translation.edit": "修改英文译文", "portal.monitoring_plan.translation.submit": "提交中英对照复核",
      "portal.monitoring_plan.translation.return": "中英对照复核退回", "portal.monitoring_plan.translation.approve": "中英对照复核通过" };
    const fieldNames = { method: "收集方法", owner: "责任岗位", frequency: "频次", note: "备注", source: "实际数据来源", check: "交叉核对与差异处理", applicability: "适用性", procedure: "实际执行程序", ownerRole: "责任岗位", record: "形成的记录", reason: "不适用原因", chineseText: "中文确认稿", englishText: "英文计划内容", englishBasis: "英文判断依据", basis: "判断依据", evidence: "证据编号", diagramEvidenceId: "受控边界图" };
    const itemNames = new Map([...items, ...controls].map((item) => [item.key, `${item.facilityName} · ${item.title}`]));
    const history = (state?.events || []).filter((event) => actionNames[event.action]
      && (!event.action.includes(".translation.") || state?.bilingual?.status === "APPROVED")).slice(0, 30).map((event) => {
      const translationChange = event.action.includes(".translation.");
      const changes = event.after && event.before ? Object.entries(event.after).filter(([key, value]) => value !== event.before[key]).map(([key, value]) =>
        `<li>${safe(fieldNames[key] || key)}${translationChange ? "已修改" : `：${safe(event.before[key] || "未填写")} → ${safe(value || "未填写")}`}</li>`).join("") : "";
      return `<li><strong>${safe(actionNames[event.action])}</strong>${event.key ? ` · ${safe(itemNames.get(event.key) || event.key)}` : ""}<small>${safe(event.actor)} · ${safe(when(event.at))}</small>${changes ? `<ul>${changes}</ul>` : event.after ? "" : `<small>${event.action.includes(".edit") ? "早期记录未保存字段差异" : ""}</small>`}</li>`;
    }).join("");
    const versions = revisions.map((row) => `<li>第 ${safe(row.revision)} 版 · ${safe(planStatus[row.status]?.[0] || row.status)} · 编制 ${safe(row.preparedBy || "待记录")}${row.reviewedBy ? ` · 复核 ${safe(row.reviewedBy)}` : ""}${row.decidedBy ? ` · 企业 ${safe(row.decidedBy)}` : ""}</li>`).join("");
    const pastRevisionRequests = (state?.revisionRequests || []).filter((item) => item.revision !== plan.revision);
    const revisionRequested = (plan.comments || []).some((item) => item.kind === "REVISION_REQUEST");
    const currentNote = !plan.current ? "年度范围已改动，计划需要重新编制与签收" : plan.status === "PUBLISHED" ? "已发布，等待企业核对与签收" :
      plan.status === "CHANGES_REQUESTED" ? "企业已要求修改，等待 Lumino 处理" : revisionRequested && !state?.drafting && !state?.reviewing ? "已签收；企业申请修订，等待 Lumino 处理" : "已签收；执行证据持续归档";

    const currentPlanQuestions = (data.questions || []).filter((item) => item.projectId === project.id
      && item.question?.startsWith(`【监测计划·第${plan.revision}版·`));
    const planLedgerForms = plan.ledgerFormDrafts || [];
    const reviewCount = plan.expertReviewReadiness || { done: 0, total: 21 + items.length + controls.length + planLedgerForms.length };
    const savedPlanChapters = (plan.content.sections.find((section) => section.id === "annex")?.items || [])
      .filter((item) => item.number !== 1 && String(item[plan.content.languageWorkflow === "ZH_FIRST" ? "chineseText" : "englishText"] || "").trim()).length;
    const planWorkload = `<section class="plan-workload" aria-label="监测计划工作量"><div><small>${isPreview ? "中文工作稿已保存" : "章节正文已编制"} ${planHelpTip("章节工作稿", "已保存的文字仍须核对待核问题和关联明细；只有独立复核通过后才可交企业签收。")}</small><strong>${savedPlanChapters}/21</strong><span>第 01 章由版本信息生成；保存不等于完成审核</span></div><div><small>已提交确认章节 ${planHelpTip("统一确认", "专家通读整份计划后一次提交，系统统一确认完整章节及关联明细；仍有缺项时不能进入独立复核。")}</small><strong>${reviewCount.chapters?.done || 0}/21</strong><span>关联明细 ${reviewCount.done}/${reviewCount.total} · ${items.length} 项方法 · ${controls.length} 项控制 · ${planLedgerForms.length} 张台账</span></div><div><small>企业当前待回复 ${planHelpTip("企业当前待回复", "仅统计专家已发送且企业尚未答复的本版核实问题；Agent 候选不算企业任务。")}</small><strong>${currentPlanQuestions.filter((item) => item.status === "OPEN").length}</strong><span>仅统计专家已发送的本版核实问题</span></div></section>`;
    const questionList = currentPlanQuestions.length ? `<section class="plan-verification"><div class="plan-verification__head"><div><h4>已发送的企业核实问题 · ${currentPlanQuestions.length} ${planHelpTip("企业核实问题", "这些问题由专家筛选并发送。企业应逐项回答，可关联原件；答复后仍需专家处理。")}</h4><p>逐项回复并关联原件；答复后由专家核对处理。</p></div></div><div class="plan-verification__rows">${currentPlanQuestions.map((item) => `<div class="plan-verification__row"><div>${statusChip({ OPEN: "待企业回复", ANSWERED: "待专家处理", CLOSED: "已处理" }[item.status] || "待处理", item.status === "OPEN" ? "warn" : "")}</div><p>${safe(item.question.replace(/^【[^】]+】/, ""))}</p><button class="text-button" type="button" data-customer-view="tasks" data-focus="#customer-expert-question-${safe(item.id)}">查看并回复 →</button></div>`).join("")}</div></section>` : '<p class="workbench-quiet">本版尚无已发送的监测计划核实问题。</p>';
    const tabNames = [["body", "计划正文"], ["review", "审核与核实"], ["sources", "资料与候选"], ["versions", "版本与交付"]];
    const commentForm = !project.sealedAt && plan.status === "PUBLISHED" ? `<form class="plan-comment" data-plan-comment="${safe(project.id)}"><h3>补充事实或提出修改</h3><p>选择具体内容，说明实际做法、原始单据或需要专家重新判断的问题。批注不会直接改写已发布版。</p><label>对应内容<select name="section"><option>全文</option>${sectionOptions}</select></label>
      <label>实际做法、来源或问题<textarea name="text" rows="3" maxlength="2000" placeholder="例如：一厂天然气由能源管理员按月汇总仪表读数，并与账单核对" required></textarea></label><div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">提交给编制专家</button></div></form>` : "";
    const decisionForm = canSign ? `<form class="plan-decide" data-plan-decide="${safe(project.id)}" data-sha="${safe(plan.contentSha256)}"><label>要求修改时填写原因<input name="note" maxlength="1000"></label>
      <div class="customer-portal__form-actions"><button class="button button--primary" type="button" data-plan-decision="sign">${plan.content.languageWorkflow === "ZH_FIRST" ? "确认第 " + safe(plan.revision) + " 版中文稿" : "签收第 " + safe(plan.revision) + " 版"}</button><button class="button button--secondary" type="button" data-plan-decision="request_changes">要求修订</button></div><p class="scope-candidate__feedback" role="status"></p></form>` : "";
    const revisionForm = canEdit && plan.status === "SIGNED" ? `<form class="plan-comment" data-plan-revision="${safe(project.id)}" data-sha="${safe(plan.contentSha256)}"><h3>申请修订已签收计划</h3><p>原签收版保留为历史。请选择有变化的内容并写明实际事实、依据或错误；专家起草新版本，经独立复核后再由企业签收。</p><label>涉及内容<select name="section"><option>全文</option>${sectionOptions}</select></label>
      <label>修订原因与实际情况<textarea name="text" rows="3" minlength="2" maxlength="2000" required placeholder="例如：一厂的原料入库与领用采用不同台账，需分别写明来源及核对方法"></textarea></label><div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">提交修订申请</button></div><p class="scope-candidate__feedback" role="status"></p></form>` : "";
    return `<div class="monitoring-plan-page" aria-labelledby="customerPlanTitle"><section class="panel monitoring-plan-page__summary"><div class="panel-head"><div><h2 id="customerPlanTitle">本年度监测计划</h2><small>${isPreview ? "正在编制的中文工作稿，可提前查看已保存内容；尚未完成独立复核及企业确认。" : plan.status === "SIGNED" ? "当前版本为已签收中文计划；正文、依据和受控图件可在下方查看。" : "当前版本为独立复核通过的中文确认稿；请核对正文、依据和受控图件。"}</small></div>
      <div class="monitoring-plan-page__actions">${statusChip(`第 ${plan.revision} 版 · ${status[0]}`, status[1])}</div></div></section>
      ${isPreview ? `<p class="plan-preview-notice" role="status"><strong>第 ${safe(plan.revision)} 版中文工作稿 · ${plan.status === "IN_REVIEW" ? "独立复核中" : "专家编制中"}</strong><span>这里展示专家已保存的正文及尚待审核的中文候选。候选和模板会逐章标识，均非最终计划，不能签收或作为交付文件。${state?.published ? "上一已发布版本保留在版本记录中。" : ""}</span></p>` : ""}
      ${plan.current === false ? '<p class="plan-revision-note">年度范围已变更；这一版只供历史查阅，须编制并签收与当前范围一致的新版本。</p>' : ""}
      ${monitoringTabs(tabNames)}
      ${monitoringTab("body", "计划正文", `${planWorkload}${plan.current === false ? '<p class="plan-revision-note">年度范围已变更；本版只供历史查阅，须起草并确认新版本。</p>' : ""}${monitoringAnnexHtml(plan, "all", { templateSuggestions: isPreview ? state?.candidatePreviews || [] : [] })}
        <div class="plan-document__appendices">
          <details class="plan-document__appendix"><summary>数据来源与方法 · ${items.length} 项</summary><div class="plan-document__appendix-body">${plan.status === "SIGNED" && missingBusinessItems.length ? `<div class="plan-method-gap"><strong>本版计划尚未包含逐行业务台账</strong><p>已签收的第 ${safe(plan.revision)} 版缺少${safe(missingBusinessItems.length)}类原料或成品流转计划项。旧版不自动补写；请由编制专家按版本流程修订、复核并重新签收。</p></div>` : ""}<div class="plan-method-overview"><div><small>计划数据项</small><strong>${items.length}</strong></div><div><small>资料收集项</small><strong>${items.filter((item) => item.request).length}</strong></div><div><small>来源或核对待补</small><strong>${items.filter((item) => !item.source || !item.check).length}</strong></div></div>${monitoringDataChainCoverage(items)}${monitoringPlanHtml(plan, { sectionIds: ["data"], showHead: false, workspace: data, project, canLink: canEdit && plan.status === "SIGNED" && plan.current })}<details class="plan-method-appendix"><summary>其他方法与质量说明</summary>${monitoringPlanHtml(plan, { sectionIds: ["defaults", "quality"], showHead: false })}</details></div></details>
          <details class="plan-document__appendix"><summary>逐设施质量控制 · ${controls.filter((item) => item.procedure || item.reason).length}/${controls.length} 项建议已保存 · ${controls.filter((item) => item.confirmed).length}/${controls.length} 项专家已确认</summary><div class="plan-document__appendix-body">${controls.length ? `<div class="plan-quality-overview"><div><small>逐设施控制清单</small><strong>${controls.filter((item) => item.confirmed).length}/${controls.length} 项专家已确认</strong></div><div><small>覆盖设施</small><strong>${new Set(controls.map((item) => item.facilityId)).size} 座</strong></div><div><small>控制类别</small><strong>8 类</strong></div></div>` : ""}${monitoringPlanHtml(plan, { sectionIds: ["controls"], showHead: false, projectId: project.id, evidenceLinks: state?.evidenceLinks || [], assets: data.assets || [], canLink: canEdit && plan.status === "SIGNED" && plan.current })}${controls.length ? "" : missingControlFramework()}</div></details>
          <details class="plan-document__appendix"><summary>监测台账字段表 · ${planLedgerForms.length} 张</summary><div class="plan-document__appendix-body">${monitoringLedgerFormsHtml(plan)}</div></details>
          <details class="plan-document__appendix"><summary>生产关系与范围参考</summary><div class="plan-document__appendix-body">${monitoringPlanHtml(plan, { sectionIds: ["scope", "routes", "suppliers"], showHead: false })}</div></details>
        </div>`, true)}
      ${monitoringTab("review", "审核与核实", `<div class="plan-tab-intro"><h3>企业核实与版本审阅</h3><p>${isPreview ? "目前可查看已保存的工作稿。已发送的问题仍可逐项回复；待独立复核通过并发布后，企业才能批注、要求修订或确认版本。" : "已发送的问题逐项答复并关联原件；中文计划由专家和独立复核人完成后，企业可批注、退回或确认当前版本。"}</p></div>${planWorkload}${questionList}${commentForm}${decisionForm}${revisionForm}${monitoringPlanHtml(plan, { sectionIds: ["comments"], showHead: false })}`)}
      ${monitoringTab("sources", "资料与候选", `<div class="plan-tab-intro"><h3>资料来源与核对 ${planHelpTip("资料与候选", "原件是企业上传的资料，候选是 Agent 提供给专家核对的草稿。两者都不会自动成为已批准的计划正文。")}</h3><p>生产事实来自年度范围和企业原件。Agent 候选须经专家审核后才可能进入正文；资料上传和执行记录可在材料与数据页查看。</p><button class="text-button" type="button" data-customer-view="data-calculation">查看材料与数据 →</button></div>${responsibility}${source}${monitoringPlanHtml(plan, { sectionIds: ["scope", "routes", "suppliers"], showHead: false })}`)}
      ${monitoringTab("versions", "版本与交付", `<div class="plan-tab-intro"><h3>审阅、修订与留存 ${planHelpTip("版本与交付", "中文稿经专家编制、独立复核和企业确认后锁定；英文与中英对照版另经翻译和复核，不能用中文摘要代替。")}</h3><p>${isPreview ? "本版中文工作稿仅供提前查看，不能下载为交付件或签收；独立复核通过并发布后再进入企业确认。" : "摘要供核对数据收集安排。当前先审阅中文确认稿；企业确认后，英文翻译须另行对照复核才可交付中英对照文件。"}${plan.status === "SIGNED" ? "已签收内容不可直接改写；修订申请由专家纳入新版本复核。" : ""}</p>${isPreview ? state?.published ? `<button class="button button--secondary button--sm" type="button" data-monitoring-plan-download="${safe(project.id)}">下载上一已发布版摘要</button>` : "" : `<button class="button button--secondary button--sm" type="button" data-monitoring-plan-download="${safe(project.id)}">${data.tenant?.isDemo ? "下载摘要预览" : "下载计划摘要"}</button>`}${!data.tenant?.isDemo && plan.status === "SIGNED" && plan.current && plan.annexReadiness?.done === 22 ? `<button class="button button--primary button--sm" type="button" data-monitoring-plan-download="${safe(project.id)}" data-plan-format="formal">${plan.content.languageWorkflow === "ZH_FIRST" ? "下载已确认中文计划" : "下载正式英文计划"}</button>${state?.bilingual?.status === "APPROVED" && state.bilingual.planId === plan.id && state.bilingual.appendixProgress?.total > 0 && state.bilingual.appendixProgress.done === state.bilingual.appendixProgress.total ? `<button class="button button--secondary button--sm" type="button" data-monitoring-plan-download="${safe(project.id)}" data-plan-format="english">下载已复核英文版</button><button class="button button--secondary button--sm" type="button" data-monitoring-plan-download="${safe(project.id)}" data-plan-format="bilingual">下载已复核中英对照版</button>` : ""}` : ""}</div>
        <div class="plan-version-history"><h3>版本 · ${revisions.length}</h3><ul>${versions}</ul>${pastRevisionRequests.length ? `<h3>历史修订申请 · ${pastRevisionRequests.length}</h3><ul class="verification-history">${pastRevisionRequests.map((item) => `<li><strong>原第 ${safe(item.revision)} 版 · ${safe(item.author)} · ${safe(item.section)}</strong><small>${safe(when(item.at))}</small><br>${safe(item.text)}</li>`).join("")}</ul>` : ""}<h3>逐项修改记录</h3>${history ? `<ol class="plan-history">${history}</ol>` : "<p>此版本没有可用的逐项操作记录；旧版记录不补写或推断。</p>"}</div>`)}</div>`;
  }

  // 09: third-party verification. Shared by the customer's delivery page and the expert page.
  const verificationSeverity = { NON_CONFORMITY: "不符合项", MISSTATEMENT: "错报", RECOMMENDATION: "改进建议" };
  const verificationConclusion = { VERIFIED: "核查通过", VERIFIED_WITH_COMMENTS: "核查通过（附意见）", NOT_VERIFIED: "核查未通过" };
  const verificationStatus = { OPEN: ["待回复", "warn"], ANSWERED: ["已回复，待核查机构关闭", ""], CLOSED: ["已关闭", ""] };
  function verificationFindings(current, { bindings = [], facilities = new Map(), canRespond = false, lumino = false, canClose = lumino, projectId = "" } = {}) {
    const binding = (id) => { const item = bindings.find((row) => row.id === id); return item ? `${customerItemLabel(item.dataItemCode)} · ${facilities.get(item.facilityRecordId) || ""} · ${item.rawValue} ${item.rawUnit} · ${item.periodStart}` : ""; };
    const when = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    return current.findings.map((item) => {
      const [label, tone] = verificationStatus[item.status];
      const open = current.status === "OPEN" && item.status !== "CLOSED";
      return `<article class="verification-finding" data-finding="${safe(item.id)}" data-project="${safe(projectId)}">
        <div class="scope-candidate__head"><span class="status-chip ${tone}">${safe(label)}</span><strong>${safe(item.ref)} · ${safe(verificationSeverity[item.severity])}</strong></div>
        <p>${safe(item.text)}</p><small>${item.createdBySide === "VERIFIER" ? "核查员" : "Lumino 代录"} ${safe(item.createdBy || "")} 提出</small>${item.binding ? `<small class="verification-finding__data">涉及数据：${safe(item.binding.label)} · ${safe(item.binding.period)} · ${safe(item.binding.value)}${item.binding.filename ? ` · 原件 ${safe(item.binding.filename)}` : ""}
          ${item.binding.evidenceId ? (lumino ? `<button class="text-button" type="button" data-expert-evidence="${safe(item.binding.evidenceId)}" data-filename="${safe(item.binding.filename || "原件")}">查看原件</button>`
            : `<button class="text-button" type="button" data-customer-detail="evidence:${safe(item.binding.evidenceId)}">查看原件与出处</button>`) : ""}</small>`
          : item.bindingId ? `<small>涉及数据：${safe(binding(item.bindingId))}</small>` : ""}
        ${item.history.length ? `<ul class="verification-history">${item.history.map((event) => `<li><strong>${event.kind === "CLOSED" ? event.side === "VERIFIER" ? "核查员关闭" : "Lumino 代录关闭" : event.side === "LUMINO" ? "Lumino 回复" : "企业回复"} · ${safe(event.author)}</strong> <small>${safe(when(event.at))}</small><br>${safe(event.text)}</li>`).join("")}</ul>` : ""}
        ${open && canRespond ? `<div class="verification-reply"><textarea rows="2" maxlength="2000" aria-label="回复 ${safe(item.ref)}" placeholder="${lumino ? canClose ? "Lumino 的说明，或代录关闭的依据" : "Lumino 对这一发现的说明" : "说明情况；需要补充资料时请先上传，再在这里写明文件名"}"></textarea>
          <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="button" data-finding-action="respond">回复</button>${canClose ? '<button class="button button--secondary button--sm" type="button" data-finding-action="close">记录核查机构已关闭</button>' : ""}</div>
          <p class="scope-candidate__feedback" role="status"></p></div>` : ""}
      </article>`;
    }).join("") || '<p class="workbench-quiet">核查机构尚未提出发现。</p>';
  }

  function customerProductScope(data, project, products) {
    if (!project) return "";
    const statements = (data.productScope || []).filter((item) => item.projectId === project.id && item.decision === "EXCLUDED");
    const canEdit = !project.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project.status)
      && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
    const period = (data.export12m || []).find((item) => item.projectId === project.id);
    return `<div class="prod-table__scope"><div class="prod-table__scope-head"><div><h3>本年未列入的筛查记录</h3><small>这些产品不进入本年度产品资料清单；未列入不等于法规不适用。可在此保留本年的供货或归类核对情况。</small></div>${canEdit ? '<button class="button button--secondary button--sm" type="button" data-product-scope-open>登记未列入记录</button>' : ""}</div>
      ${statements.length ? `<ul class="prod-table__excluded">${statements.map((row) => `<li><div><strong>${safe(row.name)}</strong><small>${statusChip("本年未列入", "locked")}</small></div><span>CN ${safe(row.cnCode)}</span><span>${safe(row.reason)}</span><span class="prod-table__excluded-actions"><small>${safe(row.recordedBy)} 记录</small>${canEdit ? `<button class="text-button" type="button" data-product-scope-edit="${safe(row.id)}" aria-label="修改未列入记录：${safe(row.name)}">修改</button>` : ""}</span></li>`).join("")}</ul>` : '<p class="workbench-quiet">暂无未列入记录。发现本年无需准备的产品时，可登记事实和核对依据。</p>'}
      <p class="prod-table__scope-note">近 12 个月数量只统计 ${period ? `${safe(period.periodStart)} 至 ${safe(period.periodEnd)}` : "当前期间"} 已登记且未作废的发运；缺少单据时不能视为全部出口量。</p></div>`;
  }

  function customerProductScopeEditor(data, project, products) {
    if (!project) return "";
    const canEdit = !project.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project.status)
      && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
    if (!canEdit) return "";
    return `<p class="drawer-intro">法规覆盖要核对进口归类 CN 码与 CBAM 附件 I；这里记录企业本年是否准备产品资料及其供货事实。未列入不代表该 CN 码不受 CBAM 覆盖。修改后，已确认的年度范围须重新确认。</p>
      ${products.length ? `<div data-product-scope-mode="INCLUDED" hidden><form class="account-form" data-product-scope-save="INCLUDED" data-project-id="${safe(project.id)}" autocomplete="off">
        <label>本年清单中的产品<select name="productId" required>${products.map((row) => `<option value="${safe(row.id)}">${safe(row.name)} · ${safe(row.cnCode)}</option>`).join("")}</select></label>
        <label>列入本年清单的业务依据<input name="reason" minlength="5" maxlength="500" required placeholder="例如：本年度报关单显示发往欧盟；或作为欧盟进口产品的前体供货"></label>
        <p role="status"></p><div class="drawer-actions"><button class="button button--primary" type="submit">保存业务依据</button></div></form></div>` : ""}
      <div data-product-scope-mode="EXCLUDED" hidden><form class="account-form" data-product-scope-save="EXCLUDED" data-project-id="${safe(project.id)}" autocomplete="off">
        <label>产品名称<input name="name" minlength="2" maxlength="120" required placeholder="例如：钢结构件 B 型"></label>
        <label>待核对的 CN 码<input name="cnCode" inputmode="numeric" pattern="[0-9]{8}([0-9]{2})?" required placeholder="8 或 10 位 CN 码"></label>
        <label>本年未列入的事实或核对依据<input name="reason" minlength="5" maxlength="500" required placeholder="例如：本年度仅发往东南亚，也未作为欧盟进口产品的前体供货"></label>
        <p role="status"></p><div class="drawer-actions"><button class="button button--secondary" type="button" data-product-scope-reveal hidden>撤回记录</button><button class="button button--primary" type="submit">登记未列入记录</button></div></form>
        <form class="scope-editor__void" data-product-scope-void hidden><label>撤回原因<input name="reason" minlength="2" maxlength="500" required placeholder="例如：已确认本年度出口欧盟，改列入产品清单"></label><p role="status"></p><div class="drawer-actions"><button class="button button--secondary" type="button" data-product-scope-void-cancel>返回修改</button><button class="button button--primary" type="submit">确认撤回</button></div></form></div>`;
  }

  // 08: a named approver releases the signed version to the importer; sending is still done outside.
  function customerDeliveryPlan(data, project) {
    const plans = (data.deliveryPlans || []).filter((item) => item.projectId === project.id);
    const packVersions = new Map((data.quarterExportPacks || []).filter((item) => item.projectId === project.id)
      .map((item) => [`${item.importerId}:${item.quarter}`, item]));
    const packetShares = (data.quarterPacketShares || []).filter((item) => item.projectId === project.id);
    const packetReceipts = (data.quarterPacketReceipts || []).filter((item) => item.projectId === project.id);
    const receiptClaims = (data.quarterPacketReceiptClaims || []).filter((item) => item.projectId === project.id);
    const receiptEvidence = (data.evidence || []).filter((item) => item.projectId === project.id
      && ["UNCLASSIFIED", "OTHER"].includes(item.declaredDocumentType) && item.scanStatus === "CLEAN"
      && !(data.evidence || []).some((newer) => newer.supersedesEvidenceId === item.id));
    const names = [...new Map(plans.map((item) => [item.importerId, item.importer])).entries()];
    const canAdd = !project.sealedAt && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
    const products = (data.records || []).filter((item) => item.projectId === project.id && item.kind === "product");
    const shipments = (data.exportShipments || []).filter((item) => item.projectId === project.id);
    const active = shipments.filter((item) => !item.voidedAt);
    const production = new Map((data.shipmentProduction || []).map((item) => [item.shipmentId, item]));
    const emissions = new Map((data.shipmentEmissions || []).map((item) => [item.shipmentId, item]));
    const records = (data.records || []).filter((item) => item.projectId === project.id);
    const facilityNames = new Map(records.filter((item) => item.kind === "facility").map((item) => [item.id, item.name]));
    const productionLinks = records.filter((item) => item.kind === "production_link");
    const reviews = new Map((data.shipmentReviews || []).map((item) => [item.shipmentId, item]));
    const evidence = (data.evidence || []).filter((item) => item.projectId === project.id && item.declaredDocumentType === "CUSTOMS_EXPORT"
      && item.scanStatus === "CLEAN" && !(data.evidence || []).some((newer) => newer.supersedesEvidenceId === item.id));
    const productionEvidence = (data.evidence || []).filter((item) => item.declaredDocumentType === "PRODUCTION_RECORD"
      && item.scanStatus === "CLEAN"
      && !(data.evidence || []).some((newer) => newer.supersedesEvidenceId === item.id));
    // Shipment reading per customs original; files from before the feature are read on request.
    const shipmentReads = new Map((data.shipmentReads || []).map((item) => [item.evidenceId, item]));
    const readState = (item) => {
      const read = shipmentReads.get(item.id);
      if (read?.status === "QUEUED" || read?.status === "RUNNING") return ["Agent 读取中", ""];
      if (read?.status === "SUCCEEDED") return [read.candidates ? `已读出 ${read.candidates} 条待核对字段` : "已读取，未发现出口发运", ""];
      if (read?.status === "NEEDS_MANUAL_REVIEW") return ["未读出发运，请按原件手工核对", ""];
      if (read?.status === "FAILED") return ["读取失败，请按原件手工核对", ""];
      if (read?.requestedAt) return [`${read.requestedBy || "企业"} 已请求读取，等待 Agent`, ""];
      if (!data.capabilities?.agentExtraction) return ["Agent 未开启，请按原件手工核对", ""];
      if (read?.auto) return ["等待 Agent 读取", ""];
      return ["发运读取上线前上传，未自动读取",
        canAdd ? `<button class="text-button" type="button" data-shipment-source-read="${safe(item.id)}" data-name="${safe(item.filename)}">读取发运</button>` : ""];
    };
    const shipmentReadList = evidence.length ? `<div class="shipment-review__reads"><h4>报关单原件 · 发运读取</h4>
      <ul class="deliverable-dispatch__list">${evidence.map((item) => { const [state, action] = readState(item);
        return `<li><span>${safe(item.filename)} · 第 ${safe(item.version)} 份 · ${safe(state)}</span>${action}</li>`; }).join("")}</ul></div>` : "";
    const candidates = (data.shipmentCandidates || []).filter((item) => item.projectId === project.id && item.current);
    const candidateFlags = { NOT_EU_DESTINATION: "目的国不是欧盟，请核对原件", DESTINATION_NOT_STATED: "原件未明确目的国，请人工确认",
      NO_LEDGER_MATCH: "未匹配现有发运登记", MULTIPLE_LEDGER_MATCHES: "匹配多条发运登记，请人工选择",
      CN_MAPPING_CONFIRMATION_REQUIRED: "与欧盟 CN 的前 6 位一致，第 7–8 位不同；请确认中国编码与欧盟 CN 的对应关系" };
    const candidateList = candidates.length ? `<div class="shipment-review__candidates"><h4>从报关单定位的待核对字段</h4>
      <p>这些是模型从原件定位的候选值。请下载原件逐项核对，确认后才会计入人工核对记录。</p>
      <ul class="deliverable-dispatch__list">${candidates.map((item) => {
        const proposal = item.proposal || {};
        const locations = item.sourceLocators || {};
        const field = (label, value, source) => `<li><strong>${label}：</strong>${safe(value || "未找到")} · ${safe(source?.ref || "位置未明")}: “${safe(source?.quote || "无原文摘录")}”</li>`;
        const blocked = (item.flags || []).includes("NOT_EU_DESTINATION");
        return `<li><strong>${safe(item.filename)}</strong><ul>
          ${field("单据编号", proposal.observedRef, locations.reference)}
          ${field("商品编码", proposal.observedCnCode, locations.cnCode)}
          ${field("数量", `${proposal.observedQuantity || ""} ${proposal.observedUnit || ""}`, locations.quantity)}
          ${field("单位", proposal.observedUnit, locations.unit)}
          ${locations.destination ? field("目的国", locations.destination.quote, locations.destination) : ""}</ul>
          ${(item.flags || []).length ? `<p class="estimate-review is-warn">${(item.flags || []).map((flag) => safe(candidateFlags[flag] || flag)).join("；")}</p>` : ""}
          ${!blocked ? `<div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="button" data-shipment-candidate-fill="${safe(item.id)}">填入核对表单</button></div>` : ""}
          <details class="shipment-review__reject"><summary>拒绝候选值</summary>
            <form data-shipment-candidate-reject="${safe(item.id)}"><label>拒绝原因
              <textarea name="reason" minlength="2" maxlength="500" rows="2" required placeholder="例如：原件目的国不是欧盟"></textarea></label>
              <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">确认拒绝</button></div>
              <p role="status"></p></form></details></li>`;
      }).join("")}</ul></div>` : "";
    const reviewLabel = (row) => {
      const review = reviews.get(row.id);
      if (!review) return "待原件核对";
      if (review.status === "STALE") return "原件或产品编码已变更，需重新核对";
      return review.status === "MATCHED" ? `人工逐项一致 · ${review.reviewedBy} · ${review.filename} ${review.sourceLocator}${review.cnMappingConfirmed ? `；中国编码 ${review.observedCnCode} → 欧盟 CN ${review.productCnCodeAtReview}，由 ${review.reviewedBy} 具名确认` : ""}`
        : `与原件不一致 · ${review.reviewedBy} · ${review.filename} ${review.sourceLocator}；登记值有误请作废后重新登记，原件录入有误请重新核对`;
    };
    const reviewSources = (row) => {
      const sources = reviews.get(row.id)?.sourceLocators;
      if (!sources) return "";
      const names = { reference: "单据编号", cnCode: "商品编码", quantity: "数量", unit: "单位", destination: "目的国" };
      return `<details><summary>查看已确认字段的原文出处</summary><ul>${Object.entries(names)
        .filter(([key]) => sources[key]).map(([key, label]) => `<li>${label} · ${safe(sources[key].ref)}：“${safe(sources[key].quote)}”</li>`).join("")}</ul></details>`;
    };
    const productionSource = (row) => {
      const assignment = production.get(row.id);
      const reporting = assignment?.reporting;
      const emission = emissions.get(row.id);
      const choices = [...new Set(productionLinks.filter((item) => item.productId === row.productId).map((item) => item.facilityId))]
        .filter((id) => facilityNames.has(id));
      const status = !assignment?.id ? "尚未确认生产设施" : !assignment.current
        ? "设施与产品关系已变更，需重新确认" : emission?.decision?.current
          ? `本笔嵌入排放 ${safe(emission.decision.embeddedTco2e)} tCO₂e · ${safe(emission.decision.see)} tCO₂e/t`
          : emission?.decision ? "排放强度适用性已失效，需重新确认"
            : reporting?.current ? "生产年度已确认；排放强度待核对" : "生产年度待确认";
      return `<details class="shipment-production"><summary>生产设施与排放来源 · ${status}</summary>
        <p>设施、生产批次和年度平均排放强度须分别确认。仅在生产年度的同一产品主档、设施主档有全年覆盖且当前专家批准的测算时，才能具名确认该强度适用于本笔发运。</p>
        ${assignment?.id ? `<p>由 ${safe(assignment.assignedBy)} 确认 · 第 ${safe(assignment.revision)} 版</p>` : ""}
        <p><strong>生产年度：</strong>${reporting ? reporting.current
          ? `${safe(reporting.reportingYear)} 年 · 实际生产日期 ${safe(reporting.productionOn)} · 由 ${safe(reporting.decidedBy)} 依据 ${safe(reporting.filename)} ${safe(reporting.sourceLocator)} 确认 · 批次 ${safe(reporting.batchRef)}`
          : "原决定已失效，需重新确认生产日期与原件" : "待确认，不能按发运季度自动推定"}</p>
        ${reporting ? `<details><summary>查看生产期间归属依据</summary><p>原文：“${safe(reporting.sourceQuote)}”</p><p>与该笔发运的关联：${safe(reporting.traceabilityNote)}</p><p>第 ${safe(reporting.revision)} 版 · 生产记录 SHA-256 ${safe(reporting.sourceSha256)}</p></details>` : ""}
        ${canAdd && choices.length ? `<form class="account-form" data-shipment-production-assign="${safe(row.id)}">
          <input type="hidden" name="expectedRevision" value="${safe(assignment?.revision || 0)}">
          <label>实际生产设施<select name="facilityId" required>${choices.map((id) => `<option value="${safe(id)}" ${assignment?.facilityId === id ? "selected" : ""}>${safe(facilityNames.get(id))}</option>`).join("")}</select></label>
          <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">${assignment?.id ? "更新设施归属" : "确认设施归属"}</button></div><p role="status"></p></form>`
          : !choices.length ? '<p>产品尚未关联生产设施，请先在项目范围中建立产品与设施关系。</p>' : ""}
        ${canAdd && assignment?.current && productionEvidence.length ? `<form class="account-form" data-shipment-reporting-period="${safe(row.id)}">
          <input type="hidden" name="expectedRevision" value="${safe(reporting?.revision || 0)}">
          <p>依据生产记录原件确认本笔货物的实际生产日期；如包含多个批次或日期，请先拆分发运记录或补充可核对的分批依据。年度排放强度仍需另行核对。</p>
          <label>生产记录原件<select name="evidenceId" required>${productionEvidence.map((item) => `<option value="${safe(item.id)}" ${reporting?.evidenceId === item.id ? "selected" : ""}>${safe(item.filename)} · ${safe(item.projectId === project.id ? "本年度项目" : "本企业其他年度项目")}</option>`).join("")}</select></label>
          <button class="text-button" type="button" data-reporting-evidence-download>下载所选原件</button>
          <label>实际生产日期<input name="productionOn" type="date" min="2026-01-01" max="${safe(row.shippedOn)}" value="${safe(reporting?.productionOn || "")}" required></label>
          <label>原件位置<input name="sourceLocator" minlength="2" maxlength="120" value="${safe(reporting?.sourceLocator || "")}" placeholder="例如：第 2 页，第 4 行" required></label>
          <label>原文摘录<textarea name="sourceQuote" minlength="4" maxlength="500" rows="2" required>${safe(reporting?.sourceQuote || "")}</textarea></label>
          <label>生产批次编号<input name="batchRef" minlength="2" maxlength="120" value="${safe(reporting?.batchRef || "")}" required></label>
          <label>这笔发运与生产批次的关联依据<textarea name="traceabilityNote" minlength="10" maxlength="500" rows="2" required>${safe(reporting?.traceabilityNote || "")}</textarea></label>
          <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">${reporting ? "更新生产年度归属" : "确认生产年度归属"}</button></div><p role="status"></p></form>`
          : assignment?.current && !productionEvidence.length ? '<p>请先在“数据与核算 → 材料与数据”上传并归类生产记录原件，待安全检查完成后再确认生产年度。</p>' : ""}
        ${reporting?.current ? emission?.candidate?.reason
          ? `<p>年度排放来源未就绪：${safe(emission.candidate.reason)}</p>`
          : emission?.candidate ? `<p>候选年度来源：${safe(emission.candidate.reportingYear)} 年 · ${safe(emission.candidate.product)} / ${safe(emission.candidate.facility)} · ${safe(emission.candidate.see)} tCO₂e/t · 快照第 ${safe(emission.candidate.snapshotRevision)} 版 · 专家 ${safe(emission.candidate.reviewer)} 批准 · SHA-256 ${safe(emission.candidate.estimateSha256.slice(0, 12))}…</p>`
            : "" : ""}
        ${emission?.decision ? `<p>适用性第 ${safe(emission.decision.revision)} 版 · ${emission.decision.current ? "当前有效" : "来源已变化"} · ${safe(emission.decision.confirmedBy)} 确认 · 依据：${safe(emission.decision.note)}</p>` : ""}
        ${canAdd && reporting?.current && emission?.candidate && !emission.candidate.reason ? `<form class="account-form" data-shipment-emission-confirm="${safe(row.id)}">
          <input type="hidden" name="expectedRevision" value="${safe(emission.decision?.revision || 0)}">
          <label>年度平均强度适用于本笔生产批次的依据<textarea name="applicabilityNote" minlength="20" maxlength="1000" rows="3" required placeholder="说明该批次是否采用年度测算覆盖的工艺、设施与原料；如有差异，请先处理差异">${safe(emission.decision?.note || "")}</textarea></label>
          <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">${emission.decision ? "更新排放适用性" : "确认排放适用性"}</button></div><p role="status"></p></form>` : ""}</details>`;
    };
    const today = new Date().toLocaleDateString("sv-SE");
    const lastDay = `${project.year}-12-31` < today ? `${project.year}-12-31` : today;
    return `<section class="panel deliverable-approval" id="quarter-delivery-${safe(project.id)}"><div class="panel-head"><h2>进口商与季度交付计划</h2>${statusChip(`${names.length} 家进口商`)}</div>
      <p>为每家进口商建立 Q1–Q4 交付计划。逐笔核对报关原件、生产年度和排放强度适用性后，可生成有来源的季度数据包。企业通过自身渠道实际分享后记录收件方和发送凭据；进口商回执仍须凭据核对。年度 Excel 发出记录单独管理。</p>
      ${names.length ? `<ul class="deliverable-dispatch__list">${names.map(([id, name]) => `<li><strong>${safe(name)}</strong><ul>${plans.filter((item) => item.importerId === id).map((item) => {
        const pack = packVersions.get(`${item.importerId}:${item.quarter}`);
        const [label, tone] = customerDeadline(item.dueDate, data.today, project?.sealedAt ? "SEALED" : pack?.current ? "资料包已生成" : "");
        return `<li>Q${item.quarter} · ${item.shipmentCount ? `企业填报 ${safe(item.declaredQuantityT)} 吨 · ` : ""}${statusChip(safe(label), tone)}${canAdd && !data.tenant?.isDemo && item.packageId ? customerDeadlineForm(project, "quarter_pack", item.packageId, item.dueDate, `${name} Q${item.quarter} 资料包`) : ""}</li>`;
      }).join("")}</ul></li>`).join("")}</ul>` : '<p class="workbench-quiet">尚未登记进口商。</p>'}
      <h3>季度发运与数据包</h3><p>按进口商和季度冻结逐笔发运及出处。只有报关单人工核对一致、生产年度有效、排放强度适用性具名确认均齐全，才标记“季度数据就绪”。资料包不是欧盟法定季度申报表或进口商回执。</p>
      ${plans.filter((item) => item.shipmentCount || packVersions.get(`${item.importerId}:${item.quarter}`)?.versionId).length ?
        `<ul class="deliverable-dispatch__list">${plans.filter((item) => item.shipmentCount || packVersions.get(`${item.importerId}:${item.quarter}`)?.versionId).map((item) => {
          const pack = packVersions.get(`${item.importerId}:${item.quarter}`);
          const shares = packetShares.filter((row) => row.importerId === item.importerId && row.quarter === item.quarter);
          const ready = pack?.current && pack.summary?.status === "QUARTER_DATA_READY";
          return `<li><strong>${safe(item.importer)} · Q${item.quarter}</strong> · ${pack?.versionId
            ? `第 ${pack.revision} 版 · ${pack.summary?.reviewedCount || 0}/${pack.summary?.shipmentCount || 0} 笔报关原件一致 · ${pack.summary?.reportingConfirmedCount || 0}/${pack.summary?.shipmentCount || 0} 笔生产年度有效 · ${pack.summary?.emissionConfirmedCount || 0}/${pack.summary?.shipmentCount || 0} 笔排放适用性有效 · ${ready ? `季度数据就绪 · 嵌入排放 ${safe(pack.summary.embeddedTco2e)} tCO₂e` : "资料包未就绪"} · ${pack.current ? "内容与当前来源一致" : "源数据已变化，需生成新版本"} · SHA-256 ${safe(pack.sha256.slice(0, 12))}…`
            : "尚未生成"}
            ${pack?.versionId ? `<button class="text-button" type="button" data-quarter-export-pack-download="${safe(pack.versionId)}">下载此版</button>` : ""}
            ${canAdd && item.shipmentCount && !pack?.current ? `<button class="text-button" type="button" data-quarter-export-pack-create="${safe(project.id)}" data-importer-id="${safe(item.importerId)}" data-quarter="${item.quarter}">${pack?.versionId ? "生成新版本" : "生成资料包"}</button>` : ""}
            ${shares.length ? `<details><summary>已记录 ${shares.length} 次分享</summary><ul>${shares.map((share) => {
              const claims = receiptClaims.filter((claim) => claim.shareId === share.id);
              const receipt = packetReceipts.find((item) => item.shareId === share.id);
              const currentShare = ready && share.versionId === pack.versionId;
              return `<li>第 ${safe(share.revision)} 版 · ${safe(new Date(share.sharedAt).toLocaleString("zh-CN", { hour12: false }))} · ${safe(share.channel)} 发给 ${safe(share.recipient)}（${safe(share.recipientContact)}）· 凭据 ${safe(share.deliveryRef)} · ${safe(share.recordedBy)} 记录 · ${currentShare ? "当前版本" : "历史或过期版本"} · ${receipt ? `受邀链接确认收到：${safe(receipt.recipientName)} · ${safe(new Date(receipt.confirmedAt).toLocaleString("zh-CN", { hour12: false }))}` : claims.some((claim) => claim.evidenceCurrent) ? "客户代录回执原件，待进口商直接确认" : claims.length ? "代录原件已失效，需更换" : "待进口商回执"}
                ${claims.length ? `<ul>${claims.map((claim) => `<li>${safe(claim.evidenceFilename)} · 原件位置 ${safe(claim.sourceLocator)} · 摘录“${safe(claim.sourceQuote)}” · ${safe(claim.receivedBy)} · ${safe(new Date(claim.receivedAt).toLocaleString("zh-CN", { hour12: false }))} · ${safe(claim.recordedBy)} 代录 · ${claim.evidenceCurrent ? "文件安全检查与校验有效，内容待核对" : "文件已失效"} · ${receipt ? "后续已由受邀链接确认收到" : "尚未由进口商直接确认"}</li>`).join("")}</ul>` : ""}
                ${canAdd && currentShare && !receipt && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(share.recipientContact) ? `<button class="text-button" type="button" data-importer-access-issue="${safe(share.id)}">生成进口商一次性访问链接</button><div data-importer-link-result></div>` : ""}
                ${canAdd && currentShare ? `<details><summary>登记回执原件（待进口商确认）</summary><form class="account-form" data-quarter-packet-receipt-claim="${safe(project.id)}" data-share-id="${safe(share.id)}">
                  <p>先在“数据与核算 → 材料与数据”上传进口商发来的回执原件并等待安全检查，再选择原件和原文位置。企业代录只记证据，不会显示“已回执”。</p>
                  <label>回执原件<select name="evidenceId" required><option value="">请选择已通过安全检查的文件</option>${receiptEvidence.map((item) => `<option value="${safe(item.id)}">${safe(item.filename)} · ${safe(item.sha256.slice(0, 12))}…</option>`).join("")}</select></label>
                  <label>回执所在位置<input name="sourceLocator" minlength="2" maxlength="300" required placeholder="例如：第 1 页回执编号与签收时间"></label>
                  <label>原文摘录<textarea name="sourceQuote" minlength="5" maxlength="500" required placeholder="请照抄原件中的签收文字或回执编号"></textarea></label>
                  <label>原件记载的收件人<input name="receivedBy" minlength="2" maxlength="200" required></label>
                  <label>原件记载的收件时间<input name="receivedAt" type="datetime-local" required></label>
                  <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit" ${receiptEvidence.length ? "" : "disabled"}>登记待确认原件</button></div><p role="status"></p></form></details>` : ""}</li>`;
            }).join("")}</ul></details>` : ""}
            ${canAdd && ready ? `<details><summary>记录此版实际分享</summary><form class="account-form" data-quarter-packet-share="${safe(project.id)}" data-importer-id="${safe(item.importerId)}" data-quarter="${item.quarter}" data-version-id="${safe(pack.versionId)}">
              <p>先通过企业自己的渠道发送第 ${safe(pack.revision)} 版，再记录事实。下载文件或填写本表都不代表进口商已收到。</p>
              <label>收件人姓名<input name="recipient" minlength="2" maxlength="200" required></label>
              <label>收件地址或账户<input name="recipientContact" minlength="3" maxlength="200" required></label>
              <label>发送渠道<select name="channel" required><option value="EMAIL">邮件</option><option value="PORTAL">进口商系统</option><option value="OTHER">其他</option></select></label>
              <label>实际发送时间<input name="sharedAt" type="datetime-local" required></label>
              <label>发送凭据编号或链接<input name="deliveryRef" minlength="5" maxlength="500" required placeholder="例如：邮件 Message-ID、系统提交编号"></label>
              <div class="customer-portal__form-actions"><button class="button button--secondary button--sm" type="submit">记录已分享</button></div><p role="status"></p></form></details>` : ""}</li>`;
        }).join("")}</ul>` : '<p class="workbench-quiet">登记发运后可生成资料包草稿。</p>'}
      ${canAdd ? `<form class="deliverable-dispatch__form account-form" data-importer-add="${safe(project.id)}">
        <label>进口商名称<input name="name" maxlength="200" required placeholder="例如：NordWerk GmbH"></label>
        <div class="customer-portal__form-actions"><button class="button button--secondary" type="submit">加入季度交付计划</button></div><p role="status"></p></form>` : ""}
      <h3>出口欧盟发运记录</h3><p>按发运日期归入季度。数量由企业登记；下方的原件核对是具名人工比对，不等于海关或第三方核查结论，也不作为已核查申报数值。</p>
      ${active.length ? `<ul class="deliverable-dispatch__list">${active.map((row) => `<li>${safe(row.shippedOn)} · Q${row.quarter} · <strong>${safe(row.importer)}</strong> · ${safe(row.product)}（${safe(row.cnCode)}）· ${safe(row.quantityT)} 吨 · 单据 ${safe(row.sourceRef)} · ${safe(row.enteredBy)} 登记 · ${safe(reviewLabel(row))}${canAdd ? ` <button class="text-button" type="button" data-export-shipment-void="${safe(row.id)}" aria-label="作废单据 ${safe(row.sourceRef)} 的发运记录">作废</button>` : ""}${productionSource(row)}${reviewSources(row)}</li>`).join("")}</ul>` : '<p class="workbench-quiet">尚无已登记发运。</p>'}
      ${canAdd && names.length && products.length && lastDay >= `${project.year}-01-01` ? `<form class="deliverable-dispatch__form account-form" data-export-shipment-add="${safe(project.id)}">
        <label>产品<select name="productId" required>${products.map((row) => `<option value="${safe(row.id)}">${safe(row.name)} · ${safe(row.cnCode)}</option>`).join("")}</select></label>
        <label>进口商<select name="importerId" required>${names.map(([id, name]) => `<option value="${safe(id)}">${safe(name)}</option>`).join("")}</select></label>
        <label>发运日期<input name="shippedOn" type="date" min="${safe(project.year)}-01-01" max="${lastDay}" required></label>
        <label>出口数量（吨）<input name="quantityT" type="number" min="0.001" max="999999999" step="0.001" required></label>
        <label>报关单号或其他单据编号<input name="sourceRef" maxlength="200" placeholder="只填编号，例如 312620260000123" required></label>
        <div class="customer-portal__form-actions"><button class="button button--secondary" type="submit">登记发运</button></div><p role="status"></p></form>` : ""}
      ${canAdd && active.length ? `<h3>与报关单原件核对</h3><p>先打开已上传的原件，按原件填写单据编号、中国商品编号、数量和页码或行号。中国商品编号与欧盟 CN 按前 6 位 HS 编码对应；第 7–8 位不同须由企业具名确认。登记值有误时先作废再重新登记，原件录入有误时重新核对。需要上传原件时，可在“数据与核算 → 材料与数据”选择“出口报关单”。</p>
        ${candidateList}
        ${shipmentReadList}
        ${evidence.length && data.capabilities?.evidenceUpload ? `<form class="deliverable-dispatch__form account-form" data-shipment-evidence-review>
          <input type="hidden" name="candidateId"><input type="hidden" name="expectedRevision">
          <label>待核对发运<select name="shipmentId" required>${active.map((row) => `<option value="${safe(row.id)}">${safe(row.shippedOn)} · ${safe(row.product)} · ${safe(row.sourceRef)} · ${safe(row.quantityT)} 吨</option>`).join("")}</select></label>
          <label>报关单原件<select name="evidenceId" required>${evidence.map((item) => `<option value="${safe(item.id)}">${safe(item.filename)} · 第 ${safe(item.version)} 份</option>`).join("")}</select></label>
          <div class="customer-portal__form-actions"><button class="button button--secondary" type="button" data-review-evidence-download>下载所选原件</button></div>
          <label>原件位置<input name="sourceLocator" minlength="2" maxlength="120" required placeholder="例如：第 2 页，第 4 行"></label>
          <label>原件单据编号<input name="observedRef" minlength="2" maxlength="200" required></label>
          <label>原件中国商品编号<input name="observedCnCode" inputmode="numeric" pattern="[0-9]{8}([0-9]{2})?" required></label>
          <label class="shipment-review__attest" data-cn-mapping-confirm hidden><input type="checkbox" name="confirmCnMapping"><span data-cn-mapping-label>我已核对中国商品编号与欧盟 CN 的对应关系，并以本人名义确认</span></label>
          <label>原件数量<input name="observedQuantity" type="number" min="0.001" step="0.001" required></label>
          <label>原件单位<select name="observedUnit"><option value="T">吨</option><option value="KG">千克</option></select></label>
          <label class="shipment-review__attest"><input type="checkbox" required><span>我已打开原件并按所标位置核对</span></label>
          <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">记录核对结果</button></div><p role="status" id="shipmentReviewFeedback"></p></form>`
        : '<p class="workbench-quiet">本项目尚无可下载、已通过安全检查的报关单原件。</p>'}` : ""}
      ${shipments.some((row) => row.voidedAt) ? `<details><summary>已作废发运记录</summary><ul class="deliverable-dispatch__list">${shipments.filter((row) => row.voidedAt).map((row) => `<li>${safe(row.shippedOn)} · ${safe(row.importer)} · ${safe(row.product)} · ${safe(row.quantityT)} 吨 · ${safe(row.sourceRef)} · ${safe(row.voidedBy)} 作废：${safe(row.voidReason)}</li>`).join("")}</ul></details>` : ""}</section>`;
  }

  function customerDeliverableApproval(data, project, cbam) {
    const when = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
    if (!cbam.snapshots[0].current) return `<section class="panel deliverable-approval"><div class="panel-head"><h2>批准发给进口商</h2>${statusChip("数据已变化", "warn")}</div>
      <p>快照第 ${safe(cbam.snapshots[0].revision)} 版之后数据有更正${cbam.approval?.current ? `，${safe(cbam.approval.approvedBy)} 批准的这一版不再是最新数据` : ""}。请重新锁定快照、测算并经 Lumino 专家签字后再批准；在此之前不要把这一版发给进口商。</p></section>`;
    if (cbam.approvalReturn?.current) return `<section class="panel deliverable-approval"><div class="panel-head"><h2>审批人退回补充</h2>${statusChip("待处理", "warn")}</div>
      <p>${safe(cbam.approvalReturn.returnedBy)} 于 ${safe(when(cbam.approvalReturn.createdAt))} 退回：${safe(endSentence(cbam.approvalReturn.reason))}请补充资料或说明，由 Lumino 专家重新签字后再审批；这一版不能发给进口商。</p></section>`;
    if (cbam.approval?.current) {
      // Approved, then sent: the coordinator records to whom and on which day.
      const sent = cbam.approval.dispatches || [];
      const canRecord = !project.sealedAt && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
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
        <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">以我的名义批准</button></div><p role="status"></p></form>
        <form class="deliverable-approval__form" data-deliverable-return="${safe(project.id)}" data-review="${safe(cbam.review.id)}">
          <label>退回原因与需要补充的内容<textarea name="reason" rows="3" minlength="2" maxlength="2000" required placeholder="请写明具体产品、数值或材料，以及希望如何补充"></textarea></label>
          <div class="customer-portal__form-actions"><button class="button button--secondary" type="submit">退回补充</button></div><p role="status"></p></form>`
        : `<p class="workbench-quiet">由审批人${(cbam.approvalRoles || []).includes("customer_admin") ? "、负责人或企业管理员" : "或负责人"}批准。</p>`}</section>`;
  }

  function customerVerificationSection(data, project, records) {
    const current = (data.verification || []).find((item) => item.projectId === project?.id)?.case;
    const cbam = (data.cbam || []).find((item) => item.projectId === project?.id);
    const signed = cbam?.review?.current && cbam.review.decision === "APPROVED" && !cbam.approvalReturn?.current;
    if (!current) return `<section class="panel verification-panel"><div class="panel-head"><h2>第三方核查</h2></div><p class="workbench-quiet">${!signed ? "最新测算经 Lumino 专家签字后，才会提交第三方核查。" : (cbam.snapshots?.[0]?.coverage || []).every((line) => line.coveredDays >= line.daysInYear) ? "Lumino 将把交付包和证据索引提交给核查机构，发起核查后这里显示核查机构提出的问题。" : "年度核查要等全年数据齐全并经专家签字；在此之前可以下载季度交付包。"}</p></section>`;
    const roles = data.user?.roles || [];
    const stale = !(cbam?.snapshots?.[0]?.current && cbam.snapshots[0].id === current.snapshotId && cbam?.estimate?.sha256 === current.estimateSha256);
    const canRespond = !project.sealedAt && !stale && roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canDownload = roles.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const facilities = new Map(records.filter((record) => record.kind === "facility").map((record) => [record.id, record.name]));
    const head = stale ? "本版待核查" : current.status === "CLOSED" ? `${verificationConclusion[current.conclusion]} · 报告 ${current.reportRef}（${current.reportDate}）` : `核查进行中 · ${current.verifier}`;
    return `<section class="panel verification-panel" aria-labelledby="customerVerificationTitle"><div class="panel-head"><div><h2 id="customerVerificationTitle">第三方核查</h2>
        <small>${safe(current.verifier)} · 送核查快照第 ${safe(current.snapshotRevision)} 版 · ${safe(current.openedBy)} 于 ${safe(String(current.openedAt).slice(0, 10))} 发起</small></div>
        ${statusChip(head, !stale && current.status === "CLOSED" && current.conclusion !== "NOT_VERIFIED" ? "" : "warn")}</div>
      ${stale ? `<p class="estimate-review is-warn">上一版（快照第 ${safe(current.snapshotRevision)} 版）${current.status === "CLOSED" ? `${safe(verificationConclusion[current.conclusion])} · 报告 ${safe(current.reportRef)}` : "核查进行中"}；本版待重新测算、签字及核查。下方为上一版记录。</p>` : ""}
      ${canDownload && (!stale || current.packageFrozen) ? `<div class="action-bar"><button class="button button--secondary button--sm" type="button" data-verification-package="${safe(project.id)}">下载核查资料包（Excel）</button></div>` : ""}
      ${stale && current.status === "OPEN" ? '<p class="estimate-review is-warn">送核查后快照或测算已变化，请联系 Lumino 重新签字并发起核查。</p>' : ""}
      <div class="verification-findings">${verificationFindings(current, { bindings: cbam?.bindings || [], facilities, canRespond, projectId: project.id })}</div></section>`;
  }

  // The ten stages and the one next step, worked out from saved data (cbam-progress.js).
  function renderTenantCbamWork(data, project) {
    if (project && !customerCanCreateProject(data)) {
      const contributor = customerScopedContributor(data);
      const summary = customerEnterpriseProgress(data, project) || (!contributor ? (() => {
        const progress = window.LuminoCbamProgress.cbamProgress(data, project.id);
        return { phaseTitle: progress.phases.current?.title || "全年完成", nextTitle: progress.next?.title,
          nextWho: progress.next?.who, phasesDone: progress.phases.done, phasesTotal: progress.phases.list.length };
      })() : null);
      const company = summary ? `${summary.phaseTitle} · ${summary.nextTitle}${summary.nextWho ? ` · 由${summary.nextWho}处理` : ""}` : "企业进度读取中";
      const ownView = contributor ? "assigned" : "approvals";
      const ownLabel = contributor ? "分配给我的工作" : "待我审批";
      $("#customerCbamWorkFrame").innerHTML = cbamWorkPageMarkup({ org: data.tenant.name,
        aside: statusChip(`${project.year} · ${summary?.phaseTitle || "年度项目"}`),
        nextAction: `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">企业整体 · ${safe(project.year)} 年度</small><strong>${safe(company)}</strong><span>${summary ? `${summary.phasesDone}/${summary.phasesTotal} 阶段已完成。` : ""}${contributor ? "企业由项目协调人推进；你负责已分配的设施与材料。" : "你负责确认允许发出的交付版本；待办里显示需要你决定的事项。"}</span></div><button class="button button--primary" type="button" data-customer-view="${ownView}">查看${ownLabel} →</button></section>`,
        board: realCbamOverviewBoard(data, project, contributor ? null : window.LuminoCbamProgress.cbamProgress(data, project.id)) });
      return;
    }
    const progress = window.LuminoCbamProgress.cbamProgress(data, project?.id);
    const next = progress.next;
    const labels = { DONE: ["已完成", "pass"], OPEN: ["待处理", "fail"], WAITING: ["等待前一步", "blocked"], OFFLINE: ["线下进行", "blocked"] };
    const go = (view, label, focus = "", setupStep = "") => `<button class="button button--primary" type="button" data-customer-view="${safe(view)}" data-focus="${safe(focus || "")}"${setupStep ? ` data-customer-setup-step="${safe(setupStep)}"` : ""}>${safe(label)} <span aria-hidden="true">→</span></button>`;
    const personal = customerPersonalNext(progress);
    const shown = personal.task || personal.company;
    const companyLine = personal.task && personal.company ? `<small class="next-action__company">企业整体：${safe(personal.company.title)}，由${safe(personal.company.who)}处理。</small>` : "";
    const cbamNext = shown ? `<section class="next-action" aria-labelledby="customerCbamNextTitle">
      <div class="next-action__copy"><small class="next-action__kicker">${personal.task && personal.company ? "你的下一步" : "下一步"} · ${safe(shown.phaseTitle || shown.stageTitle)}</small>
        <strong id="customerCbamNextTitle">${safe(shown.title)}</strong><span>${safe(shown.detail)}${personal.task ? "" : ` 由${safe(shown.who)}处理。`}</span>${companyLine}</div>
      ${personal.task ? go(shown.view, "去处理", shown.focus, shown.setupStep) : ""}
    </section>` : `<section class="next-action" aria-labelledby="customerCbamNextTitle"><div class="next-action__copy"><small class="next-action__kicker">下一步</small>
        <strong id="customerCbamNextTitle">${progress.phases.done === progress.phases.list.length ? `${safe(project?.year || "")} 年度已全部完成` : "系统内的步骤已完成"}</strong><span>${progress.phases.done === progress.phases.list.length ? "已经专家签字、第三方核查并发给进口商。第二年沿用今年的产品、设施和前体，只需确认变化。" : "后续阶段由 Lumino 在线下推进，完成后会在这里更新。"}</span></div>
        ${progress.phases.done === progress.phases.list.length && realIsEditor(data) && typeof customerNextYear === "function" && customerNextYear() === Number(project?.year) + 1 ? `<button class="button button--primary" type="button" data-customer-view="new-year">准备 ${Number(project.year) + 1} 年度 <span aria-hidden="true">→</span></button>` : ""}</section>`;
    const otherYears = customerOtherYears(data, project);
    if (project) {
      $("#customerCbamWorkFrame").innerHTML = cbamWorkPageMarkup({
        org: data.tenant.name,
        aside: `<div class="head-actions">${window.LuminoTenantAgent?.button(next?.stageId || "") || ""}${statusChip(`${project.year} · ${progress.phases.current ? progress.phases.current.title : "全年完成"}`, next ? "warn" : "")}</div>`,
        nextAction: (project.sealedAt ? `<section class="next-action"><div class="next-action__copy"><small class="next-action__kicker">${safe(project.year)} 年度 · 第 ${safe(project.revision)} 版</small><strong>年度已封存，当前只读</strong><span>可查看封存包；如需修改，请在年度项目中开启更正版本。</span></div>${go("annual", "查看封存与更正")}</section>` : cbamNext) + otherYears,
        board: realCbamOverviewBoard(data, project, progress),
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
      IMAGE_NO_TEXT: "图片暂未做文字识别，请对照原件补录", SCANNED_PAGE: "扫描件暂未做文字识别，请对照原件补录", OCR_NO_TEXT: "扫描件中没有识别出文字，请对照原件补录", OCR_UNAVAILABLE: "文字识别服务暂时不可用，稍后自动重试", PAGE_WITHOUT_TEXT: "有页面没有文字，请对照原件补录", INVISIBLE_TEXT: "含不可见文字，请对照原件补录",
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
    const editable = canEdit && !project.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project.status);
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

  // 2026-12-15: one card per file of the quarter's usage or production. The original on the
  // left; on the right the file's months (per product for production), what the Agent read
  // already filled in, empty where nothing was read, and the file's shared choices (unit,
  // gas temperature, basis) asked once. One named action confirms the file and, on this
  // page, chooses its values for the year; afterwards the card says where they went.
  const USAGE_FILE_ITEMS = new Set(["NATURAL_GAS_NM3", "PRODUCTION_T", "ANTHRACITE_T", "BITUMINOUS_T", "COAL_T", "COKE_T", "DIESEL_L", "LPG_T"]);
  function customerUsageFileCards(data, project, { only = null, focusProduct = null } = {}) {
    if (!project) return { html: "", evidenceIds: new Set() };
    const roles = data.user?.roles || [];
    const canConfirm = !project.sealedAt && roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canEnter = !project.sealedAt && (canConfirm || roles.includes("customer_contrib"));
    const records = (data.records || []).filter((record) => record.projectId === project.id);
    const evidence = data.evidence || [];
    const replaced = new Set(evidence.map((item) => item.supersedesEvidenceId).filter(Boolean));
    const candidates = data.usage?.candidates || [];
    const facts = data.usage?.facts || [];
    const returned = data.usage?.returned || [];
    const bound = new Set(((data.cbam || []).find((item) => item.projectId === project.id)?.bindings || []).map((item) => item.factId));
    const seesSelection = (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const quarter = (period) => /^(\d{4})-Q([1-4])$/.exec(String(period || ""));
    const monthEnd = (year, month) => new Date(Date.UTC(Number(year), Number(month), 0)).toISOString().slice(0, 10);
    const productName = (id) => { const product = records.find((record) => record.id === id); return product ? customerProductLabel(product) : "产品"; };
    const productCell = (id) => { const product = records.find((record) => record.id === id); return product ? `<strong class="uf-product">${safe(product.name)}${product.variant ? ` · ${safe(product.variant)}` : ""}</strong><small>CN ${safe(product.cnCode || "")}</small>` : "产品"; };
    const evidenceIds = new Set();
    const cards = [];
    for (const request of records.filter((record) => record.kind === "material_request" && USAGE_FILE_ITEMS.has(record.dataItemCode) && quarter(record.period))) {
      const files = evidence.filter((item) => item.materialRequestId === request.id && !replaced.has(item.id) && item.scanStatus === "CLEAN");
      if (!files.length) continue;
      const [, year, q] = quarter(request.period);
      const months = [0, 1, 2].map((step) => { const month = Number(q) * 3 - 2 + step; return { label: `${month} 月`, start: `${year}-${String(month).padStart(2, "0")}-01`, end: monthEnd(year, month) }; });
      const products = request.dataItemCode === "PRODUCTION_T"
        ? records.filter((record) => record.kind === "production_link" && record.facilityId === request.facilityId).map((link) => link.productId) : [null];
      const item = customerDataItems[request.dataItemCode] || {};
      for (const file of files) {
        if (only && file.id !== only) continue;
        evidenceIds.add(file.id);
        const own = (list) => list.filter((entry) => entry.evidenceId === file.id);
        const pending = own(candidates);
        const returnedForFile = own(returned);
        const confirmed = own(facts).filter((fact) => fact.dataItemCode === request.dataItemCode && fact.facilityRecordId === request.facilityId);
        const rows = [];
        const used = new Set();
        // A read figure whose product did not match: chosen first, then it fills its slot.
        for (const candidate of pending.filter((entry) => request.dataItemCode === "PRODUCTION_T" && !entry.productRecordId)) {
          used.add(candidate.id);
          rows.push({ kind: "candidate", candidate, period: `${candidate.periodStart} 至 ${candidate.periodEnd}`, start: candidate.periodStart, end: candidate.periodEnd, productId: null, chooseProduct: true });
        }
        for (const productId of products) {
          const covered = new Set();
          for (const month of months) {
            if (covered.has(month.start)) continue;
            const match = (entry) => (productId === null || entry.productRecordId === productId) && String(entry.periodStart) <= month.end && String(entry.periodEnd) >= month.start;
            const candidate = pending.find((entry) => !used.has(entry.id) && match(entry));
            const fact = candidate ? null : confirmed.find(match);
            const found = candidate || fact;
            if (found) {
              for (const other of months) if (String(found.periodStart) <= other.end && String(found.periodEnd) >= other.start) covered.add(other.start);
              if (candidate) used.add(candidate.id);
              const spans = String(found.periodStart).slice(0, 7) !== String(found.periodEnd).slice(0, 7);
              rows.push({ kind: candidate ? "candidate" : "fact", candidate, fact, productId, start: found.periodStart, end: found.periodEnd,
                period: spans ? `${found.periodStart.slice(5)} 至 ${found.periodEnd.slice(5)}` : month.label });
            } else rows.push({ kind: "empty", productId, start: month.start, end: month.end, period: month.label, monthly: true });
          }
          // When the original gives the quarter as one total, one row per product replaces the three months.
          const empties = rows.filter((row) => row.kind === "empty" && row.productId === productId);
          if (empties.length === 3) rows.push({ kind: "empty", productId, start: months[0].start, end: months[2].end, period: `${request.period.slice(5)} 合计`, quarter: true });
        }
        const open = rows.filter((row) => row.kind !== "fact");
        // Earlier values given as one quarter total: this quarter is offered the same way first.
        const quarterly = rows.some((row) => row.quarter) && confirmed.some((fact) => String(fact.periodStart).slice(0, 7) !== String(fact.periodEnd).slice(0, 7));
        const flagged = rows.some((row) => row.candidate?.flags?.includes("UNIT_UNCONFIRMED"));
        const unitKey = (raw) => (item.units || []).find(([key]) => key === raw || key.replace("3", "³") === raw)?.[0] || null;
        const defaultUnit = rows.map((row) => unitKey(row.candidate?.rawUnit || row.fact?.rawUnit)).find(Boolean) || item.units?.[0]?.[0] || "";
        const title = request.title || `${request.period} ${customerItemLabel(request.dataItemCode)}`;
        const counts = { read: rows.filter((row) => row.kind === "candidate" && row.candidate.origin !== "MANUAL").length, entered: rows.filter((row) => row.kind === "candidate" && row.candidate.origin === "MANUAL").length,
          empty: rows.filter((row) => row.kind === "empty" && !row.quarter).length, done: rows.filter((row) => row.kind === "fact").length };
        const page = (row) => row.candidate?.sourceLocators?.quantity?.page || 1;
        const where = (locator) => locator ? `${locator.page ? `第 ${locator.page} 页` : ""}第 ${locator.line} 行「${locator.quote}」` : "";
        const rowHtml = (row) => {
          const product = row.productId ? `<td data-label="产品">${productCell(row.productId)}</td>` : request.dataItemCode === "PRODUCTION_T" ? `<td data-label="产品"><select data-uf-product><option value="">请选择（原文「${safe(row.candidate?.sourceLocators?.product?.quote || "")}」）</option>${products.map((id) => `<option value="${safe(id)}">${safe(productName(id))}</option>`).join("")}</select></td>` : "";
          if (row.kind === "fact") {
            const fact = row.fact;
            const oneDay = fact.periodStart === fact.periodEnd;
            const use = !bound.has(fact.id) && canConfirm ? `<button class="text-button" type="button" data-cbam-bind="${safe(fact.id)}" data-cbam-version="${safe(fact.versionId || "")}">用于 ${safe(project.year)} 年度</button>` : "";
            return `<tr class="uf-row is-done${row.focus ? " is-focus" : ""}">${`<td data-label="期间">${safe(row.period)}${oneDay ? `<small class="uf-warn">只有 ${safe(fact.periodStart.slice(5))} 一天</small>` : ""}</td>`}${product}<td data-label="数值"><strong>${safe(Number(String(fact.rawValue).replace(/,/g, "")).toLocaleString("zh-CN", { maximumFractionDigits: 20 }))}</strong> ${safe(customerUnitText(fact.rawUnit))}</td>
              <td data-label="来源"><small>${fact.origin === "MANUAL" && fact.enteredBy ? `${safe(fact.enteredBy)} ${fact.revision > 1 ? "更正" : "录入"} · ` : ""}✓ ${safe(fact.confirmedBy)} 已确认${fact.revision > 1 ? ` · 第 ${safe(fact.revision)} 版（${safe(fact.correctionReason || "已更正")}）` : fact.sourceLocators?.edited ? "（修改后）" : ""}</small>${seesSelection ? `<small>${bound.has(fact.id) ? `已用于 ${safe(project.year)} 年度` : "未用于本年度"}</small>` : ""}${use}${customerFactCorrection(project, fact, canConfirm, data.usage?.factVersions)}</td></tr>`;
          }
          const candidate = row.candidate;
          const source = candidate ? `${candidate.origin === "MANUAL" ? `${safe(candidate.enteredBy || "")} 录入，待确认` : "Agent 读出"}${candidate.sourceLocators?.quantity ? ` · <button class="text-button" type="button" data-uf-page="${safe(page(row))}">${safe(where(candidate.sourceLocators.quantity))}</button>` : ""}${candidate.flags?.includes("UNIT_UNCONFIRMED") ? `<br><small class="uf-warn">原文单位「${safe(candidate.rawUnit)}」，请在上方选择单位</small>` : ""}` : "<small>没有读出，请对照原件填写</small>";
          const monthOfQuarter = row.monthly && rows.some((other) => other.quarter && other.productId === row.productId);
          return `<tr class="uf-row" data-uf-row ${row.quarter ? `data-uf-quarter-row ${quarterly ? "" : "hidden"}` : monthOfQuarter ? `data-uf-month-row ${quarterly ? "hidden" : ""}` : ""} data-candidate-id="${safe(candidate?.id || "")}" data-revision="${safe(candidate?.revision ?? "")}" data-start="${safe(row.start)}" data-end="${safe(row.end)}" data-product="${safe(row.productId || "")}" data-read="${safe(candidate?.rawValue || "")}" data-read-unit="${safe(unitKey(candidate?.rawUnit) || "")}" data-flagged="${candidate?.flags?.includes("UNIT_UNCONFIRMED") ? "1" : ""}" data-label="${safe(`${row.period}${row.productId ? ` · ${productName(row.productId)}` : ""}`)}">
            <td data-label="期间">${safe(row.period)}</td>${product}
            <td data-label="数值"><input data-uf-value inputmode="decimal" value="${safe(candidate?.rawValue || "")}" placeholder="对照原件填写" ${canEnter && (canConfirm || !candidate) ? "" : "disabled"} aria-label="${safe(row.period)}数值"></td>
            <td data-label="来源">${source}</td></tr>`;
        };
        const shared = [
          `<label>单位<select data-uf-unit ${canEnter ? "" : "disabled"}>${(item.units || []).map(([key, label]) => `<option value="${safe(key)}" ${key === defaultUnit ? "selected" : ""}>${safe(label)}</option>`).join("")}</select></label>`,
          item.gasVolume ? `<label>计量温度（整张单一次，以表具或账单为准）<select data-uf-volume ${canEnter ? "" : "disabled"}><option value="">不清楚（单上没写）</option>${Object.entries(customerVolumeReferences).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>` : "",
          rows.some((row) => row.quarter) ? `<label class="uf-quarter-toggle"><input type="checkbox" data-uf-quarter ${quarterly ? "checked" : ""} ${canEnter ? "" : "disabled"}> 原件按整季合计（每${request.dataItemCode === "PRODUCTION_T" ? "个产品" : "份"}一行）</label>` : "",
          request.dataItemCode === "PRODUCTION_T" && rows.some((row) => row.kind === "empty") ? `<label>口径（手填的数值）<select data-uf-basis ${canEnter ? "" : "disabled"}>${["QUALIFIED_OUTPUT", "TOTAL_OUTPUT"].map((key) => `<option value="${key}">${safe(customerBasisLabels[key])}</option>`).join("")}</select></label>` : ""].join("");
        const who = data.user?.name || "你";
        const action = !open.length ? "" : canConfirm
          ? `<button class="button button--primary" type="button" data-uf-submit="confirm">以 ${safe(who)} 的名义确认并用于 ${safe(project.year)} 年度</button>`
          : canEnter && counts.empty ? `<button class="button button--primary" type="button" data-uf-submit="enter">提交给协调人确认</button>` : "";
        const reject = canConfirm && (counts.read || counts.entered) ? `<button class="text-button" type="button" data-uf-reject>${counts.read ? "这份读错了，退回" : "退回给录入人"}</button>` : "";
        const status = !open.length ? statusChip(`已完成 · ${counts.done} 条`, "") : statusChip([counts.read ? `读出 ${counts.read} 条待确认` : "", counts.entered ? `录入 ${counts.entered} 条待确认` : "", counts.empty ? `缺 ${counts.empty} 个月` : ""].filter(Boolean).join(" · "), "warn");
        const doneLine = counts.done && seesSelection ? `<p class="uf-landed">已确认的数据进入企业数据资产${rows.some((row) => row.fact && bound.has(row.fact.id)) ? `，并用于 ${safe(project.year)} 年度 CBAM 核算` : ""}。<button class="text-button" type="button" data-customer-view="data-calculation" data-focus=".customer-usage[aria-label='CBAM 数据输入']">查看核算用的数据 →</button></p>` : "";
        cards.push({ open: open.length > 0, html: `<details class="uf-card${open.length ? "" : " is-done"}${/^(image\/|application\/pdf)/.test(file.mediaType || "") ? "" : " uf-card--sheet"}" data-uf-card data-evidence-id="${safe(file.id)}" data-project-id="${safe(project.id)}" data-media="${safe(file.mediaType || "")}" data-filename="${safe(file.filename)}" ${open.length || only ? "open" : ""}>
          <summary class="uf-card__head"><div><strong>${safe(title)}</strong><small>${safe(file.filename)}</small></div>${status}</summary>
          <div class="uf-card__body">
            <div class="uf-original" data-uf-original><p class="muted">正在打开原件…</p></div>
            <div class="uf-values">
              ${returnedForFile.length ? `<div class="usage-returned" role="status"><strong>退回意见 · 请对照原件重新录入</strong><ul>${returnedForFile.map((item) => `<li>${safe(item.periodStart)} 至 ${safe(item.periodEnd)}，${safe(item.rawValue)} ${safe(item.rawUnit || "")}：${safe(item.decidedBy)} 退回：${safe(item.note)}</li>`).join("")}</ul></div>` : ""}
              ${open.length ? `<div class="uf-shared">${shared}</div>` : ""}
              <table class="uf-table"><thead><tr><th>期间</th>${request.dataItemCode === "PRODUCTION_T" ? "<th>产品</th>" : ""}<th>数值</th><th>来源</th></tr></thead><tbody>${(() => {
                // Opened from one product's row: that product first, the same original's other products after.
                if (!focusProduct || request.dataItemCode !== "PRODUCTION_T") return rows.map(rowHtml).join("");
                const mine = rows.filter((row) => row.productId === focusProduct || !row.productId);
                const others = rows.filter((row) => row.productId && row.productId !== focusProduct);
                return mine.map(rowHtml).join("") + (others.length ? `<tr class="uf-divider"><td colspan="4">同一份原件上的其它产品（可以一并填写）</td></tr>${others.map(rowHtml).join("")}` : "");
              })()}</tbody></table>
              ${open.length && counts.entered && canConfirm ? `<p class="uf-manual-warning" role="note">这些数值是人工录入的，Agent 没有从这份原件读出数值；确认前请对照左边原件逐项核对，确认原件确实是这项资料。</p>` : ""}
              ${open.length && (canConfirm || counts.empty) ? `<p class="uf-hint">${flagged ? "原文单位不是标准写法，请先在上方选好单位。" : ""}改过的数值会标出原读数；空着的行不会提交。</p>` : ""}
              ${open.length ? `
              <div class="uf-actions">${action}${reject}<p class="uf-result" role="status" data-uf-result></p></div>
              ${reject ? `<div class="uf-reject" data-uf-reject-box hidden><label>退回原因（会显示给录入人和上传的人）<textarea rows="2" maxlength="500" placeholder="例如：读错了月份，请对照原件第 5 行"></textarea></label>
                <div class="action-bar"><button class="button button--secondary button--sm" type="button" data-uf-reject-confirm>退回这份的 ${counts.read + counts.entered} 条待确认值</button><button class="text-button" type="button" data-uf-reject-cancel>取消</button></div></div>` : ""}` : ""}
              ${doneLine}
            </div>
          </div></details>` });
      }
    }
    if (only) return { html: cards.map((card) => card.html).join(""), evidenceIds };
    cards.sort((a, b) => Number(b.open) - Number(a.open));
    const openCards = cards.filter((card) => card.open);
    const doneCards = cards.filter((card) => !card.open);
    const html = cards.length ? `<section class="uf-files" aria-label="按文件核对数值">
      <h3>按文件核对数值${openCards.length ? ` · ${openCards.length} 份待处理` : " · 都已完成"}</h3>
      <p class="muted">左边是上传的原件，右边是这份文件的数值。Agent 读出的已经填好，没读出的对照原件填写；确认后用于 ${safe(project.year)} 年度 CBAM 核算。</p>
      ${openCards.map((card) => card.html).join("")}
      ${doneCards.length ? `<details class="uf-done"><summary>已完成的文件 · ${doneCards.length} 份</summary>${doneCards.map((card) => card.html).join("")}</details>` : ""}</section>` : "";
    return { html, evidenceIds };
  }

  // A correction made while confirming: value, unit and period, filled from what was read.
  function customerCandidateEdit(item, { open = false } = {}) {
    const units = customerDataItems[item.dataItemCode]?.units || [];
    const unit = units.find(([key]) => key === item.rawUnit || key.replace("3", "³") === item.rawUnit)?.[0] || units[0]?.[0] || "";
    return `<button class="text-button" type="button" data-candidate-edit-open>${open ? "不修改" : "修改数值"}</button>
      <fieldset class="candidate-edit" data-candidate-edit ${open ? "" : "hidden"}><legend>对照原件修改后确认（原读数会保留在记录中）</legend>
        <label>数值<input data-edit-value inputmode="decimal" value="${safe(item.rawValue)}"></label>
        <label>单位<select data-edit-unit>${units.map(([key, label]) => `<option value="${safe(key)}" ${key === unit ? "selected" : ""}>${safe(label)}</option>`).join("")}</select></label>
        <label>起<input type="date" data-edit-start value="${safe(item.periodStart)}"></label>
        <label>止<input type="date" data-edit-end value="${safe(item.periodEnd)}"></label></fieldset>`;
  }
  if (typeof window !== "undefined") window.customerCandidateEdit = customerCandidateEdit;

  // Confirming and entering values is one piece, used where the work is: the CBAM data page
  // and the asset page. Without the confirmed list (facts: false) it shows only what is open.
  function customerUsageSection(data, project, { facts: showFacts = true, skip = null, only = null } = {}) {
    const all = data.usage || { candidates: [], facts: [] };
    // Files handled as a card above are left out here, so nothing is shown twice; in the
    // ledger's panel only the chosen file is shown.
    const keep = (id) => (!skip || !skip.has(id)) && (!only || id === only);
    const usage = skip || only ? { ...all, candidates: (all.candidates || []).filter((item) => keep(item.evidenceId)) } : all;
    const roles = data.user?.roles || [];
    const canConfirm = !project?.sealedAt && roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canReject = !project?.sealedAt && (canConfirm || roles.includes("customer_contrib"));
    const origin = (item) => (item.origin === "MANUAL" ? `${item.revision > 1 ? "更正" : "补录"} · ${safe(item.enteredBy)}` : "系统提取");
    const source = (item) => item.sourceLocators?.manual ? `录入说明：${safe(item.sourceLocators.manual.note)}` : ["quantity", "unit", "period", "metric", "material", "document", "supplier", "product"].map((key) => item.sourceLocators?.[key]).filter(Boolean)
      .filter((place, index, all) => all.findIndex((other) => other.ref === place.ref && other.quote === place.quote) === index)
      .map((place) => `${place.sheet ? `工作表「${safe(place.sheet)}」` : place.page ? `第 ${safe(place.page)} 页` : ""}第 ${safe(place.line)} 行「${safe(place.quote)}」${place.ocr ? "（扫描识别）" : ""}`).join("<br>");
    const amount = customerAmount;
    const candidateRows = usage.candidates.map((item) => {
      const conflicts = item.conflictingFactIds || [];
      const notes = [item.outdated ? "原文件已有更正版，不能确认" : "", item.flags?.includes("FACILITY_NOT_STATED") ? "文件未写明设施名称，请核对" : "", item.flags?.includes("OCR_TEXT") ? "识别自扫描件，请对照原件逐项核对" : "",
        item.flags?.includes("PRECURSOR_MATCHED") ? "前体由系统匹配，请核对物料和供应商" : "", item.flags?.includes("PRECURSOR_UNRESOLVED") || (item.flags?.includes("PRODUCT_UNRESOLVED") && item.dataItemCode !== "PRODUCTION_T") ? "请选择对应的前体" : "",
        item.flags?.includes("PRODUCT_UNRESOLVED") && item.dataItemCode === "PRODUCTION_T" ? "原文产品名与登记的产品对不上，请选择产品" : "",
        item.flags?.includes("UNIT_UNCONFIRMED") ? `原文单位「${item.rawUnit}」不是标准立方米，请在“修改数值”中选择单位` : "",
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
      // A production figure read without a matching product: the confirmer chooses it.
      if (item.dataItemCode === "PRODUCTION_T" && !item.productRecordId && item.flags?.includes("PRODUCT_UNRESOLVED") && canConfirm && !item.outdated) {
        const records = data.records || [];
        const made = records.filter((record) => record.kind === "production_link" && record.facilityId === item.facilityRecordId)
          .map((link) => records.find((record) => record.id === link.productId)).filter(Boolean);
        choose += `<label class="customer-usage__choice">对应产品（原文「${safe(item.sourceLocators?.product?.quote || "")}」）<select data-candidate-product><option value="">请选择</option>${made.map((product) => `<option value="${safe(product.id)}">${safe(customerProductLabel(product))}</option>`).join("")}</select></label>`;
      }
      if (customerDataItems[item.dataItemCode]?.gasVolume && canConfirm && !item.outdated) choose += `<label class="customer-usage__choice">气体计量温度（以表具或账单为准）<select data-volume-reference><option value="">不清楚</option>${Object.entries(customerVolumeReferences).map(([value, label]) => `<option value="${value}">${label}</option>`).join("")}</select></label>`;
      const reject = canReject ? `<button class="text-button" type="button" data-candidate-decision="reject" ${attrs}>退回</button>` : "";
      // The confirmer may correct the value against the original and confirm it (2026-12-15).
      const editable = canConfirm && !item.outdated && conflicts.length < 2 && !item.sourceLocators?.allocation;
      const edit = editable ? customerCandidateEdit(item, { open: item.flags?.includes("UNIT_UNCONFIRMED") }) : "";
      return `<tr class="shared-row"><td data-label="用量"><small class="shared-type">${safe(customerItemLabel(item.dataItemCode))} · 待确认 · ${origin(item)}</small>${amount(item)}</td>
        <td data-label="设施 · 文件"><strong>${safe(item.facilityName)}</strong>${item.productRecordId ? `<small>${safe(customerProductLabel({ name: item.productName, variant: item.productVariant, cnCode: item.productCn }))}${item.outputBasis && !item.documentRef ? ` · ${safe(customerBasisLabels[item.outputBasis])}` : ""}</small>` : ""}${customerPrecursorLines(item)}<small>${safe(item.filename)}</small></td>
        <td data-label="原文"><small>${source(item)}</small></td>
        <td data-label="状态">${statusChip(notes.join("；") || "待具名确认", "warn")}</td><td data-label="操作"><div class="customer-usage__actions">${choose}${edit}${confirm}${reject}</div></td></tr>`;
    }).join("");
    const factRowOf = (item) => `<tr class="shared-row"><td data-label="用量"><small class="shared-type">${safe(customerItemLabel(item.dataItemCode))} · 已确认 · 第 ${safe(item.revision)} 版 · ${origin(item)}</small>${amount(item)}${customerDataItems[item.dataItemCode]?.gasVolume ? `<small>计量温度：${safe(customerVolumeReferences[item.volumeReference] || "未说明")}</small>` : ""}</td>
      <td data-label="设施 · 文件"><strong>${safe(item.facilityName)}</strong>${item.productRecordId ? `<small>${safe(customerProductLabel({ name: item.productName, variant: item.productVariant, cnCode: item.productCn }))}${item.outputBasis && !item.documentRef ? ` · ${safe(customerBasisLabels[item.outputBasis])}` : ""}</small>` : ""}${customerPrecursorLines(item)}<small>${safe(item.filename)}</small></td>
      <td data-label="原文"><small>${source(item)}</small></td>
      <td data-label="状态">${customerUnverified(item) ? statusChip("已确认 · 未核查，不能用于核算", "warn") : statusChip(item.sourceLocators?.edited ? "修改后确认" : "已具名确认")}</td><td data-label="确认"><small>${safe(item.confirmedBy)} · ${safe(String(item.confirmedAt).slice(0, 10))}${item.revision > 1 ? ` · 第 ${safe(item.revision)} 版（${safe(item.correctionReason || "已更正")}）` : ""}</small>${item.sourceLocators?.edited ? `<small>原为 ${safe(item.sourceLocators.edited.before.rawValue)} ${safe(item.sourceLocators.edited.before.rawUnit || "")}（${safe(item.sourceLocators.edited.before.periodStart)} 至 ${safe(item.sourceLocators.edited.before.periodEnd)}）</small>` : ""}${customerFactCorrection(project, item, canConfirm, data.usage?.factVersions)}</td></tr>`;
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
    const pending = candidateRows ? `<div class="usage-pending" data-usage-pending><h3>待确认数据 · ${usage.candidates.length} 条</h3>${batch}<section class="ds-table shared-list shared-list--assets customer-usage" aria-label="待确认数据"><table><thead><tr><th>数据</th><th>设施 · 文件</th><th>原文</th><th>状态</th><th></th></tr></thead><tbody>${candidateRows}</tbody></table></section></div>` : "";
    const confirmed = showFacts ? factGroups ? `<section class="usage-files" aria-label="已确认数据"><h3>已确认数据 · ${usage.facts.length} 条，按文件</h3>${factGroups}</section>` : ""
      : factRows ? `<p class="muted usage-files__link">已确认的 ${usage.facts.length} 条数据按文件列在<button class="text-button" type="button" data-customer-view="assets">数据资产</button>。</p>` : "";
    return `<p class="usage-feedback" role="status" data-usage-feedback></p>${pending}${confirmed}${canReject ? customerUsageForm(skip || only ? { ...data, assets: (data.assets || []).filter((asset) => keep(asset.evidenceId)) } : data, project) : ""}`;
  }

  function customerUsageForm(data, project = null) {
    const assets = data.assets || [];
    const replaced = new Set(assets.map((asset) => asset.supersedesEvidenceId).filter(Boolean));
    const choices = assets.filter((asset) => customerDataItems[asset.dataItemCode] && asset.scanStatus === "CLEAN" && !replaced.has(asset.evidenceId));
    if (!choices.length) return "";
    // Returned values first: the reason is shown above the form, and that file is chosen.
    const returned = (data.usage?.returned || []).filter((item) => choices.some((asset) => asset.evidenceId === item.evidenceId));
    const firstReturned = returned.find((item) => item.enteredBySelf) || returned[0];
    // Then the files whose plan still lacks months (2026-12-15), so the form does not keep
    // landing on a file that is already done; each option says which months are missing.
    const gaps = new Map();
    const progress = project && typeof window !== "undefined" && window.LuminoCbamProgress?.cbamProgress(data, project.id);
    for (const entry of (progress?.stages || []).flatMap((stage) => stage.tasks).flatMap((item) => item.gaps || [])) {
      gaps.set(entry.requestId, [...new Set(entry.missing.map((gap) => Number(gap.month.slice(5))))].sort((a, b) => a - b));
    }
    const rank = (asset) => (asset.evidenceId === firstReturned?.evidenceId ? 0 : gaps.has(asset.materialRequestId) ? 1 : 2);
    choices.sort((a, b) => rank(a) - rank(b));
    const missingNote = (asset) => (gaps.has(asset.materialRequestId) ? ` · 缺 ${gaps.get(asset.materialRequestId).join("、")} 月` : "");
    const returnedNotes = returned.length ? `<div class="usage-returned" role="status"><strong>被退回、待重新录入 · ${returned.length}</strong><ul>${returned.map((item) => `<li>${safe(item.filename)}：${safe(item.rawValue)} ${safe(item.rawUnit || "")}（${safe(item.periodStart)} 至 ${safe(item.periodEnd)}）${item.enteredBySelf ? "，你录入的" : item.enteredBy ? `，${safe(item.enteredBy)} 录入` : ""}。${safe(item.decidedBy)} 退回：${safe(item.note)}</li>`).join("")}</ul></div>` : "";
    const options = choices.map((asset) => `<option value="${safe(asset.evidenceId)}" data-period="${safe(asset.requestedPeriod)}" data-item="${safe(asset.dataItemCode)}" data-facility="${safe(asset.facilityRecordId)}" data-project="${safe(asset.projectId)}" data-document="${safe(asset.declaredDocumentType)}">${safe(customerItemLabel(asset.dataItemCode))} · ${safe(asset.facilityName)} · ${safe(asset.requestedPeriod)} · ${safe(asset.filename)}${safe(missingNote(asset))}</option>`).join("");
    return `<details class="customer-portal__panel customer-portal__next customer-usage-entry" ${returned.length ? "open" : ""}><summary>补录数据（系统未能识别时）${returned.length ? ` · ${returned.length} 条被退回` : ""}</summary>${returnedNotes}
      <p>数据以上传的原文件为准，由系统识别后交企业核对。只有系统未能识别时，才对照原文件补录；补录后仍需企业管理员或负责人确认。</p>
      <form data-usage-form>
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
        <p class="customer-portal__wide-field" data-usage-evidence-hint role="status" hidden></p>
        <div class="customer-portal__wide-field usage-preview-bar"><button class="text-button" type="button" data-usage-preview>查看原件 →</button><small>扫描件、照片对照原件录入</small></div>
        <div class="customer-portal__wide-field usage-preview" data-usage-preview-box hidden></div>
        <label class="customer-portal__wide-field">按月录入（可选，每行“月份 数值”，如 2026-07 13,300）<textarea name="monthly" rows="3" placeholder="2026-07 13,300&#10;2026-08 13,200"></textarea></label>
        <label>数值<input name="value" inputmode="decimal" autocomplete="off" required placeholder="例如 1,234.50"></label>
        <label>单位<select name="unit" required></select></label>
        <label>起始日期<input name="periodStart" type="date" required></label>
        <label>截止日期<input name="periodEnd" type="date" required></label>
        <label class="customer-portal__wide-field">在原文件中的位置<textarea name="sourceNote" rows="2" minlength="2" maxlength="300" required placeholder="例如：第 2 页合计行"></textarea></label>
        <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">提交待确认</button></div>
      </form><p role="status" data-usage-form-feedback></p></details>`;
  }

  function renderTenantGlobalPages(data, project, projectRecords, links) {
    // This person's work, then the material checklist for everyone who uploads.
    const plans = customerPlanFiles(data, project);
    const progress = project ? window.LuminoCbamProgress.cbamProgress(data, project.id) : null;
    const scoped = customerScopedContributor(data);
    const summary = customerEnterpriseProgress(data, project);
    const canUpload = !project?.sealedAt && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner", "customer_contrib"].includes(role));
    const questions = (data.questions || []).filter((item) => item.projectId === project?.id);
    const openQuestions = canUpload ? questions.filter((item) => item.status === "OPEN") : [];
    const all = project ? customerMineAll(data, project) : [];
    const mine = customerMineList(all, 30);
    const mineCount = all.length + openQuestions.length;
    const reminders = (data.deadlineNotifications || []).filter((item) => (data.projects || []).some((year) => year.id === item.projectId));
    const reminderSection = reminders.length ? `<section class="ds-card customer-portal__panel" aria-label="期限提醒"><h2>期限提醒 · ${reminders.length}</h2><p class="muted">提醒只发给当前责任人；临近到期和逾期按固定频率生成。完成任务或修改期限后，旧提醒不再显示。</p><ul class="deadline-reminders">${reminders.map((item) => {
      const other = item.projectId !== project?.id;
      const view = item.kind === "material" ? "tasks" : "cbam-deliverables";
      const stage = item.stage.startsWith("OVERDUE") ? "已逾期" : item.stage === "DUE" ? "即将到期" : "7 天内到期";
      return `<li><div><strong>${safe(item.title)}</strong><small>${safe(stage)} · ${safe(item.dueDate)} · ${item.kind === "material" ? "请上传材料并核对数据" : "请准备并交付季度资料包"}</small></div><div class="action-bar"><button class="text-button" type="button" ${other ? `data-customer-switch-project="${safe(item.projectId)}" data-then-view="${view}"` : `data-customer-view="${view}"`}>去处理</button><button class="text-button" type="button" data-deadline-reminder-read="${safe(item.id)}">已知悉</button></div></li>`;
    }).join("")}</ul></section>` : "";
    const waiting = scoped && summary ? `企业整体：${summary.phaseTitle} · ${summary.nextTitle}${summary.nextWho ? `，由${summary.nextWho}处理` : ""}。` : progress?.next && !progress.next.canAct ? `企业整体的下一步：${progress.next.title}，由${progress.next.who}处理。` : "";
    // As in the demo: mine, waiting on others, done.
    const others = scoped ? [] : (progress?.stages || []).filter((stage) => stage.state === "OPEN").flatMap((stage) => stage.tasks.filter((item) => !item.canAct && !item.optional));
    const done = scoped ? [] : (progress?.stages || []).filter((stage) => stage.state === "DONE");
    const companySection = scoped && summary ? `<section class="ds-card customer-portal__panel"><h2>企业整体进度 · ${safe(summary.phaseTitle)}</h2><p>${safe(summary.phasesDone)}/${safe(summary.phasesTotal)} 阶段已完成 · ${safe(summary.nextTitle)}${summary.nextWho ? ` · 由${safe(summary.nextWho)}处理` : ""}</p><p class="muted">这里只显示阶段摘要；下方仅列出分配给你的材料。</p></section>` : "";
    const questionQueue = openQuestions.length ? `<ul class="workbench-queue">${openQuestions.map((item) => `<li data-customer-view="tasks" data-focus="#customer-expert-question-${safe(item.id)}" role="button" tabindex="0"><span class="workbench-queue__code">专家要材料</span><div class="workbench-queue__body"><strong>${safe(item.materialTitle)}</strong><small>${safe(item.question)}</small></div><span class="workbench-queue__go">去回复</span></li>`).join("")}</ul>` : "";
    const mineSection = `${companySection}<section class="ds-card customer-portal__panel"><h2>等你处理的 · ${mineCount}</h2>${questionQueue}${mine || (!questionQueue ? `<p>${safe(project ? scoped && !plans.length ? `项目协调人还没有给你分配材料。${waiting}` : `现在没有需要你做的事。${waiting}` : tenantNextStep(data, project).detail)}</p>` : "")}</section>
      ${others.length ? `<section class="ds-card customer-portal__panel"><h2>等待他人 · ${others.length}</h2><ul class="approval-history">${others.map((item) => `<li>${statusChip(item.phaseTitle, "locked")}<span>${safe(item.title)} · 由${safe(item.who)}处理</span></li>`).join("")}</ul></section>` : ""}
      ${done.length ? `<details class="ds-card customer-portal__panel task-done"><summary><h2>已完成 · ${done.length}</h2></summary><ul class="approval-history">${done.map((stage) => `<li>${statusChip("已完成")}<span>${safe(stage.title)} · ${safe(stage.summary)}</span></li>`).join("")}</ul></details>` : ""}`;
    const canSetDeadline = !project?.sealedAt && !data.tenant?.isDemo && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
    const contributors = (data.team || []).filter((member) => member.roles.includes("customer_contrib"));
    const questionRows = questions.map((item) => {
      const replaced = new Set((data.evidence || []).map((file) => file.supersedesEvidenceId).filter(Boolean));
      const planMatch = /^【监测计划·第(\d+)版·(\d+)章】/.exec(item.question || "");
      const canLinkProjectFile = planMatch && (data.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
      const files = (data.evidence || []).filter((file) => (file.materialRequestId === item.materialRequestId || canLinkProjectFile && file.projectId === project.id)
        && file.scanStatus === "CLEAN" && !replaced.has(file.id));
      const title = planMatch ? `监测计划 · 第 ${planMatch[1]} 版 · 第 ${Number(planMatch[2])} 章` : item.materialTitle;
      const question = planMatch ? item.question.slice(planMatch[0].length) : item.question;
      return { item, html: `<article class="verification-finding expert-question" id="customer-expert-question-${safe(item.id)}"><div class="scope-candidate__head">${statusChip({ OPEN: "待回复", ANSWERED: "专家待处理", CLOSED: "已处理" }[item.status], item.status === "OPEN" ? "warn" : "")}<strong>${safe(title)}</strong></div><p>${safe(item.openedBy)}：${safe(question)}</p>
        ${(item.history || []).length ? `<ul class="verification-history">${item.history.map((event) => `<li><strong>${event.kind === "ANSWER" ? "企业回复" : "专家结论"} · ${safe(event.actor)}</strong><br>${safe(event.text)}${event.evidenceId ? " · 已关联原件" : ""}</li>`).join("")}</ul>` : ""}
        ${item.status !== "CLOSED" && canUpload ? `<div class="action-bar"><button class="text-button" type="button" data-customer-plan-upload="${safe(item.materialRequestId)}">${files.length ? "补充原件" : "上传所需原件"}</button></div><form class="expert-review-form" data-customer-expert-answer="${safe(item.id)}" data-project="${safe(project.id)}"><label>回复专家<textarea name="text" rows="2" minlength="2" maxlength="2000" placeholder="说明实际情况、适用期间及资料出处；暂无法提供时写明原因。" required></textarea></label><label>关联已上传原件（如有）<select name="evidenceId"><option value="">仅文字回复</option>${files.map((file) => `<option value="${safe(file.id)}">${safe(file.filename)} · 第 ${safe(file.version)} 版</option>`).join("")}</select></label><div class="action-bar"><button class="button button--secondary button--sm" type="submit">提交本项回复</button></div><p role="status"></p></form>` : ""}</article>` };
    });
    const planQuestions = questions.filter((item) => item.question?.startsWith("【监测计划·第"));
    const questionSection = questions.length ? `<section class="ds-card customer-portal__panel"><h2>专家核实单 · ${questions.filter((item) => item.status === "OPEN").length} 项待回复</h2><p class="muted">逐项说明实际情况。需要佐证时，点击“上传所需原件”，上传后在本项回复中关联；专家会核对并记录处理结论。</p>
      ${planQuestions.length ? `<h3>监测计划 · ${planQuestions.filter((item) => item.status !== "CLOSED").length} 项待处理</h3>${questionRows.filter(({ item }) => item.question?.startsWith("【监测计划·第")).map(({ html }) => html).join("")}` : ""}
      ${questions.length > planQuestions.length ? `<h3>其他材料问题</h3>${questionRows.filter(({ item }) => !item.question?.startsWith("【监测计划·第")).map(({ html }) => html).join("")}` : ""}</section>` : "";
    const currentCbam = (data.cbam || []).find((item) => item.projectId === project?.id);
    const defaultPaths = (data.defaultPaths || []).filter((item) => item.projectId === project?.id && item.snapshotId === currentCbam?.snapshots?.[0]?.id && item.estimateSha256 === currentCbam?.estimate?.sha256);
    const defaultSection = defaultPaths.length ? `<section class="ds-card customer-portal__panel"><h2>前体默认值路径判断</h2><p class="muted">这些判断绑定当前测算版本；若客户补充经核查的供应商声明，需要重新测算与复核。</p><ul class="verification-history">${defaultPaths.map((item) => `<li><strong>${safe(item.productName)} · CN ${safe(item.precursorCnCode)} · ${safe(item.precursorSupplier)}</strong> ${statusChip(item.decision === "APPROVED" ? "复核通过" : item.decision === "RETURNED" ? "复核退回" : "待复核", item.decision === "APPROVED" ? "" : "warn")}<br>${safe(item.proposedBy)}：${safe(item.reason)}${item.reviewedBy ? `<br>${safe(item.reviewedBy)}：${safe(item.note || (item.decision === "APPROVED" ? "复核通过" : "退回"))}` : ""}</li>`).join("")}</ul></section>` : "";
    const planRows = plans.map((item) => { const [label, tone] = customerPlanStatus(data, item); const [dueLabel, dueTone] = customerDeadline(item.record.dueDate, data.today, project?.sealedAt ? "SEALED" : item.files ? "已上传" : ""); return `<tr class="shared-row"><td data-label="资料"><strong>${safe(item.record.title)}</strong></td>
      <td data-label="状态">${statusChip(label, tone)}</td>
      <td data-label="负责人">${canSetDeadline && item.record.facilityId ? `<form class="deadline-form" data-material-assignment="${safe(item.record.id)}"><label class="sr-only" for="assignee-${safe(item.record.id)}">${safe(item.record.title)}的负责人</label><select id="assignee-${safe(item.record.id)}" name="assigneeUserId"><option value="">项目协调人</option>${contributors.map((member) => `<option value="${safe(member.id)}" ${member.id === item.record.assigneeUserId ? "selected" : ""}>${safe(member.name)}</option>`).join("")}</select><button class="text-button" type="submit">保存负责人</button><span role="status"></span></form>` : safe(contributors.find((member) => member.id === item.record.assigneeUserId)?.name || "项目协调人")}</td>
      <td data-label="收资期限">${statusChip(safe(dueLabel), dueTone)}${canSetDeadline ? customerDeadlineForm(project, "material", item.record.id, item.record.dueDate, item.record.title) : ""}</td>
      <td data-label="操作">${canUpload ? `<button class="text-button" type="button" data-customer-plan-upload="${safe(item.record.id)}">${item.files ? "再传一份" : "去上传"}</button>` : ""}</td></tr>`; }).join("");
    const planSection = plans.length ? `<section class="ds-table shared-list account-list plan-checklist" aria-label="材料清单"><table><thead><tr><th>材料清单 · ${plans.length} 项（按监测计划）</th><th>状态</th><th>负责人</th><th>收资期限</th><th></th></tr></thead><tbody>${planRows}</tbody></table></section>
      <p class="muted">${project?.sealedAt ? "年度已封存；需要修改时，由企业管理员或项目协调人在年度项目中开启更正版本。" : canUpload ? "项目协调人可上传待归类资料；数据贡献者只处理已指派的材料。" : "资料由企业管理员、负责人或资料员上传。"}</p>` : "";
    document.querySelector('[data-customer-view-panel="tasks"]').innerHTML = listPageShell({
      meta: `${safe(data.tenant.name)} / 我的任务`, title: "我的任务", aside: statusChip(`${mineCount} 项等你处理`, mineCount ? "warn" : ""),
      body: `${reminderSection}${mineSection}${questionSection}${defaultSection}${planSection}`,
    });

    const evidenceAssets = data.assets || [];
    const documentLabels = { UNCLASSIFIED: "文件种类待确认", ENERGY_INVOICE: "上传者声明：能源账单", METER_RECORD: "上传者声明：仪表读数", USAGE_LEDGER: "上传者声明：用量台账", PRODUCTION_RECORD: "上传者声明：排产或生产记录", CUSTOMS_EXPORT: "上传者声明：海关出口单据", PURCHASE_INVOICE: "上传者声明：采购发票", GOODS_RECEIPT: "上传者声明：入库单", MATERIAL_ISSUE: "上传者声明：生产领料单", CONTRACTOR_BATCH_RECORD: "上传者声明：外协厂批次计量记录", CONTRACTOR_CONFIRMATION: "上传者声明：外协厂年度数据确认函", SUPPLIER_DECLARATION: "上传者声明：供应商排放声明", VERIFICATION_REPORT: "上传者声明：第三方核查报告", SHIPMENT_LEDGER: "上传者声明：发运台账", PRODUCT_LIST: "上传者声明：产品清单", BILL_OF_MATERIALS: "上传者声明：物料清单", OUTSOURCING_ORDER: "上传者声明：外发加工单", OTHER: "上传者声明：其他资料" };
    // Voided uploads: kept for audit, not used.
    const voided = (data.voidedEvidence || []).filter((item) => item.projectId === project?.id);
    const voidedNote = voided.length ? `<details class="customer-portal__panel voided-evidence"><summary>已作废的文件 · ${voided.length}</summary><ul>${voided.map((item) => `<li>${safe(item.filename)} · ${safe(item.voidedBy)} 于 ${safe(new Date(item.voidedAt).toLocaleString("zh-CN", { hour12: false }))} 作废：${safe(item.reason)}</li>`).join("")}</ul></details>` : "";
    const controlUse = new Map();
    for (const state of data.monitoringPlan || []) for (const link of state.evidenceLinks || []) {
      const plan = [state.signed, state.published].find((item) => item?.id === link.planId);
      const title = plan?.content.sections.find((section) => section.id === "controls")?.items.find((item) => item.key === link.controlKey)?.title || "历史控制记录";
      controlUse.set(link.assetId, [...(controlUse.get(link.assetId) || []), { title, ...link }]);
    }
    const evidenceRows = evidenceAssets.map((asset) => `<tr class="shared-row"><td data-label="资产"><small class="shared-type">原始证据 · ${safe(asset.classLabel)}</small><strong>${safe(asset.filename)}</strong><small>${safe(documentLabels[asset.declaredDocumentType] || documentLabels.UNCLASSIFIED)}</small></td>
      <td data-label="期间 · 责任"><strong>${safe(asset.facilityName)} · 收资期间 ${safe(asset.requestedPeriod)}</strong><small>文件实际覆盖期仍待核验</small></td>
      <td data-label="服务使用"><span class="mono">CBAM 收资</span>${(controlUse.get(asset.id) || []).map((use) => `<small>${safe(controlRecordTypes[use.recordType] || controlRecordTypes.OTHER)} · ${safe(use.title)} · ${safe(use.periodStart)} 至 ${safe(use.periodEnd)}${use.replaced ? " · 历史版本" : ""}</small>`).join("")}</td><td data-label="状态">${statusChip(customerEvidenceStatusLabel(asset, data.usage), customerEvidenceStatusTone(asset))}</td>
      <td data-label="操作">${!project?.sealedAt && asset.scanStatus === "FAILED" && asset.scanErrorCode !== "OBJECT_INTEGRITY_MISMATCH" && data.capabilities?.evidenceUpload
        ? `<button class="text-button" type="button" data-customer-evidence-retry="${safe(asset.evidenceId)}">重试检查</button>`
        : `<button class="text-button" type="button" data-customer-detail="evidence:${safe(asset.evidenceId)}">详情</button> <button class="text-button" type="button" data-customer-evidence-download="${safe(asset.evidenceId)}" ${data.capabilities?.evidenceUpload && asset.scanStatus === "CLEAN" ? "" : "disabled"}>${data.capabilities?.evidenceUpload && asset.scanStatus === "CLEAN" ? "下载" : "暂不可下载"}</button>`}</td></tr>`).join("");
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
      body: `<p id="customerAssetsFeedback" role="status"></p>${data.usage?.candidates?.length ? `${customerUsageSection(data, project)}${customerMasterSection(data, project)}` : `${customerMasterSection(data, project)}${customerUsageSection(data, project)}`}<section class="ds-table shared-list shared-list--assets" aria-label="数据资产列表"><table><thead><tr><th>资产</th><th>期间 · 责任</th><th>服务使用</th><th>状态</th><th></th></tr></thead><tbody>${evidenceRows + scopeRows || assetEmpty}</tbody></table></section>${voidedNote}`,
    });

    document.querySelector('[data-customer-view-panel="deliverables"]').innerHTML = customerScopedContributor(data) ? listPageShell({
      meta: `${safe(data.tenant.name)} / 交付中心`, title: "交付中心", aside: statusChip("仅显示企业进度", "locked"), body: contributorDeliverablesBody(data),
    }) : listPageShell({
      meta: `${safe(data.tenant.name)} / 交付中心`, title: "交付中心", aside: statusChip(`${(data.projects || []).reduce((sum, item) => sum + realDeliverySlots(data, item).length, 0)} 个进口商季度 · ${(data.projects || []).length} 个年度`),
      body: `<section class="ds-table shared-list shared-list--deliverables" aria-label="交付文件列表"><table><thead><tr><th>服务</th><th>交付物</th><th>接收方 · 更新</th><th>状态</th><th></th></tr></thead><tbody>${[...(data.projects || [])].sort((a, b) => Number(b.year) - Number(a.year)).map((item) => realDeliverableRows(data, item, { service: true })).join("") || `<tr class="shared-empty-row"><td colspan="5">${systemStatePanel({ title: "暂无交付文件", reason: "正式文件会在数据确认、核算与复核后形成。", primary: { label: "查看 CBAM 项目", attrs: 'data-customer-view="cbam"' } })}</td></tr>`}</tbody></table></section>`,
    });

  }





  function cbamSectionTabs(items, current, label, tenantView = "") {
    return `<nav class="cbam-section-tabs" aria-label="${safe(label)}">${items.map(([id, text]) => `<button type="button" class="${current === id ? "is-active" : ""}" ${tenantView ? `data-customer-tab="${safe(tenantView)}:${safe(id)}"` : `data-cbam-section="${safe(id)}"`} aria-current="${current === id ? "page" : "false"}">${safe(text)}</button>`).join("")}</nav>`;
  }
