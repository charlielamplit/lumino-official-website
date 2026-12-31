"use strict";

  function planCandidateSimilarity(paragraph, candidate) {
    const clean = (value) => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const text = clean(paragraph);
    const source = clean(`${candidate.querySelector("strong")?.textContent || ""} ${candidate.querySelector("p")?.textContent || ""}`);
    if (!text || !source) return 0;
    const grams = new Set();
    for (let index = 0; index < text.length - 2; index += 1) grams.add(text.slice(index, index + 3));
    let score = 0;
    for (const gram of grams) if (source.includes(gram)) score += 1;
    return score;
  }

  async function loadControlledPlanFigure(row) {
    const figure = row?.querySelector("[data-plan-controlled-figure]");
    if (!figure || figure.dataset.loaded === "true" || figure.dataset.loaded === "loading") return;
    const expert = Boolean(figure.closest(".expert-plan"));
    const token = LuminoAuthStore.getItem(expert ? "lumino-staff-session-token" : portalCustomerTokenKey);
    const image = figure.querySelector("img");
    const status = figure.querySelector('[role="status"]');
    if (!token) { status.textContent = "请重新登录后查看受控图件。"; return; }
    figure.dataset.loaded = "loading";
    try {
      const response = await fetch(`/api/portal-evidence?${expert ? "as=expert&" : ""}evidenceId=${encodeURIComponent(figure.dataset.planControlledFigure)}`,
        { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      const type = response.headers.get("content-type") || "";
      if (!response.ok || !/^image\/(?:png|jpeg)(?:;|$)/i.test(type)) throw new Error("受控图件原件暂不可预览，请核对文件状态。");
      const blob = await response.blob();
      if (blob.size > 3 * 1024 * 1024) throw new Error("图件超过预览大小限制，请下载原件核对。");
      const url = URL.createObjectURL(blob);
      image.onload = () => URL.revokeObjectURL(url);
      image.onerror = () => { URL.revokeObjectURL(url); image.hidden = true; figure.dataset.loaded = "error"; status.textContent = "图件无法显示，请核对原件。"; };
      image.src = url;
      image.hidden = false;
      status.textContent = "当前计划版本关联的受控图件原件。请对照第 04、09 和 13 章核对边界、源流及生产路线。";
      figure.dataset.loaded = "true";
    } catch (error) {
      figure.dataset.loaded = "error";
      status.textContent = error.message;
    }
  }

  document.addEventListener("click", (event) => {
    const expandParagraph = event.target.closest("[data-plan-paragraph-expand]");
    if (expandParagraph) {
      const selectedSection = expandParagraph.closest("[data-plan-selected-section]");
      const expanded = selectedSection.classList.toggle("is-expanded");
      expandParagraph.textContent = expanded ? "收起全文" : "展开全文";
      return;
    }
    const sourceOpen = event.target.closest("[data-plan-candidate-open]");
    if (sourceOpen) {
      const dialog = sourceOpen.closest(".plan-annex-row")?.querySelector("[data-plan-candidate-dialog]");
      const selected = dialog?.querySelector("[data-plan-selected-paragraph]");
      const paragraph = sourceOpen.closest("[data-plan-paragraph], [data-plan-draft-paragraph]");
      const draftParagraph = Boolean(paragraph?.dataset.planDraftParagraph);
      if (selected) {
        selected.textContent = paragraph?.querySelector("[data-plan-paragraph-text]")?.textContent || "";
        const section = selected.closest("[data-plan-selected-section]");
        section.hidden = !selected.textContent;
        section.classList.remove("is-expanded");
        section.querySelector("[data-plan-paragraph-expand]").textContent = "展开全文";
      }
      if (dialog) {
        const index = draftParagraph ? undefined : paragraph?.dataset.planParagraph;
        dialog.dataset.planSelectedIndex = index ?? "";
        const citations = JSON.parse(dialog.dataset.paragraphCitations || "{}");
        const linked = citations[index] || [];
        for (const input of dialog.querySelectorAll("[data-plan-candidate-id]")) {
          input.checked = linked.includes(input.dataset.planCandidateId);
          input.closest("li")?.classList.toggle("is-linked", input.checked);
        }
        const primary = dialog.querySelector("[data-plan-primary-candidates]");
        const other = dialog.querySelector("[data-plan-other-candidates]");
        const more = dialog.querySelector("[data-plan-more-candidates]");
        const heading = dialog.querySelector("[data-plan-candidate-heading]");
        if (primary && other && more) {
          const candidates = [...primary.children, ...other.children].map((node) => ({
            node, linked: Boolean(node.querySelector("[data-plan-candidate-id]:checked")),
            score: planCandidateSimilarity(selected?.textContent, node),
          })).sort((a, b) => Number(b.linked) - Number(a.linked) || b.score - a.score);
          const suggested = candidates.filter((candidate) => !candidate.linked && candidate.score > 0).slice(0, 3);
          const shown = new Set([...candidates.filter((candidate) => candidate.linked), ...suggested]);
          if (!shown.size) candidates.slice(0, 3).forEach((candidate) => shown.add(candidate));
          for (const candidate of candidates) {
            candidate.node.classList.toggle("is-suggested", !candidate.linked && candidate.score > 0 && shown.has(candidate));
            (shown.has(candidate) ? primary : other).append(candidate.node);
          }
          more.hidden = !other.children.length;
          more.querySelector("summary").textContent = `查看其他同章线索 · ${other.children.length} 条`;
          if (heading) heading.textContent = !paragraph ? "同章原件线索 · 待核对" : draftParagraph ? "初稿可能相关的原件线索" : linked.length ? "本段已关联的线索及可能相关的同章线索" : "可能相关的同章线索 · 待核对";
        }
        const status = dialog.querySelector("[data-plan-link-status]");
        if (status) status.textContent = draftParagraph ? "这是供专家修改的初稿。请先核对原件并保存为专家正文，再为正式段落关联线索。" : linked.length ? `本段已关联 ${linked.length} 条线索；关联不等于原件已核实，请逐条打开核对。` : "本段尚未关联原件。下方仅按文字相似度显示可能相关的同章线索，须打开原件核对后才可关联。";
        const link = dialog.querySelector("[data-plan-candidate-link]");
        if (link) link.hidden = index === undefined;
      }
      sourceOpen.closest("[data-plan-annex-dialog]")?.close();
      dialog?.showModal();
      return;
    }
    const sourceClose = event.target.closest("[data-plan-candidate-close]");
    if (sourceClose) { sourceClose.closest("dialog")?.close(); return; }
    const related = event.target.closest("[data-plan-related-open]");
    if (related) {
      const shell = related.closest(".expert-plan");
      const targets = related.dataset.planRelatedOpen.split(",").map((key) => shell?.querySelector(`[data-plan-related="${key}"]`)).filter(Boolean);
      targets.forEach((item) => { item.open = true; });
      targets[0]?.scrollIntoView({ block: "start", behavior: "smooth" });
      return;
    }
    const chapter = event.target.closest("[data-plan-chapter]");
    if (chapter) {
      const documentView = chapter.closest(".plan-document");
      for (const row of documentView.querySelectorAll("[data-plan-chapter-row]")) row.hidden = row.dataset.planChapterRow !== chapter.dataset.planChapter;
      for (const button of documentView.querySelectorAll("[data-plan-chapter]")) {
        const active = button === chapter;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-current", active ? "true" : "false");
      }
      if (["04", "13"].includes(chapter.dataset.planChapter)) void loadControlledPlanFigure(documentView.querySelector(`[data-plan-chapter-row="${chapter.dataset.planChapter}"]`));
      return;
    }
    const control = event.target.closest("[data-plan-tab], [data-plan-go]");
    if (!control) return;
    const shell = control.closest(".monitoring-plan-page, .expert-plan");
    const key = control.dataset.planTab || control.dataset.planGo;
    if (!shell || !key) return;
    for (const panel of shell.querySelectorAll("[data-plan-panel]")) panel.hidden = panel.dataset.planPanel !== key;
    for (const button of shell.querySelectorAll("[data-plan-tab]")) {
      const active = button.dataset.planTab === key;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-current", active ? "page" : "false");
      if (active && control.dataset.planGo) button.focus();
    }
  });
  document.addEventListener("change", (event) => {
    if (event.target.matches("[data-plan-candidate-id]"))
      event.target.closest("li")?.classList.toggle("is-linked", event.target.checked);
  });

  function toast(message) {
    const element = $("#toast");
    element.textContent = message;
    element.classList.add("show");
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(() => element.classList.remove("show"), 2800);
  }

  function confirmPortalAction({ title, object, impact, confirmLabel, trigger, tone = "danger" }) {
    const dialog = $("#portalConfirmDialog");
    if (dialog.open) return Promise.resolve(false);
    $("#portalConfirmTitle").textContent = title;
    $("#portalConfirmObject").textContent = object;
    $("#portalConfirmImpact").textContent = impact;
    const submit = $("#portalConfirmSubmit");
    submit.textContent = confirmLabel;
    submit.classList.toggle("button--danger", tone !== "primary");
    submit.classList.toggle("button--primary", tone === "primary");
    dialog.setAttribute("role", tone === "primary" ? "dialog" : "alertdialog");
    dialog.returnValue = "cancel";
    dialog.showModal();
    dialog.querySelector('[value="cancel"]').focus();
    return new Promise((resolve) => dialog.addEventListener("close", () => {
      const confirmed = dialog.returnValue === "confirm";
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      resolve(confirmed);
    }, { once: true }));
  }
  window.LuminoConfirmPortalAction = confirmPortalAction;




  function isStaffEmail(email) {
    const domain = String(email || "").split("@")[1]?.toLowerCase() || "";
    return domain === "luminoyou.com" || domain === "lumino.tech" || domain === "esgai.cn";
  }

  function isValidWorkEmail(email) {
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || "").trim());
  }

  function clearStaffSession() {
    try { LuminoAuthStore.removeItem("lumino-staff-session-token"); } catch (_) {}
    try { LuminoAuthStore.removeItem("lumino-leads-staff-key"); } catch (_) {}
    try { LuminoAuthStore.removeItem("lumino-staff-profile"); } catch (_) {}
    state.publicLeads = [];
    state.selectedLeadId = null;
    state.leadsHydrated = false;
    state.leadsError = null;
  }

  function saveStaffSession(payload) {
    if (!payload?.staffKey) return;
    window.LuminoAuthStore?.setKeep(Boolean(document.querySelector("#loginKeep")?.checked ?? true));
    try { LuminoAuthStore.setItem("lumino-staff-session-token", payload.staffKey); } catch (_) {}
    // Temporary compatibility for knowledge-client until it adopts bearer sessions.
    try { LuminoAuthStore.setItem("lumino-leads-staff-key", payload.staffKey); } catch (_) {}
    try {
      LuminoAuthStore.setItem("lumino-staff-profile", JSON.stringify({
        email: payload.email,
        name: payload.name,
        role: payload.role,
        roles: Array.isArray(payload.roles) ? payload.roles : [payload.role],
      }));
    } catch (_) {}
    state.publicLeads = [];
    state.selectedLeadId = null;
    state.leadsHydrated = false;
    state.leadsError = null;
  }

  async function staffPasswordLogin(email, password) {
    const response = await fetch("/api/staff-login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await response.json().catch(() => ({}));
    const parsed = window.LuminoLeadsClient?.parseApiResponse
      ? window.LuminoLeadsClient.parseApiResponse(response, data, "登录失败")
      : {
          ok: response.ok && data.ok !== false,
          data: data.data && typeof data.data === "object" ? data.data : data,
          error: typeof data.error === "string" ? data.error : data.error?.message || "登录失败",
        };
    if (!parsed.ok) {
      const error = new Error(parsed.code === "AUTH_REQUIRED" ? "员工邮箱或密码错误，请核对后重试。" : parsed.error || "登录失败");
      error.code = parsed.code;
      error.requestId = parsed.requestId;
      throw error;
    }
    return parsed.data;
  }

  const portalCustomerTokenKey = "lumino-portal-customer-token";
  const localDemoPreview = ["127.0.0.1", "localhost"].includes(window.location.hostname);
  let customerCnCatalog = [];
  let customerCnCatalogPromise;
  let customerCnExisting = new Set();
  const customerCnSelected = new Set();
  let customerWorkspaceStep = null;
  let customerPortalView = "home";
  // Where to return after signing in again when the session ended mid-work.
  let customerReturnView = null;
  let pendingExpiredEmail = "";
  let customerProductTab = "products";
  let customerDataTab = "data";
  let customerPortalData = null;
  const realCustomerPages = Array.from(document.querySelectorAll("#customerPages [data-customer-view-panel]"));
  const customerSectorLabels = { "Iron and Steel": "钢铁", Aluminium: "铝", Cement: "水泥", Fertiliser: "化肥", Hydrogen: "氢" };

  function mountRealCustomerPages() {
    if (realCustomerPages[0]?.parentElement === $("#main")) return;
    $("#main").replaceChildren(...realCustomerPages);
  }

  function unmountRealCustomerPages() {
    const bank = $("#customerPages");
    if (realCustomerPages[0]?.parentElement === bank) return;
    bank.append(...realCustomerPages);
    $("#portal").classList.remove("portal--real-customer");
  }

  // The production-link and manual material-plan sections are kept once in the page and
  // shown inside the products and data pages, which are re-rendered as a whole.
  function stashCustomerSections() {
    const holder = $("#customerSectionHolder");
    for (const id of ["customerProductionLinksSection", "customerMaterialPlanSection"]) {
      const section = document.getElementById(id) || stashedSections[id];
      if (section && holder && section.parentElement !== holder) holder.append(section);
    }
  }
  const stashedSections = { customerProductionLinksSection: $("#customerProductionLinksSection"), customerMaterialPlanSection: $("#customerMaterialPlanSection") };
  function placeCustomerSections() {
    const slots = { links: stashedSections.customerProductionLinksSection, plans: stashedSections.customerMaterialPlanSection };
    for (const [name, section] of Object.entries(slots)) {
      const slot = document.querySelector(`[data-customer-slot="${name}"]`);
      if (section && slot) slot.replaceWith(section);
      else if (section && !section.isConnected) $("#customerSectionHolder")?.append(section);
    }
  }

  function clearRealCustomerViewData() {
    // The live upload form may be mounted in a role page that is cleared below.
    placeCustomerEvidence("cbam");
    customerPortalData = null;
    customerCnExisting = new Set();
    customerCnSelected.clear();
    customerProductTab = "products";
    customerDataTab = "data";
    stashCustomerSections();
    for (const panel of realCustomerPages) {
      if (!["setup", "cbam"].includes(panel.dataset.customerViewPanel)) panel.replaceChildren();
    }
    $("#customerCbamWorkFrame").replaceChildren();
    $("#customerProductionLinksHint").textContent = "";
    $("#customerProductionLinkFeedback").textContent = "";
    $("#customerProductionLinksList").replaceChildren();
    $("#customerProductionLinkForm").reset();
    delete $("#customerProductionLinkForm").dataset.recordId;
    for (const name of ["productId", "facilityId"]) $("#customerProductionLinkForm").elements.namedItem(name).replaceChildren();
    $("#customerMaterialPlanHint").textContent = "";
    $("#customerMaterialPlanFeedback").textContent = "";
    $("#customerMaterialPlanList").replaceChildren();
    $("#customerMaterialPlanForm").reset();
    $("#customerMaterialPlanForm").elements.facilityId.replaceChildren();
    $("#customerEvidenceForm").reset();
    $("#customerEvidenceForm").elements.materialRequestId.replaceChildren();
    $("#customerEvidenceForm").hidden = true;
    $("#customerEvidenceHint").textContent = "先建立材料计划草稿。";
    $("#customerEvidenceFeedback").textContent = "";
    $("#customerEvidenceList").replaceChildren();
    $("#customerTenantName").value = "";
    $("#customerSetupForm").reset();
    $("#customerTenantDisplayName").textContent = "";
    $("#customerTenantEditForm").reset();
    $("#customerProjectDetail").textContent = "";
    delete $("#customerProjectSummary").dataset.projectId;
    $("#customerProductList").replaceChildren();
    $("#customerFacilityList").replaceChildren();
    $("#customerProductCount").textContent = "";
    $("#customerProductCandidateNotice").hidden = true;
    $("#customerProductCandidateCount").textContent = "0";
    $("#customerProductEmpty").hidden = false;
    $("#customerFacilityCount").textContent = "";
    document.querySelectorAll("[data-customer-record]").forEach(resetCustomerRecordForm);
    $("#customerCnSelected").replaceChildren();
    $("#customerCnResults").replaceChildren();
    $("#customerCnSelectedCount").textContent = "0";
    $("#customerCnSearch").value = "";
    $("#customerCnPaste").value = "";
    for (const selector of ["#customerCnSearchStatus", "#customerCnPasteFeedback", "#customerCnSaveFeedback", "#customerOverviewHint", "#customerSetupError"]) $(selector).textContent = "";
    $("#customerOverviewProducts").textContent = "0";
    $("#customerOverviewFacilities").textContent = "0";
  }

  function alignCustomerRail() {
    if (!customerPortalData || !window.matchMedia("(max-width: 820px)").matches) return;
    const rail = $("#shellRail");
    const active = rail.querySelector('[aria-current="page"]');
    if (!active) return;
    const railRect = rail.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.left < railRect.left || activeRect.right > railRect.right) {
      rail.scrollLeft += activeRect.left - railRect.left - (railRect.width - activeRect.width) / 2;
    }
  }

  window.addEventListener("resize", () => window.requestAnimationFrame(alignCustomerRail));

  // Personal work stays first for contributors and approvers; every role can open the same project overview.
  const REAL_CBAM_VIEWS = new Set(["cbam", "annual", "roadmap", "products", "data-calculation", "plan", "cbam-deliverables", "assigned", "approvals"]);
  const CUSTOMER_ROLE_NAMES = { customer_admin: "企业管理员", customer_owner: "项目协调人", customer_contrib: "数据贡献者", customer_approver: "内部审批人" };
  const customerRoleNames = (roles = []) => ["customer_admin", "customer_owner", "customer_contrib", "customer_approver"].filter((role) => roles.includes(role)).map((role) => CUSTOMER_ROLE_NAMES[role]).join(" · ") || "企业成员";
  const customerCanEdit = () => (customerPortalData?.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role));
  function customerCbamNav(roles = []) {
    if (roles.some((role) => ["customer_admin", "customer_owner"].includes(role))) return [
      ["cbam", "◉", "项目总览"], ["products", "◇", "产品与设施"],
      ["plan", "✓", "监测计划"], ["data-calculation", "▦", "数据与核算"], ["cbam-deliverables", "□", "报告与交付"],
      ...(roles.includes("customer_approver") ? [["approvals", "✓", "待我审批"]] : []),
    ];
    return [
      ...(roles.includes("customer_contrib") ? [["assigned", "◉", "分配给我"]] : []),
      ...(roles.includes("customer_approver") ? [["approvals", "✓", "待我审批"]] : []),
      ["cbam", "○", "项目总览"],
      ["products", "◇", roles.includes("customer_contrib") ? "相关产品与设施" : "产品与设施"],
      ...(roles.includes("customer_approver") ? [["plan", "✓", "监测计划"]] : []),
      ...(roles.some((role) => ["customer_contrib", "customer_approver"].includes(role)) ? [["data-calculation", "▦", roles.includes("customer_approver") ? "数据与核算" : "我的材料"]] : []),
      ...(roles.includes("customer_approver") ? [["cbam-deliverables", "□", "合规交付"]] : []),
    ];
  }
  // The CBAM page a person lands on: their own work first.
  function customerCbamHome(roles = []) {
    if (roles.some((role) => ["customer_admin", "customer_owner"].includes(role))) return "cbam";
    return roles.includes("customer_contrib") ? "assigned" : roles.includes("customer_approver") ? "approvals" : "cbam";
  }
  // The year switch in the top bar: every year the enterprise has, and the next one to create.
  // The next year can be prepared once the latest year has begun (as in the demo's year switch).
  function customerNextYear() {
    const years = (customerPortalData?.projects || []).map((item) => Number(item.year));
    const latest = years.length ? Math.max(...years) : null;
    return latest && latest <= new Date().getFullYear() ? latest + 1 : null;
  }
  function syncCustomerYearSwitch(project) {
    const period = $("#projectPeriod");
    const projects = [...(customerPortalData?.projects || [])].sort((a, b) => Number(b.year) - Number(a.year));
    period.hidden = !project;
    $("#quarterSwitch").hidden = true;
    if (!project) return;
    const nextYear = customerNextYear();
    $("#yearSelect").innerHTML = projects.map((item) => `<option value="${safe(item.id)}">${safe(item.year)}</option>`).join("")
      + (customerCanEdit() && nextYear ? `<option value="new">+ 新建 ${nextYear} 年度</option>` : "");
    $("#yearSelect").value = project.id;
    const phases = window.LuminoCbamProgress.cbamProgress(customerPortalData, project.id).phases;
    // A sealed year reads the same for every role.
    const tone = project.sealedAt || project.status === "ARCHIVED" ? ["已封存", "locked"] : phases.done === phases.list.length ? ["已完成", "done"] : ["进行中", "active"];
    $("#yearTone").dataset.tone = tone[1];
    $("#yearTone").querySelector("em").textContent = tone[0];
  }


  function syncRealCustomerShell(view, project) {
    const portal = $("#portal");
    portal.classList.add("portal--real-customer");
    $("#companyName").textContent = customerPortalData.tenant.name;
    $("#companyMark").textContent = customerPortalData.tenant.name.slice(0, 1);
    $("#companyContextLabel").hidden = true;
    $("#profileName").textContent = customerPortalData.user.name;
    $("#profileInitial").textContent = customerPortalData.user.name.slice(0, 1);
    $("#profileRole").textContent = customerRoleNames(customerPortalData.user.roles);
    syncCustomerYearSwitch(project);
    $("#agentTopbarSlot").innerHTML = project ? window.LuminoTenantAgent?.topbar?.() || "" : "";
    $("#serviceOverviewLayer").hidden = true;
    $("#serviceOverviewLayer").replaceChildren();
    $("#serviceOverviewDock").hidden = true;
    document.body.classList.remove("service-overview-open");
    // A detail drawer stays open through a background refresh and shows the fresh data.
    if (customerDrawerKey && !$("#drawerLayer").hidden) renderCustomerDrawer(customerDrawerKey);
    else if (!$("#drawerLayer").hidden) closeCustomerDrawer();
    syncCustomerBell(project);
    $("#agentRuntimeLayer").hidden = true;
    $("#agentRuntimeLayer").replaceChildren();
    document.body.classList.remove("expert-agent-open");
    const inCbam = REAL_CBAM_VIEWS.has(view) || view === "setup" || view === "new-year";
    const railItems = customerGlobalNav.map(([demoPage, icon, label, short]) => [({ workbench: "home", "shared-tasks": "tasks", "shared-files": "assets", "shared-deliverables": "deliverables" })[demoPage], icon, label, short]);
    const customerRailButton = ([target, icon, label, short]) => railButton(target, icon, label, {
      customerView: target, short, code: target === "cbam" ? "CBAM" : null,
      active: target === view || (target === "cbam" && inCbam),
    });
    $("#shellRail").innerHTML = railItems.map(customerRailButton).join("")
      + '<span class="rail-divider" aria-hidden="true"></span>'
      + customerRailButton(["cbam", "CBAM", "欧盟碳边境合规", "CBAM"])
      + customerRailButton(["services", customerRailExtras.services[1], "服务目录", "服务"])
      + (canManageMembers() ? `<span class="rail-spacer" aria-hidden="true"></span>${customerRailButton(["members", "settings", "成员与权限", "成员"])}` : "");
    alignCustomerRail();
    const showSecondary = Boolean(project && inCbam);
    $("#sidebar").hidden = !showSecondary;
    document.querySelector(".portal-layout").classList.toggle("portal-layout--rail-only", !showSecondary);
    $("#sidebarChannel").hidden = !showSecondary;
    if (showSecondary) {
      $("#sidebarChannel").innerHTML = `<p class="sidebar-channel__eyebrow">CBAM · 已开通</p><strong>${safe(serviceRegistry.cbam.name)}</strong><span>${safe(project.year)} 年度项目 · ${safe(customerRoleNames(customerPortalData.user.roles))}</span>`;
      const active = (target) => target === view || (["setup", "new-year", "annual", "roadmap"].includes(view) && target === "cbam");
      $("#roleNav").innerHTML = customerCbamNav(customerPortalData.user.roles).map(([target, icon, label]) =>
        serviceNavButton(target, icon, label, { customerView: target, active: active(target) })).join("");
      // On a phone the sub-menu scrolls sideways: the current page is brought into view.
      const current = $("#roleNav").querySelector('.active, [aria-current="page"]');
      const strip = current?.closest("nav");
      if (current && strip && window.matchMedia("(max-width: 820px)").matches) {
        strip.scrollLeft += current.getBoundingClientRect().left - strip.getBoundingClientRect().left - (strip.clientWidth - current.offsetWidth) / 2;
      }
    } else $("#roleNav").replaceChildren();
    document.title = `${inCbam ? "CBAM" : view === "members" ? "成员与权限" : "企业工作台"} · Lumino`;
  }

  // #243: record details in the drawer, search (⌘K) and the bell, from the workspace already loaded.
  let customerDrawerKey = null;
  const customerFinder = () => window.LuminoCustomerFinder;
  function closeCustomerDrawer() { customerDrawerKey = null; closeDrawer(); }
  function renderCustomerDrawer(key) {
    const [kind, id] = String(key).split(":");
    const finder = customerFinder();
    const project = customerProject();
    let content = null;
    if (kind === "evidence") content = finder?.evidenceDetail(customerPortalData, id);
    else if (kind === "fact") content = finder?.factDetail(customerPortalData, id);
    else if (kind === "bell") {
      const list = finder?.notifications(customerPortalData, project) || [];
      content = { eyebrow: "通知", title: list.length ? `需要你留意的 · ${list.length}` : "没有新的通知",
        html: list.length ? `<ul class="record-detail__list">${list.map((item) => `<li><button class="text-button" type="button" data-customer-view="${safe(item.action.view)}" ${item.action.projectId && item.action.projectId !== project?.id ? `data-notice-project="${safe(item.action.projectId)}"` : ""}>${safe(item.title)}</button><small>${safe(item.detail)}</small></li>`).join("")}</ul>`
          : '<p class="muted">期限提醒、专家提问和等你确认的 Agent 结果会出现在这里。</p>' };
    }
    if (!content) { closeCustomerDrawer(); toast("这条记录已不在当前工作区，可能已被更正或移除。"); return; }
    customerDrawerKey = key;
    $("#drawerEyebrow").textContent = content.eyebrow;
    $("#drawerTitle").textContent = content.title;
    $("#drawerBody").innerHTML = `<div class="record-detail">${content.html}<p class="record-detail__status" role="status"></p></div>`;
  }
  function openCustomerDrawer(key, opener) {
    if ($("#drawerLayer").hidden) drawerReturnFocus = opener || document.activeElement;
    renderCustomerDrawer(key);
    if (!customerDrawerKey) return;
    $("#drawerLayer").hidden = false;
    $("#portal").inert = true;
    $("#portal").setAttribute("aria-hidden", "true");
    document.body.classList.add("drawer-open");
    $("#drawer").focus();
  }
  function syncCustomerBell(project) {
    const bell = $("#notifButton");
    if (!bell) return;
    const count = customerFinder()?.notifications(customerPortalData, project).length || 0;
    const dot = bell.querySelector(".notification-dot");
    if (dot) { dot.textContent = count > 9 ? "9+" : String(count); dot.hidden = !count; }
    bell.setAttribute("aria-label", count ? `通知，${count} 条需要留意` : "通知，没有新的");
  }
  // Pages this person has, for search: the global ones and their CBAM pages.
  function customerSearchPages() {
    const roles = customerPortalData?.user?.roles || [];
    const pages = [["home", "工作台"], ["tasks", "我的任务"], ["assets", "数据资产"], ["deliverables", "交付中心"], ["services", "服务目录"]];
    if (customerProject()) pages.push(...customerCbamNav(roles).map(([view, , label]) => [view, `CBAM · ${label}`]));
    if (canManageMembers()) pages.push(["members", "成员与权限"]);
    return pages;
  }
  let customerSearchList = [];
  function renderCustomerSearch() {
    const finder = customerFinder();
    const query = $("#cmdkInput").value;
    customerSearchList = finder ? finder.searchFilter(finder.searchItems(customerPortalData, customerProject(), customerSearchPages()), query) : [];
    $("#cmdkResults").innerHTML = customerSearchList.length
      ? customerSearchList.map((item, index) => `<button class="cmdk-item" type="button" role="option" data-cmdk-index="${index}"><strong>${safe(item.label)}</strong><span>${safe(item.group)}${item.hint ? ` · ${safe(item.hint)}` : ""}</span></button>`).join("")
      : `<p class="cmdk-empty">没有找到“${safe(query)}”。可以搜页面、产品、设施、材料计划或原件文件名。</p>`;
  }
  function openCustomerSearch() {
    if (!customerPortalData || !$("#portal").classList.contains("portal--real-customer")) return;
    $("#cmdkLayer").hidden = false;
    $("#cmdkInput").value = "";
    renderCustomerSearch();
    $("#cmdkInput").focus();
  }
  function closeCustomerSearch() { $("#cmdkLayer").hidden = true; $("#cmdkTrigger").focus(); }
  function runCustomerSearch(index) {
    const item = customerSearchList[index];
    if (!item) return;
    $("#cmdkLayer").hidden = true;
    if (item.action.detail) openCustomerDrawer(item.action.detail, $("#cmdkTrigger"));
    else setCustomerPortalView(item.action.view, true);
  }
  $("#cmdkTrigger")?.addEventListener("click", openCustomerSearch);
  $("#cmdkBackdrop")?.addEventListener("click", closeCustomerSearch);
  $("#cmdkInput")?.addEventListener("input", renderCustomerSearch);
  $("#cmdkResults")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-cmdk-index]");
    if (item) runCustomerSearch(Number(item.dataset.cmdkIndex));
  });
  $("#cmdkLayer")?.addEventListener("keydown", (event) => {
    const items = [...$("#cmdkResults").querySelectorAll("[data-cmdk-index]")];
    const at = items.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); closeCustomerSearch(); }
    else if (event.key === "ArrowDown" && items.length) { event.preventDefault(); items[Math.min(at + 1, items.length - 1)].focus(); }
    else if (event.key === "ArrowUp" && items.length) { event.preventDefault(); (at <= 0 ? $("#cmdkInput") : items[at - 1]).focus(); }
    else if (event.key === "Enter" && event.target === $("#cmdkInput")) { event.preventDefault(); runCustomerSearch(0); }
  });
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && customerPortalData && $("#portal").classList.contains("portal--real-customer") && !$("#portal").hidden) {
      event.preventDefault();
      if ($("#cmdkLayer").hidden) openCustomerSearch(); else closeCustomerSearch();
    } else if (event.key === "Escape" && customerDrawerKey && !$("#drawerLayer").hidden) closeCustomerDrawer();
  });
  $("#notifButton")?.addEventListener("click", (event) => {
    if (customerPortalData && $("#portal").classList.contains("portal--real-customer")) openCustomerDrawer("bell", event.currentTarget);
  });
  // Inside the drawer: open another record, download the original, or go to a page.
  $("#drawerBody")?.addEventListener("click", (event) => {
    if (!customerDrawerKey) return;
    const detail = event.target.closest("[data-customer-detail]");
    if (detail) { renderCustomerDrawer(detail.dataset.customerDetail); $("#drawer").focus(); return; }
    const download = event.target.closest("[data-customer-evidence-download]");
    if (download) {
      const evidence = (customerPortalData?.evidence || []).find((item) => item.id === download.dataset.customerEvidenceDownload);
      if (evidence) downloadCustomerEvidence({ id: evidence.id, filename: evidence.filename }, download, $("#drawerBody .record-detail__status"));
      return;
    }
    const go = event.target.closest("[data-customer-view]");
    if (go) {
      closeCustomerDrawer();
      if (go.dataset.noticeProject) { selectCustomerProject(go.dataset.noticeProject); }
      setCustomerPortalView(go.dataset.customerView, true);
    }
  });
  $("#drawerClose")?.addEventListener("click", () => { customerDrawerKey = null; });
  $("#drawerBackdrop")?.addEventListener("click", () => { customerDrawerKey = null; });

  const customerTrialCn = () => state.importedTrial?.cnCode || customerPortalData?.origin?.cnCode || null;
  async function loadCustomerCnCatalog() {
    if (customerCnCatalog.length) return customerCnCatalog;
    if (!customerCnCatalogPromise) customerCnCatalogPromise = fetch("/calculator/data/cn-codes.json")
      .then((response) => { if (!response.ok) throw new Error("CN 目录加载失败，请刷新重试"); return response.json(); })
      .then((rows) => {
        if (!Array.isArray(rows) || !rows.every((item) => item.cnCode && item.zh && item.sector)) throw new Error("CN 目录格式不正确");
        customerCnCatalog = rows;
        const datalist = $("#customerCnOptions");
        datalist.replaceChildren(...rows.map((item) => new Option(`${item.cnCode} · ${item.zh}`, item.cnCode)));
        // The trial's CN code, from this browser or from the lead the enterprise was opened from, comes preselected.
        const trialCn = customerTrialCn();
        if (trialCn && rows.some((item) => item.cnCode === trialCn) && !customerCnExisting.has(trialCn)) customerCnSelected.add(trialCn);
        renderCustomerCnPicker();
        renderCustomerProductSectors();
        return rows;
      })
      .catch((error) => { customerCnCatalogPromise = null; $("#customerCnSearchStatus").textContent = error.message; throw error; });
    return customerCnCatalogPromise;
  }

  function renderCustomerCnPicker() {
    if (!customerCnCatalog.length) return;
    const query = $("#customerCnSearch").value.trim().toLowerCase();
    const codeQuery = query.replace(/\s+/g, "");
    const results = $("#customerCnResults");
    results.replaceChildren();
    const matches = !query ? [] : customerCnCatalog.filter((item) =>
      item.cnCode.includes(codeQuery) || item.zh.toLowerCase().includes(query) || item.description.toLowerCase().includes(query)
    );
    const trialCn = customerTrialCn();
    $("#customerCnSearchStatus").textContent = !query
      ? `${trialCn && customerCnSelected.has(trialCn) ? `已按你之前的试算预选 CN ${trialCn}，请核对；不对可以移除。` : ""}目录有 ${customerCnCatalog.length} 条编码。输入品名或编码查看候选，也可批量粘贴完整编码。`
      : matches.length ? `找到 ${matches.length} 条候选${matches.length > 30 ? "，显示前 30 条，请继续缩小范围" : ""}。点击“加入”可连续选择。` : "没有找到匹配编码，请核对报关资料或更换关键词。";
    for (const item of matches.slice(0, 30)) {
      const row = document.createElement("li");
      const label = document.createElement("div");
      const code = document.createElement("strong");
      code.textContent = item.cnCode;
      const name = document.createElement("small");
      name.textContent = `${customerSectorLabels[item.sector] || item.sector} · ${item.zh}`;
      label.append(code, name);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button button--secondary";
      button.disabled = customerCnExisting.has(item.cnCode);
      button.textContent = button.disabled ? "已保存" : customerCnSelected.has(item.cnCode) ? "移除" : "加入";
      button.setAttribute("aria-label", `${button.textContent} CN ${item.cnCode} ${item.zh}`);
      button.addEventListener("click", (event) => {
        if (customerCnSelected.has(item.cnCode)) customerCnSelected.delete(item.cnCode);
        else if (customerCnSelected.size < 50) customerCnSelected.add(item.cnCode);
        else { $("#customerCnSaveFeedback").textContent = "每次最多选择 50 个 CN 码，请先保存当前清单。"; return; }
        renderCustomerCnPicker();
        if (event.detail === 0) $("#customerCnSearch").focus();
      });
      row.append(label, button);
      results.append(row);
    }
    const selectedList = $("#customerCnSelected");
    selectedList.replaceChildren();
    for (const code of customerCnSelected) {
      const item = customerCnCatalog.find((row) => row.cnCode === code);
      if (!item) continue;
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = `${code} · ${customerSectorLabels[item.sector] || item.sector} · ${item.zh}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "link-button";
      remove.textContent = "移除";
      remove.setAttribute("aria-label", `移除 CN ${code}`);
      remove.addEventListener("click", (event) => {
        customerCnSelected.delete(code);
        renderCustomerCnPicker();
        if (event.detail === 0) $("#customerCnSearch").focus();
      });
      row.append(label, remove);
      selectedList.append(row);
    }
    $("#customerCnSelectedCount").textContent = String(customerCnSelected.size);
    $("#customerCnSelection").hidden = customerCnSelected.size === 0;
    $("#customerCnSave").disabled = customerCnSelected.size === 0;
  }

  function renderCustomerProductSectors() {
    if (!customerPortalData || !customerCnCatalog.length) return;
    for (const label of document.querySelectorAll("#customerProductList [data-product-id]")) {
      const record = customerPortalData.records?.find((item) => item.id === label.dataset.productId);
      const code = record?.cnCode;
      const catalog = customerCnCatalog.find((item) => item.cnCode === code);
      if (record && catalog) label.querySelector("small").textContent = `CN ${code}${record.variant ? ` · ${record.variant}` : ""} · ${customerSectorLabels[catalog.sector] || catalog.sector}`;
    }
  }

  function renderCustomerPreviousProducts(data, project, canEdit) {
    const option = $("#customerPreviousProductOption");
    option.hidden = !canEdit;
    if (!canEdit) return;
    const available = (data.masters || []).filter((item) => item.kind === "product"
      && item.uses?.some((use) => use.year < project.year)
      && !item.uses.some((use) => use.projectId === project.id));
    const years = [...new Set(available.flatMap((item) => item.uses.filter((use) => use.year < project.year).map((use) => use.year)))].sort((a, b) => b - a);
    const yearSelect = $("#customerPreviousYear");
    const selectedYear = Number(yearSelect.value);
    yearSelect.replaceChildren(...years.map((year) => new Option(`${year} 年度`, String(year))));
    const year = years.includes(selectedYear) ? selectedYear : years[0];
    if (year) yearSelect.value = String(year);
    yearSelect.closest("label").hidden = !years.length;
    const list = $("#customerPreviousProductList");
    list.replaceChildren();
    for (const item of available.filter((master) => master.uses.some((use) => use.year === year))) {
      const row = document.createElement("li");
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = item.id;
      const text = document.createElement("span");
      const name = document.createElement("strong");
      name.textContent = item.name;
      const meta = document.createElement("small");
      meta.textContent = `CN ${item.cnCode}${item.variant ? ` · ${item.variant}` : ""} · 主档第 ${item.revision} 版`;
      text.append(name, meta);
      label.append(checkbox, text);
      row.append(label);
      list.append(row);
    }
    $("#customerPreviousProductEmpty").textContent = years.length
      ? "选择要加入本年度的产品；每次最多 50 项，带入后请核对详情。"
      : "暂无可从往年带入的产品，或往年产品已全部加入本年度。";
    $("#customerPreviousProductAdd").hidden = !years.length;
    $("#customerPreviousProductAdd").disabled = true;
  }

  async function scopeRevisionBody(body) {
    const mutation = ["update_record", "add_products", "reuse_masters", "adopt_master"].includes(body?.operation)
      || (body?.operation === "decide_scope_candidate" && body.decision === "accept")
      || (!body?.operation && ["product", "facility", "production_link"].includes(body?.kind));
    if (!mutation) return body;
    const record = (customerPortalData?.records || []).find((item) => item.id === body.recordId);
    const candidate = (customerPortalData?.scope?.candidates || []).find((item) => item.id === body.candidateId);
    const projectId = body.projectId || record?.projectId || candidate?.projectId;
    const project = (customerPortalData?.projects || []).find((item) => item.id === projectId);
    if (project?.status !== "ACTIVE" || project.sealedAt) return body;
    if (typeof body.changeReason === "string" && body.changeReason.trim()) return { ...body, changeReason: body.changeReason.trim() };
    const dialog = $("#portalScopeChangeDialog");
    const form = $("#portalScopeChangeForm");
    form.reset();
    form.elements.reason.value = body.note || "";
    const reason = await new Promise((resolve, reject) => {
      let confirmed = false;
      const submit = (event) => { event.preventDefault(); if (form.reportValidity()) { confirmed = true; dialog.close(); } };
      const cancel = () => dialog.close();
      const close = () => {
        form.removeEventListener("submit", submit);
        $("#portalScopeChangeCancel").removeEventListener("click", cancel);
        confirmed ? resolve(form.elements.reason.value.trim()) : reject(Object.assign(new Error("已取消修订。"), { code: "ACTION_CANCELLED" }));
      };
      form.addEventListener("submit", submit);
      $("#portalScopeChangeCancel").addEventListener("click", cancel);
      dialog.addEventListener("close", close, { once: true });
      dialog.showModal();
      form.elements.reason.focus();
    });
    return body.operation === "decide_scope_candidate" ? { ...body, note: reason } : { ...body, changeReason: reason };
  }

  function syncCustomerRouteSteps(form) {
    const visible = form.elements.outsourcedStatus.value === "YES";
    const section = form.querySelector("[data-route-step-fields]");
    section.hidden = !visible;
    if (visible && !form.querySelector("[data-route-step-rows] [data-step-row]")) {
      form.querySelector("[data-route-step-rows]").insertAdjacentHTML("beforeend", customerStepRow());
    }
    section.querySelectorAll("input, select").forEach((control) => { control.disabled = !visible; });
  }

  async function portalCustomerApi(path, { method = "GET", body, token } = {}) {
    if (path === "/api/portal-workspace" && body) body = await scopeRevisionBody(body);
    const response = await fetch(path, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).catch(() => { throw Object.assign(new Error("网络连接失败，请检查网络后重试"), { code: "NETWORK_ERROR" }); });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.ok !== true) {
      const code = payload.error?.code || "INTERNAL_ERROR";
      if (code === "AUTH_REQUIRED" && path.startsWith("/api/portal-workspace") && method !== "DELETE") {
        // Say why, keep the address, and come back to the same page after signing in.
        const email = customerPortalData?.user?.email || pendingExpiredEmail || "";
        // The first page that noticed is where to come back to; later failing calls do not change it.
        if (!customerReturnView && customerPortalView !== "home") customerReturnView = customerPortalView;
        pendingExpiredEmail = email;
        clearPortalCustomerSession();
        LuminoAuthStore.removeItem("lumino-portal-session-mode");
        unmountRealCustomerPages();
        clearRealCustomerViewData();
        $("#portal").hidden = true;
        $("#loginScreen").hidden = false;
        if (email) {
          $("#loginEmail").value = email;
          $("#passwordEmailLabel").textContent = email;
          const note = $("#loginSessionNote");
          note.textContent = `登录已过期（超过 12 小时没有操作、已在别处退出，或账号被停用）。请重新输入密码${method === "GET" ? "。" : "；刚才的操作没有提交，登录后会回到原页面，请再提交一次。"}`;
          note.hidden = false;
          setLoginStep("password", true);
        } else setLoginStep("email", true);
      }
      // Wrong password: how many tries are left before the 15-minute lock.
      const left = Number(response.headers.get("X-Login-Attempts-Left") ?? NaN);
      const message = code === "AUTH_REQUIRED" ? (path === "/api/portal-login" ? `邮箱或密码错误${Number.isFinite(left) && left <= 3 ? `。再错 ${left} 次将锁定 15 分钟` : ""}。` : "登录已过期，请重新登录。")
        : code === "ANNUAL_SEALED" ? "本年度已封存。需要修改时，由企业管理员或项目协调人在“年度项目”说明原因并开启更正版本。"
        : code === "RATE_LIMITED" ? "尝试次数过多，已锁定 15 分钟。忘记密码请联系企业管理员在“成员与权限”重新生成设置密码链接。"
          : code === "DEPENDENCY_UNAVAILABLE" ? `${path === "/api/portal-login" ? "企业登录服务" : "项目服务"}暂不可用，请稍后重试或联系管理员`
            : code === "VALIDATION_FAILED" ? (fieldErrorText(payload.error?.fieldErrors) || "请检查填写内容")
              : "服务暂时不可用，请稍后重试";
      throw Object.assign(new Error(message), { code, status: response.status, fieldErrors: payload.error?.fieldErrors || [] });
    }
    return payload.data;
  }

  // A field error the server names by code, said in Chinese; the code also reaches the caller.
  const FIELD_ERROR_TEXT = {
    CN_MAPPING_CONFIRMATION_REQUIRED: "原件上的中国商品编码与欧盟 CN 前 6 位相同、第 7–8 位不同。请核对产品归类，并勾选确认对应关系后再提交。",
  };
  function fieldErrorText(fieldErrors) {
    return (fieldErrors || []).map((item) => FIELD_ERROR_TEXT[item.code]).find(Boolean) || "";
  }

  function clearPortalCustomerSession() {
    LuminoAuthStore.removeItem(portalCustomerTokenKey);
    customerWorkspaceStep = null;
  }

  async function revokePortalCustomerSession() {
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    clearPortalCustomerSession();
    unmountRealCustomerPages();
    clearRealCustomerViewData();
    if (token) {
      try { await portalCustomerApi("/api/portal-workspace", { method: "DELETE", token }); } catch (_) { /* Session expires server-side. */ }
    }
  }

  function resetCustomerRecordForm(form) {
    form.reset();
    delete form.dataset.recordId;
    if (form.id === "customerProductEditForm") {
      form.querySelector("[data-precursor-rows]").replaceChildren();
      $("#customerProductPrecursors").open = false;
    }
    if (form.id === "customerProductAddForm") {
      delete form.dataset.splitFrom;
      $("#customerProductSplitFields").hidden = true;
      $("#customerProductSplitFields").querySelector("[data-split-purchased]").hidden = true;
      form.elements.variant.required = false;
      form.elements.cnCode.readOnly = false;
      form.elements.precursorCnCode.required = false;
      form.elements.precursorSupplier.required = false;
    }
    form.querySelector('button[type="submit"]').textContent = form.id === "customerProductEditForm" ? "保存修改" : {
      product: "保存产品", facility: "保存设施",
    }[form.dataset.customerRecord];
    const cancel = form.querySelector("[data-customer-cancel]");
    if (cancel && form.id !== "customerProductEditForm") cancel.hidden = true;
    if (form.id === "customerProductAddForm") $("#customerProductManual").open = false;
    if (form.id === "customerProductEditForm" && $("#customerProductEditDialog").open) $("#customerProductEditDialog").close();
  }

  function setCustomerPortalView(view, focus = false) {
    window.setTimeout(() => { window.renderLedgerPanel?.(); window.hydrateUsageOriginals?.(); }, 0);
    const cbamViews = REAL_CBAM_VIEWS;
    // Only the administrator or coordinator creates the year; others wait on the workbench.
    if ((cbamViews.has(view) || view === "setup") && !customerPortalData?.projects?.length
      && !(customerPortalData?.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role))) {
      toast(`年度项目由${(customerPortalData?.team || []).filter((member) => member.roles.some((role) => ["customer_admin", "customer_owner"].includes(role))).map((member) => member.name).join("或") || "企业管理员"}建立，建好后就能进入 CBAM。`);
      view = "home";
    }
    if (cbamViews.has(view) && !customerPortalData?.projects?.length) {
      customerWorkspaceStep = "identity";
      setCustomerWorkspaceStep("identity");
      view = "setup";
    }
    // A CBAM page not in this person's menu (reached by search, a link or the Agent) is not
    // shown with someone else's empty view: the person is told and taken to their own page.
    if (cbamViews.has(view) && customerPortalData?.projects?.length) {
      const roles = customerPortalData?.user?.roles || [];
      const mine = customerCbamNav(roles).map(([key]) => key);
      const canSeeProjectDetail = view === "roadmap" || (view === "annual" && roles.some((role) => ["customer_admin", "customer_owner"].includes(role)));
      if (mine.length && !mine.includes(view) && !canSeeProjectDetail) { toast("当前角色看不到这一页，已打开你负责的页面。"); view = customerCbamHome(roles); }
    }
    if (!["home", "services", ...REAL_CBAM_VIEWS, "tasks", "assets", "deliverables", "setup", "members", "new-year"].includes(view)) return;
    if (view === "new-year" && !customerCanEdit()) view = customerCbamHome(customerPortalData?.user?.roles);
    if (view === "members" && !canManageMembers()) view = "home";
    customerPortalView = view;
    placeCustomerEvidence(view);
    if (view === "members") void loadMembers();
    document.querySelectorAll("[data-customer-view-panel]").forEach((panel) => { panel.hidden = panel.dataset.customerViewPanel !== view; });
    const project = customerProject();
    syncRealCustomerShell(view, project);
    if (focus) {
      const panel = document.querySelector(`[data-customer-view-panel="${view}"]`);
      const title = panel?.querySelector("h1");
      if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function renderCustomerPortalPages(data, project, counts) {
    renderTenantWorkbench(data, project, counts);
    document.querySelector('[data-customer-view-panel="services"]').innerHTML = servicesHubMarkup(data);
    renderTenantCbamWork(data, project, counts);
    const projectRecords = project ? (data.records || []).filter((record) => record.projectId === project.id) : [];
    const products = projectRecords.filter((record) => record.kind === "product");
    const facilities = projectRecords.filter((record) => record.kind === "facility");
    const links = projectRecords.filter((record) => record.kind === "production_link");
    const allDefault = products.length > 0 && products.every((record) => record.cbamMethod === "EU_DEFAULT");
    stashedSections.customerProductionLinksSection.hidden = allDefault;
    const linkForm = $("#customerProductionLinkForm");
    const canEditLinks = !project?.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project?.status) && data.user.roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const canLink = canEditLinks && !allDefault && products.length > 0 && facilities.length > 0;
    linkForm.hidden = !canLink;
    $("#customerProductionLinksSetup").hidden = !canEditLinks || allDefault || canLink;
    $("#customerProductionLinksHint").textContent = !project
      ? "先启动年度项目，再建立产品与设施关系。"
      : !products.length || !facilities.length
        ? "请先保存至少一个产品 CN 码和一座生产设施。"
        : links.length ? `已建立 ${links.length} 条生产关系，可继续补充或修改。` : "选择一个产品和实际生产它的设施；一个产品可以关联多座设施。";
    for (const [name, records, label] of [
      ["productId", products, customerProductLabel],
      ["facilityId", facilities, (record) => `${record.name} · ${record.location}`],
    ]) {
      const select = linkForm.elements.namedItem(name);
      const previous = select.value;
      select.replaceChildren(new Option("请选择", ""), ...records.map((record) => new Option(label(record), record.id)));
      if (records.some((record) => record.id === previous)) select.value = previous;
    }
    const linksList = $("#customerProductionLinksList");
    linksList.replaceChildren();
    for (const link of links) {
      const product = products.find((record) => record.id === link.productId);
      const facility = facilities.find((record) => record.id === link.facilityId);
      const item = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = `${product ? customerProductLabel(product) : "产品待核对"} · ${facility?.name || "设施待核对"}${link.processSummary ? ` · ${link.processSummary}` : ""}`;
      item.append(label);
      if (canLink) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "text-button";
        edit.textContent = "修改";
        edit.addEventListener("click", () => {
          linkForm.dataset.recordId = link.id;
          linkForm.elements.productId.value = link.productId;
          linkForm.elements.facilityId.value = link.facilityId;
          linkForm.elements.processSummary.value = link.processSummary || "";
          linkForm.querySelector('button[type="submit"]').textContent = "保存修改";
          $("#customerProductionLinkCancel").hidden = false;
          linkForm.elements.productId.focus();
        });
        item.append(edit);
      }
      linksList.append(item);
    }

    const linkedFacilityIds = new Set(links.map((link) => link.facilityId));
    const linkedFacilities = facilities.filter((facility) => linkedFacilityIds.has(facility.id));
    const planForm = $("#customerMaterialPlanForm");
    const previousFacility = planForm.elements.facilityId.value;
    const previousQuarter = planForm.elements.quarter.value;
    planForm.hidden = !canEditLinks || linkedFacilities.length === 0;
    planForm.elements.facilityId.replaceChildren(new Option("请选择设施", ""), ...linkedFacilities.map((facility) => new Option(facility.name, facility.id)));
    if (linkedFacilityIds.has(previousFacility)) planForm.elements.facilityId.value = previousFacility;
    planForm.elements.quarter.value = previousQuarter;
    // Facility, then period, then item: the order people look for them in.
    const defaultDocuments = customerPlanFiles(customerPortalData, project).some((item) => item.record.dataItemCode === "SCOPE_DOCUMENTS");
    const materialRequests = projectRecords.filter((record) => record.kind === "material_request" && (customerDataItems[record.dataItemCode] || customerSupportItems[record.dataItemCode] || defaultDocuments && record.dataItemCode === "SCOPE_DOCUMENTS"))
      .sort((a, b) => String(a.title).localeCompare(String(b.title), "zh-CN", { numeric: true }));
    $("#customerMaterialPlanHint").textContent = !project
      ? "先建立年度项目和生产关系。"
      : !linkedFacilities.length
        ? "先建立产品与设施的生产关系，再确定要收集的资料。"
        : customerPlanFiles(customerPortalData, project).length ? `已有 ${customerPlanFiles(customerPortalData, project).length} 项材料计划。` : "按设施、季度和资料类型建立；天然气只为实际使用的设施建立，无需一次列齐。";
    const materialList = $("#customerMaterialPlanList");
    materialList.replaceChildren();
    for (const plan of customerPlanFiles(customerPortalData, project)) {
      const item = document.createElement("li");
      item.textContent = customerPlanLine(plan);
      materialList.append(item);
    }
    const evidenceForm = $("#customerEvidenceForm");
    const priorRequestId = evidenceForm.elements.materialRequestId.value;
    const uploadEnabled = Boolean(data.capabilities?.evidenceUpload);
    const contributorOnly = data.user.roles.includes("customer_contrib")
      && !data.user.roles.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const canUploadEvidence = !project?.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project?.status)
      && data.user.roles.some((role) => ["customer_admin", "customer_owner", "customer_contrib"].includes(role))
      && (!contributorOnly || materialRequests.length > 0);
    evidenceForm.hidden = !uploadEnabled || !project || !canUploadEvidence;
    // Approvers do not upload: the whole section stays out of their way.
    document.querySelector(".customer-evidence").hidden = Boolean(project) && !data.user.roles.some((role) => ["customer_admin", "customer_owner", "customer_contrib"].includes(role));
    evidenceForm.elements.materialRequestId.replaceChildren(new Option("请选择材料计划", ""),
      ...(!contributorOnly ? [new Option("不确定 · 交给 Agent 判断设施、季度和资料类型", "UNFILED")] : []),
      ...materialRequests.map((request) => new Option(request.title, request.id)));
    evidenceForm.elements.materialRequestId.value = materialRequests.some((request) => request.id === priorRequestId)
      ? priorRequestId : contributorOnly ? materialRequests[0]?.id || "" : "UNFILED";
    syncCustomerEvidenceFields(evidenceForm);
    renderCustomerEvidenceReplacementOptions();
    $("#customerEvidenceHint").textContent = project?.sealedAt ? (customerCanEdit() ? "本年度已封存，资料只读。需要补充时，请先在年度项目中开启更正版本。" : "本年度已封存，资料只读。需要补充时，请联系企业管理员或项目协调人开启更正版本。")
      : !uploadEnabled
      ? "正式文件上传尚未开通，请先保存材料计划；资料不会存入浏览器缓存。"
      : contributorOnly ? "请选择分配给你的材料计划上传原件；项目协调人会具名核对读出的数值。"
        : "直接上传账单、台账、发票、领料单等资料，由 Agent 判断属于哪个设施、季度和资料类型；也可以选择已有的材料计划。上传后先做安全检查，用量要由具名人员确认后才算数。";
    const evidenceList = $("#customerEvidenceList");
    evidenceList.replaceChildren();
    // While filed files are still being checked, parsed or read, the page fetches again quietly (see scheduleScopeRefresh).
    const reading = new Map((data.usage?.extractions || []).map((job) => [job.evidenceId, job.status]));
    const busy = (data.evidence || []).some((item) => item.projectId === project?.id && item.materialRequestId
      && (["QUEUED", "RUNNING"].includes(item.scanStatus) || (item.scanStatus === "CLEAN" && ["QUEUED", "RUNNING"].includes(item.parseStatus))
        || ["QUEUED", "RUNNING"].includes(reading.get(item.id))));
    evidenceList.toggleAttribute("data-scope-pending", busy);
    for (const evidence of (data.evidence || []).filter((item) => item.projectId === project?.id)) {
      const request = materialRequests.find((item) => item.id === evidence.materialRequestId);
      if (!request) continue;
      const item = document.createElement("li");
      const label = document.createElement("span");
      const replaced = (data.evidence || []).find((item) => item.id === evidence.supersedesEvidenceId);
      const replacement = (data.evidence || []).find((item) => item.supersedesEvidenceId === evidence.id);
      label.textContent = `${request.title} · ${evidence.filename} · 第 ${evidence.version} 次上传${replaced ? `（更正 ${replaced.filename}）` : ""} · ${replacement ? `已被 ${replacement.filename} 更正` : evidence.scanStatus === "REJECTED" ? "安全检查未通过 · 已拦截，不会被读取" : customerEvidenceStatusLabel(evidence, customerPortalData?.usage)}`;
      const download = document.createElement("button");
      download.type = "button";
      download.className = "text-button";
      download.textContent = uploadEnabled && evidence.scanStatus === "CLEAN" ? "下载" : "暂不可下载";
      download.disabled = !uploadEnabled || evidence.scanStatus !== "CLEAN";
      download.addEventListener("click", () => downloadCustomerEvidence(evidence, download));
      item.append(label, download);
      // A mistaken upload can be voided while no confirmed value comes from it.
      if (customerCanVoid(data, evidence) && !replacement) {
        const discard = document.createElement("button");
        discard.type = "button";
        discard.className = "text-button";
        discard.textContent = "作为误传作废";
        discard.dataset.evidenceVoid = evidence.id;
        discard.dataset.filename = evidence.filename;
        item.append(discard);
      }
      if (uploadEnabled && evidence.scanStatus === "FAILED" && evidence.scanErrorCode !== "OBJECT_INTEGRITY_MISMATCH") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "text-button";
        retry.textContent = "重试检查";
        retry.addEventListener("click", () => retryCustomerEvidenceScan(evidence.id, retry));
        item.append(retry);
      }
      evidenceList.append(item);
    }
    // Few files, or files still being read: shown open; a full year of files stays folded.
    const fileCount = evidenceList.children.length;
    $("#customerEvidenceFold").hidden = !fileCount;
    $("#customerEvidenceFold").open = busy || fileCount <= 6;
    $("#customerEvidenceFoldLabel").textContent = `已上传的资料（${fileCount} 份）${busy ? " · 有资料正在处理" : ""}`;

    $("#customerFilingPanel").innerHTML = customerFilingSection(data, project, projectRecords);
    renderTenantGlobalPages(data, project, projectRecords, links);
    stashCustomerSections();
    renderTenantCbamDetails(data, project, projectRecords, counts, customerProductTab, customerDataTab);
    placeCustomerSections();
    renderRealCbamPages(data, project);
    placeCustomerEvidence(customerPortalView);
  }

  // Keep the upload form out of the overview; move its live DOM node between role material pages.
  function placeCustomerEvidence(view) {
    const evidence = document.querySelector(".customer-evidence");
    const slot = view === "assigned" ? document.querySelector('[data-customer-view-panel="assigned"] [data-real-evidence-slot]')
      : view === "data-calculation" && customerDataTab === "data" ? document.querySelector('[data-customer-view-panel="data-calculation"] [data-real-evidence-slot]') : null;
    if (!evidence) return;
    if (slot) slot.append(evidence);
    else if (!evidence.closest('[data-customer-view-panel="cbam"]')) $("#customerCbamWorkFrame").after(evidence);
    evidence.hidden = !slot;
  }

  // Leaving it to the Agent needs no document type and replaces nothing.
  function syncCustomerEvidenceFields(form) {
    const unfiled = form.elements.materialRequestId.value === "UNFILED";
    for (const name of ["declaredDocumentType", "supersedesEvidenceId"]) {
      const label = form.elements[name].closest("label");
      if (label) label.hidden = unfiled;
    }
  }

  function renderCustomerEvidenceReplacementOptions() {
    const form = $("#customerEvidenceForm");
    const requestId = form.elements.materialRequestId.value;
    const current = form.elements.supersedesEvidenceId.value;
    const evidence = customerPortalData?.evidence || [];
    const replacedIds = new Set(evidence.map((item) => item.supersedesEvidenceId).filter(Boolean));
    const available = evidence.filter((item) => item.materialRequestId === requestId && !replacedIds.has(item.id));
    form.elements.supersedesEvidenceId.replaceChildren(new Option("新增资料，不替代已有文件", ""),
      ...available.map((item) => new Option(`更正：${item.filename}（第 ${item.version} 次上传）`, item.id)));
    if (available.some((item) => item.id === current)) form.elements.supersedesEvidenceId.value = current;
  }

  const CUSTOMER_SETUP_STEPS = ["identity", "product", "facility", "review"];
  const customerSetupStepKey = (data, project) => `lumino-portal-setup-step:${data.tenant.id}:${data.user.id}:${project.id}`;

  function restoredCustomerWorkspaceStep(data, project, counts, defaultsOnly) {
    if (!project) return "identity";
    let savedStep = null;
    try { savedStep = window.sessionStorage.getItem(customerSetupStepKey(data, project)); } catch { /* optional */ }
    return CUSTOMER_SETUP_STEPS.includes(savedStep) ? savedStep : !counts.product ? "product" : !counts.facility && !defaultsOnly ? "facility" : "review";
  }

  function setCustomerWorkspaceStep(step, focus = false) {
    const hasProject = !$("#customerProjectSummary").hidden;
    if (!CUSTOMER_SETUP_STEPS.includes(step) || (!hasProject && step !== "identity")) return;
    customerWorkspaceStep = step;
    if (hasProject) {
      const project = customerProject();
      if (project) try { window.sessionStorage.setItem(customerSetupStepKey(customerPortalData, project), step); } catch { /* optional */ }
    }
    document.querySelectorAll("[data-customer-step]").forEach((button) => {
      button.disabled = !hasProject && button.dataset.customerStep !== "identity";
      if (button.dataset.customerStep === step) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    });
    document.querySelectorAll("[data-customer-step-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.customerStepPanel !== step;
    });
    if (focus) {
      const target = hasProject ? document.querySelector(`[data-customer-step-panel="${step}"] h3`) : $("#customerSetupForm h2");
      if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }); }
      $("#customerSetupNav").scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    }
  }

  // The newest year by default; a chosen year lasts for this browser tab.
  function customerProject() {
    const projects = customerPortalData?.projects || [];
    let chosen = null;
    try { chosen = window.sessionStorage.getItem("lumino-portal-customer-project"); } catch { /* optional */ }
    return projects.find((item) => item.id === chosen) || projects[0];
  }

  function selectCustomerProject(projectId) {
    try { window.sessionStorage.setItem("lumino-portal-customer-project", projectId); } catch { /* optional */ }
    document.querySelectorAll("[data-customer-record]").forEach(resetCustomerRecordForm);
    const linkForm = $("#customerProductionLinkForm");
    linkForm.reset();
    delete linkForm.dataset.recordId;
    linkForm.querySelector('button[type="submit"]').textContent = "保存生产关系";
    $("#customerProductionLinkCancel").hidden = true;
    customerCnSelected.clear();
    customerWorkspaceStep = null;
    showCustomerWorkspace(customerPortalData);
  }

  async function runCustomerMasterAction(request, done, after, feedback = "#customerAssetsFeedback") {
    const controls = [...document.querySelectorAll("[data-master-reuse], [data-master-adopt], [data-customer-new-year], [data-cbam-bind], [data-cbam-withdraw], [data-cbam-snapshot], [data-cbam-estimate], [data-cbam-nofuel]")].filter((item) => !item.disabled);
    controls.forEach((item) => { item.disabled = true; });
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    let message = done;
    try {
      // Send first: an optional call would skip its argument, and with it the request.
      const result = await portalCustomerApi("/api/portal-workspace", { token, ...request });
      if (typeof done === "function") message = done(result);
      if (after) after(result);
    } catch (error) { message = error.code === "REVISION_CONFLICT" ? "内容已有更新，请核对后再操作。" : error.message || "操作失败，请稍后再试。"; }
    try { showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token })); }
    catch { controls.forEach((item) => { item.disabled = false; }); }
    $(feedback).textContent = message;
    return message;
  }

  function handleCustomerCbamClick(event) {
    const bind = event.target.closest("[data-cbam-bind]");
    const remove = event.target.closest("[data-cbam-withdraw]");
    const snapshot = event.target.closest("[data-cbam-snapshot]");
    const project = customerProject();
    const run = (method, body, done) => void runCustomerMasterAction({ method, body }, done, null, "#customerCbamFeedback");
    if (bind && window.confirm(bind.dataset.cbamReplaces ? "改用更正后的数据？原来的使用记录会保留在历史中。" : `确认这条数据适用于 ${project.year} 年度 CBAM？`)) {
      run("PUT", { operation: "bind_cbam_usage", projectId: project.id, factId: bind.dataset.cbamBind, factVersionId: bind.dataset.cbamVersion, replacesBindingId: bind.dataset.cbamReplaces || null }, "已用于本年度 CBAM。");
    } else if (remove && window.confirm("不再将这条数据用于本年度 CBAM？已锁定的快照不受影响。")) {
      run("PATCH", { operation: "withdraw_cbam_binding", bindingId: remove.dataset.cbamWithdraw }, "已移除。");
    } else if (snapshot && window.confirm("锁定当前输入？快照创建后不能修改。")) {
      run("PUT", { operation: "create_cbam_snapshot", projectId: project.id }, "已锁定输入快照。");
    }
    const estimate = event.target.closest("[data-cbam-estimate]");
    const noFuel = event.target.closest("[data-cbam-nofuel]");
    if (estimate) run("PUT", { operation: "create_cbam_estimate", snapshotId: estimate.dataset.cbamEstimate }, "已完成内部测算。");
    if (noFuel) {
      const facility = customerPortalData.records.find((record) => record.id === noFuel.dataset.cbamNofuel);
      const state = noFuel.dataset.state === "declare";
      if (window.confirm(state ? `以你的名义声明：${facility.name} 在 ${project.year} 年度厂内没有任何燃料燃烧（含锅炉、烘干、发电机、火焰切割）。确认？` : "撤回该声明？")) {
        run("PATCH", { operation: "update_record", recordId: facility.id, kind: "facility", record: { name: facility.name, location: facility.location, noFuel: state } }, state ? ((customerPortalData.cbam || []).find((item) => item.projectId === project.id)?.snapshots?.length ? "已记录声明，请重新锁定快照。" : "已记录声明。") : "已撤回声明。");
      }
    }
    return Boolean(bind || remove || snapshot || estimate || noFuel);
  }

  function handleCustomerMasterClick(event) {
    const reuse = event.target.closest("[data-master-reuse]");
    const adopt = event.target.closest("[data-master-adopt]");
    const newYear = event.target.closest("[data-customer-new-year]");
    const project = customerProject();
    if (reuse) void runCustomerMasterAction({ method: "PUT", body: { operation: "reuse_masters", projectId: project.id, masterIds: reuse.dataset.masterReuse.split(",") } }, (result) => `已加入 ${result.created.length} 项；用量与材料未复制。${result.conflicts.length ? `另有 ${result.conflicts.length} 项与已有同 CN 产品无法区分，请先补充区分名称和前体。` : ""}`);
    else if (adopt && window.confirm(`将 ${project.year} 年度的这项信息更新为主档最新版？已确认的用量不受影响。`)) {
      void runCustomerMasterAction({ method: "PATCH", body: { operation: "adopt_master", recordId: adopt.dataset.masterAdopt, versionId: adopt.dataset.masterVersion } }, "已采用主档最新版。");
    } else if (newYear && !newYear.dataset.previewed && !newYear.closest('[data-customer-view-panel="new-year"]')) {
      setCustomerPortalView("new-year", true);
    } else if (newYear && (newYear.dataset.previewed || window.confirm(`创建 ${newYear.dataset.customerNewYear} 年度项目？上一年度的产品、设施、生产关系、前体和外协会带入，作为草稿由你核对后重新确认；用量数据不带入。`))) {
      let created = false;
      void runCustomerMasterAction({ method: "POST", body: { serviceYear: Number(newYear.dataset.customerNewYear), confirmedTenantName: customerPortalData.tenant.name } },
        (result) => `已切换到 ${newYear.dataset.customerNewYear} 年度项目。${result.carried?.carried ? `已带入 ${result.carried.fromYear} 年度的 ${result.carried.records} 项产品与设施、${result.carried.links} 条生产关系；请到“产品与设施”核对后确认年度范围。` : ""}`, (result) => {
          try { window.sessionStorage.setItem("lumino-portal-customer-project", result.project.id); } catch { /* optional */ }
          customerWorkspaceStep = null;
          created = true;
        }).then((message) => {
          // Land on the new year's current work, where its first step is waiting.
          if (created) setCustomerPortalView("cbam", true);
          toast(message);
        });
    }
    return Boolean(reuse || adopt || newYear);
  }

  // While uploaded scope files are still being checked or read, fetch again quietly.
  let scopeRefresh = null;
  function scheduleScopeRefresh() {
    window.clearTimeout(scopeRefresh);
    if (!document.querySelector("[data-scope-pending]")) return;
    scopeRefresh = window.setTimeout(async () => {
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      if (!token || !document.querySelector("[data-scope-pending]") || document.querySelector(".scope-candidate :focus")) return scheduleScopeRefresh();
      try { showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token })); } catch { /* the next user action reloads */ }
    }, 5000);
  }

  function showCustomerWorkspace(data) {
    customerPortalData = data;
    mountRealCustomerPages();
    window.setTimeout(scheduleScopeRefresh, 0);
    window.setTimeout(() => window.LuminoTenantAgent?.refresh(), 0);
    $("#loginScreen").hidden = true;
    $("#portal").hidden = false;
    $("#customerTenantName").value = data.tenant.name;
    const project = customerProject();
    $("#customerWorkspaceTitle").textContent = project ? `继续完善 ${project.year} 年度项目` : "启动 CBAM 年度项目";
    $("#customerWorkspaceIntro").textContent = project
      ? "已保存的内容会保留在本年度草稿中。可以随时返回项目总览；正式范围确认和测算另有核对门槛。"
      : "先建立年度项目草稿，再逐步核对产品、CN 编码与生产设施。";
    $("#customerSetupForm").hidden = Boolean(project);
    $("#customerProjectSummary").hidden = !project;
    const projectRecords = project ? (data.records || []).filter((record) => record.projectId === project.id) : [];
    const counts = Object.fromEntries(["product", "facility", "material_request", "production_link"].map((kind) => [kind, projectRecords.filter((record) => record.kind === kind).length]));
    const madeProducts = projectRecords.filter((record) => record.kind === "product" && record.origin !== "RESALE");
    const defaultsOnly = madeProducts.length > 0 && madeProducts.every((record) => record.cbamMethod === "EU_DEFAULT");
    for (const [step, label] of Object.entries({
      identity: project ? "已确认" : "待确认",
      product: counts.product ? `已保存 ${counts.product}` : "可后补",
      facility: counts.facility ? `已保存 ${counts.facility}` : defaultsOnly ? "默认值无需登记" : "可后补",
      review: counts.product && (counts.facility || defaultsOnly) ? "可进入" : "可进入草稿",
    })) $(`[data-customer-step-status="${step}"]`).textContent = label;
    if (!customerWorkspaceStep || (!project && customerWorkspaceStep !== "identity")) customerWorkspaceStep = restoredCustomerWorkspaceStep(data, project, counts, defaultsOnly);
    renderCustomerPortalPages(data, project, counts);
    if (project) {
      $("#customerProjectDetail").textContent = `${data.tenant.name} · CBAM ${project.year} 年度项目 · ${counts.product && (counts.facility || defaultsOnly) ? "基础范围已建立" : "范围待完善"}`;
      $("#customerProductNext").dataset.customerStepTarget = defaultsOnly ? "review" : "facility";
      $("#customerProductNext").textContent = !counts.product ? "先跳过产品，继续登记设施 →" : defaultsOnly ? "默认值无需设施，核对范围 →" : "继续登记生产设施 →";
      $("#customerFacilityGuide").textContent = defaultsOnly ? "全部产品采用成品欧盟默认值，无需登记生产设施。可直接核对范围并进入项目。" : "填写实际生产这些产品的工厂或设施。可以先登记主要设施，之后再补充。";
      $("#customerProjectSummary").dataset.projectId = project.id;
      const canEdit = !project.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project.status) && data.user.roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
      document.querySelectorAll("[data-customer-record]").forEach((form) => { form.hidden = !canEdit; });
      $("#customerCnPicker").hidden = !canEdit;
      $("#customerProductManual").hidden = !canEdit;
      $("#customerAddProductButton").hidden = !canEdit;
      $("#customerTenantDisplay").hidden = false;
      $("#customerTenantDisplayName").textContent = data.tenant.name;
      $("#customerTenantEditButton").hidden = !canEdit;
      $("#customerTenantEditForm").hidden = true;
      $("#customerTenantEditForm").elements.tenantName.value = data.tenant.name;
      const descriptions = {
        product: (record) => `CN ${record.cnCode} · ${record.name}${record.variant ? ` · ${record.variant}` : ""}`,
        facility: (record) => `${record.name} · ${record.location}`,
      };
      for (const [kind, listId, countId] of [
        ["product", "customerProductList", "customerProductCount"],
        ["facility", "customerFacilityList", "customerFacilityCount"],
      ]) {
        const records = (data.records || []).filter((record) => record.projectId === project.id && record.kind === kind)
          .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id)));
        const list = $(`#${listId}`);
        list.replaceChildren();
        for (const [index, record] of records.entries()) {
          const item = document.createElement("li");
          const label = document.createElement("span");
          if (kind === "product") {
            item.className = "customer-product-row";
            const number = document.createElement("span");
            number.className = "customer-product-row__number";
            number.textContent = `P-${String(index + 1).padStart(2, "0")}`;
            number.setAttribute("aria-label", `年度清单序号 ${index + 1}`);
            item.append(number);
            label.className = "customer-product-row__label";
            label.dataset.productId = record.id;
            const name = document.createElement("strong");
            name.textContent = record.name;
            name.title = record.name;
            const code = document.createElement("small");
            code.textContent = `CN ${record.cnCode}${record.variant ? ` · ${record.variant}` : ""}`;
            label.append(name, code);
          } else label.textContent = descriptions[kind](record);
          item.append(label);
          if (canEdit) {
            const edit = document.createElement("button");
            edit.type = "button";
            edit.className = kind === "product" ? "icon-button" : "link-button";
            if (kind === "product") {
              edit.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5l4 4L9 19H5v-4L16.5 3.5Z"/></svg>';
              edit.title = "修改资料";
            } else edit.textContent = "修改";
            edit.setAttribute("aria-label", `修改${descriptions[kind](record)}`);
            edit.addEventListener("click", () => {
              const form = kind === "product" ? $("#customerProductEditForm") : document.querySelector('[data-customer-record="facility"]');
              resetCustomerRecordForm(form);
              for (const [key, value] of Object.entries(record)) {
                const input = form.elements.namedItem(key);
                if (input) input.value = value;
              }
              form.dataset.recordId = record.id;
              if (kind === "product") {
                form.querySelector("[data-precursor-rows]").innerHTML = (record.precursors || []).map(customerPrecursorRow).join("");
                $("#customerProductPrecursors").open = Boolean(record.precursors?.length);
                $("#customerProductPrecursorSuggest").hidden = !customerPortalData?.capabilities?.precursorSuggest;
                form.querySelector("[data-precursor-suggestions]").replaceChildren();
                syncCustomerProductOrigin(form);
                $("#customerProductEditTitle").textContent = `修改产品资料 · ${record.cnCode}`;
                $("#customerProductEditDialog").showModal();
              } else {
                form.querySelector('button[type="submit"]').textContent = "保存修改";
                form.querySelector("[data-customer-cancel]").hidden = false;
                form.scrollIntoView({ block: "nearest", behavior: "smooth" });
              }
            });
            if (kind === "product") {
              const actions = document.createElement("div");
              actions.className = "customer-product-row__actions";
              actions.append(edit);
              if (project.status === "SETUP_DRAFT") {
                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "icon-button";
                remove.dataset.customerRemoveProduct = record.id;
                remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 3h4M6 7l1 14h10l1-14M10 11v6M14 11v6"/></svg>';
                remove.title = "删除本年度产品";
                remove.setAttribute("aria-label", `删除本年度产品：${record.name}，CN ${record.cnCode}`);
                remove.addEventListener("click", async () => {
                  const confirmed = await confirmPortalAction({
                    title: "从本年度产品清单删除？",
                    object: `${record.name} · CN ${record.cnCode}`,
                    impact: `将从 ${project.year} 年度清单移出。企业产品主档与审计历史会保留；已有当前年度业务引用时无法删除。`,
                    confirmLabel: "删除本年度产品",
                    trigger: remove,
                  });
                  if (!confirmed) return;
                  remove.disabled = true;
                  try {
                    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
                    const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
                      body: { operation: "remove_product", recordId: record.id } });
                    if (!result.removed) { toast(result.reason || "该产品暂时不能删除。"); return; }
                    showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
                    $("#customerSetupSavedTitle").focus({ preventScroll: true });
                    toast("已从本年度产品清单删除。企业产品主档仍保留。");
                  } catch (error) { toast(error.message || "删除失败，请稍后重试。"); }
                  finally { if (remove.isConnected) remove.disabled = false; }
                });
                actions.append(remove);
              }
              item.append(actions);
            } else item.append(edit);
          }
          list.append(item);
        }
        $(`#${countId}`).textContent = `已保存 ${records.length} 项`;
      }
      // Products the Agent read and nobody has adopted yet: counted here so the wizard does not look empty.
      const waitingProducts = (data.scope?.candidates || []).filter((item) => item.projectId === project.id && item.status === "READY_FOR_REVIEW" && item.kind === "PRODUCT").length;
      $("#customerProductCandidateNotice").hidden = !waitingProducts;
      $("#customerProductCandidateCount").textContent = String(waitingProducts);
      $("#customerProductEmpty").hidden = Boolean(counts.product);
      $("#customerProductEmpty").textContent = waitingProducts
        ? "候选尚未成为已登记产品。请先逐条核对采用，也可稍后再处理。"
        : "尚未登记产品。可以先进入项目草稿，之后继续补充。";
      customerCnExisting = new Set((data.records || []).filter((record) => record.projectId === project.id && record.kind === "product").map((record) => record.cnCode));
      for (const code of customerCnExisting) customerCnSelected.delete(code);
      if (canEdit) void loadCustomerCnCatalog().catch(() => {});
      renderCustomerCnPicker();
      renderCustomerProductSectors();
      renderCustomerPreviousProducts(data, project, canEdit);
      $("#customerOverviewProducts").textContent = String(counts.product);
      $("#customerOverviewFacilities").textContent = String(counts.facility);
      // Agent product candidates count: the wizard may end, and they are adopted on the products page.
      const productsReady = counts.product || waitingProducts;
      const scopeReady = productsReady && (counts.facility || defaultsOnly);
      $("#customerOverviewHint").textContent = !scopeReady
        ? "年度项目已保存为草稿。可以先进入项目上传报关单或产品清单，再补全 CN 编码与生产设施；正式确认范围和测算仍需通过各自的核对。"
        : counts.product ? defaultsOnly ? "产品已选择全默认值。进入项目后继续核对原产国与申报数量；无需登记生产设施。" : "产品与生产设施已保存。进入项目后还需核对并正式确认年度范围。"
          : `Agent 已读出 ${waitingProducts} 项产品候选。进入项目后，在“产品与设施”页逐条核对采用。`;
      $("#customerCompleteSetup").textContent = scopeReady ? "进入项目总览 →" : "进入已保存的项目草稿 →";
    }
    document.querySelectorAll("[data-usage-form]").forEach((usageForm) => syncCustomerUsageForm(usageForm));
    if ($("#customerOutsourcedForm")) syncCustomerOutsourcedForm($("#customerOutsourcedForm"));
    setCustomerWorkspaceStep(customerWorkspaceStep);
    setCustomerPortalView(customerPortalView);
    LuminoAuthStore.setItem("lumino-portal-session-mode", "customer");
    LuminoAuthStore.removeItem("lumino-portal-session-role");
  }

  async function restorePortalCustomerSession({ focus = false } = {}) {
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    if (!token) return false;
    let data;
    try {
      data = await portalCustomerApi("/api/portal-workspace", { token });
    } catch (_) {
      clearPortalCustomerSession();
      LuminoAuthStore.removeItem("lumino-portal-session-mode");
      return false;
    }
    // A rendering error must remain visible; it is not an invalid session.
    showCustomerWorkspace(data);
    if (focus) setCustomerPortalView(customerPortalView || "home", true);
    return true;
  }

  // An account in several enterprises chooses one after the password is checked.
  let pendingCustomerLogin = null;
  // "Keep me signed in on this device": every tab of this browser shares the sign-in.
  const applyKeepSignedIn = () => window.LuminoAuthStore?.setKeep(Boolean($("#loginKeep")?.checked ?? true));
  async function portalCustomerPasswordLogin(email, password, tenantId = null) {
    const session = await portalCustomerApi("/api/portal-login", { method: "POST", body: { email, password, ...(tenantId ? { tenantId } : {}) } });
    if (session.chooseTenant) {
      pendingCustomerLogin = { email, password };
      $("#tenantEmailLabel").textContent = email;
      $("#loginTenants").innerHTML = `<legend class="sr-only">企业</legend>${session.tenants.map((item, index) => `<label class="check"><input type="radio" name="loginTenant" value="${safe(item.id)}" ${index ? "" : "checked"}> ${safe(item.name)}${item.isDemo ? "（演示）" : ""}</label>`).join("")}`;
      setLoginStep("tenant", true);
      return;
    }
    pendingCustomerLogin = null;
    applyKeepSignedIn();
    $("#loginSessionNote").hidden = true;
    const url = new URL(window.location.href);
    for (const key of ["demoRole", "demoYear", "demoPage"]) url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    LuminoAuthStore.setItem(portalCustomerTokenKey, session.token);
    customerPortalView = customerReturnView || "home";
    customerReturnView = null;
    pendingExpiredEmail = "";
    customerWorkspaceStep = null;
    customerProductTab = "products";
    customerDataTab = "data";
    if (!await restorePortalCustomerSession({ focus: true })) throw new Error("登录已建立，但工作区读取失败，请重试");
  }

  window.addEventListener("lumino:staff-session-expired", () => {
    clearStaffSession();
    if (["sales", "ops"].includes(state.role)) {
      logout();
      setLoginStep("email");
      toast("登录已过期，请重新登录后查看正式线索收件箱。");
    }
  });

  function updateLoginEmailHint(email) {
    const hint = $("#loginEmailHint");
    const submit = $("#loginForm")?.querySelector('[data-step-panel="email"] button[type="submit"]');
    if (!hint) return;
    const value = String(email || "").trim();
    hint.classList.remove("is-error", "is-muted");
    if (!value) {
      hint.textContent = "";
      if (submit) submit.disabled = true;
      return;
    }
    if (!isValidWorkEmail(value)) {
      hint.textContent = "请输入完整的工作邮箱";
      hint.classList.add("is-error");
      if (submit) submit.disabled = true;
      return;
    }
    if (isStaffEmail(value)) {
      hint.textContent = "员工账号：继续后输入密码";
    } else {
      hint.textContent = "继续后输入密码；登录后进入企业工作台";
      hint.classList.add("is-muted");
    }
    if (submit) submit.disabled = false;
  }

  function setLoginStep(step, focus = false) {
    const screen = $("#loginScreen");
    const form = $("#loginForm");
    if (screen) screen.dataset.loginStep = step;
    if (form) form.dataset.step = step;
    form?.querySelectorAll("[data-step-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.stepPanel !== step;
    });
    const email = ($("#loginEmail")?.value || "").trim();
    if (step === "email") updateLoginEmailHint(email);
    if (step === "setup" && $("#setupEmailLabel")) $("#setupEmailLabel").textContent = email;
    if (focus) {
      const panel = form?.querySelector(`[data-step-panel="${step}"]`);
      const target = panel?.querySelector("input:not([type=checkbox])") || panel?.querySelector("h2");
      if (target?.tagName === "H2") target.tabIndex = -1;
      window.setTimeout(() => target?.focus(), 0);
    }
  }

  function syncLoginEmailLabels(email) {
    const node = document.getElementById("passwordEmailLabel");
    if (node) node.textContent = email;
  }

  $("#loginEmail")?.addEventListener("input", (event) => updateLoginEmailHint(event.target.value));
  $("#loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const step = $("#loginForm").dataset.step || "email";
    const email = ($("#loginEmail")?.value || "").trim();
    if (step === "email") {
      if (!isValidWorkEmail(email)) { updateLoginEmailHint(email || " "); toast("请输入有效的工作邮箱"); return; }
      syncLoginEmailLabels(email);
      setLoginStep("password", true);
      return;
    }
    if (step === "password") {
      const errorNode = $("#loginPasswordError");
      errorNode.hidden = true;
      errorNode.textContent = "";
      const password = $("#loginPassword")?.value || "";
      if (password.length < 6) { toast("请输入至少 6 位密码"); return; }
      if (isStaffEmail(email)) {
        const submit = $("#loginForm")?.querySelector('[data-step-panel="password"] button[type="submit"]');
        const original = submit?.textContent || "登录";
        try {
          $("#loginSessionNote").hidden = true;
          if (submit) { submit.disabled = true; submit.textContent = "登录中…"; }
          const profile = await staffPasswordLogin(email, password);
          saveStaffSession(profile);
          // Lumino administrators work in the operations view.
          // Administrators work in the operations view; reviewers in the expert workbench (staffViews).
          const staffRole = staffViews({ ...profile, roles: Array.isArray(profile.roles) && profile.roles.length ? profile.roles : [profile.role] })[0] || "ops";
          login(staffRole, { demo: false });
          toast(`已登录 ${profile.name || profile.email}，${{ expert: "查看指派给你的 CBAM 项目", ops: "查看客户与项目" }[staffRole] || "可查看线索收件箱"}`);
        } catch (error) {
          clearStaffSession();
          errorNode.textContent = error.message || "员工登录失败";
          errorNode.hidden = false;
          toast(error.message || "员工登录失败");
        } finally {
          if (submit) { submit.disabled = false; submit.textContent = original; }
        }
        return;
      }
      const submit = $("#loginForm")?.querySelector('[data-step-panel="password"] button[type="submit"]');
      const original = submit?.textContent || "登录";
      try {
        if (submit) { submit.disabled = true; submit.textContent = "登录中…"; }
        await portalCustomerPasswordLogin(email, password);
      } catch (error) {
        errorNode.textContent = error.message || "登录失败，请重试";
        errorNode.hidden = false;
        toast(error.message || "登录失败");
      } finally {
        if (submit) { submit.disabled = false; submit.textContent = original; }
      }
      return;
    }
    if (step === "tenant") {
      const errorNode = $("#loginTenantError");
      const tenantId = $("#loginTenants input[name=loginTenant]:checked")?.value;
      if (!pendingCustomerLogin || !tenantId) { setLoginStep("password", true); return; }
      const submit = $("#loginForm")?.querySelector('[data-step-panel="tenant"] button[type="submit"]');
      errorNode.hidden = true;
      try {
        if (submit) submit.disabled = true;
        await portalCustomerPasswordLogin(pendingCustomerLogin.email, pendingCustomerLogin.password, tenantId);
      } catch (error) {
        errorNode.textContent = error.message || "登录失败，请重试";
        errorNode.hidden = false;
      } finally {
        if (submit) submit.disabled = false;
      }
    }
  });
  document.querySelectorAll("[data-login-back]").forEach((button) => {
    button.addEventListener("click", () => { pendingCustomerLogin = null; setLoginStep("email", true); });
  });
  if (!localDemoPreview && $("#demoRoleSelect")) $("#demoRoleSelect").closest(".demo-role-select").hidden = true;
  // 演示工作区: a sample enterprise is the product itself, signed in with its own account
  // (the email is filled in; the password is still typed). The prototype is a frozen
  // design reference at its own address and is never part of the product (docs/pitfalls.md #1).
  $("#demoRoleSelect")?.addEventListener("change", (event) => {
    if (!localDemoPreview) return;
    const [kind, value] = String(event.target.value).split(/:(.*)/s);
    event.target.value = "";
    if (kind === "proto" && value) { window.location.href = `/apps/portal-prototype/?demoRole=${encodeURIComponent(value)}`; return; }
    if (kind === "sample" && value) {
      $("#loginEmail").value = value;
      $("#loginEmail").dispatchEvent(new Event("input", { bubbles: true }));
      $("#loginForm").requestSubmit();
    }
  });
  const sendResetToast = () => {
    toast("请企业管理员在“成员与权限”为你重新生成设置密码链接；企业管理员忘记密码请联系 Lumino 服务人员。");
  };
  $("#forgotPassword")?.addEventListener("click", sendResetToast);
  $("#forgotPasswordInline")?.addEventListener("click", sendResetToast);
  $("#activateInvite")?.addEventListener("click", () => {
    setLoginStep("setup", true);
  });
  setLoginStep("email");

  // Members: the administrator or owner invites people with one role each; the system
  // makes a one-time link to set a password (72 hours), shown here to pass on. No e-mail
  // is sent. A new link also serves a forgotten password; disabling ends their sessions.
  const memberRoleLabels = { customer_contrib: "资料员", customer_approver: "审批人", customer_owner: "负责人", customer_admin: "企业管理员" };
  const memberRoleHelp = { customer_contrib: "上传资料、查看分配给自己的材料", customer_approver: "批准交付包", customer_owner: "确认范围、锁定快照、管理成员", customer_admin: "企业主档与全部权限" };
  let membersState = { rows: null, error: "", link: null };
  function canManageMembers() {
    return Boolean(customerPortalData && !customerPortalData.tenant?.isDemo && (customerPortalData.user?.roles || []).some((role) => ["customer_admin", "customer_owner"].includes(role)));
  }
  // The API answers with codes only; each action says what the code means for it.
  const memberError = (error, meanings) => meanings[error.code] || error.message;
  const LINK_GONE = "链接已失效（已使用、已过期或已重新生成）。请联系企业管理员重新生成；企业管理员请联系 Lumino。";
  const setupLinkUrl = (token) => `${window.location.origin}${window.location.pathname}?setup=${encodeURIComponent(token)}`;
  async function loadMembers() {
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try { membersState.rows = (await portalCustomerApi("/api/portal-workspace?view=members", { token })).members; membersState.error = ""; }
    catch (error) { membersState.error = error.message; }
    renderMembers();
  }
  function memberLinkBox(link) {
    if (!link) return "";
    const expires = new Date(link.expiresAt).toLocaleString("zh-CN", { hour12: false });
    return `<div class="member-link" role="status"><strong>${safe(link.title)}</strong><p>把下面的链接发给 ${safe(link.email)}（微信、企业邮箱均可）。链接只能用一次，${safe(expires)} 前有效；系统不会代发邮件。</p>
      <div class="member-link__row"><input readonly value="${safe(setupLinkUrl(link.token))}" aria-label="设置密码链接" data-member-link-input><button class="button button--secondary button--sm" type="button" data-member-copy>复制链接</button></div></div>`;
  }
  function renderMembers() {
    const panel = document.querySelector('[data-customer-view-panel="members"]');
    if (!panel || !customerPortalData) return;
    const rows = membersState.rows;
    const statusOf = (row) => !row.active ? ["已停用", "muted"] : row.pending ? [row.linkExpiresAt ? "待设置密码" : "链接已失效", "warn"] : ["正常", "ok"];
    const body = rows === null ? `<p class="muted">${safe(membersState.error || "正在读取成员…")}</p>` : `
      ${memberLinkBox(membersState.link)}
      <section class="ds-table shared-list account-list account-list--actions" aria-label="成员"><table><thead><tr><th>成员</th><th>角色</th><th>状态</th><th>最近登录</th><th></th></tr></thead><tbody>
      ${rows.map((row) => { const [label, tone] = statusOf(row); return `<tr class="shared-row"><td data-label="成员"><strong>${safe(row.name)}${row.self ? "（你）" : ""}</strong><small>${safe(row.email)}</small></td>
        <td data-label="角色">${safe(row.roles.map((role) => memberRoleLabels[role] || role).join("、"))}</td><td data-label="状态">${statusChip(label, tone)}</td>
        <td data-label="最近登录">${row.lastLogin ? safe(new Date(row.lastLogin).toLocaleDateString("zh-CN")) : "从未登录"}</td>
        <td data-label="操作">${row.self ? "" : `${row.active ? `<button class="text-button" type="button" data-member-link="${safe(row.userId)}" data-member-email="${safe(row.email)}">${row.pending ? "重新生成链接" : "重置密码"}</button>` : ""}
          <button class="text-button" type="button" data-member-active="${safe(row.userId)}" data-active="${row.active ? "0" : "1"}" data-member-name="${safe(row.name)}">${row.active ? "停用" : "恢复"}</button>`}</td></tr>`; }).join("")}
      </tbody></table></section>
      <section class="ds-card customer-portal__panel"><h2>邀请成员</h2>
        <form class="account-form member-invite" data-member-invite>
          <label>姓名<input name="name" maxlength="60" required></label>
          <label>工作邮箱<input name="email" type="email" maxlength="254" required></label>
          <label>角色<select name="role" required>${["customer_contrib", "customer_approver", "customer_owner"].map((role) => `<option value="${role}">${memberRoleLabels[role]} · ${memberRoleHelp[role]}</option>`).join("")}</select></label>
          <div class="customer-portal__form-actions"><button class="button button--primary" type="submit">生成邀请链接</button></div>
        </form><p class="member-feedback" role="status"></p></section>`;
    panel.innerHTML = listPageShell({ meta: `${safe(customerPortalData.tenant.name)} / 成员与权限`, title: "成员与权限",
      aside: rows ? statusChip(`${rows.filter((row) => row.active).length} 位在用`) : "", body });
  }
  // From the material checklist straight to the upload form, with that plan chosen.
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-customer-plan-upload]");
    if (!button) return;
    customerDataTab = "data";
    const project = customerProject();
    const records = (customerPortalData.records || []).filter((record) => record.projectId === project?.id);
    const counts = Object.fromEntries(["product", "facility", "material_request", "production_link"].map((kind) => [kind, records.filter((record) => record.kind === kind).length]));
    renderTenantCbamDetails(customerPortalData, project, records, counts, customerProductTab, customerDataTab);
    placeCustomerSections();
    setCustomerPortalView(customerScopedContributor(customerPortalData) ? "assigned" : "data-calculation");
    const form = $("#customerEvidenceForm");
    if (!form || form.hidden) { toast("现在不能上传文件，请稍后再试或联系企业管理员。"); return; }
    form.elements.materialRequestId.value = button.dataset.customerPlanUpload;
    form.elements.materialRequestId.dispatchEvent(new Event("change", { bubbles: true }));
    form.scrollIntoView({ behavior: "smooth", block: "center" });
    form.classList.add("is-focus-flash");
    window.setTimeout(() => form.classList.remove("is-focus-flash"), 1600);
    form.elements.evidenceFile.focus({ preventScroll: true });
  });
  document.addEventListener("click", async (event) => {
    const copy = event.target.closest("[data-member-copy]");
    if (copy) {
      const input = document.querySelector("[data-member-link-input]");
      try { await navigator.clipboard.writeText(input.value); toast("已复制链接"); } catch (_) { input.select(); toast("请手动复制选中的链接"); }
      return;
    }
    const reissue = event.target.closest("[data-member-link]");
    const toggle = event.target.closest("[data-member-active]");
    if (!reissue && !toggle) return;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      if (reissue) {
        const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "reissue_member_link", userId: reissue.dataset.memberLink } });
        membersState.link = { ...result.link, email: reissue.dataset.memberEmail, title: "新的设置密码链接已生成，之前的链接作废" };
      } else {
        const active = toggle.dataset.active === "1";
        if (!active && !window.confirm(`停用 ${toggle.dataset.memberName}？停用后对方立即退出、不能再登录，已提交的资料保留。`)) return;
        await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "set_member_active", userId: toggle.dataset.memberActive, active } });
        toast(active ? "已恢复" : "已停用");
      }
      await loadMembers();
    } catch (error) { toast(memberError(error, { VALIDATION_FAILED: toggle ? "不能停用自己" : "成员已停用，请先恢复", CAPABILITY_FORBIDDEN: "只有企业管理员或负责人可以管理成员", RESOURCE_NOT_FOUND: "成员不存在，请刷新" })); }
  });
  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-member-invite]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.parentElement.querySelector(".member-feedback");
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(form));
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: { operation: "invite_member", ...values } });
      membersState.link = result.link ? { ...result.link, email: values.email, title: `已邀请 ${values.name}（${memberRoleLabels[values.role]}）` } : null;
      if (!result.link) toast(`${values.name} 已有 Lumino 账号，用原密码登录后即可选择本企业`);
      form.reset();
      await loadMembers();
    } catch (error) {
      feedback.textContent = memberError(error, { REVISION_CONFLICT: "该邮箱已是本企业成员", VALIDATION_FAILED: "请检查姓名和邮箱；Lumino 员工的邮箱不能加入企业", CAPABILITY_FORBIDDEN: "只有企业管理员或负责人可以邀请成员" });
    }
    button.disabled = false;
  });

  // A one-time link opens the login page on "set password"; then straight into the portal.
  const setupLinkToken = incoming.get("setup");
  // Someone already signed in here (e.g. the administrator checking the link) is asked first.
  const signedInHere = Boolean(LuminoAuthStore.getItem(portalCustomerTokenKey) || LuminoAuthStore.getItem("lumino-staff-session-token"));
  if (setupLinkToken && signedInHere) {
    $("#loginForm").hidden = true;
    $("#setupPasswordForm").hidden = false;
    $("#setupSignedIn").hidden = false;
    $("#setupPasswordWho").hidden = true;
    $("#setupPasswordForm").querySelectorAll("label, button[type=submit], .login-email-hint").forEach((item) => { item.hidden = true; });
    try { $("#setupSignedInWho").textContent = ` ${JSON.parse(LuminoAuthStore.getItem("lumino-staff-profile") || "null")?.email || "（企业账号）"}`; } catch (_) { /* optional */ }
    $("#setupSignedInContinue").addEventListener("click", async () => {
      await revokePortalCustomerSession().catch(() => {});
      clearStaffSession();
      for (const key of ["lumino-portal-session-role", "lumino-portal-session-mode"]) LuminoAuthStore.removeItem(key);
      window.location.reload();
    });
  } else if (setupLinkToken) {
    try { LuminoAuthStore.removeItem(portalCustomerTokenKey); LuminoAuthStore.removeItem("lumino-portal-session-role"); } catch (_) {}
    $("#loginForm").hidden = true;
    $("#setupPasswordForm").hidden = false;
    portalCustomerApi("/api/portal-login", { method: "POST", body: { setupToken: setupLinkToken } })
      .then((who) => { $("#setupPasswordWho").textContent = `${who.tenantName} · ${who.email}${who.purpose === "RESET" ? " · 重置密码" : ""}`; $("#setupPassword").focus(); })
      .catch((error) => {
        $("#setupPasswordWho").textContent = memberError(error, { RESOURCE_NOT_FOUND: LINK_GONE });
        $("#setupPasswordForm").querySelectorAll("input, button").forEach((item) => { item.disabled = true; });
      });
  }
  $("#setupPasswordForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const error = $("#setupPasswordError");
    const password = $("#setupPassword").value;
    error.hidden = true;
    if (password !== $("#setupPasswordAgain").value) { error.textContent = "两次输入的密码不一致"; error.hidden = false; return; }
    const button = event.target.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const session = await portalCustomerApi("/api/portal-login", { method: "POST", body: { setupToken: setupLinkToken, password } });
      if (session.staff) {
        // A Lumino colleague: sign in with the new password on the staff login.
        const url = new URL(window.location.href);
        url.searchParams.delete("setup");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
        $("#setupPasswordForm").hidden = true;
        $("#loginForm").hidden = false;
        const emailInput = $("#loginEmail");
        if (emailInput) { emailInput.value = session.email; emailInput.dispatchEvent(new Event("input", { bubbles: true })); }
        toast("密码已设置。请用员工邮箱和新密码登录。");
        return;
      }
      const url = new URL(window.location.href);
      url.searchParams.delete("setup");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      window.LuminoAuthStore?.setKeep(true);
      LuminoAuthStore.setItem(portalCustomerTokenKey, session.token);
      $("#setupPasswordForm").hidden = true;
      $("#loginForm").hidden = false;
      customerPortalView = "home";
      if (!await restorePortalCustomerSession({ focus: true })) throw new Error("密码已设置，请用新密码登录");
      toast("密码已设置。以后用邮箱和这个密码登录。");
    } catch (failure) {
      error.textContent = memberError(failure, { RESOURCE_NOT_FOUND: LINK_GONE, VALIDATION_FAILED: "密码至少 10 位，须同时包含字母和数字" });
      error.hidden = false; button.disabled = false;
    }
  });

  $("#customerSetupForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('button[type="submit"]');
    const errorNode = $("#customerSetupError");
    errorNode.hidden = true;
    if (!$("#customerTenantConfirmed").checked) { errorNode.textContent = "请先核对企业名称"; errorNode.hidden = false; return; }
    try {
      submit.disabled = true;
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", {
        method: "POST", token,
        body: { serviceYear: Number($("#customerServiceYear").value), confirmedTenantName: $("#customerTenantName").value },
      });
      customerWorkspaceStep = "product";
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      setCustomerWorkspaceStep("product", true);
    } catch (error) {
      errorNode.textContent = error.message || "创建失败，请重试";
      errorNode.hidden = false;
      if (error.code === "AUTH_REQUIRED") { await revokePortalCustomerSession(); $("#portal").hidden = true; $("#loginScreen").hidden = false; setLoginStep("email"); }
    } finally {
      submit.disabled = false;
    }
  });
  document.querySelectorAll("[data-customer-step], [data-customer-step-target]").forEach((button) => {
    button.addEventListener("click", () => setCustomerWorkspaceStep(button.dataset.customerStep || button.dataset.customerStepTarget, true));
  });
  $("#portal")?.addEventListener("click", (event) => {
    if (!$("#portal").classList.contains("portal--real-customer")) return;
    const annualDownload = event.target.closest("[data-annual-seal-download]");
    if (annualDownload) {
      void (async () => {
        try {
          annualDownload.disabled = true;
          await downloadFile(`/api/portal-workspace?export=annual_seal&sealId=${encodeURIComponent(annualDownload.dataset.annualSealDownload)}`,
            LuminoAuthStore.getItem(portalCustomerTokenKey), "CBAM年度封存包.xlsx");
        } catch (error) { toast(error.message || "下载失败"); }
        finally { annualDownload.disabled = false; }
      })();
      return;
    }
    const annualSeal = event.target.closest("[data-annual-seal]");
    if (annualSeal) {
      if (window.confirm("确认封存当前年度版本？封存后项目只读；如需修改，须说明原因并开启更正版本。")) {
        void runCustomerMasterAction({ method: "PATCH", body: { operation: "seal_annual_project", projectId: annualSeal.dataset.annualSeal } },
          "年度已封存。历史包可随时下载；更正须开启下一版。", null, "#customerAnnualFeedback");
      }
      return;
    }
    const detailButton = event.target.closest("[data-customer-detail]");
    if (detailButton) { openCustomerDrawer(detailButton.dataset.customerDetail, detailButton); return; }
    const assetDownload = event.target.closest("[data-customer-evidence-download]");
    if (assetDownload) {
      const asset = customerPortalData?.assets?.find((item) => item.evidenceId === assetDownload.dataset.customerEvidenceDownload);
      if (asset) downloadCustomerEvidence({ id: asset.evidenceId, filename: asset.filename }, assetDownload, $("#customerAssetsFeedback"));
      return;
    }
    if (handleCustomerMasterClick(event) || handleCustomerCbamClick(event)) return;
    const scopeOpen = event.target.closest("[data-product-scope-open], [data-product-scope-edit]");
    if (scopeOpen) {
      const dialog = $("#customerProductScopeDialog");
      const included = dialog.querySelector('[data-product-scope-mode="INCLUDED"]');
      const excluded = dialog.querySelector('[data-product-scope-mode="EXCLUDED"]');
      const productId = scopeOpen.dataset.productScopeOpen;
      const statementId = scopeOpen.dataset.productScopeEdit;
      if (included) included.hidden = !productId;
      excluded.hidden = Boolean(productId);
      if (productId) {
        const form = included.querySelector("form");
        const statement = customerPortalData.productScope?.find((item) => item.projectId === customerProject()?.id && item.productId === productId && item.decision === "INCLUDED");
        form.elements.productId.value = productId;
        form.elements.reason.value = statement?.reason || "";
        $("#customerProductScopeDialogTitle").textContent = "列入本年清单的业务依据";
        dialog.dataset.returnFocus = `product:${productId}`;
      } else {
        const form = excluded.querySelector('[data-product-scope-save="EXCLUDED"]');
        form.reset();
        delete form.dataset.statementId;
        form.querySelector('button[type="submit"]').textContent = "登记未列入记录";
        const statement = statementId && customerPortalData.productScope?.find((item) => item.id === statementId && item.decision === "EXCLUDED");
        if (statementId && !statement) { toast("记录已变化，请刷新后重试。"); return; }
        if (statement) {
          form.dataset.statementId = statement.id;
          form.elements.name.value = statement.name;
          form.elements.cnCode.value = statement.cnCode;
          form.elements.reason.value = statement.reason;
          form.querySelector('button[type="submit"]').textContent = "保存修改";
        }
        const reveal = excluded.querySelector("[data-product-scope-reveal]");
        reveal.hidden = !statement;
        const voidForm = excluded.querySelector("[data-product-scope-void]");
        form.hidden = false;
        voidForm.hidden = true;
        voidForm.reset();
        if (statement) voidForm.dataset.productScopeVoid = statement.id;
        $("#customerProductScopeDialogTitle").textContent = statement ? "修改未列入记录" : "登记未列入记录";
        dialog.dataset.returnFocus = statement ? `excluded:${statement.id}` : "new-excluded";
      }
      dialog.showModal();
      (productId ? included.querySelector('[name="reason"]') : excluded.querySelector('[name="name"]')).focus();
      return;
    }
    const candidateAction = event.target.closest("[data-candidate-decision]");
    if (candidateAction) {
      decideCustomerCandidate(candidateAction);
      return;
    }
    const assetRetry = event.target.closest("[data-customer-evidence-retry]");
    if (assetRetry) {
      retryCustomerEvidenceScan(assetRetry.dataset.customerEvidenceRetry, assetRetry, $("#customerAssetsFeedback"));
      return;
    }
    const scopeEdit = event.target.closest("[data-scope-product-edit]");
    if (scopeEdit) {
      const recordId = scopeEdit.dataset.scopeProductEdit;
      const editButton = [...document.querySelectorAll("#customerProductList [data-product-id]")]
        .find((item) => item.dataset.productId === recordId)?.closest("li")?.querySelector("button");
      if (editButton) {
        editButton.click();
        $("#customerProductEditDialog").dataset.returnScopeRecord = recordId;
      } else toast("当前产品无法修改，请刷新项目后重试。");
      return;
    }
    if (event.target.closest("[data-scope-product-add]")) {
      $("#customerAddProductButton").click();
      $("#customerProductAddDialog").dataset.returnFocus = "products";
      return;
    }
    const routeEdit = event.target.closest("[data-route-link-edit]");
    const routeAdd = event.target.closest("[data-route-add]");
    if (routeEdit || routeAdd) {
      const dialog = $("#customerRouteDialog");
      const form = $("#customerRouteForm");
      const project = customerProject();
      const canEdit = project && !project.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project.status)
        && customerPortalData.user.roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
      if (!dialog || !form || !canEdit) { toast("当前账号不能修改生产路线。"); return; }
      const records = (customerPortalData.records || []).filter((item) => item.projectId === project.id);
      const link = routeEdit && records.find((item) => item.id === routeEdit.dataset.routeLinkEdit && item.kind === "production_link");
      if (routeEdit && !link) { toast("生产关系已变化，请刷新后重试。"); return; }
      const product = link && records.find((item) => item.id === link.productId && item.kind === "product");
      const facility = link && records.find((item) => item.id === link.facilityId && item.kind === "facility");
      const addFacility = routeAdd && records.find((item) => item.id === routeAdd.dataset.routeAdd && item.kind === "facility");
      form.reset();
      form.dataset.recordId = link?.id || "";
      form.dataset.productId = link?.productId || "";
      form.querySelector('[role="alert"]').hidden = true;
      form.querySelector("[data-route-step-rows]").innerHTML = (link?.outsourced || []).map(customerStepRow).join("");
      form.elements.productId.value = link?.productId || "";
      form.elements.facilityId.value = link?.facilityId || routeAdd?.dataset.routeAdd || "";
      [...form.elements.productId.options].forEach((option) => {
        option.disabled = !link && Boolean(option.value) && records.some((item) => item.kind === "production_link"
          && item.facilityId === addFacility?.id && item.productId === option.value);
      });
      form.elements.processSummary.value = link?.processSummary || "";
      form.elements.outsourcedStatus.value = !link?.outsourced ? "UNKNOWN" : link.outsourced.length ? "YES" : "NONE";
      form.querySelectorAll("[data-route-add-only]").forEach((label) => { label.hidden = Boolean(link); label.querySelector("select").disabled = Boolean(link); });
      form.elements.facilityId.closest("label").hidden = true;
      form.elements.facilityId.disabled = true;
      form.querySelector("[data-route-context]").hidden = false;
      form.querySelector("[data-route-context]").textContent = link ? `${facility?.name || "设施待核对"} → ${product ? customerProductLabel(product) : "产品待核对"}` : `为 ${addFacility?.name || "设施"} 关联一项尚未关联的产品`;
      form.querySelector("[data-route-precursor-link]").hidden = !link;
      form.querySelector("[data-route-reason]").hidden = project.status !== "ACTIVE";
      form.elements.changeReason.required = project.status === "ACTIVE";
      form.querySelector('button[type="submit"]').textContent = link ? "保存这条路线" : "新增生产关系";
      $("#customerRouteDialogTitle").textContent = link ? `修改生产路线 · ${product?.name || "产品"}` : "新增生产关系";
      dialog.dataset.returnFocus = link ? `link:${link.id}` : `facility:${form.elements.facilityId.value}`;
      syncCustomerRouteSteps(form);
      dialog.showModal();
      (link ? form.elements.processSummary : form.elements.productId).focus();
      return;
    }
    if (event.target.closest("[data-route-dialog-close]")) {
      const dialog = $("#customerRouteDialog");
      const focus = dialog?.dataset.returnFocus || "";
      dialog?.close();
      (focus.startsWith("link:") ? document.querySelector(`[data-route-link-edit="${focus.slice(5)}"]`)
        : document.querySelector(`[data-route-add="${focus.slice(9)}"]`))?.focus({ preventScroll: true });
      return;
    }
    if (event.target.closest("[data-route-product-edit]")) {
      const dialog = $("#customerRouteDialog");
      const form = $("#customerRouteForm");
      const linkId = form?.dataset.recordId;
      const productId = form?.dataset.productId;
      dialog?.close();
      const edit = [...document.querySelectorAll("#customerProductList [data-product-id]")]
        .find((item) => item.dataset.productId === productId)?.closest("li")?.querySelector("button");
      if (!edit) { toast("产品资料无法打开，请刷新后重试。"); return; }
      edit.click();
      $("#customerProductPrecursors").open = true;
      $("#customerProductEditDialog").dataset.returnRouteLink = linkId;
      return;
    }
    const routeForm = event.target.closest("#customerRouteForm");
    if (routeForm && event.target.closest("[data-route-step-add]")) {
      const rows = routeForm.querySelector("[data-route-step-rows]");
      if (rows.children.length < 10) {
        rows.insertAdjacentHTML("beforeend", customerStepRow());
        rows.lastElementChild.querySelector('[name="contractor"]').focus();
      }
      return;
    }
    if (routeForm && event.target.closest("[data-step-remove]")) {
      event.target.closest("[data-step-row]")?.remove();
      return;
    }
    const facilityAdd = event.target.closest("[data-scope-facility-add]");
    const facilityEdit = event.target.closest("[data-scope-facility-edit]");
    if (facilityAdd || facilityEdit) {
      const form = $("#customerFacilityDialogForm");
      const project = customerProject();
      const canEdit = project && !project.sealedAt && ["SETUP_DRAFT", "ACTIVE"].includes(project.status)
        && customerPortalData.user.roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
      if (!canEdit) { toast("当前年度范围不能直接登记或修改设施。"); return; }
      resetCustomerRecordForm(form);
      if (facilityEdit) {
        const record = customerPortalData.records?.find((item) => item.id === facilityEdit.dataset.scopeFacilityEdit && item.projectId === project.id && item.kind === "facility");
        if (!record) { toast("设施记录未找到，请刷新后重试。"); return; }
        form.dataset.recordId = record.id;
        form.elements.name.value = record.name;
        form.elements.location.value = record.location;
      }
      $("#customerFacilityDialogTitle").textContent = facilityEdit ? "修改设施" : "登记设施";
      form.querySelector('button[type="submit"]').textContent = facilityEdit ? "保存修改" : "保存设施";
      $("#customerFacilityDialog").dataset.returnFocus = facilityEdit?.dataset.scopeFacilityEdit || "add";
      $("#customerFacilityDialog").showModal();
      form.elements.name.focus();
      return;
    }
    if (event.target.closest("[data-customer-results]")) {
      customerDataTab = "results";
      setCustomerPortalView("data-calculation", true);
      document.querySelector('[data-customer-tab="data-calculation:results"]')?.click();
      return;
    }
    const tab = event.target.closest("[data-customer-tab]");
    if (tab && customerPortalData) {
      const [view, section] = tab.dataset.customerTab.split(":");
      if (view === "products" && ["products", "facilities", "changes"].includes(section)) customerProductTab = section;
      else if (view === "data-calculation" && ["data", "results", "cost"].includes(section)) customerDataTab = section;
      else return;
      const project = customerProject();
      const records = (customerPortalData.records || []).filter((record) => record.projectId === project?.id);
      const counts = Object.fromEntries(["product", "facility", "material_request", "production_link"].map((kind) => [kind, records.filter((record) => record.kind === kind).length]));
      stashCustomerSections();
      renderTenantCbamDetails(customerPortalData, project, records, counts, customerProductTab, customerDataTab);
      placeCustomerSections();
      placeCustomerEvidence(customerPortalView);
      if ($("#customerOutsourcedForm")) syncCustomerOutsourcedForm($("#customerOutsourcedForm"));
      document.querySelector(`[data-customer-tab="${view}:${section}"]`)?.focus();
      if (tab.dataset.focus) {
        const target = document.querySelector(tab.dataset.focus);
        if (target) { target.closest("details")?.setAttribute("open", ""); target.scrollIntoView({ block: "start" }); }
      }
      return;
    }
    const button = event.target.closest("[data-customer-view]");
    if (!button) return;
    if (button.dataset.customerSetupStep) setCustomerWorkspaceStep(button.dataset.customerSetupStep);
    setCustomerPortalView(button.dataset.customerView, true);
    if (button.dataset.focus) ensureCustomerTaskTab(button.dataset.customerView);
  });
  $("#portal")?.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-annual-correction]");
    if (!form) return;
    event.preventDefault();
    const reason = form.elements.reason.value.trim();
    if (reason.length < 10) { $("#customerAnnualFeedback").textContent = "请至少用 10 个字说明更正原因。"; return; }
    if (!window.confirm("开启更正后，本年度重新可编辑。原封存包将保留；新版本须重新锁定快照、复核、交付与核查。确认继续？")) return;
    void runCustomerMasterAction({ method: "PATCH", body: { operation: "begin_annual_correction", projectId: form.dataset.annualCorrection, reason } },
      "已开启更正版本。请核对数据并重新完成后续复核、交付与核查。", null, "#customerAnnualFeedback");
  });
  $("#customerTenantEditButton")?.addEventListener("click", () => {
    $("#customerTenantDisplay").hidden = true;
    $("#customerTenantEditForm").hidden = false;
    $("#customerTenantEditForm").elements.tenantName.focus();
  });
  $("#customerTenantEditCancel")?.addEventListener("click", () => {
    $("#customerTenantEditForm").hidden = true;
    $("#customerTenantDisplay").hidden = false;
    $("#customerTenantEditButton").focus();
  });
  $("#customerTenantEditForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const errorNode = form.querySelector('[role="alert"]');
    const submit = form.querySelector('button[type="submit"]');
    errorNode.hidden = true;
    try {
      submit.disabled = true;
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "rename_tenant", tenantName: form.elements.tenantName.value } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      $("#customerTenantEditButton").focus();
    } catch (error) {
      errorNode.textContent = error.message || "修改失败，请重试";
      errorNode.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  $("#portal")?.addEventListener("change", (event) => {
    const form = event.target.closest("#customerRouteForm");
    if (form && event.target.name === "outsourcedStatus") syncCustomerRouteSteps(form);
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("#customerRouteForm");
    if (!form) return;
    event.preventDefault();
    const alert = form.querySelector('[role="alert"]');
    const submit = form.querySelector('button[type="submit"]');
    const project = customerProject();
    const link = (customerPortalData?.records || []).find((item) => item.id === form.dataset.recordId && item.projectId === project?.id && item.kind === "production_link");
    const productId = link?.productId || form.elements.productId.value;
    const facilityId = link?.facilityId || form.elements.facilityId.value;
    const outsourcedStatus = form.elements.outsourcedStatus.value;
    const outsourced = outsourcedStatus === "YES" ? [...form.querySelectorAll("[data-step-row]")].map((row) => Object.fromEntries(
      ["step", "contractor", "energy"].map((name) => [name, row.querySelector(`[name="${name}"]`).value.trim()]))) : outsourcedStatus === "NONE" ? [] : null;
    if (outsourcedStatus === "YES" && !outsourced.length) {
      alert.textContent = "请选择外协工序，或改为‘没有外协工序’。";
      alert.hidden = false;
      return;
    }
    if (!project || !productId || !facilityId) {
      alert.textContent = "请先选择当前项目的产品与设施。";
      alert.hidden = false;
      return;
    }
    const body = { ...(link ? { operation: "update_record", recordId: link.id } : { projectId: project.id }), kind: "production_link",
      record: { productId, facilityId, processSummary: form.elements.processSummary.value.trim(), outsourced },
      ...(project.status === "ACTIVE" ? { changeReason: form.elements.changeReason.value.trim() } : {}) };
    try {
      submit.disabled = true;
      alert.hidden = true;
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: link ? "PATCH" : "PUT", token, body });
      $("#customerRouteDialog").close();
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      (link ? document.querySelector(`[data-route-link-edit="${link.id}"]`)
        : document.querySelector(`[data-route-add="${facilityId}"]`))?.focus({ preventScroll: true });
      toast(link ? "这条生产路线已更新，请复核受影响的范围与计算版本。" : "生产关系已新增，请继续核对本厂工序和外协。");
    } catch (error) {
      alert.textContent = error.message || "保存失败，请重试。";
      alert.hidden = false;
      if (error.code === "AUTH_REQUIRED") { await revokePortalCustomerSession(); $("#portal").hidden = true; $("#loginScreen").hidden = false; setLoginStep("email"); }
    } finally {
      submit.disabled = false;
    }
  });
  function resetCustomerProductionLinkForm() {
    const form = $("#customerProductionLinkForm");
    form.reset();
    delete form.dataset.recordId;
    form.querySelector('button[type="submit"]').textContent = "保存生产关系";
    $("#customerProductionLinkCancel").hidden = true;
  }
  $("#customerProductionLinkCancel")?.addEventListener("click", () => {
    resetCustomerProductionLinkForm();
    $("#customerProductionLinkForm").elements.productId.focus();
  });
  $("#customerProductionLinkForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const feedback = $("#customerProductionLinkFeedback");
    const submit = form.querySelector('button[type="submit"]');
    const recordId = form.dataset.recordId;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    const projectId = customerProject()?.id;
    if (!projectId) { feedback.textContent = "请先建立年度项目。"; return; }
    try {
      submit.disabled = true;
      feedback.textContent = "";
      await portalCustomerApi("/api/portal-workspace", {
        method: recordId ? "PATCH" : "PUT", token,
        body: recordId
          ? { operation: "update_record", recordId, kind: "production_link", record: Object.fromEntries(new FormData(form)) }
          : { projectId, kind: "production_link", record: Object.fromEntries(new FormData(form)) },
      });
      resetCustomerProductionLinkForm();
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      feedback.textContent = recordId ? "生产关系已更新。" : "生产关系已保存。";
    } catch (error) {
      feedback.textContent = error.message || "保存失败，请重试。";
    } finally {
      submit.disabled = false;
    }
  });
  $("#customerMaterialPlanForm")?.elements.dataItemCode.addEventListener("change", (event) => {
    const { quarter } = event.currentTarget.form.elements;
    const annual = Boolean(customerDataItems[event.currentTarget.value]?.annual);
    quarter.disabled = annual;
    quarter.closest("label").hidden = annual;
  });
  $("#portal")?.addEventListener("change", (event) => {
    if (!event.target.matches("[data-verification-report]")) return;
    event.target.closest("td").querySelectorAll("[data-verification-field]").forEach((label) => { label.hidden = !event.target.value; });
  });
  $("#customerMaterialPlanForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const feedback = $("#customerMaterialPlanFeedback");
    const submit = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    const projectId = customerProject()?.id;
    if (!projectId) { feedback.textContent = "请先建立年度项目。"; return; }
    try {
      submit.disabled = true;
      feedback.textContent = "";
      const result = await portalCustomerApi("/api/portal-workspace", {
        method: "PUT", token,
        body: { operation: "create_material_request", projectId, facilityId: form.elements.facilityId.value, quarter: Number(form.elements.quarter.value), dataItemCode: form.elements.dataItemCode.value },
      });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      feedback.textContent = result.created ? "已加入材料计划，可以上传文件了。" : "该设施、季度与资料类型已在材料计划中。";
      feedback.tabIndex = -1;
      feedback.focus({ preventScroll: true });
    } catch (error) {
      feedback.textContent = error.message || "保存失败，请重试。";
    } finally {
      submit.disabled = false;
    }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-deadline]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    try {
      button.disabled = true;
      feedback.textContent = "";
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: {
        operation: "set_deadline", projectId: form.dataset.customerDeadline, kind: form.dataset.kind,
        targetId: form.dataset.target, dueDate: form.elements.dueDate.value || null,
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      const updated = [...document.querySelectorAll("[data-customer-deadline]")].find((item) => item.dataset.customerDeadline === form.dataset.customerDeadline && item.dataset.kind === form.dataset.kind && item.dataset.target === form.dataset.target);
      const status = updated?.querySelector('[role="status"]');
      if (status) { status.textContent = "已保存。"; window.setTimeout(() => { if (status.textContent === "已保存。") status.textContent = ""; }, 4000); }
    } catch (error) {
      feedback.textContent = error.message || "保存期限失败，请重试。";
      button.disabled = false;
    }
  });
  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-deadline-reminder-read]");
    if (!button) return;
    event.preventDefault();
    button.disabled = true;
    try {
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "read_deadline_notification", id: Number(button.dataset.deadlineReminderRead) } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) { button.disabled = false; toast(error.message || "处理提醒失败，请重试"); }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-expert-answer]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    try {
      button.disabled = true;
      feedback.textContent = "";
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: {
        operation: "answer_material_question", projectId: form.dataset.project, questionId: form.dataset.customerExpertAnswer,
        text: form.elements.text.value.trim(), evidenceId: form.elements.evidenceId.value || null,
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("回复已记录，等待专家处理。");
    } catch (error) {
      feedback.textContent = error.message || "回复失败，请重试。";
      button.disabled = false;
    }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-material-assignment]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    try {
      button.disabled = true;
      feedback.textContent = "";
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: {
        operation: "assign_material_request", materialRequestId: form.dataset.materialAssignment,
        assigneeUserId: form.elements.assigneeUserId.value || null,
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      const updated = [...document.querySelectorAll("[data-material-assignment]")].find((item) => item.dataset.materialAssignment === form.dataset.materialAssignment);
      const status = updated?.querySelector('[role="status"]');
      if (status) { status.textContent = "已保存。"; window.setTimeout(() => { if (status.textContent === "已保存。") status.textContent = ""; }, 4000); }
    } catch (error) {
      feedback.textContent = error.message || "分配失败，请重试。";
      button.disabled = false;
    }
  });
  async function downloadCustomerEvidence(evidence, button, feedback = $("#customerEvidenceFeedback")) {
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      feedback.textContent = "正在下载文件…";
      const response = await fetch(`/api/portal-evidence?evidenceId=${encodeURIComponent(evidence.id)}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      });
      if (!response.ok) throw new Error("文件下载失败，请重新登录或稍后重试。");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = evidence.filename;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      feedback.textContent = "文件已下载。";
    } catch (error) { feedback.textContent = error.message || "文件下载失败。"; }
    finally { button.disabled = false; }
  }

  function syncCustomerUsageForm(form) {
    const { item, facility: filedFacility, project, document: documentType } = form.elements.evidenceId.selectedOptions[0]?.dataset || {};
    // A file filed for several facilities: the person says whose value this is.
    const pickFacility = form.querySelector("[data-usage-facility]");
    const linked = [...new Set((customerPortalData?.records || []).filter((record) => record.kind === "production_link" && record.projectId === project).map((record) => record.facilityId))];
    if (pickFacility) {
      pickFacility.hidden = Boolean(filedFacility) || !item;
      const select = form.elements.facilityId;
      if (!filedFacility && select.dataset.project !== project) {
        select.replaceChildren(new Option("请选择设施", ""), ...linked.map((id) => new Option((customerPortalData.records || []).find((record) => record.id === id)?.name || "设施", id)));
        select.dataset.project = project || "";
      }
      select.required = !filedFacility;
    }
    const facility = filedFacility || form.elements.facilityId?.value || "";
    const config = customerDataItems[item];
    if (!config) return;
    form.elements.unit.replaceChildren(...config.units.map(([value, label]) => new Option(label, value)));
    const records = (customerPortalData?.records || []).filter((record) => record.projectId === project);
    const made = new Set(records.filter((record) => record.kind === "production_link" && record.facilityId === facility).map((record) => record.productId));
    const select = form.elements.productRecordId;
    form.querySelectorAll("[data-usage-product]").forEach((label) => { label.hidden = !config.perProduct || config.perStep; });
    // A file uploaded as "not sure": its kind is chosen here, from those its plan accepts.
    const kindSelect = form.elements.documentType;
    const unsure = documentType === "UNCLASSIFIED" && config.evidence;
    form.querySelectorAll("[data-usage-doctype]").forEach((label) => { label.hidden = !unsure; });
    kindSelect.disabled = !unsure;
    kindSelect.required = Boolean(unsure);
    if (unsure && kindSelect.dataset.for !== form.elements.evidenceId.value) {
      const labels = Object.fromEntries([...$("#customerEvidenceForm").elements.declaredDocumentType.options].map((option) => [option.value, option.textContent]));
      kindSelect.replaceChildren(new Option("请选择资料种类", ""), ...Object.keys(config.evidence).map((code) => new Option(labels[code] || code, code)));
      kindSelect.dataset.for = form.elements.evidenceId.value;
    }
    const bases = config.evidence?.[unsure ? kindSelect.value : documentType] || [];
    form.querySelectorAll("[data-usage-precursor]").forEach((label) => { label.hidden = !config.perPrecursor; });
    for (const name of ["precursorChoice", "documentRef"]) { form.elements[name].disabled = !config.perPrecursor; form.elements[name].required = Boolean(config.perPrecursor); }
    const choices = config.perPrecursor && bases.length ? customerPrecursorOptions(records, project, facility, bases[0]) : [];
    form.elements.precursorChoice.replaceChildren(new Option(bases.length && config.perPrecursor && !choices.length ? "请先在产品中列出前体" : "请选择前体", ""), ...choices.map((choice) => new Option(choice.label, choice.value)));
    const stepVisible = Boolean(config.perStep);
    const shared = stepVisible && bases[0] === "SHARE_ALLOCATED";
    form.querySelectorAll("[data-usage-step]").forEach((label) => { label.hidden = !stepVisible; });
    form.querySelectorAll("[data-usage-share]").forEach((label) => { label.hidden = !shared; });
    form.elements.stepChoice.disabled = !stepVisible;
    form.elements.stepChoice.required = stepVisible;
    for (const name of ["totalBase", "ownBase", "baseUnit", "supportEvidence"]) { form.elements[name].disabled = !shared; form.elements[name].required = shared; }
    if (stepVisible) {
      const steps = records.filter((record) => record.kind === "production_link" && record.facilityId === facility).flatMap((link) => (link.outsourced || []).filter((row) => row.energy === "NATURAL_GAS" && ["COATING", "HEAT_TREATMENT", "BLASTING", "GALVANIZING"].includes(row.step))
        .map((row) => ({ value: JSON.stringify({ productRecordId: link.productId, outsourcedStep: { step: row.step, contractor: row.contractor } }), label: `${customerProductLabel(records.find((record) => record.id === link.productId) || { name: "产品待核对", cnCode: "" })} ← ${customerStepLabel(row)}` })));
      form.elements.stepChoice.replaceChildren(new Option(steps.length ? "请选择" : "请先在 CBAM 数据页声明天然气外协工序", ""), ...steps.map((step) => new Option(step.label, step.value)));
      const assets = customerPortalData.assets || [];
      const replaced = new Set(assets.map((asset) => asset.supersedesEvidenceId).filter(Boolean));
      const request = assets.find((asset) => asset.evidenceId === form.elements.evidenceId.value)?.materialRequestId;
      form.elements.supportEvidence.replaceChildren(new Option("请选择", ""), ...assets.filter((asset) => asset.materialRequestId === request && asset.declaredDocumentType === "ENERGY_INVOICE" && asset.scanStatus === "CLEAN" && !replaced.has(asset.evidenceId)).map((asset) => new Option(asset.filename, asset.evidenceId)));
    }
    const basis = form.elements.outputBasis;
    const productVisible = Boolean(config.perProduct) && !stepVisible;
    const basisVisible = productVisible || (Boolean(config.verified) && bases.length > 1);
    form.querySelectorAll("[data-usage-basis]").forEach((label) => { label.hidden = !basisVisible; });
    basis.disabled = !basisVisible;
    basis.required = basisVisible;
    basis.replaceChildren(new Option("请选择口径", ""), ...bases.map((value) => new Option(customerBasisLabels[value], value)));
    const unsupported = Boolean(config.evidence) && !bases.length;
    const hint = form.querySelector("[data-usage-evidence-hint]");
    hint.hidden = !unsupported;
    hint.textContent = unsupported ? `${config.evidenceHint || "产量须以排产或生产记录、海关出口单据为依据"}。请上传并选择对应的资料种类。` : "";
    form.querySelector('[type="submit"]').disabled = unsupported;
    select.disabled = !productVisible;
    select.required = productVisible;
    select.replaceChildren(new Option("请选择产品", ""), ...records.filter((record) => record.kind === "product" && made.has(record.id))
      .map((record) => new Option(customerProductLabel(record), record.id)));
  }

  function syncCustomerOutsourcedForm(form) {
    const link = (customerPortalData?.records || []).find((record) => record.id === form.elements.link.value);
    form.querySelector("[data-step-rows]").innerHTML = (link?.outsourced || []).map(customerStepRow).join("");
    syncOutsourcedSubmit(form);
  }
  // With no step listed, saving declares that this product has no outsourced step; the button says so.
  function syncOutsourcedSubmit(form) {
    const submit = form.querySelector('button[type="submit"]');
    if (submit) submit.textContent = form.querySelector("[data-step-row]") ? "保存外协工序" : "声明没有外协工序";
  }
  $("#portal")?.addEventListener("change", (event) => {
    const form = event.target.closest("#customerOutsourcedForm");
    if (form && event.target.name === "link") syncCustomerOutsourcedForm(form);
  });
  $("#portal")?.addEventListener("click", (event) => {
    const form = event.target.closest("#customerOutsourcedForm");
    if (!form) return;
    const list = form.querySelector("[data-step-rows]");
    if (event.target.closest("[data-step-add]") && list.children.length < 10) {
      list.insertAdjacentHTML("beforeend", customerStepRow());
      list.lastElementChild.querySelector("select").focus();
    }
    event.target.closest("[data-step-remove]")?.closest("[data-step-row]").remove();
    syncOutsourcedSubmit(form);
  });
  $("#portal")?.addEventListener("submit", (event) => {
    const form = event.target.closest("#customerOutsourcedForm");
    if (!form) return;
    event.preventDefault();
    const link = customerPortalData.records.find((record) => record.id === form.elements.link.value);
    const outsourced = [...form.querySelectorAll("[data-step-row]")].map((row) => Object.fromEntries(["step", "contractor", "energy"].map((name) => [name, row.querySelector(`[name="${name}"]`).value.trim()])));
    if (!window.confirm(outsourced.length ? "以你的名义保存外协工序声明？" : "以你的名义声明该产品本年度没有任何外协工序？")) return;
    void runCustomerMasterAction({ method: "PATCH", body: { operation: "update_record", recordId: link.id, kind: "production_link", record: { productId: link.productId, facilityId: link.facilityId, processSummary: link.processSummary || "", outsourced } } }, "已保存外协声明，请重新锁定快照。", null, "#customerCbamFeedback");
  });

  async function suggestCustomerPrecursors(form, button) {
    const target = form.dataset.recordId;
    const output = form.querySelector("[data-precursor-suggestions]");
    button.disabled = true;
    output.textContent = "推算中，通常需要几十秒。";
    try {
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PUT", token: LuminoAuthStore.getItem(portalCustomerTokenKey),
        body: { operation: "suggest_precursors", recordId: target, productionRoute: form.elements.productionRoute.value } });
      if (form.dataset.recordId !== target) return;
      const reasons = { NOT_IN_TABLE: "该 CN 码不在计算器数据表中，请人工填写。", UPSTREAM: "该产品没有需要列出的 CBAM 前体。", NOT_VERIFIABLE: "推算结果无法与数据表核对，请人工填写。" };
      output.innerHTML = result.precursors.length
        ? `<p>推算结果，请核对后填入：</p><ul>${result.precursors.map((item) => `<li><strong>${safe(item.name)} · CN ${safe(item.cnCode)}</strong><br><small>${safe(item.reason)} 典型单耗约 ${safe(item.consumption)} 吨/吨。</small><br><button class="text-button" type="button" data-precursor-use="${safe(item.cnCode)}">填入 CN 码</button></li>`).join("")}</ul>`
        : `<p>${safe(reasons[result.reason] || "没有推算出前体，请人工填写。")}</p>`;
    } catch (error) {
      output.textContent = error.code === "RATE_LIMITED" ? "本小时推算次数已用完，请稍后再试或人工填写。" : "推算暂不可用，请稍后再试或人工填写。";
    } finally { button.disabled = false; }
  }

  function syncCustomerProductOrigin(form) {
    if (form.elements.origin.value === "RESALE") form.elements.cbamMethod.value = "";
    const skip = form.elements.origin.value === "RESALE" || form.elements.cbamMethod.value === "EU_DEFAULT";
    $("#customerProductPrecursors").hidden = skip;
    form.elements.country.required = Boolean(form.elements.cbamMethod.value);
    form.elements.quantityTonnes.required = Boolean(form.elements.cbamMethod.value);
    form.elements.cbamMethod.disabled = form.elements.origin.value === "RESALE";
  }

  function limitCustomerUsageDates(event) {
    const form = event.target.closest("[data-usage-form]");
    if (form && (["evidenceId", "facilityId", "documentType"].includes(event.target.name) || !form.elements.unit.options.length)) syncCustomerUsageForm(form);
    const period = form?.elements.evidenceId.selectedOptions[0]?.dataset.period || "";
    if (/^\d{4}$/.test(period)) {
      for (const name of ["periodStart", "periodEnd"]) Object.assign(form.elements[name], { min: `${Number(period) - (customerDataItems[form.elements.evidenceId.selectedOptions[0].dataset.item]?.yearsBack || 0)}-01-01`, max: `${period}-12-31` });
      return;
    }
    const match = form && /^(\d{4})-Q([1-4])$/.exec(period);
    if (!match) return;
    const first = `${match[1]}-${String(match[2] * 3 - 2).padStart(2, "0")}-01`;
    const last = new Date(Date.UTC(Number(match[1]), match[2] * 3, 0)).toISOString().slice(0, 10);
    for (const name of ["periodStart", "periodEnd"]) Object.assign(form.elements[name], { min: first, max: last });
  }
  $("#portal")?.addEventListener("change", (event) => {
    if (!event.target.matches("[data-customer-project]")) return;
    selectCustomerProject(event.target.value);
    document.querySelector("[data-customer-project]")?.focus();
  });
  $("#portal")?.addEventListener("focusin", limitCustomerUsageDates);
  $("#portal")?.addEventListener("change", limitCustomerUsageDates);
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-usage-form]");
    if (!form) return;
    event.preventDefault();
    const inLedger = Boolean(form.closest("[data-ledger-panel]"));
    const button = form.querySelector('[type="submit"]');
    const feedback = form.parentElement.querySelector("[data-usage-form-feedback]");
    const { precursorChoice, stepChoice, totalBase, ownBase, baseUnit, supportEvidence, monthly, ...values } = Object.fromEntries(new FormData(form));
    if (stepChoice) {
      const { item, document: declared } = form.elements.evidenceId.selectedOptions[0].dataset;
      const documentType = values.documentType || declared;
      const [stepBasis] = customerDataItems[item].evidence[documentType];
      Object.assign(values, JSON.parse(stepChoice), { outputBasis: stepBasis }, stepBasis === "SHARE_ALLOCATED" ? { allocation: { totalBase, ownBase, baseUnit, evidenceId: supportEvidence } } : {});
    }
    if (precursorChoice) {
      const { item, document: declared } = form.elements.evidenceId.selectedOptions[0].dataset;
      const documentType = values.documentType || declared;
      Object.assign(values, JSON.parse(precursorChoice), { outputBasis: values.outputBasis || customerDataItems[item].evidence[documentType][0] });
    }
    // Several months from one original: one entry per line, each for its own month.
    const lines = String(monthly || "").split(/\n+/).map((line) => line.trim()).filter(Boolean);
    const entries = lines.length ? lines.map((line) => {
      const match = /^(\d{4})-(\d{1,2})\s+([\d,]+(?:\.\d+)?)$/.exec(line);
      if (!match) return { error: line };
      const month = String(Number(match[2])).padStart(2, "0");
      const last = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
      return { ...values, value: match[3], periodStart: `${match[1]}-${month}-01`, periodEnd: `${match[1]}-${month}-${String(last).padStart(2, "0")}`, sourceNote: `${values.sourceNote}（${match[1]}-${month}）` };
    }) : [values];
    const wrong = entries.filter((entry) => entry.error);
    if (wrong.length) { feedback.textContent = `看不懂这些行：${wrong.map((entry) => entry.error).join("、")}。格式：2026-07 13,300`; return; }
    if (entries.some((entry) => entry.periodStart > entry.periodEnd)) { feedback.textContent = "截止日期不能早于起始日期。"; return; }
    button.disabled = true;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    let done = 0;
    for (const entry of entries) {
      try {
        await portalCustomerApi("/api/portal-workspace", { method: "PUT", token, body: { operation: "enter_usage", ...entry } });
        done += 1;
      } catch (error) {
        feedback.textContent = `${done ? `已提交 ${done} 条；` : ""}${entry.periodStart.slice(0, 7)}：${error.code === "REVISION_CONFLICT" ? "相同的数据已在等待确认。"
          : error.code === "VALIDATION_FAILED" ? "请检查数值格式、设施、产品或前体、外协工序与分摊、单据号、日期和原文位置；日期须在该资料的收资期间内。" : error.message || "提交失败，请稍后再试。"}`;
        button.disabled = false;
        if (!done) return;
        break;
      }
    }
    try { showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token })); } catch { form.reset(); button.disabled = false; }
    if (inLedger) toast(`已提交 ${done} 条，等待具名确认。`);
    else customerUsageFeedback().textContent = `已提交 ${done} 条，等待具名确认。`;
  });

  const CUSTOMER_REJECT_REASONS = ["数值与原件不符", "期间不对", "不是本厂的单据", "单位不对", "产品或口径不对"];
  function openCustomerRejectBox(button) {
    const row = button.closest("tr, [data-candidate-card]");
    if (row.nextElementSibling?.matches("[data-reject-box]")) { row.nextElementSibling.querySelector("textarea").focus(); return; }
    const box = document.createElement(row.matches("tr") ? "tr" : "div");
    box.className = "reject-row";
    box.dataset.rejectBox = "";
    const attrs = ["candidateId", "candidateRevision"].map((key) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${safe(button.dataset[key])}"`).join(" ");
    box.innerHTML = `${row.matches("tr") ? `<td colspan="${row.cells.length}">` : ""}<label>退回原因（会显示给录入人和上传的人）<textarea rows="2" maxlength="500" placeholder="例如：数值应为 1–3 月合计，请按原表第 5 行核对"></textarea></label>
      <div class="reject-row__chips">${CUSTOMER_REJECT_REASONS.map((text) => `<button class="chip-button" type="button" data-reject-chip>${safe(text)}</button>`).join("")}</div>
      <p class="reject-row__error" role="alert"></p>
      <div class="action-bar"><button class="button button--secondary button--sm" type="button" data-candidate-decision="reject" ${attrs}>确认退回</button><button class="text-button" type="button" data-reject-cancel>取消</button></div>${row.matches("tr") ? "</td>" : ""}`;
    row.after(box);
    box.querySelector("textarea").focus();
  }
  document.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-reject-chip]");
    if (chip) {
      const area = chip.closest("[data-reject-box]").querySelector("textarea");
      area.value = area.value.trim() ? `${area.value.trim()}；${chip.textContent}` : chip.textContent;
      area.focus();
      return;
    }
    const cancel = event.target.closest("[data-reject-cancel]");
    if (cancel) cancel.closest("[data-reject-box]").remove();
  });

  // Where a confirm or entry says what happened: the usage piece on the page in view.
  const customerUsageFeedback = () => ({ set textContent(text) {
    const node = [...document.querySelectorAll("[data-usage-feedback]")].find((item) => item.offsetParent) || $("#customerAssetsFeedback");
    if (node) node.textContent = text;
  } });
  // The Agent dialog sits outside #portal; its confirm and return buttons use the same path.
  document.addEventListener("click", (event) => {
    const button = event.target.closest("#agentRuntimeLayer [data-candidate-decision]");
    if (button) { event.preventDefault(); decideCustomerCandidate(button); }
  });
  // ---- The data ledger's panel (2026-12-15) ----
  // Opened from a group or a month cell; it stays open across reloads until closed.
  const ledgerState = { key: null, month: null, evidenceId: null, mode: null };
  let ledgerReturnFocus = null;
  function renderLedgerPanel() {
    const panel = [...document.querySelectorAll("[data-ledger-panel]")].find((node) => node.closest("[data-customer-view-panel]") && !node.closest("[data-customer-view-panel]").hidden);
    document.querySelectorAll("[data-ledger-panel]").forEach((node) => { if (node !== panel) node.hidden = true; });
    const project = customerProject();
    if (!panel || !ledgerState.key || !project || typeof customerLedgerPanel !== "function") {
      if (panel) { panel.hidden = true; panel.innerHTML = ""; }
      document.body.classList.remove("has-ledger-panel");
      return;
    }
    const html = customerLedgerPanel(customerPortalData, project, ledgerState.key, ledgerState);
    if (!html) { ledgerState.key = null; panel.hidden = true; document.body.classList.remove("has-ledger-panel"); return; }
    panel.innerHTML = html;
    // The kinds a plan accepts, named as on the upload form.
    const names = Object.fromEntries([...($("#customerEvidenceForm")?.elements.declaredDocumentType.options || [])].map((option) => [option.value, option.textContent]));
    panel.querySelectorAll("[data-ledger-kind]").forEach((select) => {
      select.replaceChildren(...select.dataset.kinds.split(",").map((kind) => new Option(names[kind] || kind, kind)), new Option(names.UNCLASSIFIED || "不确定 · 交给 Agent 判断", "UNCLASSIFIED"));
    });
    panel.querySelectorAll("[data-usage-form]").forEach(syncCustomerUsageForm);
    panel.hidden = false;
    document.body.classList.add("has-ledger-panel");
    window.hydrateUsageOriginals?.();
  }
  window.renderLedgerPanel = renderLedgerPanel;
  window.openLedgerPanel = ({ key = null, month = null, evidenceId = null, mode = null } = {}) => {
    if (!ledgerState.key) ledgerReturnFocus = document.activeElement;
    let target = key;
    // From the Agent or a reminder: the group of the file, then that file.
    if (!target && evidenceId && typeof customerLedgerGroups === "function") {
      const project = customerProject();
      const file = (customerPortalData?.evidence || []).find((item) => item.id === evidenceId);
      const request = (customerPortalData?.records || []).find((record) => record.id === file?.materialRequestId);
      const groups = customerLedgerGroups(customerPortalData, project, (customerPortalData.records || []).filter((record) => record.projectId === project.id), (customerPortalData.cbam || []).find((item) => item.projectId === project.id));
      target = (groups.find((group) => group.candidates.some((candidate) => candidate.evidenceId === evidenceId)) || groups.find((group) => group.facilityId === request?.facilityId && group.item === request?.dataItemCode))?.key || null;
    }
    Object.assign(ledgerState, { key: target, month, evidenceId, mode });
    if (customerPortalView !== "data-calculation") setCustomerPortalView("data-calculation", true);
    else renderLedgerPanel();
    window.setTimeout(() => document.querySelector("[data-ledger-panel]:not([hidden]) [data-ledger-close]")?.focus(), 0);
  };
  const closeLedgerPanel = () => {
    ledgerState.key = null;
    renderLedgerPanel();
    if (ledgerReturnFocus?.isConnected) ledgerReturnFocus.focus();
    ledgerReturnFocus = null;
  };
  document.addEventListener("click", (event) => {
    const opener = event.target.closest("[data-ledger-open]");
    if (opener) { window.openLedgerPanel({ key: opener.dataset.ledgerOpen, month: opener.dataset.month ? Number(opener.dataset.month) : null,
      evidenceId: opener.dataset.ledgerEvidenceId || null, mode: opener.dataset.ledgerMode || null }); return; }
    const tab = event.target.closest("[data-ledger-file]");
    if (tab) { Object.assign(ledgerState, { evidenceId: tab.dataset.ledgerFile, month: null, mode: null }); renderLedgerPanel(); return; }
    if (event.target.closest("[data-ledger-close]")) { closeLedgerPanel(); return; }
    const add = event.target.closest("[data-uf-add-row]");
    if (add) {
      const body = add.closest("[data-uf-card]").querySelector(".uf-table tbody");
      const blank = [...body.querySelectorAll("[data-uf-row][data-kind='precursor']")].find((row) => !row.dataset.candidateId);
      if (blank) { const copy = blank.cloneNode(true); copy.querySelectorAll("input").forEach((input) => { input.value = ""; }); blank.after(copy); copy.querySelector("input")?.focus(); }
    }
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && ledgerState.key) { event.preventDefault(); closeLedgerPanel(); } });
  // A precursor document's basis decides which precursors it can name (issue slips name the product).
  document.addEventListener("change", (event) => {
    const basis = event.target.closest("[data-uf-precursor-basis]");
    if (!basis) return;
    const card = basis.closest("[data-uf-card]");
    const options = JSON.parse(card.dataset.options || "{}")[basis.value] || [];
    card.querySelectorAll("[data-uf-precursor]").forEach((select) => {
      select.replaceChildren(new Option("请选择", ""), ...options.map((option) => new Option(option.label, option.value)));
    });
  });
  // A month whose quarter has no plan yet: the plan is created here, then the upload is offered.
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-ledger-plan]");
    if (!button) return;
    const status = button.closest(".ledger-upload")?.querySelector("[data-ledger-upload-status]");
    button.disabled = true;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      await portalCustomerApi("/api/portal-workspace", { method: "PUT", token, body: { operation: "create_material_request", projectId: customerProject()?.id,
        facilityId: button.dataset.facility, quarter: Number(button.dataset.quarter), dataItemCode: button.dataset.item } });
      ledgerState.mode = "upload";
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) { if (status) status.textContent = error.message || "未能建立，请稍后再试。"; button.disabled = false; }
  });
  document.addEventListener("change", (event) => {
    const input = event.target.closest("[data-file-pick]");
    const name = input?.closest(".file-pick")?.querySelector("[data-file-pick-name]");
    if (name) name.textContent = input.files[0]?.name || "未选择文件";
  });
  // Uploading from the panel goes through the page's one upload form, for the planned quarter.
  document.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-ledger-upload-form]");
    if (!form) return;
    event.preventDefault();
    const target = $("#customerEvidenceForm");
    const file = form.elements.file.files[0];
    const status = form.querySelector("[data-ledger-upload-status]");
    if (!file) { status.textContent = "请先选择原件。"; return; }
    if (!target) { status.textContent = "现在不能上传，请稍后再试。"; return; }
    target.elements.materialRequestId.value = form.dataset.requestId;
    target.elements.materialRequestId.dispatchEvent(new Event("change", { bubbles: true }));
    const transfer = new DataTransfer();
    transfer.items.add(file);
    target.elements.evidenceFile.files = transfer.files;
    target.elements.evidenceFile.dispatchEvent(new Event("change", { bubbles: true }));
    if (form.elements.kind) { target.elements.declaredDocumentType.value = form.elements.kind.value; target.elements.declaredDocumentType.dispatchEvent(new Event("change", { bubbles: true })); }
    status.textContent = "正在上传，完成后 Agent 会读出数值…";
    ledgerState.mode = null;
    target.requestSubmit();
    // The upload form reports on its own page; its words are shown here while the panel is open.
    const source = $("#customerEvidenceFeedback");
    let ticks = 0;
    const mirror = window.setInterval(() => {
      const here = document.querySelector("[data-ledger-panel]:not([hidden]) [data-ledger-upload-status]");
      if (here && source?.textContent) here.textContent = source.textContent;
      if ((ticks += 1) > 120 || !ledgerState.key) window.clearInterval(mirror);
    }, 500);
  });

  // ---- Files checked against their original (2026-12-15) ----
  // The original is fetched once per file with the session's token and shown beside its values.
  const usageOriginals = new Map();
  async function showWorkbookPreview(box, id, sheet = 0, offset = 0) {
    const card = box.closest("[data-uf-card]");
    const download = `<a class="text-button" href="${usageOriginals.get(id)}" download="${safe(card.dataset.filename)}">下载完整原件对照</a>`;
    box.innerHTML = `<p class="muted">正在读取工作表…</p>${download}`;
    try {
      const response = await fetch(`/api/portal-evidence?evidenceId=${encodeURIComponent(id)}&view=workbook&sheet=${sheet}&offset=${offset}`,
        { headers: { Authorization: `Bearer ${LuminoAuthStore.getItem(portalCustomerTokenKey)}` }, cache: "no-store" });
      if (!response.ok) throw new Error("表格预览暂时不可用");
      const view = (await response.json()).data;
      if (!box.isConnected) return;
      if (!view.available) { box.innerHTML = `<p class="muted">${safe(view.reason)}</p>${download}`; return; }
      const tabs = view.sheets.map((item, index) => `<button type="button" class="${index === view.sheetIndex ? "is-on" : ""}" data-uf-sheet="${index}" data-uf-offset="0">${safe(item.name || `工作表 ${index + 1}`)} · ${item.rows} 行</button>`).join("");
      const rows = view.rows.map((row) => `<li><strong>第 ${safe(row.row)} 行</strong><span>${row.cells.map((cell) => `<span><b>${safe(cell.col)}</b> ${safe(cell.text)}</span>`).join("")}</span></li>`).join("");
      box.innerHTML = `<div class="uf-sheet-tabs">${tabs}</div><ol class="uf-sheet-rows">${rows || "<li>本页没有内容</li>"}</ol>
        <div class="uf-sheet-nav"><button type="button" data-uf-sheet="${view.sheetIndex}" data-uf-offset="${Math.max(0, view.offset - 80)}" ${view.offset ? "" : "disabled"}>上一页</button>
        <span>${view.totalRows ? `${view.offset + 1}–${Math.min(view.offset + 80, view.totalRows)} / ${view.totalRows} 行` : "0 行"}</span>
        <button type="button" data-uf-sheet="${view.sheetIndex}" data-uf-offset="${view.offset + 80}" ${view.offset + 80 < view.totalRows ? "" : "disabled"}>下一页</button></div>
        ${view.truncatedColumns ? '<small>每行最多预览前 24 个非空单元格；完整内容请下载原件。</small>' : ""}
        ${view.skipped.length ? `<small>${view.skipped.length} 个工作表未能解析；请下载原件核对。</small>` : ""}${download}`;
    } catch (error) { if (box.isConnected) box.innerHTML = `<p class="muted">${safe(error.message || "表格预览暂时不可用")}</p>${download}`; }
  }
  async function hydrateUsageOriginals() {
    for (const card of document.querySelectorAll("[data-uf-card][open]")) {
      const box = card.querySelector("[data-uf-original]");
      if (!box || box.dataset.loaded || !card.offsetParent) continue;
      box.dataset.loaded = "1";
      const id = card.dataset.evidenceId;
      const media = card.dataset.media || "";
      try {
        if (!usageOriginals.has(id)) {
          const response = await fetch(`/api/portal-evidence?evidenceId=${encodeURIComponent(id)}`,
            { headers: { Authorization: `Bearer ${LuminoAuthStore.getItem(portalCustomerTokenKey)}` }, cache: "no-store" });
          if (!response.ok) throw new Error("原件打不开");
          usageOriginals.set(id, URL.createObjectURL(new Blob([await response.blob()], { type: media || "application/octet-stream" })));
        }
        const url = usageOriginals.get(id);
        if (/\.xlsx$/i.test(card.dataset.filename || "")) await showWorkbookPreview(box, id);
        else box.innerHTML = media.startsWith("image/")
          ? `<a href="${url}" target="_blank" rel="noopener" data-portal-tooltip="在新窗口放大"><img src="${url}" alt="${safe(card.dataset.filename)}"></a><small>点图片在新窗口放大</small>`
          : media === "application/pdf"
            ? `<iframe src="${url}#page=1&view=FitH&navpanes=0" title="${safe(card.dataset.filename)}"></iframe><small><a href="${url}" target="_blank" rel="noopener">在新窗口打开</a></small>`
            : `<p class="muted">该文件暂不支持页面预览。</p><a class="text-button" href="${url}" download="${safe(card.dataset.filename)}">下载原件对照</a>`;
      } catch (error) {
        box.innerHTML = `<p class="muted">${safe(error.message || "原件打不开")}，请稍后刷新。</p>`;
        delete box.dataset.loaded;
      }
    }
  }
  window.hydrateUsageOriginals = hydrateUsageOriginals;
  // The Agent confirms through the same call as the page, then reloads what everyone sees.
  window.reloadCustomerWorkspace = async () => showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
  window.usageOriginalUrl = async (id, media) => {
    if (!usageOriginals.has(id)) {
      const response = await fetch(`/api/portal-evidence?evidenceId=${encodeURIComponent(id)}`,
        { headers: { Authorization: `Bearer ${LuminoAuthStore.getItem(portalCustomerTokenKey)}` }, cache: "no-store" });
      if (!response.ok) throw new Error("原件打不开");
      usageOriginals.set(id, URL.createObjectURL(new Blob([await response.blob()], { type: media || "application/octet-stream" })));
    }
    return usageOriginals.get(id);
  };
  document.addEventListener("toggle", (event) => { if (event.target.matches?.("[data-uf-card], .uf-done")) hydrateUsageOriginals(); }, true);
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-uf-sheet]");
    if (!button) return;
    const card = button.closest("[data-uf-card]");
    showWorkbookPreview(card.querySelector("[data-uf-original]"), card.dataset.evidenceId, Number(button.dataset.ufSheet), Number(button.dataset.ufOffset));
  });
  document.addEventListener("click", (event) => {
    const jump = event.target.closest("[data-uf-page]");
    if (!jump) return;
    const frame = jump.closest("[data-uf-card]")?.querySelector("[data-uf-original] iframe");
    if (frame) frame.src = `${frame.src.split("#")[0]}#page=${jump.dataset.ufPage}&view=FitH&navpanes=0`;
    jump.closest("[data-uf-card]")?.querySelector("[data-uf-original]")?.scrollIntoView({ block: "nearest" });
  });
  // A quarter total in the original: one row per product instead of three months.
  document.addEventListener("change", (event) => {
    const toggle = event.target.closest("[data-uf-quarter]");
    if (!toggle) return;
    const card = toggle.closest("[data-uf-card]");
    card.querySelectorAll("[data-uf-quarter-row]").forEach((row) => { row.hidden = !toggle.checked; });
    card.querySelectorAll("[data-uf-month-row]").forEach((row) => { row.hidden = toggle.checked; });
  });
  // One named action for the file: entered months and read months, with any corrections.
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-uf-submit]");
    if (!button) return;
    const card = button.closest("[data-uf-card]");
    const result = card.querySelector("[data-uf-result]");
    const unit = card.querySelector("[data-uf-unit]")?.value || "";
    const rows = [];
    for (const row of card.querySelectorAll("[data-uf-row]")) {
      if (row.hidden) continue;
      if (row.dataset.kind === "precursor") {
        // One document per row: date, number, which precursor, quantity.
        const value = row.querySelector("[data-uf-value]").value.trim();
        if (!value) continue;
        const date = row.querySelector("[data-uf-date]").value;
        const documentRef = row.querySelector("[data-uf-docref]").value.trim();
        const choice = row.querySelector("[data-uf-precursor]").value;
        if (!date || !choice || !documentRef) { result.textContent = `「${documentRef || "新单据"}」请填写日期、单据号并选择前体。`; return; }
        const picked = JSON.parse(choice);
        if (row.dataset.candidateId) {
          const changed = value !== row.dataset.read || date !== row.dataset.readDate || unit !== "t";
          rows.push({ label: documentRef, candidateId: row.dataset.candidateId, revision: Number(row.dataset.revision), precursor: picked.precursor, chooseProductId: picked.productRecordId,
            edit: changed ? { value, unit, periodStart: date, periodEnd: date } : null });
        } else rows.push({ label: documentRef, value, unit, periodStart: date, periodEnd: date, precursor: picked.precursor, productRecordId: picked.productRecordId, documentRef });
        continue;
      }
      const value = row.querySelector("[data-uf-value]").value.trim();
      const candidateId = row.dataset.candidateId || null;
      const chosen = row.querySelector("[data-uf-product]")?.value || null;
      if (!value) continue;
      if (row.querySelector("[data-uf-product]") && !chosen) { result.textContent = `请为「${row.dataset.label}」选择产品。`; return; }
      const base = { label: row.dataset.label };
      if (candidateId) {
        const changed = value !== row.dataset.read || unit !== row.dataset.readUnit || row.dataset.flagged;
        rows.push({ ...base, candidateId, revision: Number(row.dataset.revision), chooseProductId: chosen,
          edit: changed ? { value, unit, periodStart: row.dataset.start, periodEnd: row.dataset.end } : null });
      } else rows.push({ ...base, value, unit, periodStart: row.dataset.start, periodEnd: row.dataset.end, productRecordId: row.dataset.product || null });
    }
    if (!rows.length) { result.textContent = "还没有可提交的数值：请对照原件填写。"; return; }
    button.disabled = true;
    result.textContent = "正在保存…";
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      const response = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "submit_file_values",
        evidenceId: card.dataset.evidenceId, projectId: card.dataset.projectId, rows, confirm: button.dataset.ufSubmit === "confirm",
        volumeReference: card.querySelector("[data-uf-volume]")?.value || null, outputBasis: card.querySelector("[data-uf-basis]")?.value || null } });
      const failed = response.results.filter((item) => !item.ok);
      const notBound = response.results.filter((item) => item.ok && item.factId && !item.bound);
      const message = button.dataset.ufSubmit === "confirm"
        ? `已确认 ${response.confirmed} 条${response.bound ? `，${response.bound} 条已用于本年度核算` : ""}。${notBound.length ? `${notBound[0].label}：${notBound[0].bindNote}。` : ""}${failed.length ? `${failed.length} 条未保存：${failed.slice(0, 2).map((item) => `${item.label}（${item.message}）`).join("；")}。` : ""}`
        : `已提交 ${rows.length - failed.length} 条，等待协调人确认。${failed.length ? `${failed.length} 条未保存：${failed.slice(0, 2).map((item) => `${item.label}（${item.message}）`).join("；")}。` : ""}`;
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast(message);
      window.setTimeout(() => {
        const again = document.querySelector(`[data-ledger-panel]:not([hidden]) [data-uf-card][data-evidence-id="${card.dataset.evidenceId}"] [data-uf-result]`);
        if (again) again.textContent = message;
      }, 60);
    } catch (error) {
      result.textContent = error.message || "保存失败，请重试。";
      button.disabled = false;
    }
  });
  document.addEventListener("click", (event) => {
    const open = event.target.closest("[data-uf-reject]");
    const cancel = event.target.closest("[data-uf-reject-cancel]");
    if (!open && !cancel) return;
    const box = (open || cancel).closest("[data-uf-card]").querySelector("[data-uf-reject-box]");
    box.hidden = Boolean(cancel);
    if (open) box.querySelector("textarea").focus();
  });
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-uf-reject-confirm]");
    if (!button) return;
    const card = button.closest("[data-uf-card]");
    const note = card.querySelector("[data-uf-reject-box] textarea").value.trim();
    const result = card.querySelector("[data-uf-result]");
    if (note.length < 2) { result.textContent = "请写明退回原因，至少 2 个字。"; return; }
    button.disabled = true;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    let done = 0;
    for (const row of card.querySelectorAll("[data-uf-row][data-candidate-id]:not([data-candidate-id=''])")) {
      try {
        await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "decide_candidate",
          candidateId: row.dataset.candidateId, expectedRevision: Number(row.dataset.revision), decision: "reject", note } });
        done += 1;
      } catch { /* reported below */ }
    }
    showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    toast(`已退回 ${done} 条待确认值，可对照原件重新填写。`);
  });
  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-fact-correction]");
    if (!form) return;
    event.preventDefault();
    const status = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    status.textContent = "正在保存更正…";
    try {
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: {
        operation: "correct_confirmed_fact", projectId: form.dataset.projectId, factId: form.dataset.factId,
        versionId: form.dataset.versionId, value: form.elements.value.value, unit: form.elements.unit.value,
        periodStart: form.elements.periodStart.value, periodEnd: form.elements.periodEnd.value,
        reason: form.elements.reason.value.trim(),
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast(`已保存第 ${result.revision} 版${result.bound ? "，本年度已改用新版本" : ""}。如对应监测控制有异常，请在抽屉中登记处理结论。`);
    } catch (error) {
      status.textContent = error.message || "更正失败，请重试。";
      button.disabled = false;
    }
  });
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-fact-void]");
    if (!button) return;
    const form = button.closest("[data-fact-correction]");
    const status = form.querySelector('[role="status"]');
    const reason = form.elements.reason.value.trim();
    if (reason.length < 2) { status.textContent = "请先写明作废原因，至少 2 个字。"; form.elements.reason.focus(); return; }
    if (!window.confirm("确认作废这条已确认数据？旧版本和原因会保留，当前年度将不再使用。")) return;
    button.disabled = true;
    status.textContent = "正在作废…";
    try {
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: {
        operation: "void_confirmed_fact", projectId: form.dataset.projectId, factId: form.dataset.factId,
        versionId: form.dataset.versionId, reason,
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("已作废，本年度不再使用这条数值；原记录和原因可在总账查看。");
    } catch (error) {
      status.textContent = error.message || "作废失败，请重试。";
      button.disabled = false;
    }
  });

  // "修改数值" opens the correction fields in the row or card; closing them confirms as read.
  document.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-candidate-edit-open]");
    if (!toggle) return;
    const box = toggle.closest("tr, [data-candidate-card]")?.querySelector("[data-candidate-edit]");
    if (!box) return;
    box.hidden = !box.hidden;
    toggle.textContent = box.hidden ? "修改数值" : "不修改";
    if (!box.hidden) box.querySelector("[data-edit-value]")?.focus();
  });
  async function decideCustomerCandidate(button) {
    // From the Agent dialog the result is a toast: the dialog redraws with the new list.
    const inAgent = Boolean(button.closest("#agentRuntimeLayer"));
    const inLedger = Boolean(button.closest("[data-ledger-panel]"));
    const { candidateId, candidateRevision, candidateDecision, replacesFact } = button.dataset;
    const select = candidateDecision === "confirm" ? button.closest("tr, [data-candidate-card]").querySelector("[data-candidate-choice]") : null;
    if (select && !select.value) { customerUsageFeedback().textContent = "请先选择对应的前体。"; select.focus(); return; }
    const choice = select ? JSON.parse(select.value) : {};
    const report = candidateDecision === "confirm" ? button.closest("tr, [data-candidate-card]").querySelector("[data-verification-report]") : null;
    if (report?.value) {
      choice.verification = { evidenceId: report.value, verifier: button.closest("tr, [data-candidate-card]").querySelector("[data-verification-verifier]").value.trim(), reportNo: button.closest("tr, [data-candidate-card]").querySelector("[data-verification-no]").value.trim() };
      if (choice.verification.verifier.length < 2 || !choice.verification.reportNo) { customerUsageFeedback().textContent = "请填写核查机构和核查报告编号。"; return; }
    }
    const productPick = candidateDecision === "confirm" ? button.closest("tr, [data-candidate-card]").querySelector("[data-candidate-product]") : null;
    if (productPick && !productPick.value) { customerUsageFeedback().textContent = "请先选择这条产量对应的产品。"; productPick.focus(); return; }
    if (productPick) choice.productRecordId = productPick.value;
    const volume = candidateDecision === "confirm" ? button.closest("tr, [data-candidate-card]").querySelector("[data-volume-reference]") : null;
    if (volume?.value) choice.volumeReference = volume.value;
    // An open correction is sent with the confirmation; what was read stays on record.
    const editBox = candidateDecision === "confirm" ? button.closest("tr, [data-candidate-card]").querySelector("[data-candidate-edit]:not([hidden])") : null;
    if (editBox) choice.edit = { value: editBox.querySelector("[data-edit-value]").value.trim(), unit: editBox.querySelector("[data-edit-unit]").value,
      periodStart: editBox.querySelector("[data-edit-start]").value, periodEnd: editBox.querySelector("[data-edit-end]").value };
    const question = candidateDecision === "reject" ? "退回这条数据？它不会成为正式数据。"
      : replacesFact ? `将以新版本更正已确认的数据，旧版本会保留。是否已核对数值、单位、设施、期间${select ? "、物料和供应商" : ""}？`
        : editBox ? `将按你修改后的数值（${choice.edit.value} ${choice.edit.unit}，${choice.edit.periodStart} 至 ${choice.edit.periodEnd}）以你的名义确认；原读数保留在记录中。是否已对照原件核对？`
        : `确认后将以你的名义记录为正式数据${inLedger ? "，符合条件时同时用于本年度 CBAM" : ""}。是否已核对数值、单位、设施、期间${select ? "、物料和供应商" : ""}？`;
    const quoted = select?.dataset.supplier || "";
    let note = null;
    if (quoted && ![choice.precursor?.supplier, choice.precursor?.producer].some((name) => name && quoted.toLowerCase().includes(name.toLowerCase()))) {
      note = window.prompt(`原文供应商为「${quoted}」，与所选前体不一致。请说明原因，例如：单据上是贸易商，实际由所选供应商生产。`);
      if (note === null) return;
      note = note.trim();
      if (note.length < 2) { customerUsageFeedback().textContent = "供应商与原文不一致时须说明原因。"; return; }
    }
    if (candidateDecision === "reject") {
      // A rejected value says why, for whoever enters it again: written under the row, not in a dialog.
      const box = button.closest("[data-reject-box]");
      if (!box) { openCustomerRejectBox(button); return; }
      note = box.querySelector("textarea").value.trim();
      if (note.length < 2) { box.querySelector(".reject-row__error").textContent = "请写明原因，至少 2 个字。"; box.querySelector("textarea").focus(); return; }
    } else if (!window.confirm(report && !report.value ? `没有第三方核查报告，只存档，不能用于核算。${question}` : question)) return;
    button.disabled = true;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    let message = candidateDecision === "reject" ? "已退回。" : "已确认。";
    try {
      const decided = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "decide_candidate", candidateId,
        expectedRevision: Number(candidateRevision), decision: candidateDecision, replacesFactId: replacesFact || null, note, ...choice } });
      if (candidateDecision === "confirm" && decided.fact && inLedger) {
        const project = customerProject();
        const binding = (customerPortalData.cbam || []).find((item) => item.projectId === project?.id)?.bindings.find((item) => item.factId === decided.fact.id);
        try {
          await portalCustomerApi("/api/portal-workspace", { method: "PUT", token, body: { operation: "bind_cbam_usage",
            projectId: project.id, factId: decided.fact.id, factVersionId: decided.fact.versionId, replacesBindingId: binding?.id || null } });
          message = "已确认并用于本年度 CBAM。";
        } catch (error) { message = `已确认并存入数据资产；尚未用于本年度：${error.message || "请核对使用条件"}。`; }
      }
    } catch (error) { message = error.code === "REVISION_CONFLICT" ? "资料或数据已变化，请核对最新内容后再操作。" : error.message || "操作失败，请稍后再试。"; }
    try { showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token })); } catch { button.disabled = false; }
    if (inAgent || inLedger) toast(message); else customerUsageFeedback().textContent = message;
  }

  async function retryCustomerEvidenceScan(evidenceId, button, feedback = $("#customerEvidenceFeedback")) {
    button.disabled = true;
    try {
      await portalCustomerApi("/api/portal-evidence", {
        method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: { action: "retry-scan", evidenceId },
      });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
      $(feedback.id === "customerAssetsFeedback" ? "#customerAssetsFeedback" : "#customerEvidenceFeedback").textContent = "已重新排队检查，请稍后刷新查看结果。";
    } catch (error) { feedback.textContent = error.message || "重试失败，请稍后再试。"; button.disabled = false; }
  }
  // The document type follows what the plan accepts, or the file being replaced.
  function defaultCustomerEvidenceType(form) {
    const replaced = (customerPortalData?.evidence || []).find((item) => item.id === form.elements.supersedesEvidenceId.value);
    const plan = (customerPortalData?.records || []).find((record) => record.id === form.elements.materialRequestId.value);
    const accepted = customerFilingTypes(plan?.dataItemCode || "");
    // Several accepted types: the uploader says which one; guessing would mislead the Agent.
    const type = replaced?.declaredDocumentType && replaced.declaredDocumentType !== "UNCLASSIFIED" ? replaced.declaredDocumentType : accepted.length === 1 ? accepted[0] : null;
    if (type && [...form.elements.declaredDocumentType.options].some((option) => option.value === type)) form.elements.declaredDocumentType.value = type;
  }
  $("#customerEvidenceForm")?.elements.materialRequestId.addEventListener("change", (event) => { renderCustomerEvidenceReplacementOptions(); syncCustomerEvidenceFields(event.target.form); defaultCustomerEvidenceType(event.target.form); });
  $("#customerEvidenceForm")?.elements.supersedesEvidenceId.addEventListener("change", (event) => defaultCustomerEvidenceType(event.target.form));
  // 08: download the signed estimate's deliverable as a file.
  async function downloadFile(url, token, fallbackName) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error?.message || "下载失败，请重试");
    }
    const disposition = response.headers.get("Content-Disposition") || "";
    const name = decodeURIComponent((/filename\*=UTF-8''([^;]+)/.exec(disposition) || [])[1] || fallbackName);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  window.LuminoDownloadFile = downloadFile;
  function downloadDemoMonitoringPlan(projectId) {
    const project = (customerPortalData?.projects || []).find((item) => item.id === projectId);
    const plan = (customerPortalData?.monitoringPlan || []).find((item) => item.projectId === projectId)?.published;
    if (!project || !plan) throw new Error("演示计划尚未发布");
    const cell = (value) => `<td>${safe(Array.isArray(value) ? value.join("、") : value ?? "")}</td>`;
    const rows = (items, fields) => `<table><thead><tr>${fields.map(([title]) => `<th>${title}</th>`).join("")}</tr></thead><tbody>${items.map((item) => `<tr>${fields.map(([, key]) => cell(item[key])).join("")}</tr>`).join("")}</tbody></table>`;
    const content = (plan.content.sections || []).map((section) => `<section><h2>${safe(section.title)}</h2>${Array.isArray(section.lines)
      ? `<ul>${section.lines.map((line) => `<li>${safe(line)}</li>`).join("")}</ul>`
      : section.id === "data" ? rows(section.items || [], [["设施", "facilityName"], ["数据项", "title"], ["单据", "documents"], ["收集方法", "method"], ["频次", "frequency"], ["责任岗位", "owner"], ["备注", "note"]])
        : rows(section.items || [], [["设施", "facilityName"], ["控制项", "title"], ["适用性", "applicability"], ["实际程序", "procedure"], ["频次", "frequency"], ["责任岗位", "ownerRole"], ["形成的记录", "record"], ["不适用原因", "reason"]])}</section>`).join("");
    const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>CBAM 监测计划摘要 · ${safe(project.year)} · 演示预览</title>
      <style>body{font:15px/1.6 system-ui,sans-serif;color:#17231c;max-width:1100px;margin:40px auto;padding:0 24px}h1{font-size:28px}h2{font-size:20px;margin-top:32px;border-bottom:1px solid #cbd7d0;padding-bottom:8px}small{color:#52645a}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #cbd7d0;padding:8px;text-align:left;vertical-align:top}th{background:#edf3ef}li{margin:6px 0}@media print{body{margin:0;max-width:none}section{break-inside:avoid}}</style>
      <h1>${safe(project.year)} 年度 CBAM 监测计划摘要</h1><p>演示预览 · 第 ${safe(plan.revision)} 版 · ${safe(plan.preparedBy || "") } 编制 · ${safe(plan.reviewedBy || "")} 复核 · ${safe(plan.decidedBy || "")} 企业签收</p>
      <small>此文件由演示数据生成，仅用于检查摘要和数据收集结构；不等于完整的正式英文监测计划书。</small>${content}</html>`;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    link.download = `CBAM-监测计划摘要-${project.year}-演示预览.html`;
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-monitoring-plan-download]");
    if (!button) return;
    try {
      button.disabled = true;
      const format = button.dataset.planFormat;
      if (["formal", "english", "bilingual"].includes(format)) {
        await downloadFile(`/api/portal-workspace?export=monitoring_plan&format=${format}&projectId=${encodeURIComponent(button.dataset.monitoringPlanDownload)}`,
          LuminoAuthStore.getItem(portalCustomerTokenKey), format === "bilingual" ? "CBAM Monitoring Plan ZH-EN.docx" : format === "english" ? "CBAM Monitoring Plan EN.docx" : "CBAM Monitoring Plan.docx");
        return;
      }
      if (customerPortalData?.tenant?.isDemo) downloadDemoMonitoringPlan(button.dataset.monitoringPlanDownload);
      else {
        try {
          await downloadFile(`/api/portal-workspace?export=monitoring_plan&projectId=${encodeURIComponent(button.dataset.monitoringPlanDownload)}`,
            LuminoAuthStore.getItem(portalCustomerTokenKey), "CBAM监测计划摘要.xlsx");
        } catch (error) {
          if (!["127.0.0.1", "localhost"].includes(window.location.hostname)) throw error;
          downloadDemoMonitoringPlan(button.dataset.monitoringPlanDownload);
          toast("本地已下载可打印的 HTML 预览；正式项目下载 Excel");
        }
      }
    } catch (error) { toast(error.message || "计划文件下载失败"); } finally { button.disabled = false; }
  });
  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-cbam-deliverable]");
    if (!button) return;
    try {
      button.disabled = true;
      await downloadFile(`/api/portal-workspace?export=deliverable&projectId=${encodeURIComponent(button.dataset.cbamDeliverable)}`,
        LuminoAuthStore.getItem(portalCustomerTokenKey), "CBAM交付包.xlsx");
    } catch (error) { toast(error.message); } finally { button.disabled = false; }
  });
  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-quarter-export-pack-create]");
    if (!button) return;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "create_quarter_export_pack", projectId: button.dataset.quarterExportPackCreate,
          importerId: button.dataset.importerId, quarter: Number(button.dataset.quarter) } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast(result.created ? `季度资料包第 ${result.revision} 版已保存。` : "当前内容与已保存版本一致。");
    } catch (error) { toast(error.message || "资料包生成失败，请重试。"); button.disabled = false; }
  });
  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-quarter-export-pack-download]");
    if (!button) return;
    try {
      button.disabled = true;
      await downloadFile(`/api/portal-workspace?export=quarter_export_pack&versionId=${encodeURIComponent(button.dataset.quarterExportPackDownload)}`,
        LuminoAuthStore.getItem(portalCustomerTokenKey), "CBAM发运原件资料包.xlsx");
    } catch (error) { toast(error.message || "资料包下载失败，请重试。"); } finally { button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-quarter-packet-share]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "record_quarter_packet_share", projectId: form.dataset.quarterPacketShare,
          importerId: form.dataset.importerId, quarter: Number(form.dataset.quarter),
          versionId: form.dataset.versionId, recipient: form.elements.recipient.value.trim(),
          recipientContact: form.elements.recipientContact.value.trim(), channel: form.elements.channel.value,
          sharedAt: new Date(form.elements.sharedAt.value).toISOString(),
          deliveryRef: form.elements.deliveryRef.value.trim() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("已记录此版实际分享；仍需进口商回执凭据。");
    } catch (error) { feedback.textContent = error.message || "分享记录保存失败，请重试。"; button.disabled = false; }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-quarter-packet-receipt-claim]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "record_quarter_packet_receipt_claim", projectId: form.dataset.quarterPacketReceiptClaim,
          shareId: form.dataset.shareId, evidenceId: form.elements.evidenceId.value,
          sourceLocator: form.elements.sourceLocator.value.trim(), sourceQuote: form.elements.sourceQuote.value.trim(),
          receivedBy: form.elements.receivedBy.value.trim(),
          receivedAt: new Date(form.elements.receivedAt.value).toISOString() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("已登记回执原件，仍待进口商直接确认。");
    } catch (error) { feedback.textContent = error.message || "回执原件登记失败，请重试。"; button.disabled = false; }
  });

  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-importer-access-issue]");
    if (!button) return;
    const resultBox = button.nextElementSibling;
    button.disabled = true;
    resultBox.replaceChildren();
    try {
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH",
        token: LuminoAuthStore.getItem(portalCustomerTokenKey),
        body: { operation: "issue_importer_packet_link", shareId: button.dataset.importerAccessIssue } });
      const note = document.createElement("p");
      note.textContent = `请通过企业自己的渠道把链接发给 ${result.recipientEmail}。链接只能领取一次，${new Date(result.expiresAt).toLocaleString("zh-CN", { hour12: false })} 前有效；重新生成会停用旧链接。`;
      const input = document.createElement("input");
      input.readOnly = true;
      input.value = `${window.location.origin}/apps/portal/importer.html#invite=${encodeURIComponent(result.token)}`;
      input.setAttribute("aria-label", "进口商一次性访问链接");
      const copy = document.createElement("button");
      copy.type = "button"; copy.className = "button button--secondary button--sm"; copy.textContent = "复制链接";
      copy.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(input.value); toast("已复制邀请链接"); }
        catch { input.select(); toast("请手动复制选中的链接"); }
      });
      resultBox.append(note, input, copy);
    } catch (error) { resultBox.textContent = error.message || "链接生成失败，请重试。"; }
    finally { button.disabled = false; }
  });

  // 04: the customer comments on the published monitoring plan, and signs it or asks for changes.
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-plan-data-evidence]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const asset = form.elements.assetId.selectedOptions[0];
    const button = form.querySelector('button[type="submit"]');
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: {
        operation: "link_plan_data_evidence", projectId: form.dataset.planDataEvidence,
        planId: form.dataset.planId, itemKey: form.dataset.itemKey,
        assetId: asset.value, assetVersionId: asset.dataset.version, recordType: form.elements.recordType.value,
        periodStart: form.elements.periodStart.value, periodEnd: form.elements.periodEnd.value,
        sourceLocator: form.elements.sourceLocator.value.trim(), note: form.elements.note.value.trim(),
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
      toast("已关联原件；内容和数量仍需核对");
    } catch (error) { feedback.textContent = error.message || "关联失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-plan-data-evidence-void]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: {
        operation: "void_plan_data_evidence", projectId: form.dataset.planDataEvidenceVoid,
        linkId: form.dataset.linkId, reason: form.elements.reason.value.trim(),
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
      toast("已撤销关联，原件与审计记录保留");
    } catch (error) { feedback.textContent = error.message || "撤销失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-plan-business-value]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: {
        operation: "record_plan_business_value", projectId: form.dataset.planBusinessValue, linkId: form.dataset.linkId,
        candidateId: form.dataset.candidateId || null,
        recordKey: form.dataset.recordKey || null, expectedValueId: form.dataset.expectedValueId || null,
        subjectKey: form.elements.subjectKey.value, sourceLocator: form.elements.sourceLocator.value.trim(),
        batchRef: form.elements.batchRef.value.trim(), occurredOn: form.elements.occurredOn.value,
        quantityT: form.elements.quantityT.value, correctionReason: form.elements.correctionReason?.value.trim() || null,
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
      toast("业务数量已记录；请核对逐批差额");
    } catch (error) { feedback.textContent = error.message || "记录失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-business-balance-explain]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: {
        operation: "explain_business_balance", projectId: form.dataset.businessBalanceExplain,
        balanceKey: form.dataset.balanceKey, sourceHash: form.dataset.sourceHash, note: form.elements.note.value.trim(),
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
      toast("已提交企业解释，等待专家核定");
    } catch (error) { feedback.textContent = error.message || "提交失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-control-evidence]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const asset = form.elements.assetId.selectedOptions[0];
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: {
        operation: "link_control_evidence", projectId: form.dataset.controlEvidence, planId: form.dataset.planId,
        controlKey: form.dataset.controlKey, assetId: asset.value, assetVersionId: asset.dataset.version,
        recordType: form.elements.recordType.value,
        periodStart: form.elements.periodStart.value, periodEnd: form.elements.periodEnd.value,
        subject: form.elements.subject.value.trim(), ownerRole: form.elements.ownerRole.value.trim(),
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("已登记执行证据；文件内容仍需复核");
    } catch (error) { feedback.textContent = error.message || "关联失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-control-finding]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    const [sourceKind, sourceId = null] = form.elements.sourceRef.value.split(":");
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: {
        operation: "record_control_finding", projectId: form.dataset.controlFinding, planId: form.dataset.planId,
        controlKey: form.elements.controlKey.value, facilityRecordId: form.dataset.facilityId,
        productRecordId: form.elements.sourceRef.selectedOptions[0]?.dataset.productId || form.dataset.productId || null,
        precursorKey: form.dataset.precursorKey || null, stepKey: form.dataset.stepKey || null,
        dataItemCode: form.dataset.itemCode, periodStart: form.elements.periodStart.value,
        periodEnd: form.elements.periodEnd.value, sourceKind, sourceId,
        description: form.elements.description.value.trim(),
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
      toast("异常或缺口已具名登记；仍须核对处理结果");
    } catch (error) { feedback.textContent = error.message || "登记失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-control-finding-resolve]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector('[role="status"]');
    const button = form.querySelector('button[type="submit"]');
    if (!["UNCHANGED", "VOIDED"].includes(form.elements.outcome.value) && !form.elements.factVersionId.value) {
      feedback.textContent = "请先选择更正或确认后的数值版本；若尚无新版本，请先更正数值。";
      return;
    }
    if (form.dataset.samePerson === "1" && form.elements.samePersonReason.value.trim().length < 8) {
      feedback.textContent = "由登记人自行核对时，请说明无法由另一人复核的原因（至少 8 字）。";
      return;
    }
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token: LuminoAuthStore.getItem(portalCustomerTokenKey), body: {
        operation: "resolve_control_finding", projectId: form.dataset.controlFindingResolve,
        findingId: form.dataset.findingId, outcome: form.elements.outcome.value,
        factVersionId: ["UNCHANGED", "VOIDED"].includes(form.elements.outcome.value) ? null : form.elements.factVersionId.value,
        actionTaken: form.elements.actionTaken.value.trim(), verificationNote: form.elements.verificationNote.value.trim(),
        samePersonReason: form.elements.samePersonReason.value.trim() || null,
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token: LuminoAuthStore.getItem(portalCustomerTokenKey) }));
      toast("处理结论已具名登记");
    } catch (error) { feedback.textContent = error.message || "登记处理结果失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-plan-comment]");
    if (!form) return;
    event.preventDefault();
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      form.querySelector("button").disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "comment_plan", projectId: form.dataset.planComment, section: form.elements.section.value, text: form.elements.text.value.trim() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) { toast(error.message || "批注失败"); form.querySelector("button").disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-customer-view-panel] [data-plan-revision]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector(".scope-candidate__feedback");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: {
        operation: "request_plan_revision", projectId: form.dataset.planRevision,
        expectedSha256: form.dataset.sha, section: form.elements.section.value, text: form.elements.text.value.trim(),
      } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("修订申请已记录，等待 Lumino 专家处理");
    } catch (error) { feedback.textContent = error.message || "申请修订失败"; button.disabled = false; }
  });
  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-customer-view-panel] [data-plan-decision]");
    if (!button) return;
    const form = button.closest("[data-plan-decide]");
    const decision = button.dataset.planDecision;
    const note = form.elements.note.value.trim();
    const feedback = form.querySelector(".scope-candidate__feedback");
    if (decision === "request_changes" && note.length < 2) { feedback.textContent = "要求修改时请写明原因。"; return; }
    if (!window.confirm(decision === "sign" ? "以你的名义签收这一版监测计划？签收后系统会按计划建立或沿用材料计划。" : "以你的名义要求 Lumino 修改监测计划？")) return;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      form.querySelectorAll("button").forEach((item) => { item.disabled = true; });
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "decide_plan", projectId: form.dataset.planDecide, decision, expectedSha256: form.dataset.sha, note: note || null } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      if (decision === "sign") toast(`已签收；材料计划已就绪，本次新建 ${result.createdRequests} 项`);
    } catch (error) { feedback.textContent = error.code === "CONFLICT" ? error.message : error.message || "操作失败"; form.querySelectorAll("button").forEach((item) => { item.disabled = false; }); }
  });

  // 09: the customer answers the verifier's findings and downloads the package.
  $("#portal")?.addEventListener("click", async (event) => {
    const download = event.target.closest("[data-customer-view-panel] [data-verification-package]");
    if (download) {
      try { download.disabled = true; await downloadFile(`/api/portal-workspace?export=verification&projectId=${encodeURIComponent(download.dataset.verificationPackage)}`,
        LuminoAuthStore.getItem(portalCustomerTokenKey), "CBAM核查资料包.xlsx"); } catch (error) { toast(error.message); } finally { download.disabled = false; }
      return;
    }
    const button = event.target.closest('[data-customer-view-panel] [data-finding-action="respond"]');
    if (!button) return;
    const finding = button.closest("[data-finding]");
    const text = finding.querySelector("textarea").value.trim();
    const feedback = finding.querySelector(".scope-candidate__feedback");
    if (text.length < 2) { feedback.textContent = "请填写回复。"; return; }
    if (!window.confirm("以你的名义回复这条核查发现？回复会转交核查机构。")) return;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "respond_finding", projectId: finding.dataset.project, findingId: finding.dataset.finding, text } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) { feedback.textContent = error.message || "回复失败，请重试。"; button.disabled = false; }
  });

  // A mistaken upload is voided with a reason; the original is kept for audit.
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-evidence-void]");
    if (!button) return;
    const reason = window.prompt(`作废「${button.dataset.filename}」？原件会保留备查，但不再被读取或使用。请写明原因，例如：传错文件、空白文件。`);
    if (reason === null) return;
    const feedback = $("#customerEvidenceFeedback");
    if (reason.trim().length < 2) { feedback.textContent = "请写明作废原因。"; return; }
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "void_evidence", evidenceId: button.dataset.evidenceVoid, reason: reason.trim() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      $("#customerEvidenceFeedback").textContent = `已作废 ${button.dataset.filename}。`;
    } catch (error) {
      feedback.textContent = error.code === "REVISION_CONFLICT" ? "已有确认的数据来自这份文件，不能作废；请上传更正文件。" : error.message || "作废失败，请重试。";
      button.disabled = false;
    }
  });

  // Switch to another year that still has open work.
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-customer-switch-project]");
    if (!button) return;
    selectCustomerProject(button.dataset.customerSwitchProject);
    // From a task in another year: switch, then open where it is done.
    if (button.dataset.thenView) {
      if (button.dataset.thenStep) setCustomerWorkspaceStep(button.dataset.thenStep);
      setCustomerPortalView(button.dataset.thenView, true);
      if (button.dataset.thenFocus) ensureCustomerTaskTab(button.dataset.thenView);
      if (button.dataset.thenFocus) focusCustomerSection(button.dataset.thenFocus);
    }
  });

  // Lock despite production and precursors covering different quarters, with a reason.
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-period-accept]");
    if (!form) return;
    event.preventDefault();
    const reason = form.elements.reason.value.trim();
    if (reason.length < 2 || !window.confirm("以你的名义说明原因并允许锁定？原因会写入快照和交付包。")) return;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      await portalCustomerApi("/api/portal-workspace", { method: "PUT", token, body: { operation: "accept_period_mismatch", projectId: form.dataset.periodAccept, reason } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      $("#customerCbamFeedback").textContent = "已记录原因，现在可以锁定快照。";
    } catch (error) { form.querySelector("[role=status]").textContent = error.message || "记录失败，请重试。"; }
  });

  // Clean Agent suggestions, accepted together with one named confirmation; each is still
  // recorded on its own, and anything flagged stays for one-by-one review.
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-filing-all], [data-candidate-all], [data-cbam-bind-all]");
    if (!button) return;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    const project = customerProject();
    const [items, question, call, feedback] = button.dataset.filingAll
      ? [JSON.parse(button.dataset.filingAll), (n) => `以你的名义按 Agent 的建议归类这 ${n} 份资料？每份都会记录为你确认的归类。`,
        (item) => portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "file_evidence", ...item } }), "#customerEvidenceFeedback"]
      : button.dataset.candidateAll
        ? [JSON.parse(button.dataset.candidateAll), (n) => `以你的名义确认这 ${n} 条 Agent 读出的数据？每条都有原文出处；确认后记录为正式数据。`,
          ([candidateId, revision]) => portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "decide_candidate", candidateId, expectedRevision: Number(revision), decision: "confirm" } }), "usage"]
        : [JSON.parse(button.dataset.cbamBindAll), (n) => `把这 ${n} 条已确认数据全部用于 ${project.year} 年度 CBAM？`,
          ([factId, factVersionId]) => portalCustomerApi("/api/portal-workspace", { method: "PUT", token, body: { operation: "bind_cbam_usage", projectId: project.id, factId, factVersionId, replacesBindingId: null } }), "#customerCbamFeedback"];
    if (!window.confirm(question(items.length))) return;
    button.disabled = true;
    let done = 0;
    const failed = [];
    for (const item of items) {
      try { await call(item); done += 1; } catch (error) { failed.push(error.message || "失败"); }
    }
    try { showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token })); } catch { button.disabled = false; }
    const node = feedback === "usage" ? customerUsageFeedback() : $(feedback);
    if (node) node.textContent = `已处理 ${done} 项${failed.length ? `；${failed.length} 项未完成（${[...new Set(failed)].slice(0, 2).join("；")}），请逐条处理` : ""}。`;
  });

  // "去处理": restore the action tab before focusing its form.
  function ensureCustomerTaskTab(view) {
    const tab = view === "products" ? "products:products" : view === "data-calculation" ? "data-calculation:data" : null;
    if (tab) document.querySelector(`[data-customer-tab="${tab}"]`)?.click();
  }

  // After the page switch, bring the place where the task is done into view.
  function focusCustomerSection(selector) {
    window.setTimeout(() => {
      const target = [...document.querySelectorAll(selector)].find((node) => node.offsetParent);
      if (!target) { toast("此待办的处理位置已变化，请查看本页状态或返回任务列表。"); return; }
      const details = target.closest("details") || (target.matches("form") && target.closest("details"));
      if (details) details.open = true;
      target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
      target.classList.add("is-focus-flash");
      window.setTimeout(() => target.classList.remove("is-focus-flash"), 1600);
    }, 60);
  }
  window.focusCustomerSection = focusCustomerSection;
  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-customer-view][data-focus]");
    if (button?.dataset.focus) focusCustomerSection(button.dataset.focus);
  });

  // Data page filters: facility, item, quarter, status; a group with nothing left is hidden.
  document.addEventListener("change", (event) => {
    const bar = event.target.closest("[data-usage-filters]");
    if (!bar) return;
    const want = Object.fromEntries([...bar.querySelectorAll("[data-usage-filter]")].map((select) => [select.dataset.usageFilter, select.value]));
    const table = bar.parentElement.querySelector(".customer-usage tbody");
    let header = null;
    let shown = 0;
    const close = () => { if (header) header.hidden = !shown; };
    for (const row of table.rows) {
      if (row.matches("[data-usage-group]")) { close(); header = row; shown = 0; continue; }
      const match = (!want.facility || row.dataset.facility === want.facility) && (!want.item || row.dataset.item === want.item)
        && (!want.quarter || row.dataset.quarters.split(" ").includes(want.quarter)) && (!want.status || row.dataset.status === want.status);
      row.hidden = !match;
      if (match) shown += 1;
    }
    close();
  });

  // Manual entry from a scan: the original beside the form, and months typed in one go.
  document.addEventListener("input", (event) => {
    if (event.target.name !== "monthly" || !event.target.closest("[data-usage-form]")) return;
    const form = event.target.form;
    const several = Boolean(event.target.value.trim());
    for (const name of ["value", "periodStart", "periodEnd"]) form.elements[name].required = !several;
  });
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-usage-preview]");
    if (!button) return;
    const form = button.closest("[data-usage-form]");
    const box = form.querySelector("[data-usage-preview-box]");
    const evidence = (customerPortalData?.evidence || []).find((item) => item.id === form.elements.evidenceId.value);
    if (!evidence) return;
    if (!box.hidden && box.dataset.evidence === evidence.id) { box.hidden = true; return; }
    try {
      button.disabled = true;
      const response = await fetch(`/api/portal-evidence?evidenceId=${encodeURIComponent(evidence.id)}`, { headers: { Authorization: `Bearer ${LuminoAuthStore.getItem(portalCustomerTokenKey)}` }, cache: "no-store" });
      if (!response.ok) throw new Error("原件打不开，请稍后再试。");
      const url = URL.createObjectURL(await response.blob());
      box.innerHTML = /\.pdf$/i.test(evidence.filename) ? `<object data="${url}" type="application/pdf" aria-label="${safe(evidence.filename)}"></object>`
        : /\.(jpe?g|png)$/i.test(evidence.filename) ? `<img src="${url}" alt="${safe(evidence.filename)}">` : `<p>这类文件不能在页面上预览，请下载后查看。</p>`;
      box.dataset.evidence = evidence.id;
      box.hidden = false;
    } catch (error) { const note = form.parentElement.querySelector("[data-usage-form-feedback]"); if (note) note.textContent = error.message; }
    finally { button.disabled = false; }
  });

  // 08: the approver releases the signed deliverable.
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-deliverable-approve]");
    if (!form) return;
    event.preventDefault();
    if (!window.confirm("以你的名义批准把这一版交付包发给进口商？")) return;
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "approve_deliverable", projectId: form.dataset.deliverableApprove, reviewId: form.dataset.review, note: form.elements.note.value.trim() || null } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) {
      feedback.textContent = error.code === "REVISION_CONFLICT" ? "交付包已更新或已批准，请刷新后再看。" : error.message || "批准失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-deliverable-return]");
    if (!form) return;
    event.preventDefault();
    const reason = form.elements.reason.value.trim();
    if (reason.length < 2 || !window.confirm("以你的名义退回这一版交付包，请求补充？")) return;
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "return_deliverable", projectId: form.dataset.deliverableReturn, reviewId: form.dataset.review, reason } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) {
      feedback.textContent = error.code === "REVISION_CONFLICT" ? "交付包已更新或已处理，请刷新后再看。" : error.message || "退回失败，请重试。";
      button.disabled = false;
    }
  });

  // 08: the coordinator records that the approved version was sent, to whom and when.
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-importer-add]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "add_importer", projectId: form.dataset.importerAdd, name: form.elements.name.value.trim() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast(result.created ? "已加入季度交付计划。" : "该进口商已在计划中。");
    } catch (error) {
      feedback.textContent = error.message || "登记失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-export-shipment-add]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "add_export_shipment", projectId: form.dataset.exportShipmentAdd,
          productId: form.elements.productId.value, importerId: form.elements.importerId.value,
          shippedOn: form.elements.shippedOn.value, quantityT: form.elements.quantityT.value,
          sourceRef: form.elements.sourceRef.value.trim() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("发运已登记，待与单据核对。");
    } catch (error) {
      feedback.textContent = error.message || "登记失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-shipment-production-assign]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "assign_shipment_production", shipmentId: form.dataset.shipmentProductionAssign,
          facilityId: form.elements.facilityId.value, expectedRevision: Number(form.elements.expectedRevision.value) } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("这笔发运的生产设施归属已记录；排放强度仍需核对适用期间。");
    } catch (error) {
      feedback.textContent = error.message || "设施归属保存失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-shipment-reporting-period]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "assign_shipment_reporting_period", shipmentId: form.dataset.shipmentReportingPeriod,
          productionOn: form.elements.productionOn.value, evidenceId: form.elements.evidenceId.value,
          sourceLocator: form.elements.sourceLocator.value.trim(), sourceQuote: form.elements.sourceQuote.value.trim(),
          batchRef: form.elements.batchRef.value.trim(), traceabilityNote: form.elements.traceabilityNote.value.trim(),
          expectedRevision: Number(form.elements.expectedRevision.value) } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("生产年度归属已记录；仍需核对适用排放强度。");
    } catch (error) {
      feedback.textContent = error.message || "生产年度归属保存失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-shipment-emission-confirm]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "confirm_shipment_emission", shipmentId: form.dataset.shipmentEmissionConfirm,
          applicabilityNote: form.elements.applicabilityNote.value.trim(),
          expectedRevision: Number(form.elements.expectedRevision.value) } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("本笔发运的年度排放强度适用性已记录。");
    } catch (error) {
      feedback.textContent = error.message || "排放适用性保存失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-reporting-evidence-download]");
    if (!button) return;
    const evidenceId = button.closest("form")?.elements.evidenceId.value;
    const evidence = (customerPortalData?.evidence || []).find((item) => item.id === evidenceId);
    if (evidence) downloadCustomerEvidence(evidence, button);
  });

  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-export-shipment-void]");
    if (!button) return;
    const reason = window.prompt("作废这笔发运记录？原记录会保留备查。请写明原因，例如单据编号填错。");
    if (reason === null) return;
    if (reason.trim().length < 2) { toast("请填写至少两个字的作废原因。"); return; }
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "void_export_shipment", shipmentId: button.dataset.exportShipmentVoid, reason: reason.trim() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("已作废；如需更正，请重新登记。");
    } catch (error) {
      toast(error.message || "作废失败，请重试。");
      button.disabled = false;
    }
  });

  // An older customs original: the enterprise asks the Agent to read its shipments.
  $("#portal")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-shipment-source-read]");
    if (!button) return;
    if (!window.confirm(`以你的名义请 Agent 读取「${button.dataset.name}」中的发运？读出的单据编号、编码和数量只作为待核对字段，仍需逐项人工核对。`)) return;
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "request_shipment_source_read", evidenceId: button.dataset.shipmentSourceRead } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("已请求读取；读出后会列在“从报关单定位的待核对字段”。");
    } catch (error) {
      toast(error.message || "请求失败，请重试。");
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-review-evidence-download]");
    if (!button) return;
    const evidenceId = button.closest("form")?.elements.evidenceId.value;
    const evidence = (customerPortalData?.evidence || []).find((item) => item.id === evidenceId);
    if (evidence) downloadCustomerEvidence(evidence, button, $("#shipmentReviewFeedback"));
  });

  $("#portal")?.addEventListener("click", async (event) => {
    const fill = event.target.closest("[data-shipment-candidate-fill]");
    if (!fill) return;
    const candidate = (customerPortalData?.shipmentCandidates || []).find((item) => item.id === fill.dataset.shipmentCandidateFill);
    if (!candidate?.current) return;
    const form = $("[data-shipment-evidence-review]");
    if (!form || (candidate.flags || []).includes("NOT_EU_DESTINATION")) return;
    const proposal = candidate.proposal || {};
    form.elements.shipmentId.value = proposal.suggestedShipmentId || form.elements.shipmentId.value;
    form.elements.evidenceId.value = candidate.evidenceId;
    for (const key of ["sourceLocator", "observedRef", "observedCnCode", "observedQuantity", "observedUnit"])
      form.elements[key].value = proposal[key] || "";
    form.elements.candidateId.value = candidate.id;
    form.elements.expectedRevision.value = candidate.revision;
    syncShipmentCnMapping(form);
    form.scrollIntoView({ behavior: "smooth", block: "center" });
    form.elements.sourceLocator.focus({ preventScroll: true });
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-shipment-candidate-reject]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const candidate = (customerPortalData?.shipmentCandidates || []).find((item) => item.id === form.dataset.shipmentCandidateReject);
    if (!candidate?.current) { feedback.textContent = "候选值已变化，请刷新页面。"; return; }
    try {
      button.disabled = true;
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "reject_shipment_source_candidate", candidateId: candidate.id,
          expectedRevision: candidate.revision, reason: form.elements.reason.value.trim() } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("候选值已拒绝，原件和操作记录已保留。");
    } catch (error) {
      feedback.textContent = error.code === "CANDIDATE_STALE" ? "候选值已被处理，请刷新页面。" : (error.message || "拒绝候选值失败");
      button.disabled = false;
    }
  });

  function syncShipmentCnMapping(form) {
    const shipment = (customerPortalData?.exportShipments || []).find((item) => item.id === form.elements.shipmentId.value);
    const chinaCode = form.elements.observedCnCode.value.trim();
    const euCn = shipment?.cnCode || "";
    const required = /^\d{8}(?:\d{2})?$/.test(chinaCode) && /^\d{8}(?:\d{2})?$/.test(euCn)
      && chinaCode.slice(0, 6) === euCn.slice(0, 6) && chinaCode.slice(0, 8) !== euCn.slice(0, 8);
    const label = form.querySelector("[data-cn-mapping-confirm]");
    const input = form.elements.confirmCnMapping;
    label.hidden = !required;
    input.required = required;
    if (!required) input.checked = false;
    label.querySelector("[data-cn-mapping-label]").textContent = required
      ? `中国商品编号 ${chinaCode} 与欧盟 CN ${euCn} 前 6 位一致、第 7–8 位不同。我已核对并以本人名义确认两者对应同一产品。`
      : "我已核对中国商品编号与欧盟 CN 的对应关系，并以本人名义确认";
  }

  $("#portal")?.addEventListener("input", (event) => {
    const form = event.target.closest("[data-shipment-evidence-review]");
    if (form && event.target.name && !["candidateId", "expectedRevision", "confirmCnMapping"].includes(event.target.name)) {
      form.elements.candidateId.value = "";
      form.elements.expectedRevision.value = "";
    }
    if (form && event.target.name === "observedCnCode") syncShipmentCnMapping(form);
  });
  $("#portal")?.addEventListener("change", (event) => {
    const form = event.target.closest("[data-shipment-evidence-review]");
    if (form && ["shipmentId", "evidenceId", "observedUnit"].includes(event.target.name)) {
      form.elements.candidateId.value = "";
      form.elements.expectedRevision.value = "";
    }
    if (form && event.target.name === "shipmentId") syncShipmentCnMapping(form);
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-shipment-evidence-review]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "review_shipment_evidence", shipmentId: form.elements.shipmentId.value,
          evidenceId: form.elements.evidenceId.value, sourceLocator: form.elements.sourceLocator.value.trim(),
          observedRef: form.elements.observedRef.value.trim(), observedCnCode: form.elements.observedCnCode.value.trim(),
          observedQuantity: form.elements.observedQuantity.value, observedUnit: form.elements.observedUnit.value,
          confirmCnMapping: form.elements.confirmCnMapping.checked,
          candidateId: form.elements.candidateId.value || null,
          expectedRevision: form.elements.expectedRevision.value || null } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast(result.matched ? result.cnMappingConfirmed
        ? "原件与发运登记一致；中国编码与欧盟 CN 的对应关系已具名确认。"
        : "原件与发运登记逐项一致；已保存具名人工核对记录。"
        : "原件与发运登记不一致；请核对，登记值有误时作废并重新登记。");
    } catch (error) {
      feedback.textContent = error.code === "CANDIDATE_STALE" ? "候选值或原件已变化，请刷新后重新核对。"
        : error.code === "CANDIDATE_CHANGED" ? "字段与候选值不同；请手工核对原件后重新提交。"
          : (error.message || "核对记录保存失败，请重试。");
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-product-scope-save]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    const decision = form.dataset.productScopeSave;
    try {
      button.disabled = true;
      const saved = await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "save_product_scope", projectId: form.dataset.projectId, decision,
          productId: decision === "INCLUDED" ? form.elements.productId.value : null,
          name: decision === "EXCLUDED" ? form.elements.name.value.trim() : null,
          cnCode: decision === "EXCLUDED" ? form.elements.cnCode.value.trim() : null,
          reason: form.elements.reason.value.trim(), statementId: form.dataset.statementId || null } });
      if (decision === "EXCLUDED" && saved?.id) $("#customerProductScopeDialog").dataset.returnFocus = `excluded:${saved.id}`;
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      $("#customerProductScopeDialog").close();
      toast("本年产品记录已保存；如已确认年度范围，请重新确认。");
    } catch (error) {
      feedback.textContent = error.message || "保存失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-product-scope-reveal]");
    if (!button) return;
    const mode = button.closest('[data-product-scope-mode="EXCLUDED"]');
    mode.querySelector('[data-product-scope-save="EXCLUDED"]').hidden = true;
    const form = mode.querySelector("[data-product-scope-void]");
    form.hidden = false;
    form.elements.reason.focus();
  });
  $("#portal")?.addEventListener("click", (event) => {
    if (!event.target.closest("[data-product-scope-void-cancel]")) return;
    const mode = event.target.closest('[data-product-scope-mode="EXCLUDED"]');
    mode.querySelector("[data-product-scope-void]").hidden = true;
    mode.querySelector('[data-product-scope-save="EXCLUDED"]').hidden = false;
    mode.querySelector('[name="reason"]').focus();
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-product-scope-void]");
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token,
        body: { operation: "void_product_scope", statementId: form.dataset.productScopeVoid, reason: form.elements.reason.value.trim() } });
      $("#customerProductScopeDialog").dataset.returnFocus = "new-excluded";
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      $("#customerProductScopeDialog").close();
      toast("已撤回未列入记录。");
    } catch (error) {
      form.querySelector("[role=status]").textContent = error.message || "撤回失败，请重试。";
      button.disabled = false;
    }
  });

  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-deliverable-dispatch]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "record_dispatch", projectId: form.dataset.deliverableDispatch,
        importer: form.elements.importer.value.trim(), sentOn: form.elements.sentOn.value, note: form.elements.note.value.trim() || null } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      toast("已记录发出。");
    } catch (error) {
      feedback.textContent = error.code === "VALIDATION_FAILED" ? "请填写进口商；发出日期须在批准之后、今天之前。批准后数据有变化时需要重新批准。" : error.message || "记录失败，请重试。";
      button.disabled = false;
    }
  });

  // 06: filing an unfiled document. Choosing a proposal fills the fields; the editor can change them.
  $("#portal")?.addEventListener("change", (event) => {
    const form = event.target.closest("[data-filing-evidence]");
    if (!form || !form.elements.dataItemCode) return;
    // Annual items, and documents filed for the whole year, have no quarter to choose.
    const syncSpan = () => {
      const code = form.elements.dataItemCode.value;
      const spanLabel = form.querySelector("[data-filing-span]");
      spanLabel.hidden = !customerYearSpanItems(code);
      if (spanLabel.hidden) form.elements.span.value = "QUARTER";
      const year = form.elements.span.value === "YEAR";
      const annual = Boolean(customerDataItems[code]?.annual || customerSupportItems[code] || code === "SCOPE_DOCUMENTS") || year;
      form.querySelector("[data-filing-quarter]").hidden = annual;
      form.elements.quarter.required = !annual;
      const all = form.elements.facilityId.querySelector('option[value="ALL"]');
      all.disabled = !year || Boolean(customerSupportItems[code]);
      if (!year && form.elements.facilityId.value === "ALL") form.elements.facilityId.value = "";
    };
    const setType = (code, selected) => {
      form.elements.documentType.innerHTML = customerFilingTypeOptions(code, selected);
      syncSpan();
    };
    if (event.target.name === "span") syncSpan();
    if (event.target.matches("[data-filing-item]")) setType(event.target.value);
    if (event.target.name === "candidateId" && event.target.dataset.filingUse) {
      const proposal = JSON.parse(event.target.dataset.filingUse);
      form.elements.dataItemCode.value = proposal.dataItemCode;
      setType(proposal.dataItemCode, proposal.documentType);
      form.elements.span.value = proposal.span === "YEAR" ? "YEAR" : "QUARTER";
      syncSpan();
      form.elements.facilityId.value = proposal.facilityRecordId || "";
      form.elements.quarter.value = String(proposal.quarter || 1);
      if (form.elements.facilityId.value === "ALL" && customerSupportItems[proposal.dataItemCode]) form.elements.facilityId.value = "";
    }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-filing-evidence]");
    if (!form) return;
    event.preventDefault();
    if (!form.reportValidity() || !window.confirm("以你的名义把这份资料归入所选的材料计划？")) return;
    const feedback = form.querySelector(".scope-candidate__feedback");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    const chosen = form.querySelector('input[name="candidateId"]:checked');
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "file_evidence", evidenceId: form.dataset.filingEvidence,
        candidateId: chosen?.value || null, dataItemCode: form.elements.dataItemCode.value, documentType: form.elements.documentType.value,
        facilityId: form.elements.facilityId.value, quarter: Number(form.elements.quarter.value) || 1, span: form.elements.span?.value || "QUARTER" } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) {
      feedback.textContent = error.code === "CONFLICT" ? "归类建议已更新，请刷新页面。" : error.message || "归类失败，请重试。";
      button.disabled = false;
    }
  });

  // Stage 03: scope documents go to the project's scope plan; the Agent reads them later.
  const readFileBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
    reader.onerror = () => reject(new Error("无法读取文件，请重试。"));
    reader.readAsDataURL(file);
  });
  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-scope-upload]");
    if (!form) return;
    event.preventDefault();
    const feedback = form.querySelector("[role=status]");
    const button = form.querySelector('button[type="submit"]');
    const file = form.elements.scopeFile.files?.[0];
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    if (!file || file.size < 1 || file.size > 3145728 || !/\.(pdf|xlsx|jpe?g|png|txt|csv)$/i.test(file.name)) {
      feedback.textContent = "请选择不超过 3 MiB 的 PDF、XLSX、JPG、PNG、TXT 或 CSV 文件。旧版 .xls 请另存为 .xlsx。";
      return;
    }
    try {
      button.disabled = true;
      feedback.textContent = "正在上传文件…";
      const plan = await portalCustomerApi("/api/portal-workspace", { method: "PUT", token,
        body: { operation: "create_material_request", projectId: customerProject()?.id, dataItemCode: "SCOPE_DOCUMENTS" } });
      await portalCustomerApi("/api/portal-evidence", { method: "POST", token,
        body: { materialRequestId: plan.record.id, filename: file.name, base64: await readFileBase64(file), declaredDocumentType: form.elements.declaredDocumentType.value, supersedesEvidenceId: null } });
      const setup = Boolean(form.closest("#customerProductStep"));
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      const after = setup ? form.querySelector("[role=status]") : $("#customerScopeUploadFeedback");
      if (after) after.textContent = setup ? "原文件已保存。安全检查和解析完成后，如生成产品与 CN 候选，请到“产品与设施”逐条核对采用；也可在本页搜索目录登记。"
        : "原文件已保存。安全检查和解析完成后，Agent 会读出候选；采用前不会写入范围。";
      if (setup) form.reset();
    } catch (error) {
      feedback.textContent = error.code === "VALIDATION_FAILED" ? (error.message || "文件内容与扩展名不符，或文件已加密、含宏。请另存后重新上传。") : error.message || "上传失败，请重试。";
    } finally { button.disabled = false; }
  });
  $("#portal")?.addEventListener("submit", async (event) => {
    const form = event.target.closest("#customerScopeConfirmForm");
    if (!form) return;
    event.preventDefault();
    const project = customerProject();
    if (!project || !window.confirm(`以你的名义确认 ${project.year} 年度范围？确认后如有改动，需要重新确认。`)) return;
    const feedback = form.querySelector("#customerScopeConfirmFeedback");
    const button = form.querySelector('button[type="submit"]');
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    try {
      button.disabled = true;
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "confirm_scope", projectId: project.id,
        expectedSha256: form.closest("[data-scope-sha]").dataset.scopeSha, note: form.elements.note.value.trim() || null } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) {
      feedback.textContent = error.code === "CONFLICT" ? "范围已有改动或已被确认，请刷新页面后重新核对。" : error.message || "确认失败，请重试。";
      button.disabled = false;
    }
  });
  async function decideScopeCandidate(form, decision) {
    const feedback = form.querySelector(".scope-candidate__feedback");
    const fields = Object.fromEntries([...form.querySelectorAll(".scope-candidate__fields [name]")].map((field) => [field.name, field.value.trim()]));
    if (decision === "accept" && !form.reportValidity()) return;
    const buttons = [...form.querySelectorAll("button")];
    try {
      buttons.forEach((button) => { button.disabled = true; });
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      await portalCustomerApi("/api/portal-workspace", { method: "PATCH", token, body: { operation: "decide_scope_candidate", candidateId: form.dataset.scopeCandidate,
        expectedRevision: Number(form.dataset.revision), decision, note: form.elements.note?.value.trim() || null, choice: decision === "accept" ? fields : null } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
    } catch (error) {
      feedback.textContent = error.code === "CONFLICT" ? "该候选已被处理，请刷新页面。" : error.message || "保存失败，请重试。";
      buttons.forEach((button) => { button.disabled = false; });
    }
  }
  $("#portal")?.addEventListener("submit", (event) => {
    const form = event.target.closest("[data-scope-candidate]");
    if (!form) return;
    event.preventDefault();
    if (window.confirm("以你的名义采用这条候选，并写入年度范围？")) void decideScopeCandidate(form, "accept");
  });
  $("#portal")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-scope-reject]");
    if (!button) return;
    if (window.confirm("以你的名义不采用这条候选？")) void decideScopeCandidate(button.closest("[data-scope-candidate]"), "reject");
  });
  // Several files at once: each is checked and uploaded on its own; the result says which
  // went through and why the others did not.
  $("#customerEvidenceForm")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const feedback = $("#customerEvidenceFeedback");
    const button = form.querySelector('button[type="submit"]');
    const files = [...(form.elements.evidenceFile.files || [])];
    const target = form.elements.materialRequestId.value;
    const unfiled = target === "UNFILED";
    const replacing = !unfiled && form.elements.supersedesEvidenceId.value;
    if (!files.length) { feedback.textContent = "请选择文件。"; return; }
    // A plan that takes several kinds of document needs to be told which one this is.
    const plan = (customerPortalData?.records || []).find((record) => record.id === target);
    const kinds = plan ? customerFilingTypes(plan.dataItemCode).filter((code) => customerDataItems[plan.dataItemCode]?.evidence ? Object.hasOwn(customerDataItems[plan.dataItemCode].evidence, code) : true) : [];
    if (!unfiled && kinds.length > 1 && form.elements.declaredDocumentType.value === "UNCLASSIFIED") {
      const names = kinds.map((code) => [...form.elements.declaredDocumentType.options].find((option) => option.value === code)?.textContent || code);
      feedback.textContent = `请选择资料种类：${names.join("、")}。不确定时，材料计划请选“不确定 · 交给 Agent 判断”。`;
      form.elements.declaredDocumentType.focus();
      return;
    }
    if (replacing && files.length > 1) { feedback.textContent = "更正时一次只选一个文件。"; return; }
    // A plan holds 20 files, the unfiled inbox 200; said before uploading, not as a format error.
    const inboxId = (customerPortalData?.records || []).find((record) => record.kind === "material_request" && record.projectId === customerProject()?.id && record.dataItemCode === "UNFILED_DOCUMENTS")?.id;
    const held = (customerPortalData?.evidence || []).filter((item) => item.materialRequestId === (unfiled ? inboxId : target)).length;
    const room = (unfiled ? 200 : 20) - held;
    if (room <= 0) {
      feedback.textContent = unfiled ? "待归类资料已有 200 份，请先归类一部分再上传。" : "这项材料计划已有 20 个文件，请先作废误传的文件，或选择“不确定 · 交给 Agent 判断”。";
      return;
    }
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    const replacedIds = new Set((customerPortalData?.evidence || []).map((item) => item.supersedesEvidenceId).filter(Boolean));
    const current = (customerPortalData?.evidence || []).filter((item) => item.projectId === customerProject()?.id && !replacedIds.has(item.id));
    const seen = new Set();
    const skipped = [];
    let sent = 0;
    let requestId = unfiled ? null : target;
    button.disabled = true;
    try {
      for (const [index, file] of files.entries()) {
        feedback.textContent = `正在上传 ${index + 1}/${files.length}：${file.name}…`;
        if (sent >= room) { skipped.push(`${file.name}（${unfiled ? "待归类已满 200 份" : "该计划已满 20 个文件"}）`); continue; }
        if (file.size < 1 || file.size > 3145728 || !/\.(pdf|xlsx|jpe?g|png|txt|csv)$/i.test(file.name)) { skipped.push(`${file.name}（须为不超过 3 MiB 的 PDF、XLSX、JPG、PNG、TXT 或 CSV；旧版 .xls 请另存为 .xlsx）`); continue; }
        // A text file with nothing but blanks has nothing to read.
        if (/\.(txt|csv)$/i.test(file.name) && !(await file.text()).replace(/^\uFEFF/, "").trim()) { skipped.push(`${file.name}（没有内容）`); continue; }
        // The same content already in this project, or twice in this batch, is not uploaded again.
        if (!replacing && window.crypto?.subtle) {
          const digest = [...new Uint8Array(await window.crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
          const same = current.find((item) => item.sha256 === digest);
          if (same || seen.has(digest)) { skipped.push(`${file.name}（已经上传过${same ? `：${same.filename}` : ""}）`); continue; }
          seen.add(digest);
        }
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
          reader.onerror = () => reject(new Error("无法读取文件，请重试。"));
          reader.readAsDataURL(file);
        });
        try {
          requestId ||= (await portalCustomerApi("/api/portal-workspace", { method: "PUT", token, body: { operation: "create_material_request", projectId: customerProject()?.id, dataItemCode: "UNFILED_DOCUMENTS" } })).record.id;
          await portalCustomerApi("/api/portal-evidence", {
            method: "POST", token,
            body: { materialRequestId: requestId, filename: file.name, base64,
              declaredDocumentType: unfiled ? "UNCLASSIFIED" : form.elements.declaredDocumentType.value,
              supersedesEvidenceId: unfiled ? null : form.elements.supersedesEvidenceId.value || null },
          });
          sent += 1;
        } catch (error) {
          skipped.push(`${file.name}（${error.code === "RATE_LIMITED" ? "今天的上传次数已达上限" : error.code === "REVISION_CONFLICT" ? "已经上传过，或被替代的文件已有更正" : error.code === "VALIDATION_FAILED" ? "内容与扩展名不符，或已加密、含宏、编码不是 UTF-8" : error.message || "上传失败"}）`);
          if (error.code === "RATE_LIMITED") break;
        }
      }
      form.elements.evidenceFile.value = "";
      form.elements.supersedesEvidenceId.value = "";
      if (sent) showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      // Whether the Agent reads this enterprise's files, told to everyone who uploads (#round 5).
      const agentOn = Boolean(customerPortalData?.capabilities?.agentReads ?? customerPortalData?.capabilities?.agentExtraction);
      $("#customerEvidenceFeedback").textContent = `${sent ? `已上传 ${sent} 份，等待安全检查；${agentOn ? `检查通过后由 Agent ${unfiled ? "判断归属并" : ""}读取数值。` : `本企业尚未开通 Agent 读取，检查通过后${unfiled ? "先归类，再" : "请"}在“数据与核算”中对照原件补录数值。`}` : "没有上传任何文件。"}${skipped.length ? `未上传 ${skipped.length} 份：${skipped.join("；")}` : ""}`;
    } finally { button.disabled = false; }
  });
  $("#customerCnSearch")?.addEventListener("input", renderCustomerCnPicker);
  $("#customerPreviousYear")?.addEventListener("change", () => {
    const project = customerProject();
    if (project) renderCustomerPreviousProducts(customerPortalData, project, true);
    $("#customerPreviousProductFeedback").textContent = "";
  });
  $("#customerPreviousProductList")?.addEventListener("change", (event) => {
    if (event.target.type !== "checkbox") return;
    const selected = $("#customerPreviousProductList").querySelectorAll('input[type="checkbox"]:checked');
    if (selected.length > 50) {
      event.target.checked = false;
      $("#customerPreviousProductFeedback").textContent = "每次最多选择 50 项产品，请先加入当前选择。";
    } else $("#customerPreviousProductFeedback").textContent = "";
    $("#customerPreviousProductAdd").disabled = !$("#customerPreviousProductList").querySelector('input[type="checkbox"]:checked');
  });
  $("#customerPreviousProductAdd")?.addEventListener("click", async () => {
    const button = $("#customerPreviousProductAdd");
    const feedback = $("#customerPreviousProductFeedback");
    const project = customerProject();
    const masterIds = [...$("#customerPreviousProductList").querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
    if (!project || !masterIds.length) return;
    try {
      button.disabled = true;
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PUT", token,
        body: { operation: "reuse_masters", projectId: project.id, masterIds } });
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      $("#customerPreviousProductOption").open = true;
      const message = `已加入 ${result.created.length} 项产品${result.skipped?.length ? `，${result.skipped.length} 项已在本年度` : ""}${result.conflicts?.length ? `；${result.conflicts.length} 项与现有产品无法区分，请在项目中核对` : ""}。`;
      feedback.textContent = message;
      if (result.created.length && !result.conflicts?.length) {
        $("#customerProductAddDialog").dataset.returnFocus = "list";
        $("#customerProductAddDialog").close();
        toast(message);
      }
    } catch (error) {
      feedback.textContent = error.message || "往年产品加入失败，请重试。";
      button.disabled = false;
      if (error.code === "AUTH_REQUIRED") { await revokePortalCustomerSession(); $("#portal").hidden = true; $("#loginScreen").hidden = false; setLoginStep("email"); }
    }
  });
  $("#customerCnPasteAdd")?.addEventListener("click", () => {
    const raw = $("#customerCnPaste").value.trim();
    const tokens = [...new Set(raw.split(/[\s,，;；、]+/).filter(Boolean))];
    if (!customerCnCatalog.length) { $("#customerCnPasteFeedback").textContent = "CN 目录仍在加载，请稍后重试。"; return; }
    const known = new Set(customerCnCatalog.map((item) => item.cnCode));
    const missing = tokens.filter((code) => !known.has(code));
    const already = tokens.filter((code) => known.has(code) && (customerCnExisting.has(code) || customerCnSelected.has(code)));
    const valid = tokens.filter((code) => known.has(code) && !customerCnExisting.has(code) && !customerCnSelected.has(code));
    const room = 50 - customerCnSelected.size;
    for (const code of valid.slice(0, room)) customerCnSelected.add(code);
    $("#customerCnPasteFeedback").textContent = [
      `已加入 ${Math.min(valid.length, room)} 个待保存编码。`,
      already.length ? `${already.length} 个已保存或已在待保存清单中。` : "",
      missing.length ? `${missing.length} 个未在目录中找到：${missing.slice(0, 5).join("、")}${missing.length > 5 ? "…" : ""}。` : "",
      valid.length > room ? "本次最多保存 50 个，请先保存当前清单。" : "",
    ].filter(Boolean).join(" ");
    renderCustomerCnPicker();
  });
  $("#customerCnSave")?.addEventListener("click", async () => {
    const button = $("#customerCnSave");
    const feedback = $("#customerCnSaveFeedback");
    const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
    const projectId = $("#customerProjectSummary").dataset.projectId;
    const cnCodes = [...customerCnSelected];
    try {
      button.disabled = true;
      const result = await portalCustomerApi("/api/portal-workspace", { method: "PUT", token, body: { operation: "add_products", projectId, cnCodes } });
      customerCnSelected.clear();
      showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
      const message = `已保存 ${result.created.length} 个产品${result.skippedCodes.length ? `，${result.skippedCodes.length} 个已在项目中` : ""}。可从年度清单逐项修改名称和资料。`;
      feedback.textContent = message;
      if (result.created.length) {
        $("#customerProductAddDialog").dataset.returnFocus = "list";
        $("#customerProductAddDialog").close();
        toast(message);
      } else {
        feedback.tabIndex = -1;
        feedback.focus({ preventScroll: true });
      }
    } catch (error) {
      feedback.textContent = error.message || "保存失败，请重试。";
      if (error.code === "AUTH_REQUIRED") { await revokePortalCustomerSession(); $("#portal").hidden = true; $("#loginScreen").hidden = false; setLoginStep("email"); }
    } finally {
      button.disabled = customerCnSelected.size === 0;
    }
  });
  // Keep the existing editors available from the project object page as well as the setup wizard.
  $("#portal").append($("#customerProductAddDialog"), $("#customerProductEditDialog"), $("#customerProductScopeDialog"), $("#customerFacilityDialog"));
  $("#customerProductScopeDialogClose")?.addEventListener("click", () => $("#customerProductScopeDialog").close());
  $("#customerProductScopeDialog")?.addEventListener("close", () => {
    const target = $("#customerProductScopeDialog").dataset.returnFocus;
    delete $("#customerProductScopeDialog").dataset.returnFocus;
    (target === "new-excluded" ? document.querySelector('[data-product-scope-open=""]')
      : target?.startsWith("product:") ? [...document.querySelectorAll("[data-product-scope-open]")].find((button) => button.dataset.productScopeOpen === target.slice(8))
        : target?.startsWith("excluded:") ? [...document.querySelectorAll("[data-product-scope-edit]")].find((button) => button.dataset.productScopeEdit === target.slice(9))
          : null)?.focus({ preventScroll: true });
  });
  $("#customerFacilityDialogClose")?.addEventListener("click", () => $("#customerFacilityDialog").close());
  $("#customerFacilityDialogCancel")?.addEventListener("click", () => $("#customerFacilityDialog").close());
  $("#customerFacilityDialog")?.addEventListener("close", () => {
    const target = $("#customerFacilityDialog").dataset.returnFocus;
    delete $("#customerFacilityDialog").dataset.returnFocus;
    resetCustomerRecordForm($("#customerFacilityDialogForm"));
    (target === "add" ? document.querySelector("[data-scope-facility-add]")
      : document.querySelector(`[data-scope-facility-edit="${target}"]`))?.focus({ preventScroll: true });
  });
  $("#customerProductEditClose")?.addEventListener("click", () => $("#customerProductEditDialog").close());
  $("#customerProductEditDialog")?.addEventListener("close", () => {
    resetCustomerRecordForm($("#customerProductEditForm"));
    const routeLinkId = $("#customerProductEditDialog").dataset.returnRouteLink;
    delete $("#customerProductEditDialog").dataset.returnRouteLink;
    if (routeLinkId) { document.querySelector(`[data-route-link-edit="${routeLinkId}"]`)?.focus({ preventScroll: true }); return; }
    const recordId = $("#customerProductEditDialog").dataset.returnScopeRecord;
    delete $("#customerProductEditDialog").dataset.returnScopeRecord;
    if (recordId) [...document.querySelectorAll("[data-scope-product-edit]")]
      .find((button) => button.dataset.scopeProductEdit === recordId)?.focus({ preventScroll: true });
  });
  $("#customerAddProductButton")?.addEventListener("click", () => {
    delete $("#customerProductAddDialog").dataset.returnFocus;
    $("#customerProductSplitNotice").hidden = true;
    resetCustomerRecordForm($("#customerProductAddForm"));
    $("#customerProductAddDialog").showModal();
    $("#customerCnSearch").focus();
  });
  $("#customerProductAddClose")?.addEventListener("click", () => $("#customerProductAddDialog").close());
  $("#customerProductAddDialog")?.addEventListener("close", () => {
    $("#customerProductSplitNotice").hidden = true;
    $("#customerProductAddForm").elements.variant.required = false;
    if ($("#customerProductAddForm").dataset.splitFrom) resetCustomerRecordForm($("#customerProductAddForm"));
    const openId = $("#customerProductAddDialog").dataset.openRecord;
    delete $("#customerProductAddDialog").dataset.openRecord;
    const target = $("#customerProductAddDialog").dataset.returnFocus === "products"
      ? document.querySelector("[data-scope-product-add]") || $("#customerAddProductButton")
      : $("#customerProductAddDialog").dataset.returnFocus === "list" ? $("#customerSetupSavedTitle") : $("#customerAddProductButton");
    delete $("#customerProductAddDialog").dataset.returnFocus;
    if (openId) {
      const edit = $("#customerProductList").querySelector('[data-product-id="' + openId + '"]')?.closest("li")?.querySelector("button");
      if (edit) {
        edit.click();
        $("#customerProductPrecursors").open = true;
        return;
      }
    }
    target.focus({ preventScroll: true });
  });
  $("#customerProductSplit")?.addEventListener("click", () => {
    const record = customerPortalData?.records?.find((item) => item.id === $("#customerProductEditForm").dataset.recordId);
    if (!record) return;
    $("#customerProductEditDialog").close();
    const form = $("#customerProductAddForm");
    resetCustomerRecordForm(form);
    form.elements.name.value = record.name;
    form.elements.cnCode.value = record.cnCode;
    form.elements.cnCode.readOnly = true;
    form.elements.variant.required = true;
    form.dataset.splitFrom = record.id;
    $("#customerProductSplitFields").hidden = false;
    form.elements.precursorCnCode.required = true;
    $("#customerProductSplitNotice").hidden = false;
    $("#customerProductManual").open = true;
    $("#customerProductAddDialog").showModal();
    form.elements.variant.focus();
  });
  $("#customerProductAddForm")?.addEventListener("change", (event) => {
    if (event.target.name !== "precursorSourcing") return;
    const purchased = event.target.value === "PURCHASED";
    $("#customerProductSplitFields").querySelector("[data-split-purchased]").hidden = !purchased;
    $("#customerProductAddForm").elements.precursorSupplier.required = purchased;
  });
  $("#customerProductEditForm")?.addEventListener("click", (event) => {
    const form = $("#customerProductEditForm");
    const rows = form.querySelector("[data-precursor-rows]");
    if (event.target.closest("[data-precursor-add]") && rows.children.length < 10) {
      rows.insertAdjacentHTML("beforeend", customerPrecursorRow({ sourcing: "OWN" }));
      rows.lastElementChild.querySelector('[name="cnCode"]').focus();
    }
    const suggest = event.target.closest("[data-precursor-suggest]");
    if (suggest) void suggestCustomerPrecursors(form, suggest);
    const use = event.target.closest("[data-precursor-use]");
    if (use && rows.children.length < 10) {
      const empty = [...rows.children].find((row) => !row.querySelector('[name="cnCode"]').value);
      if (empty) empty.querySelector('[name="cnCode"]').value = use.dataset.precursorUse;
      else rows.insertAdjacentHTML("beforeend", customerPrecursorRow({ cnCode: use.dataset.precursorUse }));
      use.disabled = true;
      use.textContent = "已填入，请补充来源";
    }
    event.target.closest("[data-precursor-remove]")?.closest("[data-precursor-row]")?.remove();
  });
  $("#customerProductEditForm")?.addEventListener("change", (event) => {
    if (["origin", "cbamMethod"].includes(event.target.name)) syncCustomerProductOrigin($("#customerProductEditForm"));
    if (event.target.name !== "sourcing") return;
    const row = event.target.closest("[data-precursor-row]");
    const purchased = event.target.value === "PURCHASED";
    row.querySelectorAll("[data-precursor-purchased]").forEach((label) => { label.hidden = !purchased; });
    row.querySelector('[name="supplier"]').required = purchased;
  });
  document.querySelectorAll("[data-customer-record]").forEach((form) => {
    form.querySelector("[data-customer-cancel]")?.addEventListener("click", () => resetCustomerRecordForm(form));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const errorNode = form.querySelector('[role="alert"]');
      const submit = form.querySelector('button[type="submit"]');
      errorNode.hidden = true;
      const token = LuminoAuthStore.getItem(portalCustomerTokenKey);
      const projectId = $("#customerProjectSummary").dataset.projectId;
      const kind = form.dataset.customerRecord;
      const recordId = form.dataset.recordId;
      const splitFrom = form.dataset.splitFrom;
      try {
        submit.disabled = true;
        const existingProduct = recordId && kind === "product" ? customerPortalData.records?.find((item) => item.id === recordId) : null;
        const mainFields = form.id === "customerProductEditForm"
          ? [...form.querySelectorAll(".drawer-fields > .drawer-field > :is(input, select)")].map((field) => [field.name, field.value])
          : [...new FormData(form)];
        const record = {
          ...(existingProduct?.origin ? { origin: existingProduct.origin } : {}),
          ...(existingProduct?.variant ? { variant: existingProduct.variant } : {}),
          ...(existingProduct?.precursors ? { precursors: existingProduct.precursors } : {}),
          ...Object.fromEntries(mainFields),
        };
        if (kind === "product" && splitFrom) {
          record.precursors = [{ cnCode: form.elements.precursorCnCode.value.trim(), sourcing: form.elements.precursorSourcing.value,
            supplier: form.elements.precursorSupplier.value.trim(), country: "", producer: "", consumption: "" }];
        }
        if (form.id === "customerProductAddForm") {
          delete record.precursorCnCode;
          delete record.precursorSourcing;
          delete record.precursorSupplier;
        }
        if (form.id === "customerProductEditForm") record.precursors = record.origin === "RESALE" || record.cbamMethod === "EU_DEFAULT" ? []
          : [...form.querySelectorAll("[data-precursor-row]")].map((row) => Object.fromEntries(
            ["cnCode", "sourcing", "supplier", "country", "producer", "consumption"].map((name) => [name, row.querySelector(`[name="${name}"]`).value.trim()])));
        if (kind === "product" && !(await loadCustomerCnCatalog()).some((item) => item.cnCode === record.cnCode)) throw new Error("该 CN 码不在当前目录中，请先搜索并核对完整编码。");
        if (kind === "facility" && !recordId && customerPortalData.records?.some((item) => item.projectId === projectId && item.kind === "facility"
          && item.name.trim().toLocaleLowerCase() === record.name.trim().toLocaleLowerCase()
          && item.location.trim().toLocaleLowerCase() === record.location.trim().toLocaleLowerCase())) throw new Error("本年度已登记同名、同所在地的设施，请从清单修改。");
        const saved = await portalCustomerApi("/api/portal-workspace", {
          method: recordId ? "PATCH" : "PUT", token,
          body: { ...(recordId ? { operation: "update_record", recordId } : { projectId }), kind, record },
        });
        resetCustomerRecordForm(form);
        showCustomerWorkspace(await portalCustomerApi("/api/portal-workspace", { token }));
        if (kind === "product") {
          if (!recordId && $("#customerProductAddDialog").open) {
            $("#customerProductAddDialog").dataset.returnFocus = "list";
            if (splitFrom && saved.record?.id) $("#customerProductAddDialog").dataset.openRecord = saved.record.id;
            $("#customerProductAddDialog").close();
          } else $("#customerSetupSavedTitle").focus({ preventScroll: true });
        } else if (form.id === "customerFacilityDialogForm") {
          $("#customerFacilityDialog").close();
          toast(recordId ? "设施已更新，生产路线会按当前关系显示。" : "设施已加入本年度清单。请继续核对生产关系。");
        } else {
          form.querySelector("[role=status]").textContent = recordId ? "设施已更新。" : "设施已加入清单。可继续输入下一处设施。";
          form.elements.name.focus({ preventScroll: true });
        }
      } catch (error) {
        errorNode.textContent = error.message || "保存失败，请重试";
        errorNode.hidden = false;
        if (error.code === "AUTH_REQUIRED") { await revokePortalCustomerSession(); $("#portal").hidden = true; $("#loginScreen").hidden = false; setLoginStep("email"); }
      } finally {
        submit.disabled = false;
      }
    });
  });
  function closeAccountMenu() {
    const panel = $("#accountMenu");
    if (!panel) return;
    panel.hidden = true;
    $("#profileButton")?.setAttribute("aria-expanded", "false");
  }
  $("#profileButton")?.addEventListener("click", (event) => {
    event.stopPropagation();
    const panel = $("#accountMenu");
    if (!panel) return;
    const open = panel.hidden;
    panel.hidden = !open;
    $("#profileButton").setAttribute("aria-expanded", String(open));
  });
  $("#accountMenu")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-account-action], #logoutButton");
    if (!item) return;
    if (item.id === "logoutButton") { closeAccountMenu(); clearStaffSession(); void revokePortalCustomerSession(); logout(); setLoginStep("email"); return; }
    if (item.dataset.accountAction === "workspace") {
      closeAccountMenu();
      logout();
      setLoginStep("email");
      return;
    }
    if (item.dataset.accountAction === "settings") {
      closeAccountMenu();
      if (!canManageOrganization()) { toast("只有企业管理员可以打开企业设置。"); return; }
      setCustomerDestination(null, "org-settings");
      if (item.dataset.settingsSection) state.settingsSection = item.dataset.settingsSection;
      render();
    }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".account-menu")) closeAccountMenu();
  });





  // A Lumino colleague with several roles switches between the operations and expert views.
  $("#staffRoleSelect")?.addEventListener("change", (event) => {
    const role = event.target.value;
    $("#accountMenu").hidden = true;
    login(role, { demo: false });
    try { LuminoAuthStore.setItem("lumino-portal-session-role", role); } catch (_) {}
    render();
  });
  $("#yearSelect").addEventListener("change", (event) => {
    if (!customerPortalData) return;
    if (event.target.value === "new") { event.target.value = customerProject()?.id || ""; setCustomerPortalView("new-year", true); }
    else { selectCustomerProject(event.target.value); toast(`已切换到 ${customerProject()?.year} 年度。`); }
  });
  $("#mobileMenu").addEventListener("click", () => {
    const open = $("#sidebar").classList.toggle("open");
    $("#mobileMenu").setAttribute("aria-expanded", String(open));
    $("#mobileMenu").setAttribute("aria-label", open ? "关闭导航" : "打开导航");
  });
  $("#drawerClose").addEventListener("click", closeDrawer);
  $("#drawerBackdrop").addEventListener("click", closeDrawer);
  // Lumino staff pages: navigation, the knowledge base and the leads inbox. Customer pages
  // have their own router (#portal click above). The prototype's handlers live only in the
  // frozen copy (apps/portal-prototype), see docs/pitfalls.md #1.
  const staffActor = () => realStaffProfile()?.name || realStaffProfile()?.email || "Lumino";
  document.addEventListener("click", async (event) => {
    if ($("#portal").classList.contains("portal--real-customer") && event.target.closest("#portal")) return;
    const nav = event.target.closest("[data-page]");
    if (nav) {
      const page = nav.dataset.page;
      if (!canAccessPage(page)) { showForbiddenPage(page); toast("当前角色无权进入该页面。"); return; }
      state.page = page;
      if (page === "leads") state.leadsHydrated = false;
      if (page === "knowledge") state.knowledgeHydrated = false;
      persistPortalState(); render(); closeDrawer();
      $("#sidebar").classList.remove("open"); $("#mobileMenu").setAttribute("aria-expanded", "false"); $("#mobileMenu").setAttribute("aria-label", "打开导航"); $("#main").focus({ preventScroll: true });
      return;
    }
    const knowledgeSelect = event.target.closest("[data-knowledge-select]");
    if (knowledgeSelect) { state.selectedKnowledgeId = knowledgeSelect.dataset.knowledgeSelect; render(); return; }
    const knowledgeAction = event.target.closest("[data-knowledge-action]");
    if (knowledgeAction) {
      const action = knowledgeAction.dataset.knowledgeAction;
      const articleId = knowledgeAction.dataset.knowledgeId || state.selectedKnowledgeId;
      const client = window.LuminoKnowledgeClient;
      if (action === "refresh") { state.knowledgeHydrated = false; refreshKnowledgeArticles({ render: true }); toast("正在刷新知识库…"); return; }
      if (!client || !articleId) { toast("知识库客户端不可用。"); return; }
      const changes = { publish: [{ status: "published", note: "发布到官网" }, "已发布", "发布失败"], draft: [{ status: "draft", note: "改回草稿" }, "已改为草稿", "更新失败"], archive: [{ status: "archived", note: "下架" }, "已下架", "下架失败"] };
      let patch; let done; let failed;
      if (action === "note") { const text = window.prompt("添加备注", ""); if (!text || !text.trim()) return; [patch, done, failed] = [{ note: text.trim() }, "备注已保存", "备注失败"]; }
      else if (changes[action]) [patch, done, failed] = changes[action];
      else return;
      const result = await client.patchArticle(articleId, { ...patch, actor: staffActor() });
      if (!result.ok) { toast(result.error || failed); return; }
      toast(done);
      state.knowledgeHydrated = false;
      await refreshKnowledgeArticles({ render: true });
      return;
    }
    const leadSelect = event.target.closest("[data-lead-select]");
    if (leadSelect) { state.selectedLeadId = leadSelect.dataset.leadSelect; render(); return; }
    const leadAction = event.target.closest("[data-lead-action]");
    if (leadAction) {
      const action = leadAction.dataset.leadAction;
      const leadId = leadAction.dataset.leadId || state.selectedLeadId;
      const client = window.LuminoLeadsClient;
      if (action === "refresh") { state.leadsHydrated = false; refreshPublicLeads({ render: true }); toast("正在刷新线索收件箱…"); return; }
      if (!client || !leadId) { toast("线索客户端不可用。"); return; }
      const revision = (Array.isArray(state.publicLeads) ? state.publicLeads : []).find((lead) => lead.id === leadId)?.revision;
      if (revision == null) { toast("线索版本未知，请先刷新收件箱后再操作。"); return; }
      const actor = staffActor();
      const changes = { claim: [{ status: "claimed", claimedBy: actor }, `已认领 ${leadId}`, "认领失败"], qualify: [{ status: "qualified", note: "确认有服务意向" }, "已标记为确认意向", "更新失败"],
        disqualify: [{ status: "disqualified", note: "排除跟进" }, "已排除该线索", "更新失败"], convert: [{ status: "converted", note: "已线下跟进或转项目" }, "已标记转化", "更新失败"] };
      let patch; let done; let failed;
      if (action === "note") { const text = window.prompt("添加备注", ""); if (!text || !text.trim()) return; [patch, done, failed] = [{ note: text.trim() }, "备注已保存", "备注失败"]; }
      else if (changes[action]) [patch, done, failed] = changes[action];
      else return;
      const result = await client.patchLead(leadId, { ...patch, actor, revision });
      if (!result.ok) { toast(result.error || failed); return; }
      toast(done);
      state.leadsHydrated = false;
      await refreshPublicLeads({ render: true });
    }
  });
