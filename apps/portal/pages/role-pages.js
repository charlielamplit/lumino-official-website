"use strict";

  // Real Lumino experts: the customer projects assigned to them, with the confirmed
  // scope, the snapshot inputs and the internal estimate, and one decision per estimate.
  const expertReview = { projects: null, detail: null, selected: null, section: "overview", scopeTab: "products", dataSection: "evidence", planTopic: 2,
    agentOpen: false, agentMode: "ask", agentHistory: [], sourceUploadNotice: "", sourceUploadState: "", error: "", loading: false, requestVersion: 0 };
  function resetExpertReviewSession() {
    expertReview.requestVersion += 1;
    Object.assign(expertReview, { projects: null, detail: null, selected: null, section: "overview", scopeTab: "products", dataSection: "evidence",
      agentOpen: false, agentHistory: [], planTopic: 2, sourceUploadNotice: "", sourceUploadState: "", error: "", loading: false });
  }
  // States where the next step is the expert's own ("待你处理"); the rest wait on the customer.
  const EXPERT_ACTION = ["FINDINGS", "MATERIAL_ANSWER", "DEFAULT_REVIEW", "DEFAULT_PATH", "FACTORS", "APPROVER_RETURN", "REVIEW", "PLAN_REVIEW", "PLAN", "PLAN_REVISE"];
  async function expertApi(query, init = {}) {
    const token = LuminoAuthStore.getItem("lumino-staff-session-token") || "";
    const response = await fetch(`/api/portal-workspace?as=expert${query}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.ok === false) throw Object.assign(new Error(body.error?.detail
      || (body.error?.code === "VALIDATION_FAILED" ? "填写内容未通过校验，请核对缺项及当前版本。" : body.error?.message || "请求失败")),
    { code: body.error?.code });
    return body.data;
  }
  async function expertEvidenceApi(body) {
    const token = LuminoAuthStore.getItem("lumino-staff-session-token") || "";
    const response = await fetch("/api/portal-evidence?as=expert", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body), cache: "no-store" });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok === false) throw Object.assign(new Error(result.error?.message || "上传失败，请稍后重试。"), { code: result.error?.code });
    return result.data;
  }
  function planDiagramCandidate(routes, revision, confirmed = false) {
    if (!routes?.length) return null;
    if (confirmed && routes.some((route) => route.proposal || !route.steps?.length))
      throw new Error("仍有候选或缺少已确认工序，不能生成已确认图件。");
    const canvas = document.createElement("canvas");
    canvas.width = 1440;
    canvas.height = 230 + routes.length * 350;
    if (canvas.height > 8192) throw new Error("生产路线过多，请先按设施拆分范围后再生成图样。");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器无法绘制图样，请更换浏览器重试。");
    const ink = "#17241d";
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = ink; ctx.font = "bold 34px Arial, sans-serif";
    ctx.fillText(confirmed ? "工艺关系与设施边界示意图 · 专家已确认" : "工艺关系与设施边界示意图 · 专家待确认", 60, 68);
    ctx.fillStyle = "#52645b"; ctx.font = "22px Arial, sans-serif";
    ctx.fillText(`依据已确认年度范围 · 第 ${revision} 版 · ${routes.length} 条产品路线`, 60, 108);
    ctx.fillText("逐步路线来自年度范围或带原件定位的 Agent 候选；空缺事项保留待核实标记。", 60, 143);
    const lines = (value, max = 19) => {
      const chars = [...String(value || "待核实")]; const rows = []; let line = "";
      for (const char of chars) {
        if (ctx.measureText(line + char).width > 205 && line) { rows.push(line); line = char; }
        else line += char;
      }
      if (line) rows.push(line);
      return rows.slice(0, 3).map((part, i) => i === 2 && rows.length > 3 ? `${part.slice(0, max)}…` : part);
    };
    routes.forEach((route, index) => {
      const y = 170 + index * 350;
      ctx.fillStyle = "#f1f5f2"; ctx.fillRect(48, y, 1344, 326);
      ctx.fillStyle = ink; ctx.font = "bold 22px Arial, sans-serif";
      ctx.fillText(`${route.facility || "设施待核实"} → ${route.product || "产品待核实"}${route.proposal ? " · Agent 候选待双方核对" : ""}`, 65, y + 32);
      const nodes = [{ title: "投入 / 前体", value: route.precursors?.length
        ? route.precursors.map((item) => `CN ${item.cnCode || "待核实"}`).join("、") : "投入待核实" },
      ...(route.steps?.length ? route.steps.map((step, stepIndex) => ({
        title: `${stepIndex + 1}. ${step.location === "OUTSIDE" ? "设施外节点" : route.facility || "设施内"}`,
        value: step.label })) : [{ title: "工序待核对", value: route.process }]),
      { title: "产出产品", value: `${route.product || "产品待核实"} · CN ${route.cnCode || "待核实"}` }];
      nodes.forEach((node, col) => {
        const x = 64 + (col % 5) * 264;
        const rowY = y + 52 + Math.floor(col / 5) * 120;
        ctx.fillStyle = node.title.includes("设施外") ? "#fff9ed" : "#ffffff";
        ctx.fillRect(x, rowY, 240, 100);
        ctx.strokeStyle = node.title.includes("设施外") ? "#bd873e" : "#c5d1ca";
        ctx.lineWidth = 2; ctx.strokeRect(x, rowY, 240, 100);
        ctx.fillStyle = "#08764f"; ctx.font = "bold 18px Arial, sans-serif"; ctx.fillText(node.title, x + 10, rowY + 28);
        ctx.fillStyle = ink; ctx.font = "19px Arial, sans-serif";
        lines(node.value).slice(0, 2).forEach((line, lineIndex) => ctx.fillText(line, x + 10, rowY + 60 + lineIndex * 24));
        if (col < nodes.length - 1 && col % 5 !== 4) {
          ctx.fillStyle = "#08764f"; ctx.font = "bold 24px Arial, sans-serif";
          ctx.fillText("→", x + 244, rowY + 60);
        }
      });
      ctx.fillStyle = "#6b5940"; ctx.font = "17px Arial, sans-serif";
      ctx.fillText("设施边界、外协排放归属、计量点与源流须由企业和专家依据现场资料核定。", 65, y + 304);
    });
    ctx.fillStyle = "#995500"; ctx.font = "20px Arial, sans-serif";
    ctx.fillText(confirmed
      ? "图示仅覆盖已确认的结构化关系；计量点、排放点及详细边界以监测计划正文核定内容为准。"
      : "待企业与专家核实：工序先后、计量点、排放点与实际边界；本图尚非受控正式图件。", 60, canvas.height - 28);
    const image = canvas.toDataURL("image/png");
    return image.length <= 4_194_304 ? image : canvas.toDataURL("image/jpeg", 0.86);
  }
  function preparePlanDiagram(dialog) {
    const box = dialog?.querySelector("[data-plan-diagram-upload]");
    if (!box) return;
    const preview = box.querySelector("[data-plan-diagram-preview]");
    const confirm = box.querySelector("[data-plan-diagram-confirm]");
    const feedback = box.querySelector("[data-plan-diagram-feedback]");
    try {
      const plan = expertReview.detail?.monitoringPlan?.latest;
      const image = planDiagramCandidate(plan?.processFlowDraft, plan?.revision);
      if (!image) return;
      preview.src = image; preview.hidden = false;
      confirm.hidden = Boolean(plan.processFlowDraft?.some((route) => route.proposal || !route.steps?.length));
      feedback.textContent = confirm.hidden
        ? "图中仍有 Agent 候选或缺少已确认工序。请先向企业逐项核实，再由专家更新并确认年度工序；当前图仅供双方审核，不能作为受控图件保存。"
        : "请对照原件核对图样。确认后进入安全检查；检查通过后还须将图件关联本章并认可正文。";
    } catch (error) { feedback.textContent = error.message; }
  }
  async function loadExpertReview(selection = expertReview.selected) {
    const requestVersion = ++expertReview.requestVersion;
    expertReview.loading = true;
    try {
      const projects = (await expertApi("")).projects;
      if (requestVersion !== expertReview.requestVersion) return;
      expertReview.projects = projects;
      expertReview.selected = expertReview.projects.some((item) => `${item.projectId}:${item.assignmentRole}` === selection) ? selection : null;
      const [projectId, assignmentRole] = (expertReview.selected || "").split(":");
      const detail = projectId ? await expertApi(`&projectId=${encodeURIComponent(projectId)}&assignmentRole=${encodeURIComponent(assignmentRole || "EXPERT")}`) : null;
      if (requestVersion !== expertReview.requestVersion) return;
      expertReview.detail = detail;
      expertReview.error = "";
    } catch (error) { if (requestVersion === expertReview.requestVersion) expertReview.error = error.code === "AUTH_REQUIRED" ? "请用 Lumino 专家账号登录。" : error.message; }
    if (requestVersion !== expertReview.requestVersion) return;
    expertReview.loading = false;
    if (state.page === "cbam-reviews") renderExpertReviews();
  }
  // 04 on the expert side: draft from the confirmed scope, edit, publish, answer comments.
  function expertBilingualPanel(d) {
    const plan = d.monitoringPlan?.signed;
    const latest = d.monitoringPlan?.latest;
    const chineseDraft = latest?.content?.languageWorkflow === "ZH_FIRST" ? latest : plan?.content?.languageWorkflow === "ZH_FIRST" ? plan : null;
    if (!chineseDraft) return "";
    if (plan?.status !== "SIGNED" || !plan.current || plan.content?.languageWorkflow !== "ZH_FIRST" || plan.annexReadiness?.done !== 22
      || d.monitoringPlan?.published?.id !== plan.id) return `<section class="plan-bilingual" aria-label="中英对照交付路径"><div class="plan-tab-intro"><h3>中英对照交付路径</h3><p>当前第 ${safe(chineseDraft.revision)} 版中文计划为“${safe(planStatus[chineseDraft.status]?.[0] || chineseDraft.status)}”，正式内容 ${safe(chineseDraft.annexReadiness?.done || 0)}/22 项。先完成中文编制、独立复核与企业确认，随后才开放英文译稿。</p></div><ol class="plan-delivery-steps"><li><strong>① 中文确认稿</strong><small>专家逐项核对并保存，复核人批准，企业签收。</small></li><li><strong>② 英文候选</strong><small>按章读取已签收中文，Agent 生成待审译文。</small></li><li><strong>③ 双人对照复核</strong><small>专家修正并提交；另一位人员核对中文、英文、证据与数值。</small></li><li><strong>④ 中英对照交付</strong><small>复核通过后，客户在“版本与交付”下载受控 DOCX。</small></li></ol></section>`;
    const translation = d.monitoringPlan?.bilingual;
    const preparer = d.assignmentRole === "EXPERT";
    const reviewer = d.assignmentRole === "REVIEWER";
    const topics = plan.content.sections.find((section) => section.id === "annex")?.items.filter((item) => item.number !== 1) || [];
    const appendicesReady = translation?.appendixProgress?.total > 0
      && translation.appendixProgress.done === translation.appendixProgress.total;
    const appendixRows = translation?.appendixRows || [];
    const appendixList = ["数据来源与方法", "逐设施质量控制", "监测台账字段表"].map((group) => {
      const rows = appendixRows.filter((row) => row.group === group);
      const done = rows.filter((row) => !translation.appendixProgress?.missing.includes(row.key)).length;
      return `<details class="plan-appendix-group"><summary>${safe(group)} · ${done}/${rows.length} 项已填</summary><div class="plan-annex__list">${rows.map((row) => {
        const translated = translation.translations?.appendices?.[row.key] || {};
        const suggestion = translation.suggestions?.appendices?.[row.key];
        const complete = !translation.appendixProgress?.missing.includes(row.key);
        return `<details class="plan-annex-row" data-plan-appendix-row="${safe(row.key)}"><summary><strong>${safe(row.title)}</strong> · ${complete ? "译文已填，待复核" : "待翻译"}</summary>
          <div class="plan-annex-row__body"><strong>已确认中文</strong><p class="plan-translation-source" lang="zh-CN">${safe(row.sourceText)}</p></div>
          <div class="plan-annex-row__body"><strong>英文对照</strong><p class="plan-translation-source" lang="en">${safe(translated.englishTitle || "待填写英文标题")}${translated.englishText ? `\n${safe(translated.englishText)}` : ""}</p></div>
          ${preparer && translation.status === "DRAFT" ? `<button class="button button--secondary button--sm" type="button" data-plan-appendix-open>编辑本项译文</button>
            <dialog class="plan-annex-dialog plan-translation-dialog" aria-label="编辑${safe(row.title)}英文译文"><form class="plan-appendix-translation-form" data-project="${safe(d.projectId)}" data-key="${safe(row.key)}"><div class="plan-annex-dialog__head"><div><small>${safe(group)}</small><h3>编辑附表译文</h3></div><button class="button button--secondary button--sm" type="button" data-plan-appendix-close>关闭</button></div><div class="plan-annex-dialog__body"><strong>已确认中文</strong><p class="plan-translation-source" lang="zh-CN">${safe(row.sourceText)}</p>${d.monitoringPlan?.agentEnabled && d.monitoringPlan?.agentAvailable ? `<div class="plan-translation-candidate"><button class="button button--secondary button--sm" type="button" data-plan-appendix-suggest> ${suggestion ? "重新生成英文候选" : "生成英文候选"}</button><small>仅发送本项已签收的中文附表内容；候选须由专家逐项核改并保存。</small>${suggestion ? `<div><strong>Agent 候选 · 待专家审查</strong><p lang="en">${safe(suggestion.englishTitle)}<br>${safe(suggestion.englishText)}</p><button class="text-button" type="button" data-plan-appendix-adopt>放入编辑区</button></div>` : ""}</div>` : ""}<label>英文标题<input name="englishTitle" maxlength="300" value="${safe(translated.englishTitle || "")}" required></label><label>英文内容<textarea name="englishText" rows="8" maxlength="6000" required>${safe(translated.englishText || "")}</textarea></label></div><div class="plan-annex-dialog__foot"><button class="button button--primary" type="submit">保存本项译文</button></div><p role="status"></p></form></dialog>` : ""}</details>`;
      }).join("")}</div></details>`;
    }).join("");
    const stage = { DRAFT: "英文译稿编制中", IN_REVIEW: "待独立对照复核", APPROVED: appendicesReady ? "已复核，可交付" : "章节译文已复核 · 附表待翻译" };
    return `<section class="plan-bilingual" aria-label="中英对照交付"><div class="plan-tab-intro"><h3>中英对照交付</h3><p>来源：企业已确认的第 ${safe(plan.revision)} 版中文计划。英文译文单独留痕，不修改已签收的中文内容；逐章核对术语、数值、适用性与证据编号后，交另一位人员独立复核。</p></div>
      ${!translation ? preparer ? `<div class="action-bar"><button class="button button--primary button--sm" type="button" data-plan-bilingual-start="${safe(d.projectId)}">建立英文译稿</button></div>` : "<p>等待编制专家建立英文译稿。</p>" : `<div class="plan-annex__head"><h4>${stage[translation.status] || translation.status}</h4><span>${safe(translation.progress?.done || 0)}/${safe(translation.progress?.total || 21)} 章译文已填写 · ${safe(translation.appendixProgress?.done || 0)}/${safe(translation.appendixProgress?.total || 0)} 项附表译文</span></div>
        ${!appendicesReady ? '<p class="is-warn">数据来源与方法、逐设施质量控制和台账附表尚未全部翻译并独立复核，当前不能作为完整中英对照计划交付。</p>' : ""}
        ${translation.reviewNote ? `<p class="is-warn">上次复核意见：${safe(translation.reviewNote)}</p>` : ""}
        <div class="plan-annex__list">${topics.map((item) => {
          const translated = translation.translations?.[String(item.number)] || {};
          const suggestion = translation.suggestions?.[String(item.number)];
          const done = String(translated.englishText || "").trim().length >= 20 && String(translated.englishBasis || "").trim().length >= 8;
          return `<details class="plan-annex-row"><summary><strong>${safe(String(item.number).padStart(2, "0"))} · ${safe(item.label)} / ${safe(item.title)}</strong> · ${done ? "译文已填，待复核" : "待翻译"}</summary>
            <div class="plan-annex-row__body"><strong>已确认中文</strong><p lang="zh-CN">${safe(item.chineseText)}</p><small>判断依据：${safe(item.basis)}${item.evidence ? ` · 证据编号：${safe(item.evidence)}` : ""}</small></div>
            ${preparer && translation.status === "DRAFT" ? `<div class="plan-translation-candidate"><button class="button button--secondary button--sm" type="button" data-plan-translation-suggest="${item.number}" data-project="${safe(d.projectId)}" ${d.monitoringPlan?.agentEnabled && d.monitoringPlan?.agentAvailable ? "" : "disabled"}>${suggestion ? "重新生成英文候选" : "生成英文候选"}</button><small>点击后仅向 Aiberm 发送本章已签收的中文正文、依据和证据编号；按章调用模型，结果须由专家核改。</small>${suggestion ? `<div class="plan-annex-row__body"><strong>Agent 候选 · 待专家审查</strong><p lang="en">${safe(suggestion.englishText)}</p><small>Basis: ${safe(suggestion.englishBasis)} · ${safe(suggestion.model)}</small><div class="action-bar"><button class="button button--secondary button--sm" type="button" data-plan-translation-adopt="${item.number}">放入编辑区</button></div></div>` : ""}<p role="status"></p></div>` : ""}
            ${preparer && translation.status === "DRAFT" ? `<form class="plan-translation-form" data-project="${safe(d.projectId)}" data-number="${item.number}"><label>英文正文<textarea name="englishText" rows="5" maxlength="6000" placeholder="逐句对应已确认的中文内容；不得增加新事实。">${safe(translated.englishText || "")}</textarea></label><label>英文判断依据<textarea name="englishBasis" rows="2" maxlength="2000" placeholder="翻译已确认的判断依据。">${safe(translated.englishBasis || "")}</textarea></label><div class="action-bar"><button class="button button--secondary button--sm" type="submit">保存本章译文</button></div><p role="status"></p></form>` : `<div class="plan-annex-row__body"><strong>英文对照</strong><p lang="en">${safe(translated.englishText || "待编制")}</p><small>Basis: ${safe(translated.englishBasis || "待编制")}</small></div>`}</details>`;
        }).join("")}</div>
        <h4>附表英文译文 · ${safe(translation.appendixProgress?.done || 0)}/${safe(translation.appendixProgress?.total || 0)}</h4>${appendixList}
        ${preparer && translation.status === "DRAFT" ? `<div class="action-bar"><button class="button button--primary" type="button" data-plan-bilingual-submit="${safe(d.projectId)}" ${translation.progress?.done === translation.progress?.total && appendicesReady ? "" : "disabled"}>提交完整英文译稿复核</button></div>` : ""}
        ${reviewer && translation.status === "IN_REVIEW" ? `<form class="plan-bilingual-review" data-project="${safe(d.projectId)}" data-sha="${safe(translation.translationSha256)}"><label>复核意见（退回时必填）<textarea name="note" rows="2" maxlength="2000" placeholder="核对中文来源、21 章与全部附表；退回时指出具体条目。"></textarea></label><div class="action-bar"><button class="button button--primary" type="submit" name="decision" value="APPROVED">完整英文译稿复核通过</button><button class="button button--secondary" type="submit" name="decision" value="RETURNED">退回修改</button></div><p role="status"></p></form>` : ""}
        ${translation.status === "APPROVED" ? `${!appendicesReady && preparer ? `<div class="action-bar"><button class="button button--primary button--sm" type="button" data-plan-bilingual-start="${safe(d.projectId)}">补齐附表并重新复核</button></div>` : ""}${appendicesReady ? `<div class="action-bar"><button class="button button--secondary button--sm" type="button" data-expert-plan-english="${safe(d.projectId)}">下载已复核英文版</button><button class="button button--secondary button--sm" type="button" data-expert-plan-bilingual="${safe(d.projectId)}">下载已复核中英对照版</button></div>` : ""}<p><small>中文来源 SHA-256：${safe(translation.sourceContentSha256)}；译文 SHA-256：${safe(translation.translationSha256)}；复核人：${safe(translation.reviewedBy)}。</small></p>` : ""}`}</section>`;
  }
  function expertPlan(d) {
    const state = d.monitoringPlan;
    const latest = state?.latest;
    const scopeReady = d.scope.confirmation?.current;
    const sources = state?.sourceInventory || [];
    const currentSources = sources.filter((item) => item.status !== "HISTORICAL");
    const parsedSources = currentSources.filter((item) => item.status === "PARSED_CURRENT");
    const sourceTypes = { GOODS_RECEIPT: "原料入库", MATERIAL_ISSUE: "原料领用", PRODUCTION_RECORD: "生产记录", SHIPMENT_LEDGER: "成品发运/出库",
      CUSTOMS_EXPORT: "报关", PURCHASE_INVOICE: "采购", BILL_OF_MATERIALS: "物料清单", PRODUCT_LIST: "产品清单", OUTSOURCING_ORDER: "外协订单",
      CONTRACTOR_BATCH_RECORD: "外协批次", CONTRACTOR_CONFIRMATION: "外协确认", ENERGY_INVOICE: "能源账单", METER_RECORD: "计量记录",
      SUPPLIER_DECLARATION: "供应商声明", VERIFICATION_REPORT: "核查报告", USAGE_LEDGER: "用量台账", OTHER: "其他资料", UNCLASSIFIED: "未分类" };
    const sourceStates = { PARSED_CURRENT: "文本已解析 · 可供候选引用", ORIGINAL_ONLY: "仅原件可查 · 暂不能自动提取",
      UNSAFE_OR_PENDING: "安全检查待完成 · 不可供 Agent 读取", HISTORICAL: "历史/替换版本 · 不用于新草稿" };
    const sourceCoverage = [
      ["采购与入库", ["PURCHASE_INVOICE", "GOODS_RECEIPT"]], ["逐批领用", ["MATERIAL_ISSUE", "USAGE_LEDGER"]],
      ["成品生产与出库", ["PRODUCTION_RECORD", "SHIPMENT_LEDGER"]], ["外协往返与用能", ["OUTSOURCING_ORDER", "CONTRACTOR_BATCH_RECORD", "CONTRACTOR_CONFIRMATION"]],
      ["能源、计量与校准", ["ENERGY_INVOICE", "METER_RECORD"]], ["前体供应商声明", ["SUPPLIER_DECLARATION"]],
    ].map(([label, types]) => ({ label,
      found: types.filter((type) => currentSources.some((item) => item.documentType === type)).map((type) => sourceTypes[type]),
      missing: types.filter((type) => !currentSources.some((item) => item.documentType === type)).map((type) => sourceTypes[type]) }));
    const canPrepare = d.assignmentRole === "EXPERT";
    const preparedSources = state?.sourceManifest;
    const agentJobs = state?.agentJobs || [];
    const draftSuggestions = agentJobs.filter((job) => job.status === "SUCCEEDED" && job.review?.decision !== "DISCARDED"
      && job.draftSuggestion?.chineseText).map((job) => ({
      number: job.topicNumber, chineseText: job.draftSuggestion.chineseText, current: job.current, jobId: job.id,
      facts: job.candidates?.map((candidate) => `${candidate.filename} · ${candidate.sourceRef}`) || [],
      candidates: (job.candidates || []).map((candidate) => ({ ...candidate, current: job.current })),
      basis: job.draftSuggestion.basis, source: "ASSISTED" }));
    const planSuggestions = [...draftSuggestions, ...(state?.reviewerSuggestions || []), ...(state?.templateSuggestions || [])];
    const expandedAgentJobId = agentJobs.find((job) => job.status === "SUCCEEDED" && job.candidates?.length)?.id;
    const agentTopics = (latest?.content?.sections?.find((section) => section.id === "annex")?.items || [])
      .filter((item) => item.number !== 1).map((item) => [item.number, item.label]);
    const activeAgentTopic = agentTopics.some(([number]) => number === expertReview.planTopic) ? expertReview.planTopic : 2;
    const activeAgentJobs = agentJobs.filter((job) => job.topicNumber === activeAgentTopic);
    const latestTopicJobs = agentTopics.map(([number]) => agentJobs.find((job) => job.topicNumber === number && job.current !== false));
    const reviewDraftCount = latestTopicJobs.filter((job) => job?.draftSuggestion?.chineseText).length;
    const runningDraftCount = latestTopicJobs.filter((job) => ["QUEUED", "RUNNING"].includes(job?.status)).length;
    const planQuestionPrefix = (number) => `【监测计划·第${latest?.revision}版·${String(number).padStart(2, "0")}章】`;
    const planQuestions = [...new Map(agentJobs.filter((job) => job.current !== false && (job.status === "SUCCEEDED" || job.draftSuggestion?.kind === "TEMPLATE_ONLY")
      && (job.draftSuggestion?.kind !== "TEMPLATE_ONLY" || agentJobs.find((candidate) => candidate.topicNumber === job.topicNumber && candidate.draftSuggestion?.kind === "TEMPLATE_ONLY")?.id === job.id)).flatMap((job) =>
      (job.questions || []).map((question) => {
        const text = String(question).replace(/\s+/g, " ").trim();
        return [`${job.topicNumber}:${text}`, { number: job.topicNumber, text, fullText: `${planQuestionPrefix(job.topicNumber)}${text}` }];
      })).filter(([, item]) => item.text)).values()];
    const submittedPlanQuestions = (d.questions || []).filter((item) => item.question?.startsWith("【监测计划·第"));
    const currentPlanQuestions = submittedPlanQuestions.filter((item) => item.question.startsWith(`【监测计划·第${latest?.revision}版·`));
    const scopeMaterial = (d.materialRequests || []).find((item) => item.dataItemCode === "SCOPE_DOCUMENTS");
    const agentStatus = { QUEUED: "等待读取", RUNNING: "正在整理", SUCCEEDED: "待专家审查", NEEDS_SOURCE_REVIEW: "当前资料不足，待补充",
      FAILED: "运行失败，可重新发起", STALE: "资料已变化" };
    const agentErrors = { PROVIDER_QUOTA_REJECTED: "Aiberm 提示额度不足；请核对令牌限额和账户余额", PROVIDER_BALANCE_EXHAUSTED: "Aiberm 提示额度不足；请核对令牌限额和账户余额", PROVIDER_REJECTED: "Aiberm 拒绝本次请求，请检查服务端任务日志", PROVIDER_UNAVAILABLE: "Aiberm 暂时不可用",
      MODEL_CITATION_INVALID: "模型引用与原文不符，结果已拦截", MODEL_OUTPUT_INVALID: "模型输出格式无效，结果已拦截",
      DERIVATIVE_INTEGRITY_MISMATCH: "解析件校验失败，请重新处理原件", SOURCE_CHANGED: "来源已变化，请重新固定清单" };
    const renderPlanAgentJob = (job) => {
      const assisted = job.provider === "codex-session";
      const draft = job.draftSuggestion?.chineseText ? job.draftSuggestion : null;
      return `<li><span><strong>${safe(job.current === false ? "历史记录 · 原件或范围已变化" : job.review?.decision === "ACCEPTED" ? "专家已核对 · 可用于编制" : job.review?.decision === "DISCARDED" ? "专家已舍弃" : agentStatus[job.status] || job.status)}</strong>${job.errorCode ? ` · ${safe(agentErrors[job.errorCode] || job.errorCode)}` : ""}<br>
        <small>${assisted ? "Codex 本地辅助起草 · 未调用 Aiberm" : "Aiberm 事实定位"} · 已检查 ${safe(job.sourceLineCount ?? "—")} 行 · ${safe(job.candidates?.length || 0)} 条带出处线索</small>
        ${draft ? `<details class="plan-agent-review__draft"><summary>${draft.kind === "TEMPLATE_ONLY" ? "查看程序模板 · 尚无企业执行证据" : "查看中文初稿 · 待专家核改"}</summary><p lang="zh-CN">${safe(draft.chineseText)}</p><p><strong>起草依据：</strong>${safe(draft.basis)}</p><p><small>此内容未写入中文确认稿；专家先核定，再交客户审阅。客户确认后才进入中英对照阶段。</small></p></details>` : ""}
        ${job.questions?.length ? `<p>待核实 ${job.questions.length} 项 · 请在“审核与核实”筛选后发送企业</p>` : ""}
        ${job.candidates?.length ? `<details ${job.id === expandedAgentJobId ? "open" : ""}><summary>查看来源线索 · ${job.candidates.length} 条</summary><ul>${job.candidates.map((candidate) => `<li><span>${safe(candidate.fact)}<br><small>原文：${safe(candidate.quote)}</small></span><small>${safe(candidate.filename)} · ${safe(candidate.sourceRef)}</small></li>`).join("")}</ul></details>` : ""}
        ${job.review ? `<p class="plan-agent-review__decision">${safe(job.review.reviewer || "专家")}已${job.review.decision === "ACCEPTED" ? "核对本章候选，可在正式章节中审改并保存" : "舍弃本章候选"}${job.review.note ? ` · ${safe(job.review.note)}` : ""}。${job.current === false ? "当前原件或范围已变化，请重新核对。" : ""}候选不会自动成为正式内容。</p>` : job.status === "SUCCEEDED" && job.current !== false ? `<form class="plan-agent-review__decision" data-plan-agent-review="${safe(job.id)}" data-project="${safe(d.projectId)}"><label>审查说明（舍弃时必填）<input name="note" maxlength="500" placeholder="核对来源、适用性和待补事实"></label><div class="action-bar"><button class="button button--secondary button--sm" type="submit" name="decision" value="ACCEPTED">已核对，继续编制</button><button class="button button--secondary button--sm" type="submit" name="decision" value="DISCARDED">舍弃本章候选</button></div><p class="expert-review-feedback" role="status"></p></form>` : ""}</span></li>`;
    };
    const sourcePanel = `<section class="plan-source-review" aria-label="监测计划起草依据"><div><h4>起草依据与原件状态 ${planHelpTip("起草依据", "显示项目已登记的原件、解析状态与 Agent 阅读清单；解析成功仅表示机器可读取，不表示事实已核实。")}</h4><p>已确认范围：${safe(d.content?.products?.length || 0)} 项产品、${safe(d.content?.facilities?.length || 0)} 座设施。当前项目有 ${currentSources.length} 份原件，其中 ${parsedSources.length} 份已解析。解析可用不代表 Agent 已读取或专家已采用。</p></div>
      ${state?.sourceInventoryTruncated ? '<p class="is-warn">原件超过 200 份，仅显示最新的 200 份；生成前必须核对完整清单。</p>' : ""}
      ${preparedSources ? `<p class="plan-source-review__manifest ${preparedSources.current ? "" : "is-warn"}"><strong>Agent 原件清单：${preparedSources.current ? "原件与范围未变化" : "原件或范围已变化"}</strong><span>${safe(preparedSources.readableCount)} 份可读 · ${safe(preparedSources.unreadableCount)} 份待处理 · 清单编号 ${safe(preparedSources.sha256.slice(0, 12))}</span></p>` : '<p class="plan-source-review__manifest is-warn"><strong>Agent 原件清单：尚未建立</strong><span>先核对可读原件，再生成章节候选。</span></p>'}
      ${canPrepare && latest?.status === "DRAFT" ? `${d.capabilities?.evidenceUpload && scopeMaterial ? `<form class="plan-source-upload" data-expert-source-upload="${safe(d.projectId)}" data-material-request="${safe(scopeMaterial.id)}">
        <div class="plan-source-upload__intro"><strong>补充原件</strong><p>专家可补充客户提供的资料，文件会进入同一项目的原件与审计记录。</p></div>
        <label class="plan-source-upload__category">资料类别<select name="declaredDocumentType" required><option value="">请选择资料类别</option>${Object.entries(sourceTypes).filter(([code]) => code !== "UNCLASSIFIED").map(([code, label]) => `<option value="${safe(code)}">${safe(label)}</option>`).join("")}<option value="UNCLASSIFIED">暂不确定类别</option></select></label>
        <label class="plan-source-upload__drop" data-expert-source-drop><input class="plan-source-upload__input" type="file" name="evidenceFile" accept=".pdf,.xlsx,.jpg,.jpeg,.png,.txt,.csv" multiple><span class="plan-source-upload__drop-title">将文件拖到这里，或点击选择文件</span><span class="plan-source-upload__drop-note">支持 PDF、XLSX、JPG、PNG、TXT、CSV · 每份不超过 3 MiB · 可多选</span></label>
        <div class="plan-source-upload__footer"><p data-expert-source-files aria-live="polite">尚未选择文件</p><button class="button button--primary button--sm" type="submit">上传原件</button></div>
        <p class="plan-source-upload__feedback" data-expert-source-feedback data-state="${safe(expertReview.sourceUploadState)}" role="status" aria-live="polite">${safe(expertReview.sourceUploadNotice)}</p></form>` : '<p class="is-warn">当前无法由专家上传原件；请在企业核实单中向客户索取，或请项目管理员检查上传服务与年度范围资料计划。</p>'}
        ${state?.agentEnabled ? `<div class="plan-source-review__update"><div><strong>更新 Agent 阅读清单 ${planHelpTip("Agent 阅读清单", "固定本版 Agent 可以读取的已解析原件及版本。更新清单不会重写已经保存的正文；新资料需重新生成候选并由专家核对。")}</strong><p>将当前通过安全检查且已解析的原件固定为本版章节候选的来源。新增资料解析完成或已确认范围变更后再更新；此操作不重新解析文件，也不改动已保存的计划正文。</p></div><button class="button button--secondary button--sm" type="button" data-plan-sources="${safe(d.projectId)}">${preparedSources ? "重新核对并更新" : "核对并建立清单"}</button></div>` : '<p>企业尚未授权 Agent 处理项目资料；可继续人工核对和编制。</p>'}` : ""}
      <div class="plan-source-review__coverage"><strong>资料类别核对</strong><ul>${sourceCoverage.map((group) => `<li><span>${safe(group.label)}</span><small>${group.found.length ? `已见 ${safe(group.found.join("、"))}` : "未见对应类别原件"}${group.missing.length && group.found.length ? `；未见 ${safe(group.missing.join("、"))}` : ""}</small></li>`).join("")}</ul><p><small>按上传时所选类别提示，不能据此认定资料完整；需核对原文期间、设施、批次和执行程序。</small></p></div>
      <details><summary>查看逐份原件与处理状态</summary><p>这里显示文件解析状态；章节候选与专家审查状态见下方“起草候选”。</p>${sources.length ? `<ul>${sources.slice(0, 30).map((item) => {
        const citations = agentJobs.flatMap((job) => job.candidates || []).filter((candidate) => candidate.evidenceId === item.id).length;
        return `<li><span><strong>${safe(sourceTypes[item.documentType] || item.documentType)}</strong> · ${safe(item.filename)}${item.uploadedByExpert ? ` <small>· ${safe(item.uploadedByExpert)} 补充</small>` : ""}</span><small>${safe(sourceStates[item.status] || item.status)}${citations ? ` · ${citations} 条候选线索引用` : ""}</small></li>`;
      }).join("")}</ul>${sources.length > 30 ? `<p>页面仅显示最新 30 份；固定清单时会核对本项目全部当前原件。</p>` : ""}` : '<p>当前没有项目原件。请先向客户提出具体资料要求；不要从空白或文件名生成正式章节。</p>'}</details></section>`;
    const unsentPlanQuestions = planQuestions.filter((item) => !currentPlanQuestions.some((question) => question.question === item.fullText));
    const candidateGroups = agentTopics.map(([number, title]) => ({ number, title,
      items: unsentPlanQuestions.filter((item) => item.number === number) })).filter((group) => group.items.length);
    const sentGroups = agentTopics.map(([number, title]) => ({ number, title,
      items: currentPlanQuestions.filter((item) => item.question.startsWith(planQuestionPrefix(number))) })).filter((group) => group.items.length);
    const candidateCard = unsentPlanQuestions.length ? `<section class="plan-verification" aria-label="待专家筛选的核实问题"><div class="plan-verification__head"><div><h4>待筛选问题 · ${unsentPlanQuestions.length} ${planHelpTip("待筛选问题", "Agent 从本版资料产生的核实问题候选。专家决定是否需要客户回答；未发送的不会成为企业任务。")}</h4><p>这些是 Agent 候选，不是企业待办。专家核对、筛选后才可发送给企业。</p></div>${canPrepare && scopeMaterial ? `<div class="plan-verification__actions"><span class="plan-verification__selection-count" data-plan-verification-selected aria-live="polite">已选 0 项</span><button class="button button--primary button--sm" type="button" data-plan-verify-send="${safe(d.projectId)}" data-material-request="${safe(scopeMaterial.id)}">发送选中问题给企业</button></div>` : ""}</div>
      ${!scopeMaterial ? '<p class="is-warn">当前项目尚无范围资料收集计划，无法向企业发送核实单。</p>' : ""}
      <div class="plan-verification__groups">${candidateGroups.map((group) => `<details class="plan-verification__group" ${group.number === activeAgentTopic ? "open" : ""}><summary><strong>${safe(String(group.number).padStart(2, "0"))} · ${safe(group.title)}</strong><span>${group.items.length} 项待筛选</span></summary><div class="plan-verification__rows">${group.items.map((item) => `<div class="plan-verification__row"><div><span class="status-chip locked">专家待筛选</span><small>${safe(group.title)}</small></div><p>${safe(item.text)}</p><div>${canPrepare && scopeMaterial ? `<label class="plan-verification__check"><input type="checkbox" name="planVerificationQuestion" value="${safe(item.fullText)}"> 选入企业核实单</label>` : ""}</div></div>`).join("")}</div></details>`).join("")}</div><p class="expert-review-feedback" role="status"></p></section>` : "";
    const sentCard = latest ? `<section class="plan-verification" aria-label="已发送的企业核实单"><div class="plan-verification__head"><div><h4>企业核实单 · 第 ${safe(latest.revision)} 版 ${planHelpTip("企业核实单", "专家实际发送的问题清单。企业逐项回复并可上传资料；专家核对答复并记录处理结论后才关闭问题。")}</h4><p>${currentPlanQuestions.length} 项已发送 · ${currentPlanQuestions.filter((item) => item.status === "OPEN").length} 项待企业回复 · ${currentPlanQuestions.filter((item) => item.status === "ANSWERED").length} 项待专家处理。企业可上传原件并逐项回复。</p></div></div>
      ${sentGroups.length ? `<div class="plan-verification__groups">${sentGroups.map((group) => `<details class="plan-verification__group" ${group.number === activeAgentTopic ? "open" : ""}><summary><strong>${safe(String(group.number).padStart(2, "0"))} · ${safe(group.title)}</strong><span>${group.items.length} 项已发送</span></summary><div class="plan-verification__rows">${group.items.map((item) => `<div class="plan-verification__row"><div>${statusChip({ OPEN: "待企业回复", ANSWERED: "待专家处理", CLOSED: "已处理" }[item.status] || "待处理", item.status === "OPEN" ? "warn" : "")}<small>${safe(group.title)}</small></div><p>${safe(item.question.slice(planQuestionPrefix(group.number).length))}</p><div>${item.status === "ANSWERED" && canPrepare ? `<form class="expert-review-form" data-expert-question-close="${safe(item.id)}" data-project="${safe(d.projectId)}"><label>处理结论<textarea name="text" rows="2" minlength="2" maxlength="2000" required></textarea></label><button class="button button--secondary button--sm" type="submit">记录结论</button><p class="expert-review-feedback" role="status"></p></form>` : item.history?.length ? `<small>${safe(item.history.at(-1).text)}</small>` : ""}</div></div>`).join("")}</div></details>`).join("")}</div>` : '<p class="workbench-quiet">当前版本尚未向企业发送监测计划核实问题。</p>'}
      ${submittedPlanQuestions.length > currentPlanQuestions.length ? `<details><summary>查看旧版核实记录 · ${submittedPlanQuestions.length - currentPlanQuestions.length} 项</summary><ul>${submittedPlanQuestions.filter((item) => !currentPlanQuestions.includes(item)).map((item) => `<li>${safe(item.question)} · ${safe(item.status)}</li>`).join("")}</ul></details>` : ""}
      <p class="expert-review-feedback" role="status"></p></section>` : "";
    const planVerification = `${candidateCard}${sentCard}`;
    const agentPanel = canPrepare && latest?.status === "DRAFT" ? `<section class="plan-source-review plan-agent-review" aria-label="监测计划起草候选"><div><h4>起草候选 ${planHelpTip("起草候选", "Agent 或模板给出的中文初稿与事实线索，单独保留在资料页；专家核改并保存后才进入正式正文。")}</h4><p>可审候选 ${reviewDraftCount}/${agentTopics.length} 章${runningDraftCount ? ` · 后台处理中 ${runningDraftCount} 章` : ""}。按章节核对事实、中文初稿和出处；页面可离开，返回后查看结果。待核实问题由专家筛选后发送企业。</p></div>
      <div class="plan-agent-workbench"><nav class="plan-agent-outline" aria-label="起草候选章节大纲">${agentTopics.map(([number, title]) => {
        const jobs = agentJobs.filter((job) => job.topicNumber === number);
        const count = jobs.flatMap((job) => job.candidates || []).length;
        return `<button type="button" data-plan-topic="${number}" class="${number === activeAgentTopic ? "is-active" : ""}" aria-current="${number === activeAgentTopic ? "true" : "false"}"><span>${safe(String(number).padStart(2, "0"))} · ${safe(title)}</span><small>${jobs.length ? `${jobs.length} 次任务 · ${count} 条线索` : "待生成"}</small></button>`;
      }).join("")}</nav><div class="plan-agent-workbench__body"><div class="plan-agent-workbench__head"><div><h4>${safe(String(activeAgentTopic).padStart(2, "0"))} · ${safe(agentTopics.find(([number]) => number === activeAgentTopic)?.[1])}</h4></div>${state?.agentEnabled && state?.agentAvailable && preparedSources?.current ? `<div class="plan-agent-workbench__actions"><button class="button button--secondary button--sm" type="button" data-plan-agent-all="${safe(d.projectId)}">生成全部章节候选</button><button class="button button--primary button--sm" type="button" data-plan-agent-enqueue="${safe(d.projectId)}">生成本章内容</button>${runningDraftCount ? '<button class="button button--secondary button--sm" type="button" data-plan-agent-refresh>查看最新结果</button>' : ""}</div>` : ""}</div>
      ${!state?.agentEnabled ? '<p>企业尚未授权 Agent 处理项目资料。</p>' : !state?.agentAvailable ? '<p>监测计划 Agent 服务端尚未开启；可继续人工编制。</p>' : !preparedSources?.current ? '<p>请先更新原件与已确认范围的输入清单。</p>' : '<p class="workbench-quiet">Agent 按当前固定的原件清单生成中文候选。任务运行中可查看最新结果；新增资料需先重新固定清单再生成，已保存的正式章节不会自动覆盖。</p>'}
      ${activeAgentJobs.length ? `<div class="plan-source-review__coverage"><ul>${renderPlanAgentJob(activeAgentJobs[0])}</ul>${activeAgentJobs.length > 1 ? `<details class="plan-agent-review__history"><summary>查看历史候选 · ${activeAgentJobs.length - 1} 次</summary><ul>${activeAgentJobs.slice(1).map(renderPlanAgentJob).join("")}</ul></details>` : ""}</div>` : '<p class="workbench-quiet">本章尚无候选。可以先查看原件和模板，再决定是否生成。</p>'}</div></div>
      <p class="expert-review-feedback" role="status"></p></section>` : "";
    const canDraft = canPrepare && scopeReady && (!latest || latest.status === "CHANGES_REQUESTED" || latest.status === "SIGNED" || (latest.status !== "DRAFT" && !latest.current));
    const draftButton = canDraft ? `<div class="action-bar"><button class="button button--primary" type="button" data-plan-draft="${safe(d.projectId)}">${latest?.status === "SIGNED" ? "起草监测计划修订版" : latest ? "起草新版本" : "起草监测计划"}</button></div>` : "";
    const withdrawButton = canPrepare && latest?.status === "IN_REVIEW" ? `<div class="action-bar"><button class="button button--secondary" type="button" data-plan-withdraw="${safe(d.projectId)}" data-plan-id="${safe(latest.id)}" data-plan-sha="${safe(latest.contentSha256)}">撤回并修订</button><small>保留本次提交记录，复制内容为新草稿；修改后由你重新提交复核。</small></div>` : "";
    if (!latest) return `<div class="evidence-box expert-plan"><h3>监测计划 · 待编制</h3><p>${scopeReady ? "点击起草后会建立可编辑的计划草稿，带入客户已确认的产品、设施、前体和生产关系，并提供逐章节模板建议。专家须核对原件、方法、频次及控制做法；Agent 的带出处线索另行审阅，不会自动成为正式内容。" : "客户确认年度范围后才能起草；此前客户仍可维护源资料和上传原件。"}</p>${sourcePanel}${draftButton}<p class="expert-review-feedback" role="status"></p></div>`;
    const editable = canPrepare && latest.status === "DRAFT";
    const shown = latest;
    const planControls = shown.content.sections.find((section) => section.id === "controls")?.items || [];
    const actionNames = { draft: "起草版本", "sources.prepared": "固定原件输入清单", "agent.enqueue": "发起 Agent 资料整理", "agent.finish": "Agent 资料整理完成", assisted_import: "Codex 本地辅助起草导入", edit: "修改数据项", "control.edit": "修改质量控制", "annex.edit": "编制正式计划章节", "ledger.edit": "修改台账字段", "unit.confirm": "专家确认明细", "chapter.accept": "专家认可章节", submit_review: "提交复核", withdraw_review: "撤回提交并修订", "review.approve": "复核通过并发布",
      "review.return": "复核退回", comment: "提交批注", sign: "企业签收", request_changes: "企业要求修订",
      request_revision: "企业签收后申请修订", "translation.start": "建立英文译稿", "translation.suggest": "生成英文候选", "translation.assisted_fill": "本地辅助生成整份英文候选", "translation.edit": "修改英文译文",
      "translation.submit": "提交中英对照复核", "translation.return": "中英对照复核退回", "translation.approve": "中英对照复核通过" };
    const revisionRequests = state.revisionRequests || [];
    const requestList = revisionRequests.length ? `<section class="plan-section"><h4>企业修订申请 · ${revisionRequests.length}</h4><ul class="verification-history">${revisionRequests.map((item) => `<li><strong>原第 ${safe(item.revision)} 版 · ${safe(item.author)} · ${safe(item.section)}</strong><small>${safe(new Date(item.at).toLocaleString("zh-CN", { hour12: false }))}</small><br>${safe(item.text)}</li>`).join("")}</ul><p>请核对客户事实与原件，在新草稿逐项处理；原签收版保持不变。</p></section>` : "";
    const changes = (state.events || []).filter((event) => event.planId === shown.id && actionNames[event.action.replace("portal.monitoring_plan.", "")]).slice(0, 20).map((event) => {
      const label = actionNames[event.action.replace("portal.monitoring_plan.", "")];
      const fields = event.after && event.before ? Object.keys(event.after).filter((key) => event.after[key] !== event.before[key]).join("、") : "";
      return `<li>${safe(label)}${event.key ? ` · ${safe(event.key)}` : ""}<small>${safe(event.actor)} · ${safe(new Date(event.at).toLocaleString("zh-CN", { hour12: false }))}${fields ? ` · 变更字段：${safe(fields)}` : ""}</small></li>`;
    }).join("");
    const facilityNames = new Map((d.content?.facilities || []).map((row) => [row.id, row.name]));
    const productNames = new Map((d.content?.products || []).map((row) => [row.id, row.name]));
    const balanceRows = (d.businessBalances || []).map((row) => {
      let subject = productNames.get(row.subjectKey) || row.subjectKey;
      if (row.kind === "RAW") {
        try { const [cn, , supplier] = JSON.parse(row.subjectKey); subject = `${supplier || "自产前体"} · CN ${cn}`; } catch { /* Keep the recorded key visible. */ }
      }
      return `<li><strong>${safe(facilityNames.get(row.facilityRecordId) || "设施")} · ${safe(subject)} · ${safe(row.batchRef)} · ${safe(row.month)}</strong>
        <p>${row.status === "INCOMPLETE" ? `记录未齐：${safe(row.missing.join("、"))}` : row.status === "DIFFERENCE" ? `差额或出口量冲突 · ${safe(row.differenceT ?? "尚无可算差额")}` : `数值平衡 · 待核对口径`}</p>
        ${row.explanation ? `<small>企业解释 · ${safe(row.explanation.actor)}：${safe(row.explanation.note)}</small>` : "<small>等待企业解释与原件补证</small>"}
        ${row.decision ? `<small>专家${row.decision.stage === "EXPERT_ACCEPT" ? "已核定" : "已退回"} · ${safe(row.decision.actor)}：${safe(row.decision.note)}</small>` : ""}
        ${row.explanation && !row.decision && d.assignmentRole === "EXPERT" ? `<details class="plan-control__add"><summary>核定当前对账项</summary><form class="plan-control__link" data-business-balance-review="${safe(d.projectId)}" data-balance-key="${safe(row.key)}" data-source-hash="${safe(row.sourceHash)}" data-explanation-id="${safe(row.explanation.id)}"><label>专家判断依据<textarea name="note" rows="2" minlength="10" maxlength="1000" required placeholder="核对原件、口径、容差和差额处理"></textarea></label><div class="action-bar"><button class="button button--primary button--sm" type="submit" name="decision" value="ACCEPT" ${row.status === "INCOMPLETE" ? "disabled" : ""}>核定本版来源</button><button class="button button--secondary button--sm" type="submit" name="decision" value="RETURN">退回补证</button></div><p class="expert-review-feedback" role="status"></p></form></details>` : ""}</li>`;
    }).join("");
    const balancesPanel = `<section class="plan-section"><h4>业务流水逐批对账</h4><p>企业逐原件确认数量并说明差额；专家只核定当前原件版本和解释。记录未齐不能通过，来源更正后旧判断失效。这些数量不自动成为排放核算输入。</p>${balanceRows ? `<ul class="plan-lineage__files">${balanceRows}</ul>` : '<p class="muted">暂无已确认的原料或成品流水；原件上传本身不产生对账值。</p>'}</section>`;
    const planDataItems = shown.content.sections.find((section) => section.id === "data")?.items || [];
    const ledgerForms = shown.ledgerFormDrafts || [];
    const chapterItems = shown.content.sections.find((section) => section.id === "annex")?.items || [];
    const authoredChapters = chapterItems.filter((item) => item.number !== 1 && String(item.chineseText || "").trim()).length;
    const stageableCandidates = latestTopicJobs.filter((job) => job?.draftSuggestion?.chineseText
      && !chapterItems.find((item) => item.number === job.topicNumber)?.chineseText).length;
    const stageableControls = planControls.filter((item) => item.applicability === "UNDECIDED" && !item.reviewed
      && !item.procedure && !item.frequency && !item.ownerRole && !item.record && !item.reason).length;
    const dataWithSources = planDataItems.filter((item) => item.source && item.check).length;
    const savedControls = planControls.filter((item) => item.procedure || item.reason).length;
    const reviewedControls = planControls.filter((item) => item.confirmed).length;
    const structuredEditor = (kind, title, sectionId) => editable ? `<dialog class="plan-annex-dialog plan-structured-dialog" data-plan-structured-dialog="${kind}" aria-label="${title}"><div class="plan-structured-dialog__layout"><div class="plan-annex-dialog__head"><div><small>第 ${safe(shown.revision)} 版 · 专家编制</small><h3>${title}</h3></div><button class="button button--secondary button--sm" type="button" data-plan-structured-close>关闭</button></div><div class="plan-annex-dialog__body">${monitoringPlanHtml(shown, { editable: true, projectId: d.projectId, sectionIds: [sectionId], showHead: false })}</div></div></dialog>` : "";
    const reviewableChapters = Object.values(shown.chapterReview || {}).filter((row) => row.confirmed || row.canAccept).length;
    const remainingChapters = 21 - reviewableChapters;
    const submitChapterBlockers = Array.from({ length: 21 }, (_, index) => index + 2)
      .map((number) => shown.chapterReview?.[number] || { number, blockers: ["章节状态尚未载入"] })
      .filter((row) => !row.confirmed && !row.canAccept);
    const workstreamDefinitions = [
      { title: "核对范围、工艺与边界", action: "企业提供产品归类、设备工序、前体批次与边界图；专家据原件更新相关章节。", chapters: [3, 4, 5, 6, 13, 14] },
      { title: "核对计量与核算方法", action: "专家核对表计、因子、数据来源和对账规则；第 07 章还需完成方法与台账明细。", chapters: [7, 8, 10, 17, 20] },
      { title: "判断条件章节是否适用", action: "企业确认是否存在对应活动；专家记录适用或不适用的依据。", chapters: [11, 12, 15, 16, 18, 19, 21] },
      { title: "核实逐设施控制", action: `${savedControls}/${planControls.length} 项控制建议已有文字；企业核对实际程序、频次、岗位与留痕。`, chapters: [22] },
    ];
    const coveredChapters = new Set(workstreamDefinitions.flatMap((group) => group.chapters));
    const submitWorkstreams = workstreamDefinitions.map((group) => ({ ...group,
      items: submitChapterBlockers.filter((row) => group.chapters.includes(row.number)) })).filter((group) => group.items.length);
    const otherBlockers = submitChapterBlockers.filter((row) => !coveredChapters.has(row.number));
    if (otherBlockers.length) submitWorkstreams.push({ title: "其他章节核对", action: "逐章查看具体缺项与依据。", items: otherBlockers });
    const submitWorkstreamHtml = submitWorkstreams.map((group) => `<details class="plan-submit-workstream"><summary><strong>${safe(group.title)}</strong><span>${group.items.length} 章</span></summary><p>${safe(group.action)}</p><ol>${group.items.map((row) => `<li><button class="text-button" type="button" data-plan-submit-chapter="${safe(row.number)}">第 ${safe(String(row.number).padStart(2, "0"))} 章</button><span>${safe(row.blockers.join("、") || "待核对")}</span></li>`).join("")}</ol></details>`).join("");
    const submitPendingQuestions = currentPlanQuestions.filter((row) => row.status !== "CLOSED");
    const canCheckSubmit = Boolean(scopeReady && shown.current);
    const planWorkload = `<section class="plan-workload" aria-label="监测计划工作量"><div><small>可随提交确认 ${planHelpTip("统一确认", "专家通读整份计划后，只需点击一次“提交独立复核”。系统同时确认内容齐备的章节，以及第 07 章的方法与台账和第 22 章的逐设施控制。")}</small><strong>${reviewableChapters}/21</strong><span>${remainingChapters} 章仍有待核问题或缺项</span></div><div><small>中文工作稿已保存 ${planHelpTip("中文工作稿", "候选可一次整理进待核工作稿；保存不等于企业事实已确认。带待核问题或缺少关联明细的章节仍不能提交。")}</small><strong>${authoredChapters}/21</strong><span>已写入的章节可直接核对并修改</span></div><div><small>企业当前待回复 ${planHelpTip("企业当前待回复", "只统计专家已经发送且企业尚未回答的本版核实问题；Agent 候选不算企业任务。")}</small><strong>${currentPlanQuestions.filter((item) => item.status === "OPEN").length}</strong><span>${canPrepare ? `${planQuestions.length} 条 Agent 候选须先由专家筛选` : "候选问题由编制专家筛选并发送企业"}</span></div></section>`;
    const planSubmitPanel = editable ? `<section class="plan-worklist plan-submit-panel" aria-label="提交监测计划"><div class="plan-submit-panel__copy"><div class="plan-submit-panel__heading"><h3>审核后提交整份计划</h3>${planHelpTip("整份提交", `通读后只需提交一次：当前 ${reviewableChapters}/21 章可确认，${remainingChapters} 章待核验。已保存且完整的章节随提交统一确认；候选可一次保存为待核工作稿；真实待核问题、缺证或关联明细未完成时，仍会阻止提交。`)}</div><button class="text-button plan-submit-panel__details" type="button" data-plan-submit-details aria-expanded="false">查看待处理章节</button>${stageableCandidates || stageableControls ? `<button class="text-button" type="button" data-plan-stage-candidates="${safe(d.projectId)}">将${stageableCandidates ? ` ${stageableCandidates} 章候选` : ""}${stageableCandidates && stageableControls ? "和" : ""}${stageableControls ? ` ${stageableControls} 项控制建议` : ""}保存为待核稿</button>` : ""}<p class="plan-submit-panel__feedback" data-plan-submit-feedback role="alert" tabindex="-1"></p></div><button class="button button--primary" type="button" data-plan-publish="${safe(d.projectId)}" ${canCheckSubmit ? "" : "disabled"}>审核后提交独立复核</button>
      <div class="plan-submit-panel__blockers" data-plan-submit-blockers hidden tabindex="-1"><strong>当前待处理输入</strong><p>${submitChapterBlockers.length ? `${authoredChapters}/21 章工作稿已保存；其中 ${submitChapterBlockers.length} 章仍依赖以下 ${submitWorkstreams.length} 类核对。相同企业事实只需提供一次，专家再同步修订受影响章节。` : "章节内容已齐备。"}</p>${submitWorkstreamHtml}${submitPendingQuestions.length ? `<p>还有 ${submitPendingQuestions.length} 项已发送的企业核实问题尚未记录处理结论，请到“审核与核实”处理。</p>` : ""}</div></section>` : "";
    return `<div class="evidence-box expert-plan"><div class="plan-worklist__head"><div><h3>第 ${safe(shown.revision)} 版中文计划</h3><p class="workbench-quiet">${!canPrepare && shown.status === "DRAFT" ? "当前版仍由编制专家起草。下方可提前查看正文与候选；候选尚未成为正式章节，待专家提交独立复核后才能审核通过。" : latest.status === "SIGNED" && (shown.annexReadiness?.done || 0) < 22 ? "当前签收版缺少正式章节；请起草修订版，旧版保持只读。" : editable ? "已确认范围已带入；请依据客户原件逐项核对和修改，未获证实的内容保持待补，再提交独立复核。" : shown.status === "IN_REVIEW" && canPrepare ? "已提交独立复核；如发现错误，可撤回并基于现有内容建立修订稿。" : "企业确认事实和执行做法；编制专家核定方法，复核人独立批准。"}</p></div>${statusChip(`第 ${safe(shown.revision)} 版 · ${safe(planStatus[shown.status]?.[0] || shown.status)}`, shown.status === "SIGNED" ? "" : "warn")}</div>
      ${withdrawButton}${draftButton}
      ${monitoringTabs([["body", "计划正文"], ["review", "审核与核实"], ["sources", "资料与候选"], ["versions", "版本与交付"]])}
      ${monitoringTab("body", "计划正文", `${planWorkload}${planSubmitPanel}${monitoringAnnexHtml(shown, "all", { editable, projectId: d.projectId, diagramFiles: state.diagramFiles, diagramUploadMaterialRequestId: editable && scopeMaterial ? scopeMaterial.id : "", audience: canPrepare ? "expert" : "reviewer", templateSuggestions: planSuggestions })}
        <div class="plan-document__appendices">
          <details class="plan-document__appendix" data-plan-related="data"><summary>数据来源与方法 · ${dataWithSources}/${planDataItems.length} 项来源及核对已填</summary><div class="plan-document__appendix-body"><div class="plan-document__appendix-head"><p>逐参数实际来源、计量点、核对规则与责任岗位。完整内容随整份计划提交统一确认。</p>${editable ? '<button class="button button--secondary button--sm" type="button" data-plan-structured-open="data">编辑数据项</button>' : ""}</div>${monitoringPlanHtml(shown, { sectionIds: ["data", "defaults"], showHead: false })}</div></details>
          <details class="plan-document__appendix" data-plan-related="controls"><summary>逐设施质量控制 · ${savedControls}/${planControls.length} 项建议已保存 · ${reviewedControls}/${planControls.length} 项专家已确认</summary><div class="plan-document__appendix-body"><div class="plan-document__appendix-head"><p>第 22 章的受控明细，按设施核对实际执行程序与凭证。</p>${editable ? '<button class="button button--secondary button--sm" type="button" data-plan-structured-open="controls">编辑控制项</button>' : ""}</div>${monitoringPlanHtml(shown, { sectionIds: ["controls"], showHead: false })}${planControls.length ? "" : missingControlFramework()}</div></details>
          <details class="plan-document__appendix" data-plan-related="ledgers"><summary>台账字段附表 · ${ledgerForms.filter((form) => form.confirmed).length}/${ledgerForms.length} 张已确认</summary><div class="plan-document__appendix-body">${monitoringLedgerFormsHtml(shown, { editable, projectId: d.projectId })}</div></details>
          <details class="plan-document__appendix"><summary>生产关系与范围参考</summary><div class="plan-document__appendix-body">${monitoringPlanHtml(shown, { sectionIds: ["scope", "routes", "suppliers"], showHead: false })}</div></details>
        </div>${structuredEditor("data", "编辑数据来源与方法", "data")}${structuredEditor("controls", "编辑逐设施控制", "controls")}`, true)}
      ${monitoringTab("review", "审核与核实", `<div class="plan-tab-intro"><h3>审核与企业核实 ${planHelpTip("审核与核实", "专家通读整份计划，有问题才修改章节或向企业核实；提交独立复核时统一确认全部完整内容。企业回复后仍由专家处理，不会自动改写正文。")}</h3><p>专家核对正文并筛选问题；只有实际发送的问题才进入企业待办。企业答复后，由专家处理结论。</p></div>${planVerification}<div class="plan-worklist"><h3>审核路径</h3><ol class="plan-next-list"><li>通读中文工作稿；发现错误、缺证或不适用判断时修改对应章节。第 07 章包含数据方法与台账，第 22 章包含逐设施控制。</li><li>需企业说明的事实经专家筛选后发送；企业逐项回复并关联原件。</li><li>返回“计划正文”一次提交完整内容至独立复核；复核通过后交企业确认。</li></ol></div>`)}
      ${monitoringTab("sources", "资料与候选", `<div class="plan-tab-intro"><h3>资料与 Agent 候选 ${planHelpTip("候选与原件", "候选是 Agent 基于固定原件清单起草的内容；原件是上传的真实文件。核对出处并由专家编辑确认后，内容才进入正式计划。")}</h3><p>资料解析、固定输入清单、Agent 候选和正式计划分别留痕。新增资料须更新清单后重新生成，已保存的正文不会自动覆盖。</p></div>${sourcePanel}${agentPanel}${balancesPanel}`)}
      ${monitoringTab("versions", "版本与复核", `<div class="plan-tab-intro"><h3>版本、批注与批准 ${planHelpTip("版本流程", "专家在“计划正文”通读后一次提交；系统统一确认完整章节，再由独立复核人批准，企业确认后进入中英对照阶段。")}</h3><p>中文计划在“计划正文”提交独立复核；复核通过后交企业审阅与确认。客户确认的中文版本锁定，再进入英文翻译和中英对照复核。</p></div>${requestList}${monitoringAnnexHtml(shown, "version", { audience: canPrepare ? "expert" : "reviewer" })}<details class="plan-version-history"><summary>本版操作记录</summary>${changes ? `<ol class="plan-history">${changes}</ol>` : "<p>暂无操作记录。</p>"}</details>
      ${latest.status === "IN_REVIEW" && d.assignmentRole === "REVIEWER" ? `<form class="expert-plan-review" data-project="${safe(d.projectId)}" data-plan="${safe(latest.id)}" data-sha="${safe(latest.contentSha256)}">
        <p class="workbench-quiet">请由与本版制备人不同的复核员审核。退回时写明需要修改的内容。</p>
        <label>复核意见（退回时必填）<textarea name="note" rows="2" maxlength="2000"></textarea></label>
        <div class="action-bar"><button class="button button--primary" type="submit" name="decision" value="APPROVED">复核通过并发布</button><button class="button button--secondary" type="submit" name="decision" value="RETURNED">退回制备人</button></div><p class="expert-review-feedback" role="status"></p></form>` : ""}
      ${latest.status === "IN_REVIEW" && canPrepare ? `<p class="workbench-quiet">已提交复核，复核通过后客户可见。</p>` : ""}
      ${shown.reviewedBy ? `<p>${shown.reviewDecision === "RETURNED" ? "上次复核退回" : shown.independentReview === false ? "未独立复核" : "独立复核"} · ${safe(shown.reviewedBy)}${shown.samePersonReason ? ` · 原因：${safe(shown.samePersonReason)}` : ""}</p>` : ""}
      ${shown.status === "SIGNED" && shown.current && shown.annexReadiness?.done === 22 ? `<button class="button button--secondary button--sm" type="button" data-expert-plan-formal="${safe(d.projectId)}">${shown.content.languageWorkflow === "ZH_FIRST" ? "下载已确认中文计划" : "下载正式英文计划"}</button>` : ""}
      ${expertBilingualPanel(d)}
      ${shown.status === "PUBLISHED" && canPrepare ? `<form class="plan-comment" data-plan-comment-expert="${safe(d.projectId)}"><label>回复批注<textarea name="text" rows="2" maxlength="2000" required></textarea></label>
        <div class="action-bar"><button class="button button--secondary button--sm" type="submit">提交</button></div></form>` : ""}
      <p class="expert-review-feedback" role="status"></p>`)}</div>`;
  }

  // 09 on the expert side: open the case and invite the independent verifier.
  // The customer signed the monitoring plan of the scope as it stands (the server checks the same).
  const planSigned = (d) => d.monitoringPlan?.published?.status === "SIGNED" && d.monitoringPlan.published.current !== false;
  const PLAN_NOT_SIGNED = "企业尚未签收当前年度范围的监测计划：先起草、复核并发布监测计划，客户签收后才能提交测算复核和发起第三方核查。";
  function expertVerification(d, cbam, facilities) {
    const current = d.verification;
    const signed = cbam.review?.current && cbam.review.decision === "APPROVED" && !cbam.approvalReturn?.current;
    if (!current || current.status === "CLOSED" && signed && current.snapshotId !== cbam.snapshots?.[0]?.id) {
      const short = (cbam.snapshots?.[0]?.coverage || []).filter((line) => line.coveredDays < line.daysInYear);
      const last = current ? `<p>上次：${safe(verificationConclusion[current.conclusion])} · 报告 ${safe(current.reportRef)}${current.packageFrozen ? ` <button class="text-button" type="button" data-expert-package="${safe(d.projectId)}">下载当时的核查资料包</button>` : ""}</p>` : "";
      if (signed && !planSigned(d)) return `<div class="evidence-box expert-verification"><h3>第三方核查</h3>${last}<p>${PLAN_NOT_SIGNED}</p></div>`;
      if (signed && short.length) return `<div class="evidence-box expert-verification"><h3>第三方核查</h3>${last}<p>年度核查要等全年数据：还有 ${short.length} 项数据未覆盖全年（如 ${safe(customerItemLabel(short[0].dataItemCode))} ${safe(short[0].coveredDays)} / ${safe(short[0].daysInYear)} 天）。季度交付包不受影响。</p></div>`;
      return signed ? `<div class="evidence-box expert-verification"><h3>第三方核查</h3>${current ? `<p>上次：${safe(verificationConclusion[current.conclusion])} · 报告 ${safe(current.reportRef)}${current.packageFrozen ? ` <button class="text-button" type="button" data-expert-package="${safe(d.projectId)}">下载当时的核查资料包</button>` : ""}</p>` : ""}
        <form class="expert-verify-open" data-project="${safe(d.projectId)}"><label>核查机构<input name="verifier" maxlength="200" required placeholder="核查机构名称"></label>
        <div class="action-bar"><button class="button button--primary" type="submit">发起核查</button></div><p class="expert-review-feedback" role="status"></p></form></div>` : "";
    }
    const bindings = cbam.bindings || [];
    const options = bindings.map((item) => `<option value="${safe(item.id)}">${safe(customerItemLabel(item.dataItemCode))} · ${safe(facilities.get(item.facilityRecordId) || "")} · ${safe(item.rawValue)} ${safe(item.rawUnit)} · ${safe(item.periodStart)}</option>`).join("");
    const open = current.status === "OPEN";
    return `<div class="evidence-box expert-verification"><h3>第三方核查 · ${safe(current.verifier)}</h3>
      <p>${open ? `进行中 · 送核查快照第 ${safe(current.snapshotRevision)} 版` : `${safe(verificationConclusion[current.conclusion])} · 报告 ${safe(current.reportRef)}（${safe(current.reportDate)}） · ${safe(current.closedBy)}`}</p>
      ${open || current.packageFrozen ? `<div class="action-bar"><button class="button button--secondary button--sm" type="button" data-expert-package="${safe(d.projectId)}">下载核查资料包（Excel）</button></div>` : ""}
      <div class="verification-findings">${verificationFindings(current, { bindings, facilities, canRespond: true, lumino: true, canClose: !current.externalRequired, projectId: d.projectId })}</div>
      ${open && current.externalRequired ? `<form class="expert-verifier-invite" data-project="${safe(d.projectId)}" data-case="${safe(current.id)}"><h4>邀请第三方核查员独立处理</h4>
        <p>受邀核查员只能访问本次送核查快照；由其本人提出、关闭发现并记录结论。邀请链接请通过已核对的工作渠道发送。</p>
        ${current.externalInvite ? `<p>最近邀请：${safe(current.externalInvite.recipientEmail)} · ${current.externalInvite.redeemed ? "已领取" : current.externalInvite.active ? "待领取" : "已失效"}。重新生成会撤销旧访问。</p>` : ""}
        <label>核查员工作邮箱<input name="email" type="email" maxlength="254" required></label>
        <div class="action-bar"><button class="button button--secondary" type="submit">生成受限邀请链接</button></div><p class="expert-review-feedback" role="status"></p><div class="expert-verifier-link"></div></form>` : ""}
      ${open && !current.externalRequired ? `<form class="expert-finding-add" data-project="${safe(d.projectId)}"><h4>录入核查机构提出的发现</h4>
        <label>编号<input name="ref" maxlength="40" required placeholder="如 F-1"></label>
        <label>类别<select name="severity">${Object.entries(verificationSeverity).map(([key, label]) => `<option value="${key}">${safe(label)}</option>`).join("")}</select></label>
        <label>涉及数据（可选）<select name="bindingId"><option value="">不对应具体数据</option>${options}</select></label>
        <label>内容<textarea name="text" rows="3" maxlength="2000" required></textarea></label>
        <div class="action-bar"><button class="button button--secondary" type="submit">录入</button></div><p class="expert-review-feedback" role="status"></p></form>
      <form class="expert-verify-close" data-project="${safe(d.projectId)}"><h4>记录核查结论</h4>
        <label>结论<select name="conclusion">${Object.entries(verificationConclusion).map(([key, label]) => `<option value="${key}">${safe(label)}</option>`).join("")}</select></label>
        <label>核查报告编号<input name="reportRef" maxlength="120" required></label><label>报告日期<input name="reportDate" type="date" required></label>
        <div class="action-bar"><button class="button button--primary" type="submit">记录结论并结束核查</button></div><p class="expert-review-feedback" role="status"></p></form>` : ""}</div>`;
  }

  // Factors of the fuels and outsourced gas in use: set by the expert with their source.
  const factorNames = { NATURAL_GAS_NM3: "天然气", OUTSOURCED_GAS_NM3: "外协工序用气", ANTHRACITE_T: "无烟煤", BITUMINOUS_T: "烟煤", COAL_T: "煤（煤种不明）", COKE_T: "焦炭", DIESEL_L: "柴油", LPG_T: "液化石油气" };
  function expertFactors(d, cbam) {
    const codes = [...new Set([...(cbam.missingFactors || []), ...Object.keys(cbam.fuelFactors || {}), ...(d.factorProposals || []).map((item) => item.dataItemCode)])];
    if (!codes.length) return "";
    const rows = codes.map((code) => {
      const set = cbam.fuelFactors?.[code];
      const ref = d.fuelReference?.[code] || {};
      const pending = (d.factorProposals || []).find((item) => item.dataItemCode === code && !item.decision);
      return `<form class="expert-factor" data-project="${safe(d.projectId)}" data-item="${safe(code)}"><h4>${safe(factorNames[code] || code)}（每 ${safe(ref.unit || "单位")}）${set ? ` <span class="status-chip">已确定 · ${safe(set.approvedBy)}</span>` : ' <span class="status-chip warn">待确定</span>'}</h4>
        ${pending ? `<p>待复核：${safe(pending.proposer)} 提出低位发热量 ${safe(pending.ncv)}、排放因子 ${safe(pending.ef)}；出处：${safe(pending.source)}</p>` : ""}
        ${d.assignmentRole === "REVIEWER" && pending ? `<div class="expert-factor-review" data-project="${safe(d.projectId)}" data-proposal="${safe(pending.id)}">
          <label>复核意见（退回时必填）<input name="note" maxlength="2000"></label><label>同一人制备与复核的原因（兼任时必填）<input name="samePersonReason" maxlength="500"></label>
          <div class="action-bar"><button type="button" class="button button--primary button--sm" data-factor-decision="APPROVED">复核通过</button><button type="button" class="button button--secondary button--sm" data-factor-decision="RETURNED">退回</button></div><p class="expert-review-feedback" role="status"></p></div>` : ""}
        ${d.assignmentRole === "EXPERT" && !pending ? `
        <label>低位发热量（GJ/${safe(ref.unit || "单位")}）<input name="ncv" inputmode="decimal" value="${safe(set?.ncv || ref.ncv || "")}" required></label>
        <label>排放因子（t CO₂/GJ）<input name="ef" inputmode="decimal" value="${safe(set?.ef || ref.ef || "")}" required></label>
        <label class="expert-factor__source">出处<textarea name="source" rows="2" maxlength="500" required>${safe(set?.source || [ref.ncvNote, ref.efNote].filter(Boolean).join("；"))}</textarea></label>
        <div class="action-bar"><button class="button button--secondary button--sm" type="submit">${set ? "提出新值" : "提交因子复核"}</button></div>` : d.assignmentRole === "EXPERT" && pending ? '<p class="workbench-quiet">这一项正在等待复核人处理；退回后可重新提交。</p>' : ""}<p class="expert-review-feedback" role="status"></p></form>`;
    }).join("");
    return `<div class="evidence-box expert-factors"><h3>燃料与外协用气的排放因子</h3><p>测算用“用量 × 低位发热量 × 排放因子”；厂内燃料按产量分摊到该设施的各产品。确定后客户须重新锁定快照并测算。</p>${rows}</div>`;
  }

  // ——— Review workbench: where each value came from, what to look at, then sign. ———
  const quarterOf = (item) => {
    const days = (Date.parse(item.periodEnd) - Date.parse(item.periodStart)) / 86400000;
    return days > 100 ? "Y" : `Q${Math.ceil(Number(String(item.periodStart).slice(5, 7)) / 3)}`;
  };
  const expertNumber = (value) => Number(value).toLocaleString("en-US", { maximumFractionDigits: 3 });
  function expertSource(fact) {
    if (!fact) return '<small class="muted">无来源记录</small>';
    if (fact.sourceLocators?.manual) return `<small>录入说明：${safe(fact.sourceLocators.manual.note)}</small>`;
    const places = ["quantity", "period", "metric", "material", "product", "document", "supplier", "unit"].map((key) => fact.sourceLocators?.[key]).filter(Boolean)
      .filter((place, index, all) => all.findIndex((other) => other.ref === place.ref && other.quote === place.quote) === index).slice(0, 3);
    const text = (place) => `${place.sheet ? `工作表「${place.sheet}」` : place.page ? `第 ${place.page} 页` : ""}第 ${place.line} 行「${place.quote}」`;
    if (!places.length) return "";
    return `<small data-portal-tooltip="${safe(places.map(text).join("\n"))}">${safe(text(places[0]))}${places.length > 1 ? ` 等 ${places.length} 处` : ""}</small>`;
  }
  function expertGroups(d, cbam) {
    const facilities = new Map(d.content.facilities.map((item) => [item.id, item.name]));
    const products = new Map(d.content.products.map((item) => [item.id, item]));
    const groups = new Map();
    for (const item of cbam.bindings || []) {
      const key = [item.dataItemCode, item.facilityRecordId, item.productRecordId || "", item.precursor ? JSON.stringify([item.precursor.cnCode, item.precursor.supplier || ""]) : "", item.outsourcedStep ? JSON.stringify(item.outsourcedStep) : ""].join("|");
      if (!groups.has(key)) {
        const product = item.productRecordId ? products.get(item.productRecordId) : null;
        groups.set(key, { key, item: item.dataItemCode, facility: facilities.get(item.facilityRecordId) || "设施待核对", productId: item.productRecordId || null,
          label: [customerItemLabel(item.dataItemCode), product ? customerProductLabel(product) : "", item.precursor ? customerPrecursorLabel(item.precursor) : ""].filter(Boolean).join(" · "),
          unit: item.rawUnit || item.unit, rows: [] });
      }
      groups.get(key).rows.push(item);
    }
    for (const group of groups.values()) {
      group.rows.sort((a, b) => String(a.periodStart).localeCompare(String(b.periodStart)));
      group.quarters = { Q1: 0, Q2: 0, Q3: 0, Q4: 0, Y: 0 };
      for (const row of group.rows) group.quarters[quarterOf(row)] += Number(row.value);
      group.total = group.rows.reduce((sum, row) => sum + Number(row.value), 0);
      group.quarterly = group.rows.some((row) => quarterOf(row) !== "Y");
    }
    return [...groups.values()].sort((a, b) => `${a.facility}${a.label}`.localeCompare(`${b.facility}${b.label}`, "zh-CN"));
  }
  // Plain rules, no model: each finding says what to look at and why.
  function expertChecks(d, cbam, groups) {
    const facts = new Map((d.facts || []).map((fact) => [fact.id, fact]));
    const found = [];
    const manual = (cbam.bindings || []).filter((item) => facts.get(item.factId)?.origin === "MANUAL");
    if (manual.length) found.push({ level: "info", text: `${manual.length} 条数值是手工补录的，建议对照原件核对。`, target: "expertData" });
    for (const group of groups.filter((item) => item.quarterly)) {
      const missing = ["Q1", "Q2", "Q3", "Q4"].filter((q) => !group.rows.some((row) => quarterOf(row) === q));
      if (missing.length && missing.length < 4) found.push({ level: "warn", text: `${group.facility} · ${group.label}：缺 ${missing.join("、")}。`, target: group.key });
      const values = ["Q1", "Q2", "Q3", "Q4"].map((q) => group.quarters[q]);
      for (let i = 1; i < 4; i += 1) {
        if (values[i - 1] > 0 && values[i] > 0 && Math.abs(values[i] - values[i - 1]) / values[i - 1] > 0.3) {
          found.push({ level: "warn", text: `${group.facility} · ${group.label}：Q${i + 1} 比 Q${i} ${values[i] > values[i - 1] ? "增加" : "减少"} ${Math.round(Math.abs(values[i] - values[i - 1]) / values[i - 1] * 100)}%。`, target: group.key });
        }
      }
    }
    // Precursor per tonne of product: steel processing usually needs 1.0–1.3 t.
    const byProduct = new Map();
    for (const group of groups.filter((item) => item.productId)) {
      const entry = byProduct.get(group.productId) || { output: 0, precursor: 0, label: "" };
      if (group.item === "PRODUCTION_T") { entry.output += group.total; entry.label = group.label.replace(/^[^·]+·\s*/, ""); }
      if (group.item === "PRECURSOR_T") entry.precursor += group.total;
      byProduct.set(group.productId, entry);
    }
    for (const entry of byProduct.values()) {
      if (!entry.output || !entry.precursor) continue;
      const ratio = entry.precursor / entry.output;
      if (ratio < 1 || ratio > 1.3) found.push({ level: "warn", text: `${entry.label}：前体 ${expertNumber(entry.precursor)} 吨 ÷ 产量 ${expertNumber(entry.output)} 吨 = ${ratio.toFixed(2)}，超出常见的 1.0–1.3。`, target: "expertData" });
    }
    for (const product of cbam.estimate?.products || []) {
      const defaults = (product.precursors || []).filter((line) => line.source === "EU_DEFAULT");
      if (defaults.length) found.push({ level: "info", text: `${customerProductLabel(product)}：${defaults.length} 项前体用欧盟默认值（含加价），结果通常偏高；有核查过的供应商声明可替换。`, target: "expertEstimate" });
    }
    const snapshot = cbam.snapshots?.[0];
    if (snapshot && !snapshot.current) found.unshift({ level: "warn", text: "客户在锁定快照后又改了数据，需要客户重新锁定快照并测算。", target: "expertData" });
    if ((cbam.missingFactors || []).length) found.unshift({ level: "warn", text: `还有 ${cbam.missingFactors.length} 项燃料的排放因子待你确定。`, target: "expertFactorsAnchor" });
    return found;
  }
  function expertOverview(d, cbam) {
    const plan = d.monitoringPlan?.latest;
    const snapshot = cbam.snapshots?.[0];
    const scopeCurrent = Boolean(d.scope?.confirmation?.current);
    const signedPlan = Boolean(planSigned(d) && plan?.status === "SIGNED");
    const reviewedEstimate = Boolean(cbam.review?.current && cbam.review.decision === "APPROVED");
    const verified = Boolean(d.verification?.case?.status === "CLOSED");
    const phaseData = [
      ["年度范围", scopeCurrent, "products", scopeCurrent ? `第 ${d.scope.confirmation.revision} 版已确认` : "待企业确认产品、设施与编码"],
      ["监测计划", signedPlan, "plan", plan?.status === "DRAFT" ? `第 ${plan.revision} 版编制中` : plan?.status === "IN_REVIEW" ? "待独立复核" : plan?.status === "PUBLISHED" ? "待企业签收" : signedPlan ? `第 ${plan.revision} 版已签收` : "待编制或修订"],
      ["季度数据循环", Boolean(snapshot?.current), "data", snapshot ? `输入快照第 ${snapshot.revision} 版${snapshot.current ? "已锁定" : "已过期"}` : "待收资与锁定输入"],
      ["计算与年度报告", reviewedEstimate, "data", reviewedEstimate ? "专家已签字" : cbam.estimate ? "内部测算待复核" : "待计算与复核"],
      ["核查与交付", verified, "delivery", verified ? "核查记录已完成" : reviewedEstimate ? "待核查与交付" : "待前序工作"],
    ];
    const activeIndex = phaseData.findIndex(([, done]) => !done);
    const phases = phaseData.map(([title, done, section, detail], index) => ({ title, detail,
      status: done ? "已完成" : index === activeIndex ? "进行中" : "待推进", tone: done ? "" : index === activeIndex ? "warn" : "locked",
      current: index === activeIndex, actionAttrs: `data-expert-section="${section}"` }));
    const doneCount = phaseData.filter(([, done]) => done).length;
    const phaseRail = cbamProjectPhaseRail({ phases, summary: `${doneCount}/5 阶段已完成${activeIndex >= 0 ? ` · 当前：${phaseData[activeIndex][0]}` : ""}` });
    const pendingQuestions = (d.questions || []).filter((item) => item.status !== "CLOSED").length;
    const candidateQuestions = [...new Set((d.monitoringPlan?.agentJobs || []).flatMap((job) => job.questions || []).map((question) => String(question).trim()).filter(Boolean))].length;
    const sources = (d.monitoringPlan?.sourceInventory || []).filter((item) => item.status !== "HISTORICAL");
    const next = plan?.status === "DRAFT" && d.assignmentRole === "EXPERT" ? ["核对并完善监测计划草稿", "plan", "候选与正式章节分开；先核对来源、适用性和企业待确认项。"]
      : plan?.status === "IN_REVIEW" && d.assignmentRole === "REVIEWER" ? ["独立复核监测计划", "plan", "逐项核对中文内容、证据与修订记录。"]
        : !signedPlan && d.assignmentRole === "EXPERT" ? ["查看监测计划编制要求", "plan", "核对企业已确认范围与原件，建立或修订草稿。"]
          : pendingQuestions ? ["处理待核实事项", "plan", `还有 ${pendingQuestions} 项企业问题或专家处理事项。`]
            : snapshot && !snapshot.current ? ["核对已过期的输入快照", "data", "企业数据已变化，需重新锁定输入后测算。"]
              : ["查看数据、测算与交付状态", "data", "检查当前版本、来源及仍待处理的事项。"];
    const nextAction = `<section class="next-action" aria-label="当前下一步"><div class="next-action__copy"><small class="next-action__kicker">你的下一步 · ${safe(d.assignmentRole === "REVIEWER" ? "独立复核" : "专家制备")}</small><strong>${safe(next[0])}</strong><span>${safe(next[2])}</span></div><button class="button button--primary" type="button" data-expert-section="${next[1]}">去查看 →</button></section>`;
    const overview = `<section class="ds-card cbam-overview__context" aria-label="年度项目概况"><div><small>申报数据年度 · ${safe(d.year)}</small><strong>${safe(d.tenantName)}</strong><span>同一年度项目的范围、监测计划、原件、测算和交付按当前版本关联；下面只展示你获授权的对象和操作。</span></div><dl><div><dt>产品档案</dt><dd>${d.content.products.length}</dd></div><div><dt>生产设施</dt><dd>${d.content.facilities.length}</dd></div><div><dt>当前原件</dt><dd>${sources.length}</dd></div></dl></section>`;
    const stream = (title, status, detail, section) => `<article class="cbam-overview__stream"><div><h3>${title}</h3>${statusChip(status, status.includes("已") ? "" : "warn")}</div><p>${safe(detail)}</p><button class="text-button" type="button" data-expert-section="${section}">查看${title} →</button></article>`;
    const streams = `<section class="ds-card cbam-overview__parallel" aria-label="项目工作概览"><header class="ds-card__head"><div><h2>项目工作概览</h2><span>从同一项目事实与版本进入对应工作；可先查看，再进入专门的编辑或复核界面。</span></div></header><div>
      ${stream("产品与设施", scopeCurrent ? "已确认" : "待确认", `${d.content.products.length} 项产品、${d.content.facilities.length} 座设施；范围${scopeCurrent ? `第 ${d.scope.confirmation.revision} 版` : "仍待企业具名确认"}。`, "products")}
      ${stream("监测计划", signedPlan ? "已签收" : plan?.status === "DRAFT" ? "编制中" : plan?.status === "IN_REVIEW" ? "待复核" : "待推进", `${plan ? `第 ${plan.revision} 版` : "尚无正式版本"}；${d.monitoringPlan?.sourceManifest?.current ? `${d.monitoringPlan.sourceManifest.readableCount} 份解析件已固定` : "原件输入清单待核对"}。`, "plan")}
      ${stream("数据与核算", snapshot?.current ? "已锁定" : "待核对", `${snapshot ? `输入快照第 ${snapshot.revision} 版${snapshot.current ? "当前有效" : "已过期"}` : "尚无输入快照"}；${cbam.estimate ? "已有内部测算" : "待测算"}。`, "data")}</div></section>`;
    const delivery = `<section class="ds-card cbam-overview__flow" aria-label="核查与交付"><header class="ds-card__head"><div><h2>核查与交付</h2><span>${reviewedEstimate ? `测算已由 ${safe(cbam.review.reviewer)} 复核签字` : "待完成测算复核"}；${candidateQuestions} 项候选核实问题、${pendingQuestions} 项已发送问题待处理。</span></div><button class="text-button" type="button" data-expert-section="delivery">查看报告与交付 →</button></header><p>从当前项目查看复核意见、签字和交付状态；历史版本仍可追溯。</p></section>`;
    return `<div class="expert-overview">${nextAction}${phaseRail}${overview}${streams}${delivery}</div>`;
  }
  function expertDataTable(d, cbam, groups, flagged = new Set()) {
    const facts = new Map((d.facts || []).map((fact) => [fact.id, fact]));
    if (!groups.length) return '<p class="workbench-quiet">客户还没有把数据选入本年度。</p>';
    return groups.map((group) => {
      const sums = group.quarterly ? ["Q1", "Q2", "Q3", "Q4"].map((q) => `${q} ${group.quarters[q] ? expertNumber(group.quarters[q]) : "—"}`).join(" · ") : "全年";
      const rows = group.rows.map((item) => {
        const fact = facts.get(item.factId);
        const how = fact?.origin === "MANUAL" ? `<span class="status-chip warn">手工补录 · ${safe(fact.enteredBy || "")}</span>` : '<span class="status-chip">Agent 读出</span>';
        return `<tr><td>${safe(item.periodStart)}<small>至 ${safe(item.periodEnd)}</small></td><td class="num"><strong>${safe(item.rawValue)} ${safe(item.rawUnit)}</strong>${Number(item.value) !== Number(String(item.rawValue).replace(/,/g, "")) && item.unit === item.rawUnit ? `<small>分摊后 ${expertNumber(item.value)} ${safe(item.unit)}</small>` : ""}</td>
          <td>${fact ? `<strong class="expert-file">${safe(fact.filename || "")}</strong>${expertSource(fact)}` : '<small class="muted">无来源记录</small>'}</td>
          <td>${how}${fact?.confirmedBy ? `<small>${safe(fact.confirmedBy)} 确认</small>` : ""}</td>
          <td>${fact?.evidenceId ? `<button class="text-button" type="button" data-expert-evidence="${safe(fact.evidenceId)}" data-filename="${safe(fact.filename || "原件")}">查看原件</button>` : ""}</td></tr>`;
      }).join("");
      const open = flagged.has(group.key) || group.rows.some((item) => facts.get(item.factId)?.origin === "MANUAL");
      return `<details class="expert-group" data-group="${safe(group.key)}"${open ? " open" : ""}><summary><strong>${safe(group.facility)} · ${safe(group.label)}</strong><span>合计 ${expertNumber(group.total)} ${safe(group.unit || "")} <small>（${sums}）</small>${open ? ' <span class="status-chip warn">有提示</span>' : ""}</span></summary>
        <table class="data-table expert-rows"><thead><tr><th>期间</th><th>数值</th><th>来源与原文</th><th>录入与确认</th><th></th></tr></thead><tbody>${rows}</tbody></table></details>`;
    }).join("");
  }

  function expertMaterialQuestions(d) {
    const questions = (d.questions || []).filter((item) => !item.question?.startsWith("【监测计划·第")).map((item) => `<article class="verification-finding expert-question"><div class="scope-candidate__head">${statusChip({ OPEN: "待客户回复", ANSWERED: "客户已回复", CLOSED: "已处理" }[item.status], item.status === "OPEN" ? "warn" : "")}<strong>${safe(item.materialTitle)}</strong></div>
      <p>${safe(item.question)} <small>· ${safe(item.openedBy)}</small></p>
      ${(item.history || []).length ? `<ul class="verification-history">${item.history.map((event) => `<li><strong>${event.kind === "CLOSED" ? "处理结论" : "客户回复"} · ${safe(event.actor)}</strong> · ${safe(String(event.at).slice(0, 10))}<br>${safe(event.text)}${event.evidenceId ? " · 已关联原件" : ""}</li>`).join("")}</ul>` : ""}
      ${d.assignmentRole === "EXPERT" && item.status === "ANSWERED" ? `<form class="expert-review-form" data-expert-question-close="${safe(item.id)}" data-project="${safe(d.projectId)}"><label>处理结论<textarea name="text" rows="2" minlength="2" maxlength="2000" required></textarea></label><div class="action-bar"><button class="button button--secondary button--sm" type="submit">记录处理结论</button></div><p class="expert-review-feedback" role="status"></p></form>` : ""}</article>`).join("");
    return `<section class="panel expert-panel" id="expertMaterialQuestions"><div class="panel-head"><div><h2>逐项向客户要材料</h2><small>问题关联具体材料计划；客户回复和原件保留在项目内，处理完成后记录结论。</small></div></div>
      ${d.assignmentRole === "EXPERT" && d.materialRequests?.length ? `<form class="expert-review-form" data-expert-question-ask="${safe(d.projectId)}"><label>材料计划<select name="materialRequestId" required>${d.materialRequests.map((item) => `<option value="${safe(item.id)}">${safe(item.title)}</option>`).join("")}</select></label><label>需要客户补充什么、用于哪项核算判断<textarea name="question" rows="2" minlength="2" maxlength="2000" required></textarea></label><div class="action-bar"><button class="button button--secondary button--sm" type="submit">向客户提出问题</button></div><p class="expert-review-feedback" role="status"></p></form>` : ""}
      ${d.assignmentRole === "EXPERT" && !d.materialRequests?.length ? '<p class="workbench-quiet">项目尚无材料计划。请先让客户确认监测计划，建立要收集的数据项。</p>' : ""}
      ${questions || '<p class="workbench-quiet">目前没有逐项材料问题。</p>'}</section>`;
  }

  function expertDefaultPaths(d, cbam) {
    const snapshot = cbam.snapshots?.[0];
    const rows = (cbam.estimate?.products || []).flatMap((product) => (product.precursors || []).map((line, index) => ({ product, line, index })))
      .filter(({ line }) => line.source === "EU_DEFAULT" && line.value !== null);
    const cards = rows.map(({ product, line, index }) => {
      const previous = (d.defaultPaths || []).find((item) => item.snapshotId === snapshot?.id && item.estimateSha256 === cbam.estimate.sha256
        && item.productRecordId === product.productRecordId && item.facilityRecordId === product.facilityRecordId && item.precursorIndex === index);
      const state = previous?.decision === "APPROVED" ? "复核通过" : previous?.decision === "RETURNED" ? "已退回，可重提" : previous ? "等待复核" : "待说明";
      return `<article class="verification-finding expert-question"><div class="scope-candidate__head">${statusChip(state, previous?.decision === "APPROVED" ? "" : "warn")}<strong>${safe(product.name)} · ${safe(line.cnCode)} · ${safe(line.supplier || "未填供应商")}</strong></div>
        <p>前体用欧盟默认值 ${safe(line.value)} tCO₂e/t。${previous ? `制备专家 ${safe(previous.proposedBy)}：${safe(previous.reason)}` : "请说明已向供应商索取哪些资料、为何本版使用默认值。"}</p>
        ${previous?.decision ? `<p>复核人 ${safe(previous.reviewedBy)}：${safe(previous.decision === "APPROVED" ? "通过" : "退回")}${previous.note ? ` · ${safe(previous.note)}` : ""}</p>` : ""}
        ${d.assignmentRole === "EXPERT" && (!previous || previous.decision === "RETURNED") && snapshot?.current ? `<form class="expert-review-form" data-expert-default-propose="${safe(d.projectId)}" data-snapshot="${safe(snapshot.id)}" data-sha="${safe(cbam.estimate.sha256)}" data-product="${safe(product.productRecordId)}" data-facility="${safe(product.facilityRecordId)}" data-index="${index}"><label>本版使用默认值的理由<textarea name="reason" rows="2" minlength="10" maxlength="2000" required></textarea></label><div class="action-bar"><button class="button button--secondary button--sm" type="submit">提交具名判断供复核</button></div><p class="expert-review-feedback" role="status"></p></form>` : ""}
        ${d.assignmentRole === "REVIEWER" && previous && !previous.decision && snapshot?.current ? `<form class="expert-review-form" data-expert-default-review="${safe(previous.id)}" data-project="${safe(d.projectId)}"><label>复核意见（退回时必填）<textarea name="note" rows="2" maxlength="2000"></textarea></label><label>同一人制备与复核的原因（兼任时必填）<input name="samePersonReason" maxlength="500"></label><div class="action-bar"><button class="button button--primary button--sm" type="submit" name="decision" value="APPROVED">复核通过</button><button class="button button--secondary button--sm" type="submit" name="decision" value="RETURNED">退回判断</button></div><p class="expert-review-feedback" role="status"></p></form>` : ""}</article>`;
    }).join("");
    return `<section class="panel expert-panel" id="expertDefaultPaths"><div class="panel-head"><div><h2>前体默认值路径决定</h2><small>每个默认值都绑定本版快照和测算。制备专家说明理由，复核人逐项确认后才能提交测算复核。</small></div></div>${cards || '<p class="workbench-quiet">本版测算没有使用前体欧盟默认值。</p>'}</section>`;
  }

  function expertAgentTurns() {
    return expertReview.agentHistory.map((turn, index) => `<article class="expert-agent__turn"><p class="tenant-agent-q">${safe(turn.question)}</p><div class="tenant-agent-a"><small>${safe(turn.mode || "正在整理")}</small><p>${safe(turn.answer || "Agent 正在整理…")}</p>${turn.task === "draft_return" && turn.answer && !turn.failed ? `<button class="text-button" type="button" data-expert-agent-fill="${index}">填入复核意见（可修改） →</button>` : ""}</div></article>`).join("");
  }

  const expertPrecursorRow = (item = {}) => `<div class="expert-scope__detail-row" data-expert-precursor-row><label>前体 CN 码<input name="precursorCnCode" inputmode="numeric" maxlength="10" value="${safe(item.cnCode || "")}" required></label><label>来源<select name="precursorSourcing"><option value="PURCHASED" ${item.sourcing === "PURCHASED" ? "selected" : ""}>外购</option><option value="OWN" ${item.sourcing === "OWN" ? "selected" : ""}>自产</option></select></label><label>供应商<input name="precursorSupplier" maxlength="120" value="${safe(item.supplier || "")}"></label><label>来源国<input name="precursorCountry" maxlength="60" value="${safe(item.country || "")}"></label><label>生产商<input name="precursorProducer" maxlength="120" value="${safe(item.producer || "")}"></label><label>单耗<input name="precursorConsumption" inputmode="decimal" value="${safe(item.consumption || "")}"></label><button class="text-button" type="button" data-expert-scope-row-remove>移除前体</button></div>`;
  const expertOutsourcedRow = (item = {}) => `<div class="expert-scope__detail-row" data-expert-outsourced-row><label>外协工序<select name="outsourcedStep">${[["COATING", "涂层"], ["HEAT_TREATMENT", "热处理"], ["BLASTING", "喷涂"], ["GALVANIZING", "热浸镀锌"], ["PLATING", "电镀"], ["OTHER", "其他"]].map(([key, name]) => `<option value="${key}" ${item.step === key ? "selected" : ""}>${name}</option>`).join("")}</select></label><label>外协厂<input name="outsourcedContractor" maxlength="120" value="${safe(item.contractor || "")}" required></label><label>用能<select name="outsourcedEnergy">${[["UNKNOWN", "待确认"], ["ELECTRIC", "用电"], ["NATURAL_GAS", "天然气"], ["OTHER_FUEL", "其他燃料"]].map(([key, name]) => `<option value="${key}" ${item.energy === key ? "selected" : ""}>${name}</option>`).join("")}</select></label><button class="text-button" type="button" data-expert-scope-row-remove>移除工序</button></div>`;
  function expertScope(d) {
    const canEdit = d.assignmentRole === "EXPERT";
    const editForm = (kind, item, fields) => !canEdit ? "" : `<details class="expert-scope__edit"><summary>修改${kind === "product" ? "产品" : kind === "facility" ? "设施" : "生产路线"} →</summary><form data-expert-scope-edit="${kind}" data-record="${safe(item.id)}" data-project="${safe(d.projectId)}"><div class="expert-scope__fields">${fields}</div><label>修订原因<textarea name="changeReason" rows="2" minlength="10" maxlength="500" required placeholder="说明依据和修改前后的差异"></textarea></label><p class="expert-scope-note">保存后记录修改人、原值和新值；企业须重新确认范围，相关计划与测算按新版本重新核对。</p><div class="action-bar"><button class="button button--primary button--sm" type="submit">保存修订</button></div><p class="expert-review-feedback" role="status"></p></form></details>`;
    const products = d.content.products.map((item) => `<article class="expert-scope__record"><div><strong>${safe(item.name)}</strong><p>CN ${safe(item.cnCode)}${item.variant ? ` · ${safe(item.variant)}` : ""} · ${item.origin === "RESALE" ? "外购转售" : "本厂生产"}${item.precursors?.length ? ` · ${item.precursors.length} 项前体` : ""}</p></div>${editForm("product", item, `<label>产品名称<input name="name" maxlength="120" value="${safe(item.name)}" required></label><label>CN 码<input name="cnCode" inputmode="numeric" pattern="[0-9]{8}([0-9]{2})?" maxlength="10" value="${safe(item.cnCode)}" required></label><label>区分名称<input name="variant" maxlength="60" value="${safe(item.variant || "")}"></label><label>产品性质<select name="origin"><option value="OWN" ${item.origin !== "RESALE" ? "selected" : ""}>本厂生产</option><option value="RESALE" ${item.origin === "RESALE" ? "selected" : ""}>外购转售</option></select></label><label>核算方法<select name="cbamMethod">${[["", "暂未确定"], ["EU_DEFAULT", "成品欧盟默认值"], ["MIXED", "混合"], ["ACTUAL", "实际值"]].map(([key, label]) => `<option value="${key}" ${item.cbamMethod === key ? "selected" : ""}>${label}</option>`).join("")}</select></label><label>原产国<input name="country" maxlength="60" value="${safe(item.country || "")}"></label><label>申报数量（吨）<input name="quantityTonnes" type="number" min="0.000001" step="any" value="${safe(item.quantityTonnes || "")}"></label><div class="expert-scope__sublist"><strong>前体原材料</strong><div data-expert-precursors>${(item.precursors || []).map(expertPrecursorRow).join("")}</div><button class="button button--secondary button--sm" type="button" data-expert-precursor-add>添加前体</button></div>`)}</article>`);
    const facilities = d.content.facilities.map((item) => `<article class="expert-scope__record"><div><strong>${safe(item.name)}</strong><p>${safe(item.location)}</p></div>${editForm("facility", item, `<label>设施名称<input name="name" maxlength="120" value="${safe(item.name)}" required></label><label>所在地<input name="location" maxlength="120" value="${safe(item.location)}" required></label>`)}</article>`);
    const productById = new Map(d.content.products.map((item) => [item.id, item.name]));
    const facilityById = new Map(d.content.facilities.map((item) => [item.id, item.name]));
    const routes = (d.content.links || []).map((item) => `<article class="expert-scope__record"><div><strong>${safe(facilityById.get(item.facilityId) || "设施待核对")} → ${safe(productById.get(item.productId) || "产品待核对")}</strong><p>${safe(item.processSummary || "本厂工序待补充")} · ${item.outsourced == null ? "外协情况待确认" : item.outsourced.length ? `${item.outsourced.length} 项外协工序` : "无外协工序"}</p></div>${editForm("production_link", item, `<label>本厂工序<textarea name="processSummary" rows="2" maxlength="500">${safe(item.processSummary || "")}</textarea></label><label>外协情况<select name="outsourcedState"><option value="UNKNOWN" ${item.outsourced == null ? "selected" : ""}>待确认</option><option value="NONE" ${Array.isArray(item.outsourced) && !item.outsourced.length ? "selected" : ""}>无外协</option><option value="LIST" ${item.outsourced?.length ? "selected" : ""}>有外协</option></select></label><div class="expert-scope__sublist"><strong>外协工序</strong><div data-expert-outsourced>${(item.outsourced || []).map(expertOutsourcedRow).join("")}</div><button class="button button--secondary button--sm" type="button" data-expert-outsourced-add>添加工序</button></div>`)}</article>`);
    const productRows = d.content.products.map((item, index) => {
      const related = (d.content.links || []).filter((link) => link.productId === item.id);
      const measured = typeof realCurrentProductResults === "function" ? realCurrentProductResults(d.cbam, item.id) : [];
      const single = measured.length === 1 ? measured[0] : null;
      const quantity = Number.isFinite(single?.output) ? `${Number(single.output).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} t` : "—";
      const intensity = Number.isFinite(single?.see) ? Number(single.see).toFixed(3) : "—";
      const facilitiesLabel = item.cbamMethod === "EU_DEFAULT" ? "无需生产设施" : related.map((link) => facilityById.get(link.facilityId) || "设施待核对").join("、") || "设施待关联";
      return `<details class="prod-row"><summary><span class="prod-row__name"><small class="prod-row__index">P-${String(index + 1).padStart(2, "0")}</small><strong>${safe(item.name)}</strong>${item.variant ? `<small>${safe(item.variant)}</small>` : ""}</span><span class="prod-row__cn">${safe(item.cnCode)}</span><span class="prod-row__cfg">${safe(facilitiesLabel)}<small>${safe(item.origin === "RESALE" ? "外购转售" : "本厂生产")}</small></span><span class="prod-row__metric"><strong>${quantity}</strong><small>${single?.method === "EU_DEFAULT" ? "申报数量" : measured.length > 1 ? "按设施查看" : "合格品产量"}</small></span><span class="prod-row__metric"><strong>${intensity}</strong><small>tCO₂e/t · ${single ? "当前测算" : "待核算"}</small></span><span class="prod-row__scope">${statusChip("已列入本年", "")}<span class="prod-row__more">详情 <span aria-hidden="true">⌄</span></span></span></summary><div class="prod-row__detail"><dl><div><dt>产品性质 / 同码区分</dt><dd>${item.origin === "RESALE" ? "外购转售" : "本厂生产"}${item.variant ? ` · ${safe(item.variant)}` : " · 未设置区分名称"}</dd></div><div><dt>本年度核算方法</dt><dd>${safe({ EU_DEFAULT: "全默认值", MIXED: "混合：成品实测＋前体默认", ACTUAL: "全实际值" }[item.cbamMethod] || "现有实际数据路径")}</dd></div><div><dt>原产国 / 申报数量</dt><dd>${safe(item.country || "待补充")}${item.quantityTonnes ? ` · ${safe(item.quantityTonnes)} 吨` : ""}</dd></div><div><dt>前体原材料</dt><dd>${item.precursors?.length ? item.precursors.map((line) => safe(`CN ${line.cnCode} · ${line.sourcing === "OWN" ? "自产" : line.supplier || "外购"}`)).join("；") : item.cbamMethod === "EU_DEFAULT" || item.origin === "RESALE" ? "当前路径不要求登记前体" : "待补充"}</dd></div><div><dt>本版核算结果</dt><dd>${measured.length > 1 ? `按 ${measured.length} 座设施分别测算；请在“数据与核算”查看依据` : single ? `${quantity}；单位嵌入排放 ${intensity} tCO₂e/t` : "当前没有可回显的测算结果"}</dd></div></dl>${products[index]}</div></details>`;
    }).join("");
    const facilityRows = d.content.facilities.map((item, index) => {
      const related = (d.content.links || []).filter((link) => link.facilityId === item.id);
      const names = related.map((link) => productById.get(link.productId) || "产品待核对");
      const measured = typeof realFacilityOutcome === "function" ? realFacilityOutcome(d.cbam, d.content.links || [], item.id) : { count: 0, total: related.length };
      return `<details class="expert-scope__facility"><summary class="prod-fac"><span class="prod-fac__identity"><strong><span class="prod-row__index">F-${String(index + 1).padStart(2, "0")}</span>${safe(item.name)}</strong><small>${safe(item.location || "地点待补充")}</small></span><span class="prod-fac__products"><strong>${safe(names.join("、") || "尚未关联产品")}</strong><small>${related.length} 项产品</small></span><span class="prod-fac__metric"><strong>${measured.count ? `${Number(measured.output).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} t` : "—"}</strong><small>合格品产量</small></span><span class="prod-fac__metric"><strong>${measured.count ? `${Number(measured.direct).toLocaleString("zh-CN", { maximumFractionDigits: 2 })} tCO₂e` : "—"}</strong><small>已计入直接排放</small></span><span class="prod-fac__actions">${statusChip(related.length ? "已关联" : "待关联", related.length ? "" : "warn")}<span class="prod-row__more">详情 ⌄</span></span></summary><div class="expert-scope__facility-detail">${facilities[index]}</div></details>`;
    }).join("");
    const routeGroups = d.content.facilities.map((facility) => {
      const related = (d.content.links || []).map((link, index) => ({ link, index })).filter(({ link }) => link.facilityId === facility.id);
      return `<article class="route-facility"><header><strong>${safe(facility.name)}</strong><small>${safe(facility.location || "")}</small>${statusChip(related.length ? "在本年度范围内" : "未关联产品", related.length ? "" : "locked")}</header><ul class="route-list">${related.map(({ link, index }) => {
        const product = d.content.products.find((item) => item.id === link.productId);
        const precursors = product?.precursors?.length ? product.precursors.map((line) => `${line.sourcing === "OWN" ? "自产" : line.supplier || "外购"} · CN ${line.cnCode}`).join("、") : "前体待补充";
        const outsourced = link.outsourced == null ? "待确认" : link.outsourced.length ? `${link.outsourced.length} 项外协工序` : "无外协";
        return `<li><div class="route-row"><span class="route-node">${safe(precursors)}</span><span class="route-arrow" aria-hidden="true">→</span><span class="route-node is-proc">${safe(link.processSummary || "工序未登记")}<small>外协：${safe(outsourced)}</small></span><span class="route-arrow" aria-hidden="true">→</span><span class="route-node is-prod">${safe(product?.name || "产品待核对")}<small>CN ${safe(product?.cnCode || "")}</small></span></div>${routes[index]}</li>`;
      }).join("") || '<li><p class="workbench-quiet">这座设施还没有关联产品。</p></li>'}</ul></article>`;
    }).join("");
    const history = (d.scopeHistory || []).map((item) => `<li><time datetime="${safe(item.at)}">${safe(new Date(item.at).toLocaleString("zh-CN", { hour12: false }))}</time><div><strong>${safe(item.title)}</strong><small>${safe(item.detail)}</small></div><div>${statusChip(item.state || "已记录", ["当前版本", "已采用"].includes(item.state) ? "" : "warn")}</div></li>`).join("");
    const content = expertReview.scopeTab === "facilities" ? `<section class="panel prod-facilities"><div class="panel-head"><div><h2>本年度生产设施</h2><small>逐座核对设施边界、关联产品与核算进展。</small></div></div>${facilityRows ? `<div class="prod-facilities__head" aria-hidden="true"><span>设施</span><span>关联产品</span><span>合格品产量</span><span>已计入直接排放</span><span>状态 / 操作</span></div>${facilityRows}` : '<p class="workbench-quiet">尚未登记生产设施。</p>'}</section><section class="panel prod-facilities"><div class="panel-head"><div><h2>逐设施生产路线</h2><small>按设施查看前体、工序、产品和外协；专家逐项修订需说明原因。</small></div></div>${routeGroups || '<p class="workbench-quiet">尚无生产路线。</p>'}</section>`
      : expertReview.scopeTab === "changes" ? `<section class="panel prod-history"><div class="panel-head"><div><h2>资料与范围版本</h2><small>按时间查看修订原因、原件处理、候选决定和具名范围确认；这里保留历史，不把上传视为已采用。</small></div></div>${history ? `<ol class="prod-history-list">${history}</ol>` : '<p class="workbench-quiet">本年度暂无范围资料或修订记录。</p>'}</section>`
        : `<section class="panel prod-table"><div class="panel-head"><div><h2>本年度产品清单</h2><small>“已列入”表示本年准备其产品资料；法规适用仍须核对进口归类 CN 码和附件 I。</small></div></div><p class="prod-table__result-note">核算回显 · ${d.cbam?.estimate && d.cbam.snapshots?.[0]?.current ? "当前快照" : "待核算或输入已变化"}。数值只显示已计入的当前测算结果。</p><div class="prod-table__head" aria-hidden="true"><span>产品</span><span>CN 编码</span><span>生产设施</span><span>数量</span><span>单位嵌入排放</span><span>状态 / 详情</span></div><div class="prod-table__body">${productRows || '<p class="workbench-quiet">本年度还没有产品。</p>'}</div></section>`;
    return `<div class="expert-scope">${projectScopeWorkspace({ year: d.year, headline: d.scope.confirmation?.current ? "当前范围已确认" : d.scope.confirmation ? "范围变更后待重新确认" : "范围仍在草稿中",
      description: d.scope.confirmation?.current ? `第 ${d.scope.confirmation.revision} 版由 ${d.scope.confirmation.confirmedBy} 确认；后续更改需重新确认。` : "企业需重新核对并具名确认本年度范围。",
      status: d.scope.confirmation?.current ? `第 ${d.scope.confirmation.revision} 版已确认` : d.scope.confirmation ? "确认后有改动" : "范围草稿", statusTone: d.scope.confirmation?.current ? "" : "warn",
      counts: [["年度产品", d.content.products.length], ["不同 CN 编码", new Set(d.content.products.map((item) => item.cnCode)).size], ["生产设施", d.content.facilities.length], ["生产关系", d.content.links?.length || 0]],
      notice: `<p class="prod-scope-summary__impact">${canEdit ? "逐项核对后可具名修订；保存后客户重新确认范围，相关计划与测算重新核对。" : "复核人只读查看企业事实与制备修订。"}</p>`,
      current: expertReview.scopeTab, tabAttribute: "data-expert-scope-tab", content })}</div>`;
  }

  function renderExpertReviews() {
    if (expertReview.projects === null && !expertReview.loading && !expertReview.error) { void loadExpertReview(); }
    const d = expertReview.detail;
    const projects = expertReview.projects || [];
    const due = projects.filter((item) => EXPERT_ACTION.includes(item.attention)).length;
    let body = expertReview.error || expertReview.loading || !projects.length
      ? `<section class="panel"><p class="workbench-quiet">${safe(expertReview.error || (expertReview.loading ? "加载中…" : "暂无指派给你的项目。"))}</p></section>`
      : "";
    let agentPanel = "";
    if (d) {
      const facilities = new Map(d.content.facilities.map((item) => [item.id, item.name]));
      const cbam = d.cbam || { bindings: [], snapshots: [] };
      const snapshot = cbam.snapshots?.[0];
      const groups = expertGroups(d, cbam);
      const checks = expertChecks(d, cbam, groups);
      const canDecide = Boolean(d.assignmentRole === "REVIEWER" && snapshot && cbam.estimate && cbam.estimatePreparation && (!cbam.review?.current || cbam.approvalReturn?.current));
      const pendingDefaults = (cbam.estimate?.products || []).flatMap((product) => (product.precursors || []).map((line, index) => {
        if (line.source !== "EU_DEFAULT" || line.value === null) return null;
        const decision = (d.defaultPaths || []).find((item) => item.snapshotId === snapshot?.id && item.estimateSha256 === cbam.estimate.sha256
          && item.productRecordId === product.productRecordId && item.facilityRecordId === product.facilityRecordId && item.precursorIndex === index);
        return decision?.decision === "APPROVED" ? null : product.name;
      }).filter(Boolean));
      const canPrepareEstimate = Boolean(d.judgementsReady !== false && d.assignmentRole === "EXPERT" && snapshot?.current && cbam.estimate && !cbam.estimatePreparation && !pendingDefaults.length);
      const unsigned = (cbam.estimate?.products || []).filter((item) => item.see === null && !item.issues.some((issue) => ["RESALE_PRODUCT", "SECTOR_NOT_SUPPORTED"].includes(issue.code)));
      const history = d.reviews.map((item) => `<li>${safe(new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false }))} · ${safe(item.reviewer)} · ${item.decision === "APPROVED" ? "复核通过并签字" : `退回：${safe(item.comment)}`}</li>`).join("");
      expertReview.checks = checks.map((item) => item.text);
      const planAgentTopics = (d.monitoringPlan?.latest?.content?.sections?.find((section) => section.id === "annex")?.items || [])
        .filter((item) => item.number !== 1).map((item) => [item.number, item.label]);
      const planState = d.monitoringPlan;
      const planJobs = planState?.agentJobs || [];
      const planOpenQuestions = (d.questions || []).filter((item) => item.question?.startsWith("【监测计划·第") && item.status !== "CLOSED");
      const planCandidateQuestions = [...new Set(planJobs.flatMap((job) => job.questions || []).map((question) => String(question).trim()).filter(Boolean))].length;
      const agentTurns = expertAgentTurns();
      agentPanel = `<button type="button" class="rt-backdrop" data-expert-agent-close aria-label="关闭 Agent"></button><div class="rt-dialog" role="dialog" aria-modal="true" aria-label="Lumino Agent · ${safe(d.tenantName)} ${safe(d.year)} 年度" data-expert-agent="${safe(d.projectId)}" data-role="${safe(d.assignmentRole)}"><header class="rt-head"><span class="rt-head__mark" aria-hidden="true">✦</span><strong class="rt-head__brand">Lumino Agent</strong><span class="rt-head__sep" aria-hidden="true"></span><strong class="rt-head__title">${safe(d.assignmentRole === "REVIEWER" ? "独立复核" : "专家制备")}</strong><span class="rt-head__context">${safe(d.tenantName)} · ${safe(d.year)} 年度项目</span><span class="rt-spacer"></span><button type="button" class="rt-close" data-expert-agent-close aria-label="关闭 Agent">×</button></header>
        <div class="expert-agent__layout"><nav class="expert-agent__nav" aria-label="Agent 工作内容">${[["ask", "项目问答", "询问进度与异常"], ["plan", "监测计划", "生成候选并核对"], ["verify", "企业核实", "汇总待确认事项"]].map(([key, label, hint]) => `<button type="button" data-expert-agent-mode="${key}" class="${expertReview.agentMode === key ? "is-active" : ""}" aria-current="${expertReview.agentMode === key ? "true" : "false"}"><strong>${label}</strong><small>${hint}</small></button>`).join("")}</nav>
        <div class="expert-agent__main"><div class="expert-agent__content"><section data-expert-agent-mode-pane="ask" ${expertReview.agentMode === "ask" ? "" : "hidden"}><h2>项目问答</h2><p>基于当前项目汇总解释进度、异常和下一步；结论供专家核对。</p><div class="action-bar"><button class="button button--secondary button--sm" type="button" data-expert-agent-task="explain">解释需要留意的条目</button><button class="button button--secondary button--sm" type="button" data-expert-agent-task="missing">这家客户还缺什么</button>${canDecide ? '<button class="button button--secondary button--sm" type="button" data-expert-agent-task="draft_return">起草退回意见</button>' : ""}</div></section>
          <section data-expert-agent-mode-pane="plan" ${expertReview.agentMode === "plan" ? "" : "hidden"}><h2>监测计划候选</h2><p>${planState?.latest?.status === "DRAFT" ? `第 ${safe(planState.latest.revision)} 版草稿已有 ${planJobs.length} 次章节任务；${planState?.sourceManifest?.current ? `${planState.sourceManifest.readableCount} 份解析件已固定` : "原件输入清单待核对"}。` : "先在监测计划中建立编制草稿。"}候选与正式计划分开，须核对来源后采用。</p><div class="action-bar"><button class="button button--secondary button--sm" type="button" data-expert-agent-task="plan_next">建议计划下一步</button></div>${d.assignmentRole === "EXPERT" && planState?.latest?.status === "DRAFT" ? `<div class="expert-agent__plan-actions"><label>选择章节<select name="agentPlanTopic">${planAgentTopics.map(([number, title]) => `<option value="${number}" ${expertReview.planTopic === number ? "selected" : ""}>${safe(String(number).padStart(2, "0"))} · ${safe(title)}</option>`).join("")}</select></label>${planState?.sourceManifest?.current && planState?.agentEnabled && planState?.agentAvailable ? `<button class="button button--secondary button--sm" type="button" data-expert-agent-plan="${safe(d.projectId)}">生成本章候选</button>` : ""}</div>` : ""}<button class="text-button" type="button" data-expert-section="plan" data-plan-focus="${planState?.sourceManifest?.current ? ".plan-agent-workbench" : ".plan-source-review"}">在监测计划中审查候选 →</button></section>
          <section data-expert-agent-mode-pane="verify" ${expertReview.agentMode === "verify" ? "" : "hidden"}><h2>企业核实</h2><p>${planOpenQuestions.length ? `${planOpenQuestions.length} 项计划问题待企业回复或专家处理。` : "当前没有已发出的待处理计划问题。"}从候选中选问题发送给企业；企业可上传或关联原件并逐项回复。</p><button class="button button--secondary button--sm" type="button" data-expert-section="plan" data-plan-focus=".plan-verification">查看企业核实单 →</button></section>
          <div class="expert-agent__thread" aria-live="polite">${agentTurns || '<p class="workbench-quiet">可以选一项工作，或直接提问。</p>'}</div></div>
          <form class="expert-agent__ask" data-expert-agent-ask><label for="expertAgentQuestion">问 Agent</label><div class="expert-agent__composer"><textarea class="expert-agent__textarea" id="expertAgentQuestion" name="question" rows="2" maxlength="500" placeholder="例如：这版监测计划还有哪些需要企业确认？" required></textarea><div class="expert-agent__composer-actions"><small>最多 500 字</small><button class="button button--primary button--sm" type="submit">提问</button></div></div></form><p class="expert-review-feedback" role="status"></p></div>
        <aside class="expert-agent__aside"><h2>本项目资料</h2><dl><div><dt>原件输入清单</dt><dd>${planState?.sourceManifest?.current ? `${safe(planState.sourceManifest.readableCount)} 份已固定` : "待核对"}</dd></div><div><dt>章节任务</dt><dd>${planJobs.length} 次</dd></div><div><dt>候选核实问题</dt><dd>${planCandidateQuestions} 项</dd></div><div><dt>已发送待处理</dt><dd>${planOpenQuestions.length} 项</dd></div></dl><h3>最近的章节任务</h3><ul>${planJobs.slice(0, 4).map((job) => `<li><strong>${safe(planAgentTopics.find(([number]) => number === job.topicNumber)?.[1] || job.topicNumber)}</strong><small>${safe({ SUCCEEDED: "待专家审查", NEEDS_SOURCE_REVIEW: "资料不足，待补充", QUEUED: "等待处理", RUNNING: "执行中", FAILED: "运行失败", STALE: "来源已变化" }[job.status] || job.status)}</small></li>`).join("") || "<li>尚无章节任务。</li>"}</ul><p>对话仅使用项目汇总；按章生成候选时才读取已固定的原件。Agent 不会代替专家签字或发送企业问题。</p></aside></div></div>`;
      const checkList = checks.length ? `<ul class="expert-checks">${checks.map((item) => `<li class="is-${item.level}"><span>${item.level === "warn" ? "留意" : "提示"}</span>${safe(item.text)}</li>`).join("")}</ul>`
        : '<p class="workbench-quiet">没有发现需要特别留意的地方：各季度齐全、波动在 30% 以内、单耗在常见范围内。</p>';
      body = `<div class="expert-pane" data-expert-pane="overview" ${expertReview.section === "overview" ? "" : "hidden"}>${expertOverview(d, cbam)}
        <section class="panel expert-panel"><div class="panel-head"><div><h2>需要留意</h2><small>按固定规则检查：手工补录、缺季度、季度波动超过 30%、前体单耗超出 1.0–1.3、使用默认值。规则检查，不调用模型。</small></div><span class="status-chip ${checks.some((item) => item.level === "warn") ? "warn" : ""}">${checks.length} 项</span></div>${checkList}</section>
        </div>
        <div class="expert-pane" data-expert-pane="products" ${expertReview.section === "products" ? "" : "hidden"}>${expertScope(d)}</div>
        <div class="expert-pane" data-expert-pane="data" ${expertReview.section === "data" ? "" : "hidden"}><nav class="cbam-section-tabs expert-data-tabs" aria-label="数据与核算内部页面"><button type="button" data-expert-data-section="evidence" class="${expertReview.dataSection === "evidence" ? "is-active" : ""}" aria-current="${expertReview.dataSection === "evidence" ? "page" : "false"}">数据与原件</button><button type="button" data-expert-data-section="calculation" class="${expertReview.dataSection === "calculation" ? "is-active" : ""}" aria-current="${expertReview.dataSection === "calculation" ? "page" : "false"}">测算与专家判断</button></nav><div class="expert-data-pane" data-expert-data-pane="evidence" ${expertReview.dataSection === "evidence" ? "" : "hidden"}><section class="panel expert-panel" id="expertData"><div class="panel-head"><div><h2>数据与原件</h2><small>${snapshot ? `快照第 ${safe(snapshot.revision)} 版 · ${safe(snapshot.createdBy)} · ${safe(String(snapshot.createdAt).slice(0, 10))}${snapshot.current ? "" : " · 客户的输入已变化，等待新快照"}` : "客户尚未锁定快照"} · 每个数值都可看原文出处并打开原件（打开会留下记录）</small></div></div>
          ${snapshot?.periodException ? `<p class="estimate-review is-warn">前体与产量的季度不一致：${snapshot.periodException.mismatches.map((item) => `产量 ${safe(item.production.join("、") || "无")}，前体 ${safe(item.precursor.join("、") || "无")}`).join("；")}。客户说明（${safe(snapshot.periodException.acceptedBy)}）：${safe(snapshot.periodException.reason)}</p>` : ""}
          <p class="expert-groups-note">共 ${groups.length} 组、${(cbam.bindings || []).length} 条数值；点开一组看每条的原文出处和原件。有提示的组已展开。</p><div class="expert-groups">${expertDataTable(d, cbam, groups, new Set(checks.map((item) => item.target)))}</div></section></div>
        <div class="expert-data-pane" data-expert-data-pane="calculation" ${expertReview.dataSection === "calculation" ? "" : "hidden"}><div id="expertEstimate">${cbam.estimate ? customerEstimate(cbam, snapshot, false, facilities, "") : '<section class="panel"><p class="workbench-quiet">最新快照还没有内部测算。</p></section>'}</div>
        ${d.judgementsReady === false ? '<section class="panel expert-panel"><p class="workbench-quiet">专家逐项判断正在部署，请稍后再提交本版测算复核。</p></section>' : `${expertMaterialQuestions(d)}${expertDefaultPaths(d, cbam)}`}
        <div id="expertFactorsAnchor">${expertFactors(d, cbam)}</div></div></div>
        <div class="expert-pane" data-expert-pane="plan" ${expertReview.section === "plan" ? "" : "hidden"}>${expertPlan(d)}</div>
        <div class="expert-pane" data-expert-pane="delivery" ${expertReview.section === "delivery" ? "" : "hidden"}>${d.assignmentRole === "EXPERT" ? expertVerification(d, cbam, facilities) : ""}
        <section class="panel expert-panel expert-decision"><div class="panel-head"><div><h2>复核结论</h2><small>签字后交付包可下载；退回时写明意见，客户可见。</small></div>${cbam.review?.current ? `<span class="status-chip ${cbam.review.decision === "APPROVED" && !cbam.approvalReturn?.current ? "" : "warn"}">${cbam.approvalReturn?.current ? "审批人已退回" : cbam.review.decision === "APPROVED" ? "本版已签字" : "本版已退回"}</span>` : ""}</div>
          ${cbam.approvalReturn?.current ? `<p>审批人 ${safe(cbam.approvalReturn.returnedBy)} 退回：${safe(endSentence(cbam.approvalReturn.reason))}请核对补充内容；如数值未变，重新签字时写明处理结果。</p>` : ""}
          ${history ? `<ul class="expert-history">${history}</ul>` : ""}
          ${cbam.review?.current && cbam.review.decision === "APPROVED" ? `<div class="action-bar"><button class="button button--secondary" type="button" data-expert-deliverable="${safe(d.projectId)}">下载交付包（Excel）</button></div>` : ""}
          ${canPrepareEstimate && !planSigned(d) ? `<p class="estimate-review is-warn">${PLAN_NOT_SIGNED}</p>` : ""}
          ${canPrepareEstimate && planSigned(d) ? `<p>请核对本页数据、来源和测算后，提交此快照与测算版本给复核人。</p><div class="action-bar"><button class="button button--primary" type="button" data-prepare-estimate="${safe(d.projectId)}" data-snapshot="${safe(snapshot.id)}" data-sha="${safe(cbam.estimate.sha256)}">提交测算复核</button></div><p class="expert-review-feedback" role="status"></p>` : ""}
          ${d.judgementsReady !== false && d.assignmentRole === "EXPERT" && pendingDefaults.length ? `<p class="estimate-review is-warn">还有 ${pendingDefaults.length} 项前体默认值未获逐项复核通过；请在“前体默认值路径决定”中处理后提交测算。</p>` : ""}
          ${cbam.estimatePreparation && !cbam.review?.current ? `<p>制备专家 ${safe(cbam.estimatePreparation.preparedBy)} 已提交，等待复核人处理。</p>` : ""}
          ${canDecide && unsigned.length ? `<p class="estimate-review is-warn">${unsigned.length} 项产品没有算出数值（${unsigned.map((item) => safe(item.name)).join("、")}），不能签字。请先确定排放因子，或写明意见退回给客户。</p>` : ""}
          ${canDecide ? `<form class="expert-review-form" data-expert-review="${safe(d.projectId)}" data-snapshot="${safe(snapshot.id)}" data-sha="${safe(cbam.estimate.sha256)}">
            <label>${cbam.approvalReturn?.current ? "审批退回处理结果（重新签字必填）" : "复核意见（退回时必填，客户可见）"}<textarea name="comment" rows="3" maxlength="2000" ${cbam.approvalReturn?.current ? "required" : ""}></textarea></label>
            <label>同一人制备与复核的原因（兼任时必填）<input name="samePersonReason" maxlength="500" placeholder="由不同人员复核时留空"></label>
            ${planSigned(d) ? "" : `<p class="estimate-review is-warn">${PLAN_NOT_SIGNED}可以先退回。</p>`}
            <div class="action-bar">${unsigned.length || !planSigned(d) ? "" : '<button class="button button--primary" type="button" data-expert-decision="APPROVED">复核通过并签字</button>'}${cbam.approvalReturn?.current ? "" : '<button class="button button--secondary" type="button" data-expert-decision="RETURNED">退回给客户</button>'}</div>
            <p class="expert-review-feedback" role="status"></p></form>` : (cbam.review?.current || canPrepareEstimate || cbam.estimatePreparation ? "" : '<p class="workbench-quiet">客户锁定快照并完成测算、制备专家提交后，复核人才能签字或退回。</p>')}</section></div>`;
    }
    const title = d ? `${d.tenantName} · ${d.year} 年度` : "指派给我的项目";
    const queueRoles = new Set(projects.map((item) => item.assignmentRole));
    const workbenchRole = d?.assignmentRole || (queueRoles.size === 1 ? [...queueRoles][0] : null);
    const workbenchLabel = workbenchRole === "REVIEWER" ? "CBAM · 复核专家" : workbenchRole === "EXPERT" ? "CBAM · 制备专家" : "CBAM · 专家工作队列";
    const planTabLabel = d?.monitoringPlan?.latest?.status === "DRAFT" ? "监测计划 · 编制中"
      : d?.monitoringPlan?.latest?.status === "IN_REVIEW" ? "监测计划 · 待复核"
        : d?.monitoringPlan?.latest?.status === "PUBLISHED" ? "监测计划 · 待签收" : "监测计划";
    const projectTabs = [["overview", "项目总览"], ["products", "产品与设施"], ["plan", planTabLabel], ["data", "数据与核算"], ["delivery", "报告与交付"]];
    $("#main").innerHTML = `<div data-template="T1" class="expert-workbench">${pageHeader(workbenchLabel, title, d ? '<div class="head-actions"><button class="button button--secondary button--sm agent-page-cta" type="button" data-expert-agent-open><span aria-hidden="true">✦</span> 用 Agent 协助</button><button class="button button--secondary button--sm" type="button" data-expert-back>← 返回项目列表</button></div>' : "")}
      ${d ? `<p class="expert-note">${safe(d.assignmentRole === "REVIEWER" ? "复核" : "制备")} · 只展示你获指派的项目资料。先选择工作内容，再进入详情；操作与结论会记入客户项目。</p>
        <nav class="cbam-section-tabs expert-section-tabs" aria-label="项目工作内容">${projectTabs.map(([key, label]) => `<button type="button" class="cbam-section-tab${expertReview.section === key ? " is-active" : ""}" data-expert-section="${key}" aria-current="${expertReview.section === key ? "page" : "false"}">${label}</button>`).join("")}</nav>${body}` : `
      <p class="expert-note">${due ? `待你处理 ${due} 个项目。` : "目前没有待你处理的项目。"}这里只显示指派给你的客户项目；选择项目后再查看工作内容。</p>
      ${projects.length > 0 ? `<section class="expert-queue ds-card" aria-label="项目列表"><header class="ds-card__head"><h2>项目列表</h2><span>指派给你的全部项目 · 待处理的在前</span></header>
        <ul class="cbam-work__list">${projects.map((item) => { const key = `${item.projectId}:${item.assignmentRole}`; const urgent = EXPERT_ACTION.includes(item.attention); return `<li><button type="button" class="cbam-work__row${key === expertReview.selected ? " is-current" : ""}" data-expert-open="${safe(key)}">
          <span class="cbam-work__row-copy"><strong>${safe(item.tenantName)} · ${safe(item.year)} 年度 · ${item.assignmentRole === "REVIEWER" ? "复核" : "制备"}</strong><small>${safe(item.attentionLabel || "")}</small></span>
          ${statusChip(urgent ? "待你处理" : item.attention === "DONE" ? "已签字" : "等待客户", urgent ? "warn" : item.attention === "DONE" ? "" : "locked")}<span class="cbam-work__go">打开项目 →</span></button></li>`; }).join("")}</ul></section>` : ""}
      ${body}`}</div>`;
    $("#agentTopbarSlot").innerHTML = d ? '<button type="button" class="agent-topbar-btn" data-expert-agent-open data-portal-tooltip="Lumino Agent · 当前项目"><span class="agent-topbar-btn__icon" aria-hidden="true">✦</span>Agent</button>' : "";
    const layer = $("#agentRuntimeLayer");
    layer.hidden = !d || !expertReview.agentOpen;
    layer.className = "agent-runtime-layer is-modal expert-agent-runtime";
    layer.innerHTML = d && expertReview.agentOpen ? agentPanel : "";
    document.body.classList.toggle("expert-agent-open", Boolean(d && expertReview.agentOpen));
  }
  document.addEventListener("change", (event) => {
    if (!event.target.matches('[name="planVerificationQuestion"]')) return;
    const panel = event.target.closest(".plan-verification");
    const count = panel?.querySelectorAll('[name="planVerificationQuestion"]:checked:not(:disabled)').length || 0;
    const counter = panel?.querySelector("[data-plan-verification-selected]");
    if (counter) counter.textContent = `已选 ${count} 项`;
  });
  const markPlanUnitUnsaved = (event) => {
    if (!event.target.matches("input, textarea, select")) return;
    const editor = event.target.closest("[data-plan-annex-form], [data-plan-control], [data-plan-item]");
    if (editor) editor.dataset.planUnsaved = "true";
  };
  document.addEventListener("input", markPlanUnitUnsaved);
  document.addEventListener("change", markPlanUnitUnsaved);
  document.addEventListener("click", async (event) => {
    const agentOpen = event.target.closest("[data-expert-agent-open]");
    if (agentOpen) { expertReview.agentOpen = true; renderExpertReviews(); $("#agentRuntimeLayer .rt-close")?.focus(); return; }
    const agentClose = event.target.closest("[data-expert-agent-close]");
    if (agentClose) { expertReview.agentOpen = false; renderExpertReviews(); $("#agentTopbarSlot button")?.focus(); return; }
    const agentMode = event.target.closest("[data-expert-agent-mode]");
    if (agentMode) {
      expertReview.agentMode = agentMode.dataset.expertAgentMode;
      document.querySelectorAll("[data-expert-agent-mode]").forEach((item) => {
        const active = item.dataset.expertAgentMode === expertReview.agentMode;
        item.classList.toggle("is-active", active); item.setAttribute("aria-current", String(active));
      });
      document.querySelectorAll("[data-expert-agent-mode-pane]").forEach((item) => { item.hidden = item.dataset.expertAgentModePane !== expertReview.agentMode; });
      return;
    }
    const back = event.target.closest("[data-expert-back]");
    if (back) { expertReview.selected = null; expertReview.detail = null; expertReview.section = "overview"; expertReview.scopeTab = "products"; expertReview.dataSection = "evidence"; expertReview.agentOpen = false; expertReview.agentHistory = []; renderExpertReviews(); return; }
    const scopeTab = event.target.closest("[data-expert-scope-tab]");
    if (scopeTab) { expertReview.scopeTab = scopeTab.dataset.expertScopeTab; renderExpertReviews(); return; }
    const section = event.target.closest("[data-expert-section]");
    if (section) { expertReview.agentOpen = false; expertReview.section = section.dataset.expertSection; renderExpertReviews();
      if (section.dataset.planFocus) document.querySelector(section.dataset.planFocus)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return; }
    const dataSection = event.target.closest("[data-expert-data-section]");
    if (dataSection) { expertReview.dataSection = dataSection.dataset.expertDataSection; renderExpertReviews(); return; }
    const planTopic = event.target.closest("[data-plan-topic]");
    if (planTopic) { expertReview.planTopic = Number(planTopic.dataset.planTopic); renderExpertReviews(); return; }
    const open = event.target.closest("[data-expert-open]");
    if (open && open.dataset.expertOpen !== expertReview.selected) { expertReview.section = "overview"; expertReview.scopeTab = "products"; expertReview.dataSection = "evidence"; expertReview.agentOpen = false; expertReview.agentMode = "ask"; expertReview.agentHistory = []; expertReview.sourceUploadNotice = ""; expertReview.sourceUploadState = ""; expertReview.selected = open.dataset.expertOpen; await loadExpertReview(open.dataset.expertOpen); }
  });
  document.addEventListener("keydown", (event) => {
    if (!expertReview.agentOpen) return;
    if (event.key === "Escape") { expertReview.agentOpen = false; renderExpertReviews(); $("#agentTopbarSlot button")?.focus(); return; }
    if (event.key !== "Tab") return;
    const dialog = $("#agentRuntimeLayer .rt-dialog");
    const focusable = [...(dialog?.querySelectorAll('button:not([disabled]), textarea:not([disabled]), select:not([disabled])') || [])]
      .filter((item) => item.getClientRects().length);
    if (!focusable.length) return;
    const first = focusable[0]; const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  const expertSubmit = async (form, body, question) => {
    const feedback = (body.operation === "publish_plan" && form.querySelector("[data-plan-submit-feedback]"))
      || form.querySelector(".expert-review-feedback") || form.querySelector(".scope-candidate__feedback");
    if (question && !window.confirm(question)) return;
    if (feedback && body.operation === "generate_plan_agent_topic") feedback.textContent = "正在核对原件并生成带出处的线索，请稍候…";
    const buttons = [...form.querySelectorAll("button:not([data-expert-agent-close])")];
    try { buttons.forEach((item) => { item.disabled = true; }); const result = await expertApi("", { method: "PATCH", body: JSON.stringify(body) }); await loadExpertReview();
      if (body.operation === "revise_expert_scope_record") toast("已保存专家修订；请企业重新确认年度范围。");
      if (body.operation === "stage_plan_candidates") toast(result.staged?.length || result.stagedControls?.length
        ? `已保存 ${result.staged?.length || 0} 章候选和 ${result.stagedControls?.length || 0} 项控制建议；请核对事实、实际做法与来源。` : "当前没有新的候选可整理；已保存内容不会被覆盖。");
      if (body.operation === "review_plan_agent_job") toast("本章候选审查结果已记录。可继续编制正式章节。"); }
    catch (error) { if (feedback) { feedback.textContent = error.message; if (body.operation === "publish_plan") feedback.focus({ preventScroll: true }); } buttons.forEach((item) => { item.disabled = false; }); }
  };
  const planFocus = (element) => ({ chapter: document.querySelector('.expert-plan [data-plan-chapter][aria-current="true"]')?.dataset.planChapter,
    editor: element?.closest("[data-plan-structured-dialog]")?.dataset.planStructuredDialog,
    row: element?.closest("[data-plan-item], [data-plan-control]")?.dataset.planItem || element?.closest("[data-plan-control]")?.dataset.planControl });
  const restorePlanFocus = ({ chapter, editor, row } = {}) => {
    if (chapter) [...document.querySelectorAll(".expert-plan [data-plan-chapter]")].find((button) => button.dataset.planChapter === chapter)?.click();
    if (editor) document.querySelector(`.expert-plan [data-plan-structured-open="${editor}"]`)?.click();
    if (row) [...document.querySelectorAll(".expert-plan [data-plan-item], .expert-plan [data-plan-control]")]
      .find((item) => (item.dataset.planItem || item.dataset.planControl) === row)?.scrollIntoView({ block: "center" });
  };
  const sourceFileLabel = (form) => {
    const files = [...(form.elements.evidenceFile.files || [])];
    form.querySelector("[data-expert-source-drop]").classList.toggle("has-files", files.length > 0);
    form.querySelector("[data-expert-source-files]").textContent = files.length
      ? `已选择 ${files.length} 份：${files.slice(0, 3).map((file) => file.name).join("、")}${files.length > 3 ? `等 ${files.length} 份` : ""}` : "尚未选择文件";
  };
  document.addEventListener("change", (event) => {
    const form = event.target.closest("[data-expert-source-upload]");
    if (form && event.target.name === "evidenceFile") {
      sourceFileLabel(form);
      const feedback = form.querySelector("[data-expert-source-feedback]");
      feedback.dataset.state = "";
      feedback.textContent = "";
    }
  });
  const draggingFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  document.addEventListener("dragenter", (event) => {
    const zone = event.target.closest("[data-expert-source-drop]");
    if (!zone || !draggingFiles(event)) return;
    event.preventDefault();
    zone.dataset.dragDepth = String(Number(zone.dataset.dragDepth || 0) + 1);
    zone.classList.add("is-dragging");
  });
  document.addEventListener("dragover", (event) => {
    const zone = event.target.closest("[data-expert-source-drop]");
    if (!zone || !draggingFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    zone.classList.add("is-dragging");
  });
  document.addEventListener("dragleave", (event) => {
    const zone = event.target.closest("[data-expert-source-drop]");
    if (!zone) return;
    zone.dataset.dragDepth = String(Math.max(0, Number(zone.dataset.dragDepth || 0) - 1));
    if (zone.dataset.dragDepth === "0") zone.classList.remove("is-dragging");
  });
  document.addEventListener("drop", (event) => {
    const zone = event.target.closest("[data-expert-source-drop]");
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove("is-dragging");
    zone.dataset.dragDepth = "0";
    const input = zone.querySelector('input[type="file"]');
    if (event.dataTransfer?.files?.length) {
      try { input.files = event.dataTransfer.files; input.dispatchEvent(new Event("change", { bubbles: true })); }
      catch {
        const feedback = zone.closest("form").querySelector("[data-expert-source-feedback]");
        feedback.dataset.state = "error";
        feedback.textContent = "拖入文件未被浏览器接受，请点击区域选择文件。";
      }
    }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-expert-source-upload]");
    if (!form) return;
    event.preventDefault();
    void (async () => {
      const feedback = form.querySelector("[data-expert-source-feedback]");
      const button = form.querySelector('button[type="submit"]');
      const input = form.elements.evidenceFile;
      const category = form.elements.declaredDocumentType;
      const files = [...(form.elements.evidenceFile.files || [])];
      if (!files.length) { feedback.dataset.state = "error"; feedback.textContent = "请先选择文件。"; return; }
      if (!category.value) { feedback.dataset.state = "error"; feedback.textContent = "请先选择资料类别。"; category.focus(); return; }
      if (files.length > 20) { feedback.dataset.state = "error"; feedback.textContent = "一次最多上传 20 份，请分批选择。"; return; }
      const declaredDocumentType = category.value;
      const skipped = []; let sent = 0;
      button.disabled = true;
      input.disabled = true;
      category.disabled = true;
      form.setAttribute("aria-busy", "true");
      feedback.dataset.state = "pending";
      try {
        for (const [index, file] of files.entries()) {
          if (file.size < 1 || file.size > 3145728 || !/\.(pdf|xlsx|jpe?g|png|txt|csv)$/i.test(file.name)) {
            skipped.push(`${file.name}（须为不超过 3 MiB 的 PDF、XLSX、JPG、PNG、TXT 或 CSV）`); continue;
          }
          if (/\.(txt|csv)$/i.test(file.name) && !(await file.text()).replace(/^\uFEFF/, "").trim()) {
            skipped.push(`${file.name}（文件没有内容）`); continue;
          }
          feedback.textContent = `正在上传 ${index + 1}/${files.length}：${file.name}…`;
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
            reader.onerror = () => reject(new Error("无法读取文件，请重试。"));
            reader.readAsDataURL(file);
          });
          try {
            await expertEvidenceApi({ projectId: form.dataset.expertSourceUpload, materialRequestId: form.dataset.materialRequest,
              filename: file.name, base64, declaredDocumentType });
            sent += 1;
          } catch (error) {
            skipped.push(`${file.name}（${error.code === "REVISION_CONFLICT" ? "同一文件已上传" : error.code === "RATE_LIMITED" ? "今日上传次数已达上限" : error.message}）`);
            if (error.code === "RATE_LIMITED") break;
          }
        }
        expertReview.sourceUploadNotice = `${sent ? `已上传 ${sent} 份，等待安全检查与解析；完成后点击「重新核对并更新」，再生成章节候选。` : "没有文件上传成功。"}${skipped.length ? `未上传 ${skipped.length} 份：${skipped.join("；")}` : ""}`;
        expertReview.sourceUploadState = skipped.length ? sent ? "warning" : "error" : "success";
        if (sent) await loadExpertReview();
        else { feedback.dataset.state = expertReview.sourceUploadState; feedback.textContent = expertReview.sourceUploadNotice; }
      } catch (error) { feedback.dataset.state = "error"; feedback.textContent = error.message || "上传失败，请重试。"; }
      finally { button.disabled = false; input.disabled = false; category.disabled = false; form.removeAttribute("aria-busy"); }
    })();
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-plan-agent-review]");
    if (!form) return;
    event.preventDefault();
    void expertSubmit(form, { operation: "review_plan_agent_job", projectId: form.dataset.project, jobId: form.dataset.planAgentReview,
      decision: event.submitter?.value, note: form.elements.note.value.trim() });
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-expert-scope-edit]");
    if (!form) return;
    event.preventDefault();
    const value = (root, name) => root.querySelector(`[name="${name}"]`)?.value.trim() || "";
    const kind = form.dataset.expertScopeEdit;
    const record = kind === "product" ? { name: value(form, "name"), cnCode: value(form, "cnCode"), variant: value(form, "variant"),
      origin: value(form, "origin"), cbamMethod: value(form, "cbamMethod"), country: value(form, "country"), quantityTonnes: value(form, "quantityTonnes"),
      precursors: [...form.querySelectorAll("[data-expert-precursor-row]")].map((row) => ({ cnCode: value(row, "precursorCnCode"),
        sourcing: value(row, "precursorSourcing"), supplier: value(row, "precursorSupplier"), country: value(row, "precursorCountry"),
        producer: value(row, "precursorProducer"), consumption: value(row, "precursorConsumption") })) }
      : kind === "facility" ? { name: value(form, "name"), location: value(form, "location") }
        : { productId: expertReview.detail?.content.links.find((item) => item.id === form.dataset.record)?.productId,
          facilityId: expertReview.detail?.content.links.find((item) => item.id === form.dataset.record)?.facilityId,
          processSummary: value(form, "processSummary"), outsourced: value(form, "outsourcedState") === "UNKNOWN" ? null
            : value(form, "outsourcedState") === "NONE" ? [] : [...form.querySelectorAll("[data-expert-outsourced-row]")].map((row) => ({
              step: value(row, "outsourcedStep"), contractor: value(row, "outsourcedContractor"), energy: value(row, "outsourcedEnergy") })) };
    if (kind === "production_link" && value(form, "outsourcedState") === "LIST" && !record.outsourced.length) {
      form.querySelector(".expert-review-feedback").textContent = "请添加外协工序，或选择无外协。";
      return;
    }
    void expertSubmit(form, { operation: "revise_expert_scope_record", projectId: form.dataset.project, recordId: form.dataset.record,
      kind, record, changeReason: value(form, "changeReason"), expectedScopeSha256: expertReview.detail.scope.sha256 });
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-expert-scope-row-remove]")) event.target.closest(".expert-scope__detail-row")?.remove();
    const precursor = event.target.closest("[data-expert-precursor-add]");
    if (precursor) precursor.closest(".expert-scope__sublist").querySelector("[data-expert-precursors]").insertAdjacentHTML("beforeend", expertPrecursorRow());
    const outsourced = event.target.closest("[data-expert-outsourced-add]");
    if (outsourced) {
      const form = outsourced.closest("form");
      form.querySelector('[name="outsourcedState"]').value = "LIST";
      form.querySelector("[data-expert-outsourced]").insertAdjacentHTML("beforeend", expertOutsourcedRow());
    }
  });
  document.addEventListener("submit", (event) => {
    const comment = event.target.closest("[data-plan-comment-expert]");
    if (comment) { event.preventDefault(); void expertSubmit(comment, { operation: "comment_plan", projectId: comment.dataset.planCommentExpert, section: "全文", text: comment.elements.text.value.trim() }); }
  });
  document.addEventListener("submit", (event) => {
    const balance = event.target.closest("[data-business-balance-review]");
    if (balance) {
      event.preventDefault();
      void expertSubmit(balance, { operation: "review_business_balance", projectId: balance.dataset.businessBalanceReview,
        balanceKey: balance.dataset.balanceKey, sourceHash: balance.dataset.sourceHash,
        explanationId: balance.dataset.explanationId, decision: event.submitter?.value || "RETURN",
        note: balance.elements.note.value.trim() });
    }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-expert-question-ask], [data-expert-question-close], [data-expert-default-propose], [data-expert-default-review]");
    if (!form) return;
    if (!form) return;
    event.preventDefault();
    if (form.dataset.expertQuestionAsk) return void expertSubmit(form, { operation: "ask_for_material", projectId: form.dataset.expertQuestionAsk,
      materialRequestId: form.elements.materialRequestId.value, question: form.elements.question.value.trim() });
    if (form.dataset.expertQuestionClose) return void expertSubmit(form, { operation: "close_material_question", projectId: form.dataset.project,
      questionId: form.dataset.expertQuestionClose, text: form.elements.text.value.trim() });
    if (form.dataset.expertDefaultPropose) return void expertSubmit(form, { operation: "propose_default_path", projectId: form.dataset.expertDefaultPropose,
      snapshotId: form.dataset.snapshot, estimateSha256: form.dataset.sha, productRecordId: form.dataset.product,
      facilityRecordId: form.dataset.facility, precursorIndex: Number(form.dataset.index), reason: form.elements.reason.value.trim() });
    const decision = event.submitter?.value || "APPROVED";
    if (decision === "RETURNED" && form.elements.note.value.trim().length < 2) return void (form.querySelector(".expert-review-feedback").textContent = "退回时请写明意见。");
    void expertSubmit(form, { operation: "review_default_path", projectId: form.dataset.project, proposalId: form.dataset.expertDefaultReview,
      decision, note: form.elements.note.value.trim(), samePersonReason: form.elements.samePersonReason.value.trim() });
  });
  document.addEventListener("submit", (event) => {
    const invite = event.target.closest(".expert-verifier-invite");
    if (invite) {
      event.preventDefault();
      const button = invite.querySelector('button[type="submit"]');
      const feedback = invite.querySelector(".expert-review-feedback");
      const box = invite.querySelector(".expert-verifier-link");
      button.disabled = true;
      feedback.textContent = "";
      box.replaceChildren();
      void (async () => {
        try {
          const result = await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "issue_verifier_invite",
            projectId: invite.dataset.project, caseId: invite.dataset.case, email: invite.elements.email.value.trim() }) });
          const note = document.createElement("p");
          note.textContent = `请通过已核对的渠道把链接发给 ${result.recipientEmail}；领取后只可访问本次核查。链接于 ${new Date(result.expiresAt).toLocaleString("zh-CN", { hour12: false })} 失效。`;
          const input = document.createElement("input");
          input.readOnly = true;
          input.value = `${window.location.origin}/apps/portal/verifier.html#invite=${encodeURIComponent(result.token)}`;
          input.setAttribute("aria-label", "第三方核查员受限邀请链接");
          const copy = document.createElement("button");
          copy.type = "button"; copy.className = "button button--secondary button--sm"; copy.textContent = "复制链接";
          copy.addEventListener("click", async () => {
            try { await navigator.clipboard.writeText(input.value); toast("已复制邀请链接"); }
            catch { input.select(); toast("请手动复制选中的链接"); }
          });
          box.append(note, input, copy);
        } catch (error) { feedback.textContent = error.message; }
        finally { button.disabled = false; }
      })();
      return;
    }
    const appendixForm = event.target.closest(".plan-appendix-translation-form");
    if (appendixForm) {
      event.preventDefault();
      const button = appendixForm.querySelector('[type="submit"]');
      button.disabled = true;
      void (async () => { try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "update_plan_appendix_translation",
          projectId: appendixForm.dataset.project, key: appendixForm.dataset.key,
          englishTitle: appendixForm.elements.englishTitle.value.trim(), englishText: appendixForm.elements.englishText.value.trim() }) });
        await loadExpertReview();
        document.querySelector('.expert-plan [data-plan-tab="versions"]')?.click();
        toast("附表译文已保存，仍需独立对照复核。");
      } catch (error) { appendixForm.querySelector('[role="status"]').textContent = error.message; button.disabled = false; } })();
      return;
    }
    const translationForm = event.target.closest(".plan-translation-form");
    if (translationForm) {
      event.preventDefault();
      const button = translationForm.querySelector('[type="submit"]');
      button.disabled = true;
      void (async () => { try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "update_plan_translation",
          projectId: translationForm.dataset.project, number: Number(translationForm.dataset.number),
          englishText: translationForm.elements.englishText.value.trim(), englishBasis: translationForm.elements.englishBasis.value.trim() }) });
        await loadExpertReview();
        document.querySelector('.expert-plan [data-plan-tab="versions"]')?.click();
        document.querySelector(`.expert-plan [data-plan-translation-suggest="${translationForm.dataset.number}"]`)?.closest("details")?.setAttribute("open", "");
        toast("本章英文译文已保存，仍需独立对照复核。");
      } catch (error) { translationForm.querySelector('[role="status"]').textContent = error.message; button.disabled = false; } })();
      return;
    }
    const translationReview = event.target.closest(".plan-bilingual-review");
    if (translationReview) {
      event.preventDefault();
      const decision = event.submitter?.value || "APPROVED";
      const buttons = translationReview.querySelectorAll("button");
      buttons.forEach((button) => { button.disabled = true; });
      void (async () => { try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "review_plan_bilingual",
          projectId: translationReview.dataset.project, expectedSha256: translationReview.dataset.sha,
          decision, note: translationReview.elements.note.value.trim() }) });
        await loadExpertReview();
        document.querySelector('.expert-plan [data-plan-tab="versions"]')?.click();
      } catch (error) { translationReview.querySelector('[role="status"]').textContent = error.message;
        buttons.forEach((button) => { button.disabled = false; }); } })();
      return;
    }
    const annexForm = event.target.closest("[data-plan-annex-form]");
    if (annexForm) {
      event.preventDefault();
      const accept = event.submitter?.value === "accept";
      const buttons = annexForm.querySelectorAll('[type="submit"]');
      const tab = annexForm.closest("[data-plan-panel]")?.dataset.planPanel;
      const focus = planFocus(annexForm);
      buttons.forEach((button) => { button.disabled = true; });
      void (async () => { try {
        const field = (name) => annexForm.elements[name]?.value.trim() || "";
        const result = await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "update_plan_annex",
          projectId: annexForm.dataset.planAnnexForm, number: Number(annexForm.dataset.number),
          applicability: field("applicability"),
          ...(annexForm.elements.chineseText ? { chineseText: field("chineseText") } : { englishText: field("englishText") }),
          basis: field("basis"),
          evidence: field("evidence"), diagramEvidenceId: field("diagramEvidenceId"), accept }) });
        if (accept && !result.accepted) {
          await loadExpertReview();
          restorePlanFocus(focus);
          const currentDialog = document.querySelector(`.expert-plan [data-plan-annex-dialog="${annexForm.dataset.number}"]`);
          currentDialog?.showModal();
          const feedback = currentDialog?.querySelector('[role="status"]');
          if (!feedback) return;
          feedback.textContent = `已保存为待核稿；还需：${result.blockers.join("；") || "请核对本章缺项"}`;
          return;
        }
        annexForm.closest("dialog")?.close();
        await loadExpertReview();
        document.querySelector(`.expert-plan [data-plan-tab="${tab}"]`)?.click();
        restorePlanFocus(focus);
        toast(result.accepted ? "本章已采用并认可；关联明细已一并确认。" : "本章待核稿已保存，可继续核对原件或修改。");
      } catch (error) { annexForm.querySelector('[role="status"]').textContent = error.message;
        buttons.forEach((button) => { button.disabled = false; }); } })();
      return;
    }
    const ledgerForm = event.target.closest("[data-plan-ledger-form]");
    if (ledgerForm) {
      event.preventDefault();
      const button = ledgerForm.querySelector('[type="submit"]');
      const focus = planFocus(ledgerForm);
      button.disabled = true;
      void (async () => { try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "update_plan_ledger",
          projectId: ledgerForm.dataset.planLedgerForm, key: ledgerForm.dataset.key,
          fields: ledgerForm.elements.fields.value }) });
        ledgerForm.closest("dialog")?.close();
        await loadExpertReview();
        restorePlanFocus(focus);
        toast("台账字段已保存；请核对关联的数据来源与方法，完整内容可随整份计划提交。");
      } catch (error) { ledgerForm.querySelector('[role="status"]').textContent = error.message; button.disabled = false; } })();
      return;
    }
    const form = event.target.closest(".expert-verify-open, .expert-finding-add, .expert-verify-close, .expert-factor, .expert-plan-review");
    if (!form) return;
    event.preventDefault();
    const projectId = form.dataset.project;
    const field = (name) => form.elements[name].value.trim();
    if (form.matches(".expert-factor")) void expertSubmit(form, { operation: "propose_fuel_factor", projectId, dataItemCode: form.dataset.item, ncv: field("ncv"), ef: field("ef"), source: field("source") },
      "提交这一排放因子供复核？复核通过后客户须重新锁定快照并测算。");
    if (form.matches(".expert-plan-review")) {
      event.preventDefault();
      void expertSubmit(form, { operation: "review_plan", projectId, planId: form.dataset.plan, expectedSha256: form.dataset.sha,
        decision: event.submitter?.value || "APPROVED", note: field("note") });
    }
    if (form.matches(".expert-verify-open")) void expertSubmit(form, { operation: "open_verification", projectId, verifier: field("verifier") }, "发起第三方核查？之后客户可以看到核查发现并回复。");
    if (form.matches(".expert-finding-add")) void expertSubmit(form, { operation: "add_finding", projectId, ref: field("ref"), severity: field("severity"), bindingId: field("bindingId") || null, text: field("text") });
    if (form.matches(".expert-verify-close")) void expertSubmit(form, { operation: "close_verification", projectId, conclusion: field("conclusion"), reportRef: field("reportRef"), reportDate: field("reportDate") }, "记录核查结论并结束本次核查？结束后不能再录入发现。");
  });
  document.addEventListener("click", async (event) => {
    const appendixAdopt = event.target.closest("[data-plan-appendix-adopt]");
    if (appendixAdopt) {
      const form = appendixAdopt.closest(".plan-appendix-translation-form");
      const suggestion = expertReview.detail?.monitoringPlan?.bilingual?.suggestions?.appendices?.[form.dataset.key];
      if (suggestion) {
        form.elements.englishTitle.value = suggestion.englishTitle;
        form.elements.englishText.value = suggestion.englishText;
        form.querySelector('[role="status"]').textContent = "候选已放入编辑区；请对照中文和原件核改后保存。";
      }
      return;
    }
    const appendixSuggest = event.target.closest("[data-plan-appendix-suggest]");
    if (appendixSuggest) {
      const form = appendixSuggest.closest(".plan-appendix-translation-form");
      const key = form.dataset.key;
      appendixSuggest.disabled = true;
      try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "suggest_plan_appendix_translation",
          projectId: form.dataset.project, key }) });
        await loadExpertReview();
        document.querySelector('.expert-plan [data-plan-tab="versions"]')?.click();
        const row = [...document.querySelectorAll("[data-plan-appendix-row]")].find((item) => item.dataset.planAppendixRow === key);
        if (row) { row.closest(".plan-appendix-group").open = true; row.open = true;
          row.querySelector(".plan-translation-dialog")?.showModal(); }
        toast("附表英文候选已生成，请核改并保存。");
      } catch (error) { form.querySelector('[role="status"]').textContent = error.message; appendixSuggest.disabled = false; }
      return;
    }
    const diagramConfirm = event.target.closest("[data-plan-diagram-confirm]");
    if (diagramConfirm) {
      const box = diagramConfirm.closest("[data-plan-diagram-upload]");
      const preview = box.querySelector("[data-plan-diagram-preview]");
      const feedback = box.querySelector("[data-plan-diagram-feedback]");
      const plan = expertReview.detail?.monitoringPlan?.latest;
      if (plan?.processFlowDraft?.some((route) => route.proposal || !route.steps?.length)) {
        feedback.textContent = "请先完成企业与专家对候选工序的核实，并更新已确认年度范围。";
        return;
      }
      let confirmedImage;
      try { confirmedImage = planDiagramCandidate(plan?.processFlowDraft, plan?.revision, true); }
      catch (error) { feedback.textContent = error.message; return; }
      const base64 = confirmedImage?.split(",", 2)[1];
      if (!base64 || Math.floor(base64.length * 3 / 4) > 3145728) {
        feedback.textContent = "生成的图件不可用或超过 3 MiB，请先核对年度范围。"; return;
      }
      diagramConfirm.disabled = true;
      try {
        const extension = confirmedImage.startsWith("data:image/jpeg") ? "jpg" : "png";
        await expertEvidenceApi({ projectId: box.dataset.planDiagramUpload, materialRequestId: box.dataset.materialRequest,
          filename: `CBAM-工艺边界示意图-v${plan.revision}.${extension}`, base64, declaredDocumentType: "OTHER" });
        preview.src = confirmedImage;
        feedback.textContent = "图样已确认并保存，等待安全检查。通过后刷新本章，选择图件并保存正文，再通读认可。";
        toast("图样候选已保存，等待安全检查。");
      } catch (error) { feedback.textContent = error.message; diagramConfirm.disabled = false; }
      return;
    }
    const appendixOpen = event.target.closest("[data-plan-appendix-open]");
    if (appendixOpen) { appendixOpen.nextElementSibling?.showModal(); return; }
    const appendixClose = event.target.closest("[data-plan-appendix-close]");
    if (appendixClose) { appendixClose.closest("dialog")?.close(); return; }
    const translationAdopt = event.target.closest("[data-plan-translation-adopt]");
    if (translationAdopt) {
      const number = translationAdopt.dataset.planTranslationAdopt;
      const suggestion = expertReview.detail?.monitoringPlan?.bilingual?.suggestions?.[number];
      const form = translationAdopt.closest("details")?.querySelector(".plan-translation-form");
      if (suggestion && form) { form.elements.englishText.value = suggestion.englishText; form.elements.englishBasis.value = suggestion.englishBasis;
        form.querySelector('[role="status"]').textContent = "候选已放入编辑区；请核对后保存本章。"; }
      return;
    }
    const translationSuggest = event.target.closest("[data-plan-translation-suggest]");
    if (translationSuggest) {
      translationSuggest.disabled = true;
      const feedback = translationSuggest.closest(".plan-translation-candidate")?.querySelector('[role="status"]');
      try { await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "suggest_plan_translation",
        projectId: translationSuggest.dataset.project, number: Number(translationSuggest.dataset.planTranslationSuggest) }) });
        await loadExpertReview(); document.querySelector('.expert-plan [data-plan-tab="versions"]')?.click();
        document.querySelector(`.expert-plan [data-plan-translation-suggest="${translationSuggest.dataset.planTranslationSuggest}"]`)?.closest("details")?.setAttribute("open", "");
        toast("英文候选已生成，请逐句核对并保存。");
      } catch (error) { if (feedback) feedback.textContent = error.message; translationSuggest.disabled = false; }
      return;
    }
    const bilingualStart = event.target.closest("[data-plan-bilingual-start]");
    const bilingualSubmit = event.target.closest("[data-plan-bilingual-submit]");
    if (bilingualStart || bilingualSubmit) {
      const button = bilingualStart || bilingualSubmit;
      button.disabled = true;
      try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: bilingualStart ? "start_plan_bilingual" : "submit_plan_bilingual",
          projectId: button.dataset.planBilingualStart || button.dataset.planBilingualSubmit }) });
        await loadExpertReview();
        document.querySelector('.expert-plan [data-plan-tab="versions"]')?.click();
      } catch (error) { toast(error.message); button.disabled = false; }
      return;
    }
    const bilingualFile = event.target.closest("[data-expert-plan-bilingual], [data-expert-plan-english]");
    if (bilingualFile) {
      const english = Boolean(bilingualFile.dataset.expertPlanEnglish);
      bilingualFile.disabled = true;
      try {
        await downloadFile(`/api/portal-workspace?as=expert&export=monitoring_plan&format=${english ? "english" : "bilingual"}&projectId=${encodeURIComponent(bilingualFile.dataset.expertPlanEnglish || bilingualFile.dataset.expertPlanBilingual)}`,
          LuminoAuthStore.getItem("lumino-staff-session-token"), english ? "CBAM Monitoring Plan EN.docx" : "CBAM Monitoring Plan ZH-EN.docx");
      } catch (error) { toast(error.message); } finally { bilingualFile.disabled = false; }
      return;
    }
    const resetTemplate = event.target.closest("[data-plan-template-reset]");
    if (resetTemplate) {
      const editor = resetTemplate.closest("form")?.querySelector('[name="chineseText"], [name="englishText"]');
      if (editor?.dataset.planTemplateText) { editor.value = editor.dataset.planTemplateText; editor.focus(); }
      return;
    }
    const discardCandidate = event.target.closest("[data-plan-candidate-discard]");
    if (discardCandidate) {
      const form = discardCandidate.closest("[data-plan-annex-form]");
      const panel = discardCandidate.closest(".plan-candidate-quality");
      const feedback = panel.querySelector('[role="status"]');
      const reason = panel.querySelector("[data-plan-quality-reason]").value;
      const detail = panel.querySelector("[data-plan-quality-detail]").value.trim();
      if (!reason || detail.length < 10) { feedback.textContent = "请选择偏差类型，并用至少 10 字说明具体差异。"; return; }
      discardCandidate.disabled = true;
      const focus = planFocus(form);
      try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "review_plan_agent_job",
          projectId: form.dataset.planAnnexForm, jobId: discardCandidate.dataset.planCandidateDiscard,
          decision: "DISCARDED", note: `${reason}：${detail}` }) });
        await loadExpertReview();
        restorePlanFocus(focus);
        toast("已记录偏差并舍弃该 Agent 候选；可改用范围模板，或先请企业补充事实。");
      } catch (error) { feedback.textContent = error.message; discardCandidate.disabled = false; }
      return;
    }
    const openStructured = event.target.closest("[data-plan-structured-open]");
    if (openStructured) {
      openStructured.closest(".expert-plan")?.querySelector(`[data-plan-structured-dialog="${openStructured.dataset.planStructuredOpen}"]`)?.showModal();
      return;
    }
    const closeStructured = event.target.closest("[data-plan-structured-close]");
    if (closeStructured) {
      closeStructured.closest("dialog")?.close();
      return;
    }
    const openAnnex = event.target.closest("[data-plan-annex-open]");
    if (openAnnex) {
      const dialog = openAnnex.closest(".plan-annex-row")?.querySelector("[data-plan-annex-dialog]");
      dialog?.showModal(); preparePlanDiagram(dialog);
      return;
    }
    const closeAnnex = event.target.closest("[data-plan-annex-close]");
    if (closeAnnex) {
      closeAnnex.closest("dialog")?.close();
      return;
    }
    const linkCandidate = event.target.closest("[data-plan-candidate-link]");
    if (linkCandidate) {
      const dialog = linkCandidate.closest("[data-plan-candidate-dialog]");
      const focus = planFocus(linkCandidate);
      const selected = dialog.dataset.planSelectedIndex;
      const candidateIds = [...dialog.querySelectorAll("[data-plan-candidate-id]:checked")].map((input) => input.dataset.planCandidateId);
      linkCandidate.disabled = true;
      try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "link_plan_paragraph",
          projectId: dialog.dataset.project, number: Number(dialog.dataset.planCandidateDialog),
          paragraphIndex: Number(selected), candidateIds }) });
        dialog.close();
        await loadExpertReview();
        restorePlanFocus(focus);
        toast(`已将 ${candidateIds.length} 条线索关联本段；修改正文或来源后须重新核对。`);
      } catch (error) { toast(error.message); linkCandidate.disabled = false; }
      return;
    }
    const editCandidate = event.target.closest("[data-plan-candidate-edit]");
    if (editCandidate) {
      const row = editCandidate.closest(".plan-annex-row");
      editCandidate.closest("dialog")?.close();
      const dialog = row?.querySelector("[data-plan-annex-dialog]");
      dialog?.showModal(); preparePlanDiagram(dialog);
      return;
    }
    const openLedger = event.target.closest("[data-plan-ledger-open]");
    if (openLedger) { openLedger.closest(".plan-ledger-form")?.querySelector("[data-plan-ledger-dialog]")?.showModal(); return; }
    const closeLedger = event.target.closest("[data-plan-ledger-close]");
    if (closeLedger) { closeLedger.closest("dialog")?.close(); return; }
    const confirmUnit = event.target.closest("[data-plan-confirm-kind]");
    if (confirmUnit) {
      const focus = planFocus(confirmUnit);
      const editor = confirmUnit.closest("[data-plan-annex-form], [data-plan-control], [data-plan-item]");
      if (editor?.dataset.planUnsaved === "true") { toast("本项有未保存的修改，请先保存，再确认。"); return; }
      confirmUnit.disabled = true;
      try {
        await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "confirm_plan_unit",
          projectId: confirmUnit.dataset.project, kind: confirmUnit.dataset.planConfirmKind,
          key: confirmUnit.dataset.planConfirmKey }) });
        await loadExpertReview();
        restorePlanFocus(focus);
        toast("本章及关联明细已认可；后续修改会重新进入待认可状态。");
      } catch (error) { toast(error.message); confirmUnit.disabled = false; }
      return;
    }
    const formalPlan = event.target.closest("[data-expert-plan-formal]");
    if (formalPlan) {
      try {
        formalPlan.disabled = true;
        await downloadFile(`/api/portal-workspace?as=expert&export=monitoring_plan&format=formal&projectId=${encodeURIComponent(formalPlan.dataset.expertPlanFormal)}`,
          LuminoAuthStore.getItem("lumino-staff-session-token"), "CBAM Monitoring Plan.docx");
      } catch (error) { toast(error.message); } finally { formalPlan.disabled = false; }
      return;
    }
    const proposalButton = event.target.closest("[data-plan-control-proposals]");
    if (proposalButton) {
      const facility = proposalButton.closest(".plan-control-facility");
      let filled = 0;
      for (const item of facility.querySelectorAll("[data-plan-control]")) {
        const proposal = JSON.parse(item.dataset.proposal || "{}");
        const original = JSON.parse(item.dataset.original || "{}");
        if (original.reviewed || original.procedure || original.applicability !== "UNDECIDED") continue;
        for (const name of ["procedure", "frequency", "ownerRole", "record"]) {
          const input = item.querySelector(`[name="${name}"]`);
          if (input && !input.value.trim()) input.value = proposal[name] || "";
        }
        filled += 1;
      }
      toast(filled ? `已带入 ${filled} 项待核建议。请核对实际做法和适用性；修改后点击任一“保存本项”可一并保存本设施的改动。` : "本设施没有可带入的空白控制项。");
      return;
    }
    const controlButton = event.target.closest("[data-plan-control-save]");
    if (controlButton) {
      const focus = planFocus(controlButton);
      const row = controlButton.closest("[data-plan-control]");
      const value = (item, name) => item.querySelector(`[name="${name}"]`)?.value ?? "";
      const fields = ["applicability", "procedure", "frequency", "ownerRole", "record", "reason"];
      const changed = [...controlButton.closest(".expert-plan").querySelectorAll("[data-plan-control]")].filter((item) =>
        item === row || fields.some((name) => value(item, name) !== (JSON.parse(item.dataset.original || "{}")[name] ?? "")));
      controlButton.disabled = true;
      try {
        let complete = 0;
        for (const item of changed) {
          const values = Object.fromEntries(fields.map((name) => [name, value(item, name)]));
          const saved = await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "update_plan_control",
            projectId: controlButton.dataset.planControlSave, key: item.dataset.planControl, ...values }) });
          item.dataset.original = JSON.stringify(values);
          item.dataset.planControlReviewed = String(saved.reviewed);
          const chip = item.querySelector(".plan-control__head .status-chip");
          if (chip) {
            chip.textContent = saved.reviewed ? "内容完整 · 待确认" : "待补充与确认";
            chip.classList.add("warn");
          }
          if (saved.reviewed) complete += 1;
        }
        await loadExpertReview();
        restorePlanFocus(focus);
        toast(`已保存 ${changed.length} 项控制内容，其中 ${complete} 项内容完整；完整内容随整份计划提交确认。`);
      } catch (error) { toast(error.message); }
      controlButton.disabled = false;
      return;
    }
    const agentPlan = event.target.closest("[data-expert-agent-plan]");
    if (agentPlan) {
      const panel = agentPlan.closest("[data-expert-agent]");
      expertReview.planTopic = Number(panel.querySelector('[name="agentPlanTopic"]').value);
      return void expertSubmit(panel, { operation: "generate_plan_agent_topic", projectId: agentPlan.dataset.expertAgentPlan,
        topicNumber: expertReview.planTopic });
    }
    const sendPlanQuestions = event.target.closest("[data-plan-verify-send]");
    if (sendPlanQuestions) {
      const panel = sendPlanQuestions.closest(".plan-verification");
      const selected = [...panel.querySelectorAll('[name="planVerificationQuestion"]:checked:not(:disabled)')];
      if (!selected.length) { toast("请先勾选需要企业核实的问题。"); return; }
      sendPlanQuestions.disabled = true;
      const feedback = panel.querySelector(".expert-review-feedback");
      feedback.textContent = `正在发送 ${selected.length} 项核实问题…`;
      try {
        for (const input of selected) {
          await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "ask_for_material",
            projectId: sendPlanQuestions.dataset.planVerifySend, materialRequestId: sendPlanQuestions.dataset.materialRequest,
            question: input.value }) });
          input.disabled = true;
          input.checked = false;
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
        await loadExpertReview();
        toast(`已向企业发送 ${selected.length} 项核实问题；客户可在“我的任务”上传原件并逐项回复。`);
      } catch (error) {
        feedback.textContent = `发送未全部完成：${error.message}。请刷新后查看已发送项。`;
        sendPlanQuestions.disabled = false;
      }
      return;
    }
    const submitDetails = event.target.closest("[data-plan-submit-details]");
    if (submitDetails) {
      const blockers = submitDetails.closest(".plan-submit-panel").querySelector("[data-plan-submit-blockers]");
      blockers.hidden = !blockers.hidden;
      submitDetails.setAttribute("aria-expanded", String(!blockers.hidden));
      if (!blockers.hidden) blockers.focus({ preventScroll: true });
      return;
    }
    const submitChapter = event.target.closest("[data-plan-submit-chapter]");
    if (submitChapter) {
      const shell = submitChapter.closest(".expert-plan");
      const chapter = String(submitChapter.dataset.planSubmitChapter).padStart(2, "0");
      const outlineButton = [...shell.querySelectorAll(".plan-document__outline [data-plan-chapter]")]
        .find((button) => button.dataset.planChapter === chapter);
      shell.querySelector("[data-plan-submit-blockers]").hidden = true;
      shell.querySelector("[data-plan-submit-details]")?.setAttribute("aria-expanded", "false");
      outlineButton?.click();
      outlineButton?.scrollIntoView({ block: "nearest" });
      shell.querySelector(`[data-plan-chapter-row="${chapter}"]`)?.scrollIntoView({ block: "start" });
      return;
    }
    const stageCandidates = event.target.closest("[data-plan-stage-candidates]");
    if (stageCandidates) return void expertSubmit(stageCandidates.closest(".expert-plan"),
      { operation: "stage_plan_candidates", projectId: stageCandidates.dataset.planStageCandidates });
    const allTopicsButton = event.target.closest("[data-plan-agent-all]");
    if (allTopicsButton) {
      allTopicsButton.disabled = true;
      const topicNumbers = (expertReview.detail?.monitoringPlan?.latest?.content?.sections?.find((section) => section.id === "annex")?.items || [])
        .map((item) => item.number).filter((number) => number !== 1);
      let queued = 0;
      try {
        for (const topicNumber of topicNumbers) {
          await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "generate_plan_agent_topic",
            projectId: allTopicsButton.dataset.planAgentAll, topicNumber }) });
          queued += 1;
          allTopicsButton.textContent = `已排队 ${queued}/${topicNumbers.length} 章`;
        }
        await loadExpertReview();
        toast(`已为 ${queued} 章建立或复用候选任务；请等待结果并核对原件。`);
      } catch (error) {
        toast(`已处理 ${queued} 章，其余章节未排队：${error.message}`);
        allTopicsButton.disabled = false;
        allTopicsButton.textContent = "继续生成全部章节候选";
      }
      return;
    }
    const planButton = event.target.closest("[data-plan-draft], [data-plan-withdraw], [data-plan-sources], [data-plan-agent-enqueue], [data-plan-agent-refresh], [data-plan-publish], [data-plan-save]");
    if (planButton) {
      const focus = planFocus(planButton);
      const box = planButton.closest(".expert-plan");
      if (planButton.dataset.planWithdraw) {
        if (typeof window.LuminoConfirmPortalAction !== "function") { toast("确认窗口尚未就绪，请刷新页面重试。"); return; }
        const confirmed = await window.LuminoConfirmPortalAction({ title: "撤回待复核计划并修订？",
          object: `第 ${expertReview.detail?.monitoringPlan?.latest?.revision || "当前"} 版中文计划`,
          impact: "当前提交将停止复核并保留记录；系统复制现有内容建立下一版草稿。修改后需重新提交独立复核。",
          confirmLabel: "撤回并建立草稿", trigger: planButton });
        if (!confirmed) return;
        return void expertSubmit(box, { operation: "withdraw_plan", projectId: planButton.dataset.planWithdraw,
          planId: planButton.dataset.planId, expectedSha256: planButton.dataset.planSha });
      }
      if (planButton.dataset.planDraft) return void expertSubmit(box, { operation: "draft_plan", projectId: planButton.dataset.planDraft });
      if (planButton.dataset.planSources) return void expertSubmit(box, { operation: "prepare_plan_sources", projectId: planButton.dataset.planSources });
      if (planButton.hasAttribute("data-plan-agent-refresh")) return void loadExpertReview();
      if (planButton.dataset.planAgentEnqueue) return void expertSubmit(box, { operation: "generate_plan_agent_topic",
        projectId: planButton.dataset.planAgentEnqueue, topicNumber: expertReview.planTopic });
      // Every edited row is saved, not only the one clicked: a re-render must not drop typed values.
      const projectId = planButton.dataset.planPublish || planButton.dataset.planSave;
      const value = (row, name) => row.querySelector(`[name="${name}"]`)?.value ?? "";
      const edited = [...box.querySelectorAll("[data-plan-item]")].filter((row) => {
        const before = JSON.parse(row.dataset.original || "{}");
        return ["method", "frequency", "owner", "note", "source", "check"].some((name) => value(row, name) !== (before[name] ?? ""));
      });
      const saveEdited = async () => {
        for (const row of edited) await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "update_plan_item", projectId, key: row.dataset.planItem,
          method: value(row, "method"), frequency: value(row, "frequency"), owner: value(row, "owner"), note: value(row, "note"), source: value(row, "source"), check: value(row, "check") }) });
      };
      if (planButton.dataset.planPublish) {
        // Items without an owner are named before publishing; nobody is then asked for them.
        const ownerless = [...box.querySelectorAll("[data-plan-item]")].filter((row) => !value(row, "owner").trim()).map((row) => row.dataset.planTitle).filter(Boolean);
        const warning = ownerless.length ? `${ownerless.length} 项尚未指定负责人（${ownerless.slice(0, 3).join("、")}${ownerless.length > 3 ? "等" : ""}）。` : "";
        if (typeof window.LuminoConfirmPortalAction !== "function") { toast("确认窗口尚未就绪，请刷新页面重试。"); return; }
        const confirmed = await window.LuminoConfirmPortalAction({ title: "提交整份监测计划？",
          object: `第 ${expertReview.detail?.monitoringPlan?.latest?.revision || "当前"} 版中文计划`,
          impact: `${warning}确认后会先保存本页修改，尝试采用符合条件的原件候选，再统一确认完整章节。缺项会阻止提交并显示原因。`,
          confirmLabel: "确认并提交", trigger: planButton, tone: "primary" });
        if (!confirmed) return;
        box.querySelector("[data-plan-submit-feedback]")?.replaceChildren();
        try { await saveEdited(); } catch (error) {
          const feedback = box.querySelector("[data-plan-submit-feedback]");
          if (feedback) { feedback.textContent = `保存本页修改失败：${error.message}`; feedback.focus({ preventScroll: true }); }
          return;
        }
        return void expertSubmit(box, { operation: "publish_plan", projectId });
      }
      try { planButton.disabled = true; await saveEdited(); await loadExpertReview(); restorePlanFocus(focus); toast(edited.length ? `已保存 ${edited.length} 行修改。` : "没有需要保存的修改。"); }
      catch (error) { toast(error.message); planButton.disabled = false; }
      return;
    }
    const pack = event.target.closest("[data-expert-package]");
    if (pack) {
      try { await window.LuminoDownloadFile(`/api/portal-workspace?as=expert&export=verification&projectId=${encodeURIComponent(pack.dataset.expertPackage)}`,
        LuminoAuthStore.getItem("lumino-staff-session-token") || "", "CBAM核查资料包.xlsx"); } catch (error) { toast(error.message); }
      return;
    }
    const action = event.target.closest(".expert-verification [data-finding-action]");
    if (action) {
      const finding = action.closest("[data-finding]");
      const text = finding.querySelector("textarea").value.trim();
      const close = action.dataset.findingAction === "close";
      if (text.length < 2) { finding.querySelector(".scope-candidate__feedback").textContent = close ? "请写明核查机构关闭的依据。" : "请填写回复。"; return; }
      await expertSubmit(finding, { operation: close ? "close_finding" : "respond_finding", projectId: finding.dataset.project, findingId: finding.dataset.finding, text },
        close ? "记录核查机构已关闭这条发现？" : null);
      return;
    }
    const factorDecision = event.target.closest("[data-factor-decision]");
    if (factorDecision) {
      const box = factorDecision.closest(".expert-factor-review");
      const decision = factorDecision.dataset.factorDecision;
      const note = box.querySelector('[name="note"]').value.trim();
      if (decision === "RETURNED" && note.length < 2) return toast("退回时请写明意见");
      return void expertSubmit(box, { operation: "review_fuel_factor", projectId: box.dataset.project, proposalId: box.dataset.proposal,
        decision, note, samePersonReason: box.querySelector('[name="samePersonReason"]').value.trim() });
    }
    const prepare = event.target.closest("[data-prepare-estimate]");
    if (prepare) return void expertSubmit(prepare.closest(".expert-decision"), { operation: "prepare_estimate", projectId: prepare.dataset.prepareEstimate,
      snapshotId: prepare.dataset.snapshot, estimateSha256: prepare.dataset.sha }, "确认已核对本页来源和测算，并提交给复核人？");
    const deliverable = event.target.closest("[data-expert-deliverable]");
    if (deliverable) {
      try { await window.LuminoDownloadFile(`/api/portal-workspace?as=expert&export=deliverable&projectId=${encodeURIComponent(deliverable.dataset.expertDeliverable)}`,
        LuminoAuthStore.getItem("lumino-staff-session-token") || "", "CBAM交付包.xlsx"); } catch (error) { toast(error.message); }
      return;
    }
    const pick = event.target.closest("[data-expert-project]");
    if (pick) { const item = expertReview.projects?.find((row) => row.projectId === pick.dataset.expertProject);
      expertReview.selected = item ? `${item.projectId}:${item.assignmentRole}` : null; expertReview.section = "overview"; expertReview.scopeTab = "products"; expertReview.dataSection = "evidence"; await loadExpertReview(); return; }
    const jump = event.target.closest("[data-expert-jump]");
    if (jump) { const target = document.querySelector(jump.dataset.expertJump); if (target) {
      const pane = target.closest("[data-expert-pane]");
      const dataPane = target.closest("[data-expert-data-pane]");
      if (pane) expertReview.section = pane.dataset.expertPane;
      if (dataPane) expertReview.dataSection = dataPane.dataset.expertDataPane;
      renderExpertReviews();
      const visible = document.querySelector(jump.dataset.expertJump);
      if (visible) visible.scrollIntoView({ behavior: "smooth", block: "start" });
    } return; }
    const original = event.target.closest("[data-expert-evidence]");
    if (original) {
      try { await window.LuminoDownloadFile(`/api/portal-evidence?as=expert&evidenceId=${encodeURIComponent(original.dataset.expertEvidence)}`,
        LuminoAuthStore.getItem("lumino-staff-session-token") || "", original.dataset.filename || "原件"); } catch (error) { toast(error.message); }
      return;
    }
    const button = event.target.closest("[data-expert-decision]");
    if (!button) return;
    const form = button.closest("[data-expert-review]");
    const decision = button.dataset.expertDecision;
    const comment = form.elements.comment.value.trim();
    const feedback = form.querySelector(".expert-review-feedback");
    if (decision === "RETURNED" && comment.length < 2) { feedback.textContent = "退回时请写明意见。"; return; }
    // After the approver returned it, signing again needs what was done about it.
    if (form.elements.comment.required && comment.length < 2) { feedback.textContent = "请写明审批退回的处理结果，再签字。"; form.elements.comment.focus(); return; }
    if (!window.confirm(decision === "APPROVED" ? "以你的名义对这一版测算复核通过并签字？" : "以你的名义把这一版测算退回给客户？")) return;
    try {
      form.querySelectorAll("button").forEach((item) => { item.disabled = true; });
      await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "review_estimate", projectId: form.dataset.expertReview, snapshotId: form.dataset.snapshot,
        estimateSha256: form.dataset.sha, decision, comment: comment || null, samePersonReason: form.elements.samePersonReason.value.trim() || null }) });
      await loadExpertReview();
    } catch (error) {
      feedback.textContent = error.code === "CONFLICT" ? "客户已更新快照或测算，或这一版已有结论，请刷新。" : error.message;
      form.querySelectorAll("button").forEach((item) => { item.disabled = false; });
    }
  });

  function renderExpert() {
    state.page = "cbam-reviews";
    expertReview.agentOpen = false;
    return renderExpertReviews();
  }

  // Lumino operations: every customer and annual project, where it stands and who it waits
  // on, opening a new customer with a one-time setup link, and the expert for each project.
  const opsView = { data: null, error: "", link: null, prefill: null };
  async function opsApi(init = {}, query = "") {
    const token = LuminoAuthStore.getItem("lumino-staff-session-token") || "";
    const response = await fetch(`/api/portal-workspace?as=ops${query}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.ok === false) throw Object.assign(new Error(body.error?.message || "请求失败"), { code: body.error?.code });
    return body.data;
  }
  const opsError = (error, meanings) => meanings[error.code] || error.message;
  async function loadOpsCustomers() {
    try { opsView.data = await opsApi(); opsView.error = ""; }
    catch (error) { opsView.error = error.code === "AUTH_REQUIRED" ? "请用 Lumino 运营账号登录。" : error.message; }
    if (state.page === "customers") renderOpsCustomers();
  }
  const opsSetupUrl = (token) => `${window.location.origin}${window.location.pathname}?setup=${encodeURIComponent(token)}`;
  function renderOpsCustomers() {
    const d = opsView.data;
    if (!d) {
      $("#main").innerHTML = `${pageHeader("客户与项目", "客户与项目")}<p class="muted">${safe(opsView.error || "正在读取…")}</p>`;
      if (!opsView.error) void loadOpsCustomers();
      return;
    }
    const experts = d.experts || [];
    const reviewers = d.reviewers || [];
    const activeExperts = experts.filter((item) => item.active);
    const rows = d.customers.flatMap((customer) => customer.projects.length ? customer.projects.map((project) => ({ customer, project })) : [{ customer, project: null }]);
    // Missed dates take priority over idle days; an unassigned project is still urgent.
    const weight = ({ project }) => !project ? 3 : !project.experts.length ? 0 : (project.deadlines?.overdueMaterials || project.deadlines?.overduePacks) ? 1 : project.stage === "DONE" ? 4 : 2;
    rows.sort((a, b) => weight(a) - weight(b) || (b.project?.idleDays ?? 0) - (a.project?.idleDays ?? 0) || a.customer.name.localeCompare(b.customer.name, "zh-CN"));
    const open = rows.filter((row) => row.project && row.project.stage !== "DONE");
    const quiet = open.filter((row) => (row.project.idleDays ?? 0) >= 7).length;
    const unassigned = open.filter((row) => !row.project.experts.length).length;
    const overdue = open.filter((row) => row.project.deadlines?.overdueMaterials || row.project.deadlines?.overduePacks).length;
    const dueSoon = open.filter((row) => row.project.deadlines?.soonMaterials || row.project.deadlines?.soonPacks).length;
    const expertSelect = (project) => {
      const current = project.experts[0]?.userId || "";
      const gone = project.experts.filter((item) => !activeExperts.some((expert) => expert.userId === item.userId));
      return `<select data-ops-expert="${safe(project.projectId)}" aria-label="指派专家"><option value="">未指派</option>${gone.map((item) => `<option value="${safe(item.userId)}" selected>${safe(item.name)}（已停用）</option>`).join("")}
        ${activeExperts.map((item) => `<option value="${safe(item.userId)}" ${item.userId === current ? "selected" : ""}>${safe(item.name)}</option>`).join("")}</select>`;
    };
    const reviewerSelect = (project) => {
      const current = project.reviewers?.[0]?.userId || "";
      return `<select data-ops-reviewer="${safe(project.projectId)}" aria-label="指派复核人"><option value="">未指派</option>${reviewers.filter((item) => item.active || item.userId === current).map((item) =>
        `<option value="${safe(item.userId)}" ${item.userId === current ? "selected" : ""}>${safe(item.name)}${item.active ? "" : "（已停用）"}</option>`).join("")}</select>`;
    };
    const adminCell = (customer) => {
      const pending = customer.admins.filter((item) => item.pending && item.active);
      return pending.length ? pending.map((item) => `<small class="account-pending">管理员 ${safe(item.name)} 未设置密码 · <button class="text-button" type="button" data-ops-admin-link="${safe(item.userId)}" data-tenant="${safe(customer.tenantId)}" data-email="${safe(item.email)}">生成新链接</button></small>`).join("")
        : `<small>${safe(customer.memberCount)} 位成员</small>`;
    };
    const tableRows = rows.map(({ customer, project }) => `<tr class="shared-row">
      <td data-label="企业"><strong>${safe(customer.name)}</strong>${adminCell(customer)}${customer.leadId ? `<small>来自线索 ${safe(customer.leadId)}</small>` : ""}<button class="text-button ops-view-link" type="button" data-ops-view-tenant="${safe(customer.tenantId)}">只读查看 →</button></td>
      <td data-label="年度">${project ? safe(project.year) : "—"}</td>
      <td data-label="阶段">${project ? `<strong>${safe((window.LuminoCbamProgress?.PHASES || []).find((phase) => phase.stages.includes(project.stageId))?.title || "已完成")}</strong><small>${safe(project.stageId)} ${safe(project.stageTitle)}</small>${project.waitingOn && project.waitingOn !== "—" ? `<small>等${/^[A-Za-z]/.test(project.waitingOn) ? " " : ""}${safe(project.waitingOn)}</small>` : ""}` : "<small>客户尚未创建年度项目</small>"}</td>
      <td data-label="专家">${project ? expertSelect(project) : "—"}</td>
      <td data-label="复核人">${project ? reviewerSelect(project) : "—"}</td>
      <td data-label="期限与阻塞">${project ? [
        project.deadlines?.overdueMaterials ? statusChip(`材料逾期 ${safe(project.deadlines.overdueMaterials)} 项`, "danger") : "",
        project.deadlines?.overduePacks ? statusChip(`季度资料包逾期 ${safe(project.deadlines.overduePacks)} 项`, "danger") : "",
        project.deadlines?.soonMaterials || project.deadlines?.soonPacks ? statusChip(`7 天内到期 ${safe((project.deadlines.soonMaterials || 0) + (project.deadlines.soonPacks || 0))} 项`, "warn") : "",
      ].filter(Boolean).join(" ") + (project.blockers?.length ? `<details class="ops-blockers"><summary>查看 ${safe(project.blockers.length)} 项期限与责任</summary><ul>${project.blockers.map((item) => `<li><strong>${safe(item.title)}</strong><span${item.ownerEmail ? ` data-portal-tooltip="${safe(item.ownerEmail)}"` : ""}>${safe(item.dueDate)} · 责任人 ${safe(item.ownerName)}</span><small>影响：${safe(item.blocks)}</small><small>下一步：${safe(item.nextAction)}</small></li>`).join("")}</ul></details>` : "") || "—" : "—"}</td>
      <td data-label="最近动静">${project?.lastActivity ? `${project.idleDays === 0 ? "今天" : `${safe(project.idleDays)} 天前`}${project.idleDays >= 7 && project.stage !== "DONE" ? ` ${statusChip("停滞", "warn")}` : ""}` : "—"}</td></tr>`).join("");
    const link = opsView.link ? `<div class="member-link" role="status"><strong>${safe(opsView.link.title)}</strong><p>把链接发给 ${safe(opsView.link.email)}。只能用一次，${safe(new Date(opsView.link.expiresAt).toLocaleString("zh-CN", { hour12: false }))} 前有效；系统不会代发邮件。</p>
      <div class="member-link__row"><input readonly value="${safe(opsSetupUrl(opsView.link.token))}" aria-label="设置密码链接" data-ops-link-input><button class="button button--secondary button--sm" type="button" data-ops-copy>复制链接</button></div></div>` : "";
    const expertRows = experts.map((item) => `<li><span>${safe(item.name)} · ${safe(item.email)}</span>${statusChip(item.active ? "在用" : "已停用", item.active ? "ok" : "muted")}
      ${d.canManageStaff ? `<button class="text-button" type="button" data-ops-staff="${safe(item.userId)}" data-active="${item.active ? "0" : "1"}" data-name="${safe(item.name)}">${item.active ? "停用账号" : "恢复"}</button>` : ""}</li>`).join("");
    $("#main").innerHTML = `<div class="list-page-shell" data-template="T2">
      ${pageHeader("LUMINO 运营", "客户与项目", '<p class="head-note">阶段按客户已保存的内容推算；详细进度以客户页面为准。</p>')}
      <div class="metric-line"><div><span>客户</span><strong>${safe(d.customers.length)}</strong><small>家</small></div><div><span>进行中项目</span><strong>${safe(open.length)}</strong><small>个</small></div>
        <div><span>已逾期项目</span><strong>${safe(overdue)}</strong><small>个</small></div><div><span>7 天内到期</span><strong>${safe(dueSoon)}</strong><small>个</small></div>
        <div><span>未指派专家</span><strong>${safe(unassigned)}</strong><small>个</small></div><div><span>7 天无动静</span><strong>${safe(quiet)}</strong><small>个</small></div></div>
      ${link}
      <section class="ds-table shared-list account-list" aria-label="客户与项目"><table><thead><tr><th>企业</th><th>年度</th><th>阶段</th><th>制备专家</th><th>复核人</th><th>期限与阻塞</th><th>最近动静</th></tr></thead>
        <tbody>${tableRows || `<tr class="shared-empty-row"><td colspan="7">还没有客户。在下面开通第一家。</td></tr>`}</tbody></table></section>
      <section class="ds-card customer-portal__panel" id="opsCreateCustomer"><h2>开通新客户</h2><p>填写企业全称和管理员。系统生成一次性设置密码链接（72 小时有效），由你发给管理员；管理员登录后自己创建年度项目、邀请成员。</p>
        ${opsView.prefill ? `<p class="ops-from-lead">来自线索 ${safe(opsView.prefill.leadId)}：已按线索填好，请核对企业全称（以营业执照为准）。开通后线索自动标为已转化${opsView.prefill.cnCode ? `，建项目时预选 CN ${safe(opsView.prefill.cnCode)}` : ""}。 <button class="text-button" type="button" data-ops-clear-lead>不用这条线索</button></p>` : ""}
        <form class="account-form" data-ops-create>${opsView.prefill ? `<input type="hidden" name="leadId" value="${safe(opsView.prefill.leadId)}">` : ""}<label>企业全称<input name="tenantName" maxlength="120" required value="${safe(opsView.prefill?.company || "")}"></label><label>管理员姓名<input name="adminName" maxlength="60" required value="${safe(opsView.prefill?.name || "")}"></label>
          <label>管理员邮箱<input name="adminEmail" type="email" maxlength="254" required value="${safe(opsView.prefill?.email || "")}"></label><div class="customer-portal__form-actions"><button class="button button--primary" type="submit">开通并生成链接</button></div></form>
        <p class="ops-feedback" role="status"></p></section>
      <section class="ds-card customer-portal__panel"><h2>专家</h2><ul class="ops-experts">${expertRows || "<li>还没有专家账号。</li>"}</ul>
        <p class="muted">${d.canManageStaff ? "停用后专家立即退出、不能再登录；其负责的项目请在上表改派。" : "停用专家账号由 Lumino 管理员操作。"}</p></section></div>`;
  }
  // From a lead to the customer form, filled in from what the lead said.
  document.addEventListener("click", (event) => {
    const open = event.target.closest("[data-lead-open-customer]");
    if (open) {
      const lead = (state.publicLeads || []).find((item) => item.id === open.dataset.leadOpenCustomer);
      if (!lead) return;
      opsView.prefill = { leadId: lead.id, company: lead.company, name: lead.name, email: lead.email, cnCode: lead.context?.cnCode || null };
      state.page = "customers";
      render();
      window.setTimeout(() => document.getElementById("opsCreateCustomer")?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
      return;
    }
    if (event.target.closest("[data-ops-clear-lead]")) { opsView.prefill = null; renderOpsCustomers(); }
  });
  document.addEventListener("change", async (event) => {
    const select = event.target.closest("[data-ops-expert], [data-ops-reviewer]");
    if (!select) return;
    const isReviewer = Boolean(select.dataset.opsReviewer);
    const name = select.selectedOptions[0]?.textContent || "";
    if (!select.value && !window.confirm(`撤销这个项目的${isReviewer ? "复核人" : "制备专家"}？撤销后该员工看不到此项目。`)) return renderOpsCustomers();
    select.disabled = true;
    try {
      await opsApi({ method: "PATCH", body: JSON.stringify(isReviewer ? { operation: "set_project_reviewer", projectId: select.dataset.opsReviewer, reviewerUserId: select.value || null }
        : { operation: "set_project_expert", projectId: select.dataset.opsExpert, expertUserId: select.value || null }) });
      toast(select.value ? `已指派 ${name}` : "已撤销专家");
    } catch (error) { toast(opsError(error, { VALIDATION_FAILED: "该专家账号已停用，请选其他专家", RESOURCE_NOT_FOUND: "项目不存在，请刷新" })); }
    await loadOpsCustomers();
  });
  document.addEventListener("click", async (event) => {
    if (event.target.closest("[data-ops-copy]")) {
      const input = document.querySelector("[data-ops-link-input]");
      try { await navigator.clipboard.writeText(input.value); toast("已复制链接"); } catch (_) { input.select(); toast("请手动复制选中的链接"); }
      return;
    }
    const admin = event.target.closest("[data-ops-admin-link]");
    const staff = event.target.closest("[data-ops-staff]");
    if (!admin && !staff) return;
    try {
      if (admin) {
        const result = await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "reissue_admin_link", tenantId: admin.dataset.tenant, userId: admin.dataset.opsAdminLink }) });
        opsView.link = { ...result.link, email: admin.dataset.email, title: "新的设置密码链接已生成，之前的链接作废" };
      } else {
        const active = staff.dataset.active === "1";
        if (!active && !window.confirm(`停用 ${staff.dataset.name} 的账号？对方立即退出、不能再登录。`)) return;
        const result = await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "set_expert_active", userId: staff.dataset.opsStaff, active }) });
        toast(!active && result.openAssignments ? `已停用。还有 ${result.openAssignments} 个项目指派给该专家，请改派。` : active ? "已恢复" : "已停用");
      }
    } catch (error) { toast(opsError(error, { CAPABILITY_FORBIDDEN: "停用员工账号由 Lumino 管理员操作", VALIDATION_FAILED: "不能停用自己", RESOURCE_NOT_FOUND: "没有这个账号，请刷新" })); }
    await loadOpsCustomers();
  });
  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-ops-create]");
    if (!form) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const result = await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "create_customer", ...values }) });
      opsView.link = result.link ? { ...result.link, email: values.adminEmail, title: `已开通 ${values.tenantName}${values.leadId ? `（线索 ${values.leadId} 已标为已转化）` : ""}` } : null;
      opsView.prefill = null;
      if (!result.link) toast(`${values.adminEmail} 已有账号，用原密码登录即可选择新企业`);
      await loadOpsCustomers();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      form.parentElement.querySelector(".ops-feedback").textContent = opsError(error, { REVISION_CONFLICT: values.leadId ? "已有同名企业，或这条线索已开通过。请在上表查找" : "已有同名企业。如是同一家，请在上表找到它", RESOURCE_NOT_FOUND: "线索不存在或已删除", VALIDATION_FAILED: "请填写企业全称、管理员姓名和邮箱；Lumino 员工的邮箱不能作为客户管理员" });
      button.disabled = false;
    }
  });

  // ——— Platform administration (admin role) ———
  const adminView = { staff: null, error: "", link: null };
  const STAFF_ROLE_LABELS = { admin: "管理员", ops: "运营", expert: "CBAM 制备专家", reviewer: "CBAM 复核专家", sales: "商务" };
  async function loadAdminStaff() {
    try { adminView.staff = (await opsApi({ method: "GET" }, "&view=staff")).staff; adminView.error = ""; }
    catch (error) { adminView.error = error.code === "CAPABILITY_FORBIDDEN" ? "只有 Lumino 管理员可以管理员工账号。" : error.message; }
    if (state.page === "admin-staff") renderAdminStaff();
  }
  const roleBoxes = (name, selected = []) => Object.entries(STAFF_ROLE_LABELS).map(([role, label]) => `<label class="admin-role"><input type="checkbox" name="${name}" value="${role}"${selected.includes(role) ? " checked" : ""}> ${label}</label>`).join("");
  function renderAdminStaff() {
    if (!adminView.staff && !adminView.error) void loadAdminStaff();
    const rows = (adminView.staff || []).map((row) => `<tr data-staff-row="${safe(row.userId)}">
        <td><strong>${safe(row.name)}${row.self ? "（你）" : ""}</strong><small>${safe(row.email)}</small></td>
        <td>${row.roles.map((role) => `<span class="status-chip">${safe(STAFF_ROLE_LABELS[role] || role)}</span>`).join(" ")}</td>
        <td>${!row.active ? '<span class="status-chip warn">已停用</span>' : row.pending ? '<span class="status-chip warn">待设置密码</span>' : '<span class="status-chip">正常</span>'}</td>
        <td>${row.lastLogin ? safe(new Date(row.lastLogin).toLocaleString("zh-CN", { hour12: false })) : "从未登录"}</td>
        <td>${row.assignments ? `${safe(row.assignments)} 个项目` : "—"}</td>
        <td class="admin-actions">${row.self ? "" : `<button class="text-button" type="button" data-staff-edit="${safe(row.userId)}">改角色</button>
          ${row.active ? `<button class="text-button" type="button" data-staff-link="${safe(row.userId)}">${row.pending ? "重新生成链接" : "重置密码"}</button>` : ""}
          <button class="text-button" type="button" data-staff-active="${safe(row.userId)}" data-active="${row.active ? "0" : "1"}" data-name="${safe(row.name)}" data-assignments="${safe(row.assignments)}">${row.active ? "停用" : "恢复"}</button>`}</td></tr>
      <tr class="admin-edit" data-staff-editor="${safe(row.userId)}" hidden><td colspan="6"><form data-staff-roles="${safe(row.userId)}"><span>角色：</span>${roleBoxes("roles", row.roles)}<button class="button button--primary button--sm" type="submit">保存角色</button><button class="text-button" type="button" data-staff-edit-cancel>取消</button><span class="ops-feedback" role="status"></span></form></td></tr>`).join("");
    const link = adminView.link ? `<div class="member-link" role="status"><strong>${safe(adminView.link.note)}</strong><p>链接 72 小时内有效，只能用一次。请私下发给本人，不要发到群里。</p>
      <div class="member-link__row"><input readonly value="${safe(opsSetupUrl(adminView.link.token))}" aria-label="设置密码链接" data-ops-link-input><button class="button button--secondary button--sm" type="button" data-ops-copy>复制链接</button></div></div>` : "";
    $("#main").innerHTML = `${pageHeader("LUMINO 平台管理", "员工账号", '<p class="head-note">新员工通过一次性链接自己设置密码。可以给一个人多个角色，登录后在右上角切换。</p>')}
      <div class="admin-page">
      ${link}
      <section class="panel"><div class="panel-head"><div><h2>员工</h2><small>停用后立即退出登录；去掉某个角色也会让他重新登录。</small></div></div>
        ${adminView.error ? `<p class="workbench-quiet">${safe(adminView.error)}</p>` : `<table class="data-table admin-table"><thead><tr><th>员工</th><th>角色</th><th>状态</th><th>最近登录</th><th>负责的项目</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6">读取中…</td></tr>'}</tbody></table>`}</section>
      <section class="panel admin-create"><div class="panel-head"><div><h2>新增员工</h2><small>员工邮箱用公司域名（luminoyou.com）。生成链接后由你发给本人。</small></div></div>
        <form class="admin-form" data-staff-create>
          <label>姓名<input name="name" maxlength="60" required></label>
          <label>工作邮箱<input name="email" type="email" maxlength="254" required placeholder="name@luminoyou.com"></label>
          <fieldset><legend>角色</legend>${roleBoxes("roles", ["ops"])}</fieldset>
          <div><button class="button button--primary" type="submit">新增并生成链接</button></div>
          <p class="ops-feedback" role="status"></p></form></section>
      </div>`;
  }
  const staffError = (error) => ({ CONFLICT: "这个员工账号已存在", VALIDATION_FAILED: error.message, CAPABILITY_FORBIDDEN: "只有 Lumino 管理员可以操作" })[error.code] || error.message;
  document.addEventListener("submit", async (event) => {
    const create = event.target.closest("[data-staff-create]");
    const roles = event.target.closest("[data-staff-roles]");
    if (!create && !roles) return;
    event.preventDefault();
    const form = create || roles;
    const feedback = form.querySelector(".ops-feedback");
    const picked = [...form.querySelectorAll('input[name="roles"]:checked')].map((input) => input.value);
    if (!picked.length) { feedback.textContent = "请至少选择一个角色。"; return; }
    try {
      if (create) {
        const name = form.elements.name.value.trim(); const email = form.elements.email.value.trim();
        if (!window.confirm(`新增员工 ${name}（${email}），角色：${picked.map((role) => STAFF_ROLE_LABELS[role]).join("、")}？`)) return;
        const result = await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "create_staff", name, email, roles: picked }) });
        adminView.link = { token: result.link.token, note: `已新增 ${name}。把下面的链接发给本人设置密码` };
      } else {
        await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "set_staff_roles", userId: roles.dataset.staffRoles, roles: picked }) });
        toast("角色已更新；他需要重新登录。");
      }
      adminView.staff = null; await loadAdminStaff(); window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) { feedback.textContent = staffError(error); }
  });
  document.addEventListener("click", async (event) => {
    if (state.page !== "admin-staff") return;
    const edit = event.target.closest("[data-staff-edit]");
    if (edit) { const row = document.querySelector(`[data-staff-editor="${edit.dataset.staffEdit}"]`); if (row) row.hidden = !row.hidden; return; }
    if (event.target.closest("[data-staff-edit-cancel]")) { event.target.closest("tr").hidden = true; return; }
    const linkButton = event.target.closest("[data-staff-link]");
    if (linkButton) {
      if (!window.confirm("生成新的一次性链接？之前发出的链接会失效；重置密码后他需要用新密码登录。")) return;
      try { const result = await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "reissue_staff_link", userId: linkButton.dataset.staffLink }) }); adminView.link = { token: result.link.token, note: "新的链接已生成，发给本人" }; renderAdminStaff(); window.scrollTo({ top: 0, behavior: "smooth" }); }
      catch (error) { toast(staffError(error)); }
      return;
    }
    const activeButton = event.target.closest("[data-staff-active]");
    if (activeButton) {
      const on = activeButton.dataset.active === "1";
      const open = Number(activeButton.dataset.assignments || 0);
      if (!window.confirm(on ? `恢复 ${activeButton.dataset.name} 的账号？` : `停用 ${activeButton.dataset.name}？停用后立即退出登录。${open ? `他还负责 ${open} 个项目，请到“客户与项目”改派专家。` : ""}`)) return;
      try { await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "set_staff_active", userId: activeButton.dataset.staffActive, active: on }) }); adminView.staff = null; await loadAdminStaff(); }
      catch (error) { toast(staffError(error)); }
    }
  });

  // The switch is the page setting; the server allowlist can keep the Agent reading anyway.
  const agentReadingNote = (enabled, reading) => !reading ? ""
    : reading.serverOff ? (enabled ? "服务器未启用读资料，开关暂不生效" : "")
    : reading.allowlisted ? (enabled ? "也在服务器名单内：关掉开关后仍会读资料" : "按服务器名单仍在读资料：关掉开关不会停止")
    : "";
  const agentReadingLabel = (enabled, reading) => reading?.serverOff ? "未生效（服务器未启用）"
    : reading?.effective ? (enabled ? "已开启" : "开启（服务器名单）") : "关闭";
  // Enterprises: suspend or restore, the Agent switch, a new administrator.
  async function loadAdminTenants() {
    try { adminView.tenants = (await opsApi({ method: "GET" }, "&view=tenants")).tenants; adminView.tenantsError = ""; }
    catch (error) { adminView.tenantsError = error.code === "CAPABILITY_FORBIDDEN" ? "只有 Lumino 管理员可以管理企业。" : error.message; }
    if (state.page === "admin-tenants") renderAdminTenants();
  }
  function renderAdminTenants() {
    if (!adminView.tenants && !adminView.tenantsError) void loadAdminTenants();
    const rows = (adminView.tenants || []).map((row) => {
      const admins = row.admins.map((item) => `<span class="${item.active ? "" : "muted"}">${safe(item.name)} · ${safe(item.email)}${!item.active ? "（已停用）" : item.pending ? "（待设置密码）" : ""}</span>`).join("<br>") || '<span class="muted">无</span>';
      const activeAdmins = row.admins.filter((item) => item.active);
      return `<tr data-tenant-row="${safe(row.tenantId)}">
        <td><strong>${safe(row.name)}</strong><small>${safe(row.members)} 位成员 · ${safe(row.projects)} 个年度项目</small></td>
        <td class="admin-admins">${admins}</td>
        <td>${row.lastActivity ? safe(new Date(row.lastActivity).toLocaleDateString("zh-CN")) : "—"}</td>
        <td><button class="admin-switch${row.agentEnabled ? " is-on" : ""}" type="button" role="switch" aria-checked="${row.agentEnabled}" data-admin-agent="${safe(row.tenantId)}" data-on="${row.agentEnabled ? "1" : "0"}" data-name="${safe(row.name)}" data-allowlisted="${row.agentReading?.allowlisted ? "1" : "0"}"${row.suspended ? " disabled" : ""}><span></span>页面开关：${row.agentEnabled ? "开" : "关"}</button>
          <small class="admin-switch__state">实际：${safe(agentReadingLabel(row.agentEnabled, row.agentReading))}</small>${agentReadingNote(row.agentEnabled, row.agentReading) ? `<small class="admin-switch__note">${safe(agentReadingNote(row.agentEnabled, row.agentReading))}</small>` : ""}</td>
        <td>${row.suspended ? '<span class="status-chip warn">已停用</span>' : '<span class="status-chip">正常</span>'}</td>
        <td class="admin-actions">${row.suspended ? "" : `<button class="text-button" type="button" data-tenant-admin-edit="${safe(row.tenantId)}">更换管理员</button>`}
          <button class="text-button" type="button" data-tenant-active="${safe(row.tenantId)}" data-active="${row.suspended ? "1" : "0"}" data-name="${safe(row.name)}">${row.suspended ? "恢复" : "停用"}</button></td></tr>
      <tr class="admin-edit" data-tenant-editor="${safe(row.tenantId)}" hidden><td colspan="6"><form data-tenant-admin="${safe(row.tenantId)}">
        <label>新管理员姓名<input name="name" maxlength="60" required></label><label>邮箱<input name="email" type="email" maxlength="254" required></label>
        ${activeAdmins.length ? `<label>同时停用<select name="disableUserId"><option value="">不停用原管理员</option>${activeAdmins.map((item) => `<option value="${safe(item.userId)}">${safe(item.name)}（${safe(item.email)}）</option>`).join("")}</select></label>` : ""}
        <button class="button button--primary button--sm" type="submit">确定</button><button class="text-button" type="button" data-staff-edit-cancel>取消</button><span class="ops-feedback" role="status"></span></form></td></tr>`;
    }).join("");
    const link = adminView.link ? `<div class="member-link" role="status"><strong>${safe(adminView.link.note)}</strong><p>链接 72 小时内有效，只能用一次。请私下发给本人，不要发到群里。</p>
      <div class="member-link__row"><input readonly value="${safe(opsSetupUrl(adminView.link.token))}" aria-label="设置密码链接" data-ops-link-input><button class="button button--secondary button--sm" type="button" data-ops-copy>复制链接</button></div></div>` : "";
    $("#main").innerHTML = `${pageHeader("LUMINO 平台管理", "企业管理", '<p class="head-note">停用企业后，企业所有成员立即退出且不能登录，数据保留，可随时恢复。Agent 开关决定是否用模型读取该企业的资料（服务器总开关也须开启）。</p>')}
      <div class="admin-page">${link}
      <section class="panel"><div class="panel-head"><div><h2>客户企业</h2><small>新开通客户在“客户与项目”页操作。</small></div></div>
        ${adminView.tenantsError ? `<p class="workbench-quiet">${safe(adminView.tenantsError)}</p>` : `<table class="data-table admin-table"><thead><tr><th>企业</th><th>企业管理员</th><th>最近动静</th><th>Agent 读资料</th><th>状态</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="6">读取中…</td></tr>'}</tbody></table>`}</section></div>`;
  }
  const tenantError = (error) => ({ VALIDATION_FAILED: error.message, RESOURCE_NOT_FOUND: error.message, CAPABILITY_FORBIDDEN: "只有 Lumino 管理员可以操作" })[error.code] || error.message;
  document.addEventListener("click", async (event) => {
    if (state.page !== "admin-tenants") return;
    const edit = event.target.closest("[data-tenant-admin-edit]");
    if (edit) { const row = document.querySelector(`[data-tenant-editor="${edit.dataset.tenantAdminEdit}"]`); if (row) row.hidden = !row.hidden; return; }
    if (event.target.closest("[data-staff-edit-cancel]")) { event.target.closest("tr").hidden = true; return; }
    const agent = event.target.closest("[data-admin-agent]");
    if (agent) {
      const on = agent.dataset.on !== "1";
      if (!window.confirm(on ? `为 ${agent.dataset.name} 开启 Agent？开启后，该企业上传的资料文字会发给模型服务商读取，Agent 回答开放问题时也会把该企业的进度与测算摘要发给模型。请确认已取得客户同意、模型数据条款已确认。` : agent.dataset.allowlisted === "1" ? `关闭 ${agent.dataset.name} 的页面开关？该企业在服务器名单内，Agent 仍会读资料；要停止读取，需同时从服务器名单移除。` : `关闭 ${agent.dataset.name} 的 Agent？之后的资料需要手工录入数值。`)) return;
      try { await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "set_tenant_agent", tenantId: agent.dataset.adminAgent, enabled: on }) }); adminView.tenants = null; await loadAdminTenants(); }
      catch (error) { toast(tenantError(error)); }
      return;
    }
    const active = event.target.closest("[data-tenant-active]");
    if (active) {
      const on = active.dataset.active === "1";
      if (!window.confirm(on ? `恢复 ${active.dataset.name}？企业成员可以重新登录。` : `停用 ${active.dataset.name}？企业所有成员立即退出且不能登录，数据保留。`)) return;
      try { await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "set_tenant_active", tenantId: active.dataset.tenantActive, active: on }) }); adminView.tenants = null; await loadAdminTenants(); }
      catch (error) { toast(tenantError(error)); }
    }
  });
  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-tenant-admin]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector(".ops-feedback");
    const name = form.elements.name.value.trim(); const email = form.elements.email.value.trim();
    const disableUserId = form.elements.disableUserId?.value || null;
    if (!window.confirm(`设 ${name}（${email}）为企业管理员${disableUserId ? "，并停用原管理员" : ""}？`)) return;
    try {
      const result = await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "replace_tenant_admin", tenantId: form.dataset.tenantAdmin, name, email, disableUserId }) });
      adminView.link = result.link ? { token: result.link.token, note: `${name} 已设为企业管理员。把下面的链接发给本人设置密码` } : null;
      if (!result.link) toast(`${email} 已有账号，用原密码登录即可`);
      adminView.tenants = null; await loadAdminTenants(); window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) { feedback.textContent = tenantError(error); }
  });

  // ——— Read-only look at one enterprise (operations and administrators), and the operations log ———
  const ACTION_LABELS = {
    "staff.login": "员工登录", "portal.login": "客户登录", "staff.provision": "开通员工（命令行）", "portal.account.provision": "开通账号（命令行）",
    "portal.evidence.reserve": "上传文件", "portal.evidence.stored": "文件已保存", "portal.evidence.scan": "安全检查", "portal.evidence.scan.retry": "重新安全检查", "portal.evidence.parse": "解析文件",
    "portal.evidence.extract": "Agent 读取", "portal.evidence.file": "归类文件", "portal.evidence.void": "作废文件", "portal.evidence.download": "下载原件", "portal.evidence.declare_type": "声明资料类型",
    "expert.evidence.download": "专家打开原件", "portal.candidate.confirm": "确认数值", "portal.candidate.enter": "补录数值", "portal.cbam.binding.confirm": "数值选入本年度",
    "portal.cbam.snapshot.create": "锁定快照", "portal.cbam.estimate.create": "内部测算", "portal.cbam.review.approve": "专家复核签字", "portal.cbam.review.return": "专家退回",
    "portal.cbam.fuel_factor.approve": "确定排放因子", "portal.cbam.deliverable.approve": "批准交付包", "portal.cbam.deliverable.return": "审批人退回交付包", "portal.cbam.deliverable.dispatch": "记录发给进口商", "portal.cbam.deliverable.download": "下载交付包",
    "portal.material_request.draft.create": "建立材料计划", "portal.monitoring_plan.draft": "起草监测计划", "portal.monitoring_plan.edit": "修改监测计划", "portal.monitoring_plan.publish": "发布监测计划", "portal.monitoring_plan.sign": "签收监测计划",
    "portal.project.create": "建立年度项目", "portal.project.record.create": "登记产品或设施", "portal.project.record.update": "修改产品或设施", "portal.scope.candidate.accept": "采用 Agent 候选", "portal.scope.confirm": "确认年度范围",
    "portal.verification.open": "发起核查", "portal.verification.close": "记录核查结论", "portal.member.password_set": "设置密码", "portal.member.invite": "邀请成员",
    "portal.service.assign": "指派专家", "portal.service.revoke": "撤销专家", "portal.tenant.rename": "修改企业名称", "portal.precursor.suggest": "前体推算",
    "lead.create": "新线索", "lead.patch": "处理线索", "ops.customer.create": "开通客户", "ops.customer.admin_link": "生成管理员链接", "ops.tenant.view": "Lumino 只读查看", "ops.job.retry": "重试后台任务",
    "admin.staff.create": "新增员工", "admin.staff.roles": "修改员工角色", "admin.staff.disable": "停用员工", "admin.staff.enable": "恢复员工", "admin.staff.link": "生成员工链接",
    "admin.tenant.suspend": "停用企业", "admin.tenant.restore": "恢复企业", "admin.tenant.agent_on": "开启 Agent", "admin.tenant.agent_off": "关闭 Agent", "admin.tenant.admin_replace": "更换企业管理员",
  };
  const actionLabel = (code) => ACTION_LABELS[code] || code;
  const activityRows = (events, withTenant) => events.map((item) => `<tr><td>${safe(new Date(item.at).toLocaleString("zh-CN", { hour12: false }))}</td>${withTenant ? `<td>${safe(item.tenant || "—")}</td>` : ""}
    <td>${safe(item.actor)}${item.actorEmail && item.actor !== item.actorEmail ? `<small>${safe(item.actorEmail)}</small>` : ""}</td><td><strong>${safe(actionLabel(item.action))}</strong><small>${safe(item.action)}</small></td>
    <td><small>${safe(Object.entries(item.detail || {}).map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : value}`).join(" · ").slice(0, 160))}</small></td></tr>`).join("");
  const supportView = { tenantId: null, data: null, error: "" };
  async function loadCustomerView() {
    try { supportView.data = await opsApi({ method: "GET" }, `&view=support&tenantId=${encodeURIComponent(supportView.tenantId)}`); supportView.error = ""; }
    catch (error) { supportView.error = error.message; }
    if (state.page === "customer-view") renderCustomerView();
  }
  function renderCustomerView() {
    const d = supportView.data;
    if (!d) {
      $("#main").innerHTML = `${pageHeader("只读查看", "客户企业")}<p class="muted">${safe(supportView.error || "正在读取…")}</p>`;
      if (!supportView.error) void loadCustomerView();
      return;
    }
    const w = d.workspace;
    const project = w.projects?.[0];
    const progress = project && window.LuminoCbamProgress ? window.LuminoCbamProgress.cbamProgress(w, project.id) : null;
    const stateLabel = { DONE: ["已完成", ""], OPEN: ["进行中", "warn"], WAITING: ["等待", "muted"], OFFLINE: ["线下进行", "muted"] };
    const stages = progress ? progress.stages.map((stage) => `<li><span class="mono">${safe(stage.id)}</span><strong>${safe(stage.title)}</strong><small>${safe(stage.summary || "")}</small>${statusChip(...(stateLabel[stage.state] || [stage.state, "muted"]))}</li>`).join("") : "";
    const open = progress ? progress.stages.flatMap((stage) => (stage.tasks || []).map((task) => `<li><span class="mono">${safe(stage.id)}</span>${safe(task.title)}${task.who ? `<small>由 ${safe(task.who)} 处理</small>` : ""}</li>`)).slice(0, 12).join("") : "";
    const roleName = { customer_admin: "企业管理员", customer_owner: "负责人", customer_contrib: "资料员", customer_approver: "审批人" };
    const members = d.members.map((item) => `<tr><td><strong>${safe(item.name)}</strong><small>${safe(item.email)}</small></td><td>${item.roles.map((role) => safe(roleName[role] || role)).join("、")}</td>
      <td>${!item.active ? statusChip("已停用", "muted") : item.pending ? statusChip("待设置密码", "warn") : statusChip("正常")}</td><td>${item.lastLogin ? safe(new Date(item.lastLogin).toLocaleString("zh-CN", { hour12: false })) : "从未登录"}</td></tr>`).join("");
    const files = (w.evidence || []).filter((item) => !project || item.projectId === project.id).slice(0, 30).map((item) => {
      const reading = (w.usage?.extractions || []).find((job) => job.evidenceId === item.id);
      const status = item.status === "VOIDED" ? "已作废" : item.scanStatus !== "CLEAN" ? ({ QUEUED: "等待安全检查", RUNNING: "安全检查中", REJECTED: "安全检查未通过", FAILED: "安全检查失败" }[item.scanStatus] || item.scanStatus)
        : item.parseStatus && item.parseStatus !== "SUCCEEDED" ? ({ QUEUED: "等待解析", RUNNING: "解析中", NEEDS_MANUAL_REVIEW: "需人工处理", FAILED: "解析失败" }[item.parseStatus] || item.parseStatus)
          : reading ? ({ QUEUED: "Agent 读取中", RUNNING: "Agent 读取中", SUCCEEDED: "Agent 已读出", NEEDS_MANUAL_REVIEW: `未读出：${reading.errorCode || ""}`, FAILED: `读取失败：${reading.errorCode || ""}` }[reading.status] || reading.status) : "已解析";
      return `<tr><td>${safe(item.filename)}</td><td>${safe(String(item.createdAt || "").slice(0, 10))}</td><td>${safe(status)}</td></tr>`;
    }).join("");
    $("#main").innerHTML = `${pageHeader("只读查看 · Lumino 支持", d.tenant.name, `<div class="head-actions"><button class="button button--secondary button--sm" type="button" data-ops-view-back>← 返回客户与项目</button></div>`)}
      <p class="support-note">以只读方式查看客户看到的进度与资料状态，不能修改；本次查看已记录在该企业的操作日志里。${d.tenant.suspended ? " 该企业已停用。" : ""} Agent 读资料：${safe(agentReadingLabel(d.tenant.agentEnabled, d.tenant.agentReading))}${agentReadingNote(d.tenant.agentEnabled, d.tenant.agentReading) ? `（${safe(agentReadingNote(d.tenant.agentEnabled, d.tenant.agentReading))}）` : ""}。</p>
      <div class="support-grid">
        <section class="panel expert-panel"><div class="panel-head"><div><h2>${project ? `${safe(project.year)} 年度进度` : "尚未建立年度项目"}</h2><small>${progress?.next ? `下一步：${safe(progress.next.stageId)} ${safe(progress.next.title)}` : project ? "系统内的步骤已完成" : "客户需要先建立年度项目"}</small></div></div>${stages ? `<ul class="annual-stages support-stages">${stages}</ul>` : ""}</section>
        <section class="panel expert-panel"><div class="panel-head"><div><h2>待办</h2><small>客户各角色当前要处理的事</small></div></div>${open ? `<ul class="support-tasks">${open}</ul>` : '<p class="workbench-quiet">现在没有待办。</p>'}</section>
      </div>
      <section class="panel expert-panel"><div class="panel-head"><div><h2>成员</h2></div></div><table class="data-table admin-table"><thead><tr><th>成员</th><th>角色</th><th>状态</th><th>最近登录</th></tr></thead><tbody>${members || '<tr><td colspan="4">无</td></tr>'}</tbody></table></section>
      <section class="panel expert-panel"><div class="panel-head"><div><h2>文件与处理状态</h2><small>最近 30 份</small></div></div><table class="data-table admin-table"><thead><tr><th>文件</th><th>上传</th><th>状态</th></tr></thead><tbody>${files || '<tr><td colspan="3">还没有上传文件</td></tr>'}</tbody></table></section>
      <section class="panel expert-panel"><div class="panel-head"><div><h2>最近操作</h2><small>最近 40 条</small></div></div><table class="data-table admin-table"><thead><tr><th>时间</th><th>人员</th><th>动作</th><th>详情</th></tr></thead><tbody>${activityRows(d.activity, false) || '<tr><td colspan="4">无</td></tr>'}</tbody></table></section>`;
  }
  const auditView = { events: null, error: "", filters: { tenantId: "", actor: "", action: "", from: "", to: "" } };
  async function loadAdminAudit() {
    const q = Object.entries(auditView.filters).filter(([, value]) => value).map(([key, value]) => `&${key}=${encodeURIComponent(value)}`).join("");
    try { auditView.events = (await opsApi({ method: "GET" }, `&view=audit${q}`)).events; auditView.error = ""; if (!adminView.tenants) adminView.tenants = (await opsApi({ method: "GET" }, "&view=tenants")).tenants; }
    catch (error) { auditView.error = error.code === "CAPABILITY_FORBIDDEN" ? "只有 Lumino 管理员可以查看全部操作日志。" : error.message; }
    if (state.page === "admin-audit") renderAdminAudit();
  }
  function renderAdminAudit() {
    if (!auditView.events && !auditView.error) void loadAdminAudit();
    const f = auditView.filters;
    const tenants = (adminView.tenants || []).map((item) => `<option value="${safe(item.tenantId)}"${f.tenantId === item.tenantId ? " selected" : ""}>${safe(item.name)}</option>`).join("");
    $("#main").innerHTML = `${pageHeader("LUMINO 平台管理", "操作日志", '<p class="head-note">平台上每一次确认、下载、开通、停用和查看都记录在这里，不能修改或删除。最多显示 200 条，可按条件筛选。</p>')}
      <div class="admin-page">
      <form class="usage-filters audit-filters" data-audit-filter>
        <label>企业<select name="tenantId"><option value="">全部</option>${tenants}</select></label>
        <label>人员<input name="actor" value="${safe(f.actor)}" placeholder="姓名或邮箱"></label>
        <label>动作<select name="action"><option value="">全部</option>${[["admin.", "平台管理"], ["ops.", "运营"], ["expert.", "专家"], ["portal.evidence", "文件"], ["portal.candidate", "数值"], ["portal.cbam", "测算、复核与交付"], ["portal.monitoring_plan", "监测计划"], ["portal.member", "成员"], ["portal.login", "客户登录"], ["staff.login", "员工登录"], ["lead.", "线索"]].map(([value, label]) => `<option value="${value}"${f.action === value ? " selected" : ""}>${label}</option>`).join("")}</select></label>
        <label>从<input type="date" name="from" value="${safe(f.from)}"></label><label>到<input type="date" name="to" value="${safe(f.to)}"></label>
        <button class="button button--secondary button--sm" type="submit">筛选</button></form>
      <section class="panel">${auditView.error ? `<p class="workbench-quiet">${safe(auditView.error)}</p>` : `<table class="data-table admin-table"><thead><tr><th>时间</th><th>企业</th><th>人员</th><th>动作</th><th>详情</th></tr></thead><tbody>${auditView.events ? activityRows(auditView.events, true) || '<tr><td colspan="5">没有符合条件的记录</td></tr>' : '<tr><td colspan="5">读取中…</td></tr>'}</tbody></table>`}</section></div>`;
  }
  document.addEventListener("click", async (event) => {
    const view = event.target.closest("[data-ops-view-tenant]");
    if (view) { supportView.tenantId = view.dataset.opsViewTenant; supportView.data = null; supportView.error = ""; state.page = "customer-view"; render(); return; }
    if (event.target.closest("[data-ops-view-back]")) { state.page = "customers"; render(); }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-audit-filter]");
    if (!form) return;
    event.preventDefault();
    auditView.filters = Object.fromEntries(["tenantId", "actor", "action", "from", "to"].map((key) => [key, form.elements[key].value.trim()]));
    auditView.events = null; renderAdminAudit();
  });

  // ——— System state: is background work flowing, what failed, retry ———
  const systemView = { data: null, error: "" };
  async function loadAdminSystem() {
    try { systemView.data = await opsApi({ method: "GET" }, "&view=system"); systemView.error = ""; }
    catch (error) { systemView.error = error.message; }
    if (state.page === "admin-system") renderAdminSystem();
  }
  const minutesAgo = (value) => value ? Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000)) : null;
  const ageText = (minutes) => minutes === null ? "—" : minutes < 60 ? `${minutes} 分钟` : minutes < 1440 ? `${Math.round(minutes / 60)} 小时` : `${Math.round(minutes / 1440)} 天`;
  const JOB_STATUS = { CLEAN: "通过", SUCCEEDED: "成功", FAILED: "失败", REJECTED: "未通过（疑似病毒）", NEEDS_MANUAL_REVIEW: "需人工补录", QUEUED: "排队", RUNNING: "进行中" };
  function renderAdminSystem() {
    if (!systemView.data && !systemView.error) void loadAdminSystem();
    const d = systemView.data;
    const cards = d ? Object.entries(d.stages).map(([key, stage]) => {
      const waitMin = minutesAgo(stage.oldestWaiting);
      const stuck = stage.waiting > 0 && waitMin !== null && waitMin >= 10;
      const done = Object.entries(stage.counts).filter(([status]) => !["QUEUED", "RUNNING"].includes(status)).map(([status, n]) => `${JOB_STATUS[status] || status} ${n}`).join(" · ") || "无";
      return `<article class="system-card${stuck ? " is-warn" : ""}"><h3>${safe(stage.label)}</h3>
        <p><strong>${safe(stage.waiting)}</strong> 个等待中${stage.waiting ? `，最早的已等 ${ageText(waitMin)}` : ""}</p>
        <small>近 7 天：${safe(done)}</small><small>最近完成：${stage.lastFinished ? `${ageText(minutesAgo(stage.lastFinished))}前` : "—"}</small>
        ${stuck ? '<p class="system-warn">等待超过 10 分钟：后台处理程序可能停了，请检查服务器上的 Worker。</p>' : ""}</article>`;
    }).join("") : "";
    const problems = d ? Object.entries(d.stages).flatMap(([key, stage]) => stage.problems.map((item) => ({ ...item, key, label: stage.label })))
      .sort((a, b) => String(b.at).localeCompare(String(a.at))).map((item) => `<tr><td>${safe(new Date(item.at).toLocaleString("zh-CN", { hour12: false }))}</td><td>${safe(item.tenant)}</td><td>${safe(item.filename)}</td>
        <td>${safe(item.label)}</td><td>${statusChip(JOB_STATUS[item.status] || item.status, "warn")}<small>${safe(item.errorCode || "")} · 第 ${safe(item.attempts)} 次</small></td>
        <td>${item.status === "FAILED" || (item.key === "parse" && ["IMAGE_NO_TEXT", "SCANNED_PAGE", "PAGE_WITHOUT_TEXT", "OCR_NO_TEXT"].includes(item.errorCode)) ? `<button class="text-button" type="button" data-retry-job="${safe(item.jobId)}" data-stage="${safe(item.key)}">${item.status === "FAILED" ? "重试" : "用文字识别重试"}</button>` : '<small class="muted">由客户补录或重传</small>'}</td></tr>`).join("") : "";
    const outbox = d ? Object.entries(d.outbox).map(([status, n]) => `${({ pending: "待发送", sent: "已发送", failed: "失败", dead: "放弃" })[status] || status} ${n}`).join(" · ") || "无" : "";
    $("#main").innerHTML = `${pageHeader("LUMINO 平台管理", "系统状态", `<div class="head-actions"><button class="button button--secondary button--sm" type="button" data-system-refresh>刷新</button></div>`)}
      <div class="admin-page">
      ${systemView.error ? `<section class="panel"><p class="workbench-quiet">${safe(systemView.error)}</p></section>` : !d ? '<section class="panel"><p class="workbench-quiet">读取中…</p></section>' : `
      <div class="system-cards">${cards}<article class="system-card"><h3>线索通知（企业微信）</h3><p><strong>${safe(d.outbox.pending || 0)}</strong> 条待发送</p><small>近 7 天：${safe(outbox)}</small></article></div>
      <section class="panel"><div class="panel-head"><div><h2>近 7 天未完成的处理</h2><small>“失败”多为模型服务或网络临时问题，可重试；“需人工补录”是资料本身读不出（扫描件、照片等），由客户对照原件补录；“未通过”的文件不会被读取。</small></div></div>
        <table class="data-table admin-table"><thead><tr><th>时间</th><th>企业</th><th>文件</th><th>环节</th><th>结果</th><th></th></tr></thead><tbody>${problems || '<tr><td colspan="6">没有</td></tr>'}</tbody></table></section>
      <p class="expert-note">更新于 ${safe(new Date(d.at).toLocaleString("zh-CN", { hour12: false }))}</p>`}</div>`;
  }
  document.addEventListener("click", async (event) => {
    if (state.page !== "admin-system") return;
    if (event.target.closest("[data-system-refresh]")) { systemView.data = null; renderAdminSystem(); return; }
    const retry = event.target.closest("[data-retry-job]");
    if (!retry) return;
    try { await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "retry_job", stage: retry.dataset.stage, jobId: retry.dataset.retryJob }) }); toast("已重新排队"); systemView.data = null; await loadAdminSystem(); }
    catch (error) { toast(error.message); }
  });

  function renderOps() {
    const pages = { "admin-staff": renderAdminStaff, "admin-tenants": renderAdminTenants, "admin-audit": renderAdminAudit, "admin-system": renderAdminSystem,
      "customer-view": renderCustomerView, leads: renderLeadsInbox, knowledge: renderKnowledgeInbox };
    if (pages[state.page]) return pages[state.page]();
    state.page = "customers";
    return renderOpsCustomers();
  }

  function serviceLabel(id) {
    return ({ cbam: "CBAM", pcf: "PCF", esg: "ESG", inventory: "碳盘查", assets: "碳资产", export: "出口合规" })[id] || id;
  }

  function leadStatusChip(status) {
    const labels = window.LuminoLeadsClient?.STATUS_LABELS || {};
    const warn = ["new", "claimed"].includes(status);
    return `<span class="status-chip${warn ? " warn" : ""}">${safe(labels[status] || status || "new")}</span>`;
  }

  function refreshPublicLeads(options = {}) {
    const client = window.LuminoLeadsClient;
    if (!client) {
      state.publicLeads = [];
      state.leadsSource = "none";
      if (options.render !== false && ["sales", "ops"].includes(state.role) && state.page === "leads") render();
      return Promise.resolve();
    }
    if (!state.publicLeads?.length && !client.hasStaffSession()) state.publicLeads = client.readLocal();
    return client.fetchLeads().then((result) => {
      const leads = Array.isArray(result.leads) ? result.leads : [];
      const source = result.source || "unavailable";
      state.publicLeads = leads;
      state.leadsSource = source;
      state.leadsError = result.ok === false ? result : null;
      if (!state.selectedLeadId && leads[0]) state.selectedLeadId = leads[0].id;
      if (state.selectedLeadId && !leads.some((lead) => lead.id === state.selectedLeadId)) {
        state.selectedLeadId = leads[0]?.id || null;
      }
      if (options.render !== false && ["sales", "ops"].includes(state.role) && state.page === "leads") render();
    });
  }

  // Times as people here read them: Beijing time.
  const beijingTime = (value) => (value ? new Date(new Date(value).getTime() + 8 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 16) : "");
  // What the public advisor brought in (operations only; counts, no conversation text).
  const advisorView = { data: null, loadedAt: 0, error: "" };
  function advisorSummaryCard() {
    if (state.role !== "ops") return "";
    if (Date.now() - advisorView.loadedAt > 60000) {
      advisorView.loadedAt = Date.now();
      opsApi({ method: "GET" }, "&view=advisor").then((data) => { advisorView.data = data; advisorView.error = ""; })
        .catch((error) => { advisorView.error = error.message; })
        .finally(() => { if (state.page === "leads") renderLeadsInbox(); });
    }
    const d = advisorView.data;
    if (!d) return `<section class="panel advisor-summary"><h2>问答顾问</h2><p class="muted">${safe(advisorView.error || "正在读取…")}</p></section>`;
    const topicName = (id) => window.LuminoLeadSource?.TOPICS?.[id] || (id === "cn_code_lookup" ? "CN 编码核对" : id);
    const row = (label, w) => `<tr><th>${label}</th><td>${w.questions}</td><td>${w.contact_clicks}</td><td>${w.leads}</td><td>${w.converted}</td></tr>`;
    return `<section class="panel advisor-summary"><div class="panel-head"><h2>问答顾问</h2><small>只统计次数，不保存对话内容</small></div>
      ${d.recording ? "" : '<p class="muted">统计尚未开始记录（数据库迁移 039 后开始）。</p>'}
      <table class="advisor-summary__table"><thead><tr><th></th><th>提问</th><th>点“联系”</th><th>留资线索</th><th>已开通客户</th></tr></thead>
        <tbody>${row("近 7 天", d.last7)}${row("近 30 天", d.last30)}</tbody></table>
      ${d.topics.length ? `<p class="advisor-summary__topics">近 30 天热门话题：${d.topics.map((item) => `${safe(topicName(item.topicId))} ${item.count}`).join(" · ")}</p>` : ""}
      ${d.last30.failures ? `<p class="muted">近 30 天有 ${d.last30.failures} 次回答失败或降级。</p>` : ""}</section>`;
  }
  function renderLeadsInbox() {
    const leads = Array.isArray(state.publicLeads) ? state.publicLeads : [];
    const selected = leads.find((lead) => lead.id === state.selectedLeadId) || leads[0] || null;
    if (selected && state.selectedLeadId !== selected.id) state.selectedLeadId = selected.id;
    const openCount = leads.filter((lead) => lead.status === "new").length;
    const claimedCount = leads.filter((lead) => lead.status === "claimed").length;
    const sourceNote = state.leadsSource === "api"
      ? "当前显示个人会话有权访问的服务端线索。"
      : state.leadsSource === "local-demo"
        ? "当前为本机 Demo 线索，不代表正式入库或商务受理。"
        : state.leadsSource === "auth-required"
          ? "个人会话已失效，请重新登录。"
          : state.leadsSource === "unavailable"
            ? "正式线索服务暂不可用，本页不会用本机缓存冒充服务端数据。"
            : "线索客户端未加载。";

    const errorHtml = state.leadsError
      ? `<div class="callout"><strong>收件箱未加载：</strong> ${safe(state.leadsError.error || "请稍后重试。")}${state.leadsError.requestId ? `<small>请求编号：${safe(state.leadsError.requestId)}</small>` : ""}</div>`
      : "";

    const listHtml = leads.length
      ? leads.map((lead) => {
          const active = selected && selected.id === lead.id ? " active" : "";
          const services = (lead.services || []).map(serviceLabel).join(" · ") || "未选服务";
          return `<button class="case-item${active}" type="button" data-lead-select="${safe(lead.id)}"><span><strong>${safe(lead.company)}</strong><em>${safe(lead.name)}</em></span><p>${safe(services)} · ${safe(window.LuminoLeadSource ? window.LuminoLeadSource.describe(lead.source) : lead.source || "")}</p><small>${leadStatusChip(lead.status)} · ${safe(beijingTime(lead.createdAt))}</small></button>`;
        }).join("")
      : state.leadsError
        ? ""
        : `<div class="callout"><strong>暂无公开线索。</strong>官网联系表或试算解锁提交后会出现在此收件箱。客户租户角色不会看到本池。</div>`;

    const detailHtml = selected
      ? `<div class="case-meta">${leadStatusChip(selected.status)}${selected.localOnly ? '<span class="status-chip">本机</span>' : '<span class="status-chip">已入库</span>'}</div>
          <h2>${safe(selected.company)}</h2>
          <p>${safe(selected.note || "（无需求说明）")}</p>
          <dl class="detail-ledger" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:16px 0">
            <div><dt>联系人</dt><dd>${safe(selected.name)}</dd></div>
            <div><dt>回执号</dt><dd>${safe(selected.id)}</dd></div>
            <div><dt>手机 / 微信</dt><dd>${safe(selected.phone || "—")}</dd></div>
            <div><dt>邮箱</dt><dd>${safe(selected.email || "—")}</dd></div>
            <div><dt>行业</dt><dd>${safe(({ steel: "钢铁", aluminium: "铝及铝制品", textile: "纺织服装", packaging: "包装", chem: "化工", elec: "电子电器", other: "其他" })[selected.industry] || selected.industry || "—")}</dd></div>
            <div><dt>时间要求</dt><dd>${safe(selected.timeline || "—")}</dd></div>
            <div><dt>服务</dt><dd>${safe((selected.services || []).map(serviceLabel).join("、") || "—")}</dd></div>
            <div><dt>来源</dt><dd>${safe(window.LuminoLeadSource ? window.LuminoLeadSource.describe(selected.source) : selected.source || "—")}</dd></div>
            <div><dt>认领人</dt><dd>${safe(selected.claimedBy || "未认领")}</dd></div>
            <div><dt>更新</dt><dd>${safe(beijingTime(selected.updatedAt || selected.createdAt))}</dd></div>
            ${selected.context?.cnCode ? `<div><dt>试算</dt><dd>CN ${safe(selected.context.cnCode)}${selected.context.quantity ? ` · ${safe(Number(selected.context.quantity).toLocaleString("zh-CN"))} 吨` : ""}${selected.context.year ? ` · ${safe(selected.context.year)} 年` : ""}</dd></div>` : ""}
            ${selected.convertedTenantId ? `<div><dt>已开通为客户</dt><dd>${safe(selected.convertedTenantName || "")} · ${safe(beijingTime(selected.convertedAt))}</dd></div>` : ""}
          </dl>
          ${(selected.notes || []).length ? `<div class="evidence-box"><h3>备注</h3>${selected.notes.map((note) => `<p><small>${safe(note.byEmail || note.by || "")} · ${safe(beijingTime(note.at))}</small><br>${safe(note.text)}</p>`).join("")}</div>` : ""}
          <div class="action-bar">
            ${selected.status === "new" ? `<button class="button button--primary" type="button" data-lead-action="claim" data-lead-id="${safe(selected.id)}">认领</button>` : ""}
            ${selected.status === "claimed" || selected.status === "new" ? `<button class="button button--secondary" type="button" data-lead-action="qualify" data-lead-id="${safe(selected.id)}">确认意向</button><button class="button button--secondary" type="button" data-lead-action="disqualify" data-lead-id="${safe(selected.id)}">排除</button>` : ""}
            ${["qualified", "claimed"].includes(selected.status) && !selected.convertedTenantId && state.role === "ops" && !selected.localOnly
              ? selected.email ? `<button class="button button--primary" type="button" data-lead-open-customer="${safe(selected.id)}">开通为客户</button>`
                : '<span class="portal-tooltip-disabled" data-portal-tooltip="线索没有邮箱，先联系客户补充"><button class="button button--primary" type="button" disabled>开通为客户</button></span>' : ""}
            ${["qualified", "claimed"].includes(selected.status) ? `<button class="button button--secondary" type="button" data-lead-action="convert" data-lead-id="${safe(selected.id)}">${state.role === "ops" ? "只标记已转化" : "标记已转化"}</button>` : ""}
            <button class="button button--secondary" type="button" data-lead-action="note" data-lead-id="${safe(selected.id)}">添加备注</button>
            <button class="button button--secondary" type="button" data-lead-action="refresh">刷新</button>
          </div>`
      : `<p class="muted">选择左侧线索查看详情。专家与客户角色默认不可见未成交线索池。</p>`;

    $("#main").innerHTML = `
      ${pageHeader("PUBLIC LEADS INBOX", "官网与试算线索收件箱", `<p class="head-note">${sourceNote} 仅商务 / 运营可见；成交后再开客户租户。</p>`)}
      <div class="metric-line"><div><span>全部</span><strong>${leads.length}</strong></div><div><span>待认领</span><strong>${openCount}</strong></div><div><span>跟进中</span><strong>${claimedCount}</strong></div><div><span>角色</span><strong>${safe(roleConfig[state.role].title)}</strong></div></div>
      <div class="privacy-band"><strong>边界</strong><span>此处是销售漏斗前端，不是完整 CRM；不含生产证据与专家内部意见。</span></div>
      ${errorHtml}
      ${advisorSummaryCard()}
      <div class="staff-layout">
        <section class="panel"><div class="panel-head"><h2>线索列表</h2><button class="text-button" type="button" data-lead-action="refresh">刷新</button></div><div class="case-list">${listHtml}</div></section>
        <section class="panel case-detail">${detailHtml}</section>
      </div>`;

    if (!state.leadsHydrated) {
      state.leadsHydrated = true;
      refreshPublicLeads({ render: true });
    }
  }

  function renderSales() {
    if (state.page !== "knowledge") state.page = "leads";
    return state.page === "leads" ? renderLeadsInbox() : renderKnowledgeInbox();
  }

  function knowledgeStatusChip(status) {
    const labels = window.LuminoKnowledgeClient?.STATUS_LABELS || {};
    const warn = status === "draft";
    const muted = status === "archived";
    return `<span class="status-chip${warn ? " warn" : ""}${muted ? "" : ""}">${safe(labels[status] || status || "draft")}</span>`;
  }

  function refreshKnowledgeArticles(options = {}) {
    const client = window.LuminoKnowledgeClient;
    const roles = ["sales", "ops", "platform_admin"];
    if (!client) {
      state.knowledgeArticles = [];
      state.knowledgeSource = "none";
      if (options.render !== false && roles.includes(state.role) && state.page === "knowledge") render();
      return Promise.resolve();
    }
    return client.fetchArticles({ publicOnly: false }).then(({ articles, source }) => {
      state.knowledgeArticles = articles;
      state.knowledgeSource = source;
      if (!state.selectedKnowledgeId && articles[0]) state.selectedKnowledgeId = articles[0].id;
      if (state.selectedKnowledgeId && !articles.some((a) => a.id === state.selectedKnowledgeId)) {
        state.selectedKnowledgeId = articles[0]?.id || null;
      }
      if (options.render !== false && roles.includes(state.role) && state.page === "knowledge") render();
    }).catch(() => {
      state.knowledgeArticles = [];
      state.knowledgeSource = "none";
      if (options.render !== false && roles.includes(state.role) && state.page === "knowledge") render();
    });
  }

  function renderKnowledgeInbox() {
    const articles = Array.isArray(state.knowledgeArticles) ? state.knowledgeArticles : [];
    const selected = articles.find((a) => a.id === state.selectedKnowledgeId) || articles[0] || null;
    if (selected && state.selectedKnowledgeId !== selected.id) state.selectedKnowledgeId = selected.id;
    const published = articles.filter((a) => a.status === "published").length;
    const draft = articles.filter((a) => a.status === "draft").length;
    const archived = articles.filter((a) => a.status === "archived").length;
    const sourceNote = state.knowledgeSource === "api"
      ? "已连接知识库 API；状态变更会写入服务端覆盖层。"
      : state.knowledgeSource === "catalog"
        ? "当前读取静态 catalog（本地预览）。状态变更会先写入本机缓存。"
        : "知识库客户端未加载。";

    const listHtml = articles.length
      ? articles.map((article) => {
          const active = selected && selected.id === article.id ? " active" : "";
          const title = article.title?.zh || article.title?.en || article.id;
          return `<button class="case-item${active}" type="button" data-knowledge-select="${safe(article.id)}"><span><strong>${safe(title)}</strong><em>${safe(article.serviceId || "")}</em></span><p>${safe(article.typeLabel?.zh || article.type || "")} · ${safe(article.industryLabel?.zh || "")}</p><small>${knowledgeStatusChip(article.status)} · ${safe(article.updatedAt || "")}</small></button>`;
        }).join("")
      : `<div class="callout"><strong>暂无文章。</strong>在 <code>apps/site/knowledge/catalog.json</code> 与 <code>content/</code> 中维护 Markdown 后会出现在此。</div>`;

    const publicUrl = selected && window.LuminoKnowledgeClient
      ? window.LuminoKnowledgeClient.publicHref(selected.id)
      : "#";
    const detailHtml = selected
      ? `<div class="case-meta">${knowledgeStatusChip(selected.status)}<span class="status-chip">${safe(selected.serviceId || "—")}</span></div>
          <h2>${safe(selected.title?.zh || selected.id)}</h2>
          <p>${safe(selected.lead?.zh || "")}</p>
          <p class="muted">${safe(selected.title?.en || "")}</p>
          <dl class="detail-ledger" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:16px 0">
            <div><dt>ID</dt><dd>${safe(selected.id)}</dd></div>
            <div><dt>更新</dt><dd>${safe(selected.updatedAt || "—")}</dd></div>
            <div><dt>类型</dt><dd>${safe(selected.typeLabel?.zh || selected.type || "—")}</dd></div>
            <div><dt>行业</dt><dd>${safe(selected.industryLabel?.zh || "—")}</dd></div>
            <div><dt>中文 MD</dt><dd><code style="font-size:12px">${safe(selected.paths?.zh || "—")}</code></dd></div>
            <div><dt>英文 MD</dt><dd><code style="font-size:12px">${safe(selected.paths?.en || "—")}</code></dd></div>
          </dl>
          ${(selected.notes || []).length ? `<div class="evidence-box"><h3>备注</h3>${selected.notes.map((note) => `<p><small>${safe(note.by)} · ${safe(String(note.at || "").slice(0, 16))}</small><br>${safe(note.text)}</p>`).join("")}</div>` : ""}
          <div class="action-bar">
            ${selected.status !== "published" ? `<button class="button button--primary" type="button" data-knowledge-action="publish" data-knowledge-id="${safe(selected.id)}">发布</button>` : ""}
            ${selected.status === "published" ? `<button class="button button--secondary" type="button" data-knowledge-action="draft" data-knowledge-id="${safe(selected.id)}">改回草稿</button>` : ""}
            ${selected.status !== "archived" ? `<button class="button button--secondary" type="button" data-knowledge-action="archive" data-knowledge-id="${safe(selected.id)}">下架</button>` : `<button class="button button--secondary" type="button" data-knowledge-action="draft" data-knowledge-id="${safe(selected.id)}">恢复为草稿</button>`}
            <button class="button button--secondary" type="button" data-knowledge-action="note" data-knowledge-id="${safe(selected.id)}">添加备注</button>
            <a class="button button--secondary" href="${safe(publicUrl)}" target="_blank" rel="noopener">预览官网</a>
            <button class="button button--secondary" type="button" data-knowledge-action="refresh">刷新</button>
          </div>
          <p class="muted" style="margin-top:12px">正文以 Git 中的 Markdown 为准；此处只改发布状态与备注，不提供富文本编辑。</p>`
      : `<p class="muted">选择左侧文章管理发布状态。客户租户不可见本页。</p>`;

    $("#main").innerHTML = `
      ${pageHeader("KNOWLEDGE CATALOG", "官网知识库运营", `<p class="head-note">${sourceNote} 运营 / 商务 / 平台管理员可改状态；正文仍走 PR。</p>`)}
      <div class="metric-line"><div><span>全部</span><strong>${articles.length}</strong></div><div><span>已发布</span><strong>${published}</strong></div><div><span>草稿</span><strong>${draft}</strong></div><div><span>已下架</span><strong>${archived}</strong></div></div>
      <div class="privacy-band"><strong>边界</strong><span>状态覆盖写在服务端 data 层或本机缓存；catalog.json + content/*.md 仍是 Git 源。</span></div>
      <div class="staff-layout">
        <section class="panel"><div class="panel-head"><h2>文章列表</h2><button class="text-button" type="button" data-knowledge-action="refresh">刷新</button></div><div class="case-list">${listHtml}</div></section>
        <section class="panel case-detail">${detailHtml}</section>
      </div>`;

    if (!state.knowledgeHydrated) {
      state.knowledgeHydrated = true;
      refreshKnowledgeArticles({ render: true });
    }
  }

  // #244: the Agent on the review page. It explains, summarises and drafts; the expert decides.
  async function askExpertAgentFor(panel, task, question = "") {
    const labels = { explain: "解释需要留意的条目", missing: "这家客户还缺什么", draft_return: "起草退回意见", plan_next: "建议监测计划下一步" };
    const turn = { question: question || labels[task] || "项目问题", answer: "", mode: "", task, failed: false };
    expertReview.agentHistory.push(turn);
    if (expertReview.agentHistory.length > 8) expertReview.agentHistory.shift();
    const thread = panel.querySelector(".expert-agent__thread");
    const refreshThread = () => { if (thread?.isConnected) { thread.innerHTML = expertAgentTurns(); thread.lastElementChild?.scrollIntoView({ block: "nearest" }); } };
    const buttons = [...panel.querySelectorAll("[data-expert-agent-task], [data-expert-agent-plan], [data-expert-agent-ask] button")];
    buttons.forEach((item) => { item.disabled = true; });
    refreshThread();
    try {
      const result = await expertApi("", { method: "POST", body: JSON.stringify({ operation: "ask_expert_agent", projectId: panel.dataset.expertAgent,
        assignmentRole: panel.dataset.role, task, question, checks: expertReview.checks || [] }) });
      turn.mode = result.mode === "model" ? `模型回答 · ${result.model || ""}` : result.mode === "rules_fallback" ? "模型暂不可用 · 按规则整理" : "按规则整理 · 未调用模型";
      turn.answer = result.answer;
      refreshThread();
    } catch (error) {
      const text = { DEPENDENCY_UNAVAILABLE: "模型服务暂时不可用，请稍后再试。", RESOURCE_NOT_FOUND: "这个项目不在你的指派范围内，或已被调整，请刷新。",
        VALIDATION_FAILED: "请填写问题（500 字以内）。", AUTH_REQUIRED: "登录已过期，请重新登录。" }[error.code] || "Agent 暂时不可用，请稍后再试。";
      turn.mode = "未完成"; turn.answer = text; turn.failed = true;
      refreshThread();
    } finally { buttons.forEach((item) => { item.disabled = false; }); }
  }
  document.addEventListener("click", (event) => {
    const task = event.target.closest("[data-expert-agent-task]");
    if (task) { void askExpertAgentFor(task.closest("[data-expert-agent]"), task.dataset.expertAgentTask); return; }
    const fill = event.target.closest("[data-expert-agent-fill]");
    if (!fill) return;
    const text = expertReview.agentHistory[Number(fill.dataset.expertAgentFill)]?.answer || "";
    if (!text) return;
    expertReview.agentOpen = false;
    expertReview.section = "delivery";
    renderExpertReviews();
    const form = document.querySelector("[data-expert-review]");
    if (!form) return;
    form.elements.comment.value = text.slice(0, 2000);
    form.elements.comment.focus();
    form.scrollIntoView({ behavior: "smooth", block: "center" });
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-expert-agent-ask]");
    if (!form) return;
    event.preventDefault();
    const question = form.elements.question.value.trim();
    if (question) { form.reset(); void askExpertAgentFor(form.closest("[data-expert-agent]"), "ask", question); }
  });
