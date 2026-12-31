"use strict";

  // A person's sentence ends once: "…说明。" stays, "…说明" gets its full stop.
  const endSentence = (value) => { const text = String(value ?? "").trim(); return /[。．.!！?？]$/.test(text) ? text : `${text}。`; };
  const safe = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);

  const customerRoles = new Set(["customer_admin", "customer_owner", "customer_contrib", "customer_approver"]);
  const isCustomer = () => customerRoles.has(state.role);
  const canManageOrganization = () => state.role === "customer_admin";


  // The staff page shown, kept for this tab only.
  function persistPortalState() {
    try { window.sessionStorage.setItem(portalStateStorageKey, JSON.stringify({ page: state.page })); } catch (_) { /* optional */ }
  }

















  function pageHeader(meta, title, aside = "") {
    const metaHtml = meta ? `<p class="page-head__meta">${meta}</p>` : "";
    return `<header class="page-head"><div>${metaHtml}<h1>${title}</h1></div>${aside || ""}</header>`;
  }

  // One project progress component for customer, expert and operations projections.
  // Callers supply only phases and links that the server has authorized for this role.
  function cbamProjectPhaseRail({ phases, summary, actionAttrs = "", actionLabel = "查看完整流程" }) {
    const rows = phases.map((phase, index) => `<li><button class="cbam-overview__phase${phase.current ? " is-current" : ""}${phase.selected ? " is-selected" : ""}" type="button" ${phase.actionAttrs || ""} aria-label="查看阶段 ${index + 1}：${safe(phase.title)}，${safe(phase.status)}"${phase.current ? ' aria-current="step"' : ""}${phase.selectable ? ` aria-pressed="${Boolean(phase.selected)}"` : ""}><small>${String(index + 1).padStart(2, "0")}</small><strong>${safe(phase.title)}</strong>${statusChip(phase.status, phase.tone || "")}${phase.detail ? `<span class="cbam-overview__phase-core">${safe(phase.detail)}</span>` : ""}</button></li>`).join("");
    return `<section class="ds-card cbam-overview__progress" aria-label="全年五阶段进度"><header class="ds-card__head"><div><h2>全年进度</h2><span>${safe(summary)}</span></div>${actionAttrs ? `<button class="text-button" type="button" ${actionAttrs}>${safe(actionLabel)} →</button>` : ""}</header><ol>${rows}</ol></section>`;
  }

  /** Unified in-content system states (framework F): empty / loading / error / forbidden / locked / stale. */
  function systemStatePanel({
    code = "empty",
    title,
    reason = "",
    canDo = [],
    primary = null,
    secondary = null,
    errorCode = "",
  } = {}) {
    const labels = {
      empty: "暂无内容",
      loading: "正在加载",
      error: "出错了",
      forbidden: "无权访问",
      locked: "已锁定",
      stale: "数据已过期",
    };
    const actions = [
      primary ? `<button class="button button--primary" type="button" ${primary.attrs || ""}>${safe(primary.label)}</button>` : "",
      secondary ? `<button class="button button--secondary" type="button" ${secondary.attrs || ""}>${safe(secondary.label)}</button>` : "",
    ].filter(Boolean).join("");
    const list = (canDo || []).length
      ? `<ul class="system-state__can">${canDo.map((item) => `<li>${safe(item)}</li>`).join("")}</ul>`
      : "";
    const skeleton = code === "loading"
      ? `<div class="system-state__skeleton" aria-hidden="true"><span></span><span></span><span></span></div>`
      : "";
    const errorMeta = code === "error" && errorCode
      ? `<p class="system-state__error-code">错误编号 ${safe(errorCode)}</p>`
      : "";
    return `<section class="system-state system-state--${safe(code)}" data-system-state="${safe(code)}" aria-live="polite"${code === "loading" ? ' aria-busy="true"' : ""}>
      <p class="system-state__code">${safe(labels[code] || code)}</p>
      <h2>${safe(title || labels[code] || "状态")}</h2>
      ${reason ? `<p class="system-state__reason">${safe(reason)}</p>` : ""}
      ${errorMeta}
      ${skeleton}
      ${list}
      ${actions ? `<div class="system-state__actions">${actions}</div>` : ""}
    </section>`;
  }

  function listPageShell({ meta, title, aside = "", tabs = "", body = "", footnote = "" }) {
    return `<div class="list-page-shell" data-template="T2">
      ${pageHeader(meta, title, aside)}
      ${tabs || ""}
      ${body}
      ${footnote || ""}
    </div>`;
  }








  function showForbiddenPage(pageId) {
    $("#main").innerHTML = systemStatePanel({
      code: "forbidden",
      title: "当前角色不能进入此页面",
      reason: `页面「${pageId}」不在你的授权范围，或当前服务频道未开通该入口。导航仍然可用，可返回工作台或联系企业管理员开通权限。`,
      canDo: ["返回工作台或工作队列", "切换到有权限的服务频道", "联系企业管理员申请权限"],
      primary: { label: "返回工作台", attrs: 'data-page="workbench"' },
      secondary: { label: "查看企业与权限", attrs: 'data-page="org-settings"' },
    });
  }


  function statusChip(label, tone = "") {
    return `<span class="status-chip ${tone}">${label}</span>`;
  }







  // Real Lumino staff see only real work; the demo keeps its sample pages.
  const REAL_STAFF_NAV = {
    ops: [["customers", "◎", "客户与项目"], ["leads", "◉", "线索收件箱"], ["admin-system", "∿", "系统状态"], ["knowledge", "▦", "知识库"]],
    sales: [["leads", "◉", "线索收件箱"], ["knowledge", "▦", "知识库"]],
    expert: [["cbam-reviews", "✓", "CBAM 复核"]],
  };
  // The Lumino administrator is the platform super-administrator: the operations view plus platform management.
  const ADMIN_NAV = [["admin-tenants", "▣", "企业管理"], ["admin-staff", "◎", "员工账号"], ["admin-audit", "✓", "操作日志"]];
  // The signed-in Lumino colleague (real staff session only), with all their roles.
  function realStaffProfile() {
    try {
      const store = window.LuminoAuthStore;
      if (!store?.getItem("lumino-staff-session-token")) return null;
      const profile = JSON.parse(store.getItem("lumino-staff-profile") || "null");
      return profile ? { ...profile, roles: Array.isArray(profile.roles) && profile.roles.length ? profile.roles : [profile.role] } : null;
    } catch (_) { return null; }
  }
  const isStaffAdmin = () => Boolean(realStaffProfile()?.roles.includes("admin"));
  // The views a colleague can switch between: administrators and operations share one.
  function staffViews(profile = realStaffProfile()) {
    if (!profile) return [];
    const has = (role) => profile.roles.includes(role);
    return [has("admin") || has("ops") ? "ops" : null, has("expert") || has("reviewer") ? "expert" : null, has("sales") && !has("admin") && !has("ops") ? "sales" : null].filter(Boolean);
  }
  window.LuminoStaffViews = staffViews;
  function roleNav(role = state.role) {
    if (role === "ops" && isStaffAdmin()) return [...REAL_STAFF_NAV.ops, ...ADMIN_NAV];
    return REAL_STAFF_NAV[role] || [];
  }

  function canAccessPage(page, role = state.role) {
    return Boolean(roleNav(role).some(([id]) => id === page));
  }

  // Lumino staff sign-in. Customers sign in through showCustomerWorkspace (portal-events.js).
  function login(role) {
    resetExpertReviewSession();
    state.role = role;
    state.page = { expert: "cbam-reviews", ops: "customers", sales: "leads" }[role] || "customers";
    state.loggedIn = true;
    LuminoAuthStore.setItem("lumino-portal-session-role", state.role);
    LuminoAuthStore.setItem("lumino-portal-session-mode", "staff");
    $("#loginScreen").hidden = true;
    $("#portal").hidden = false;
    syncShell();
    render();
    window.scrollTo(0, 0);
  }

  function logout() {
    resetExpertReviewSession();
    state.loggedIn = false;
    state.currentService = null;
    state.page = "services-hub";
    LuminoAuthStore.removeItem("lumino-portal-session-role");
    LuminoAuthStore.removeItem("lumino-portal-session-mode");
    if (isCustomer()) window.history.replaceState({}, "", window.location.pathname);
    $("#portal").hidden = true;
    $("#loginScreen").hidden = false;
    $("#sidebar").classList.remove("open");
    $("#mobileMenu").setAttribute("aria-expanded", "false");
  }

  function railIcon(name) {
    const url = lucideIcon(name);
    return `<i class="rail-icon" aria-hidden="true" style="-webkit-mask-image:url(${url});mask-image:url(${url})"></i>`;
  }

  function railButton(id, icon, label, opts = {}) {
    const active = opts.active ?? (state.page === id || (opts.service && state.currentService === opts.service));
    const attrs = opts.customerView
      ? `data-customer-view="${safe(opts.customerView)}"`
      : opts.service
      ? `data-service-enter="${opts.service}" data-page-target="${opts.pageTarget || ""}"`
      : `data-page="${id}"`;
    const short = opts.short || label;
    const badge = opts.badge ? `<span class="rail-badge">${safe(opts.badge)}</span>` : "";
    if (opts.code) {
      return `<button class="rail-item rail-item--code ${active ? "active" : ""}" type="button" data-portal-tooltip="${safe(label)}" aria-label="${safe(label)}" ${attrs} ${active ? 'aria-current="page"' : ""}>
        <span class="rail-code" aria-hidden="true">${safe(opts.code)}</span>
        <span class="rail-label">${safe(short)}</span>
      </button>`;
    }
    return `<button class="rail-item ${active ? "active" : ""}" type="button" data-portal-tooltip="${safe(label)}" aria-label="${safe(label)}" ${attrs} ${active ? 'aria-current="page"' : ""}>
      ${railIcon(icon)}
      <span class="rail-label">${safe(short)}</span>${badge}
    </button>`;
  }

  function serviceNavButton(id, icon, label, opts = {}) {
    const active = opts.active ?? state.page === id;
    const attrs = opts.customerView ? `data-customer-view="${safe(opts.customerView)}"` : `data-page="${safe(id)}"`;
    return `<button class="nav-item ${active ? "active" : ""}" type="button" ${attrs} ${active ? 'aria-current="page"' : ""}>
      <span class="nav-icon" aria-hidden="true">${safe(icon)}</span><span>${safe(label)}</span>${opts.badge ? `<span class="nav-badge">${safe(opts.badge)}</span>` : ""}
    </button>`;
  }

  // The shell for Lumino staff. Customers get theirs from syncRealCustomerShell (portal-events.js).
  function syncShell() {
    const config = roleConfig[state.role];
    for (const id of ["#cmdkTrigger", "#notifButton", "#projectPeriod"]) if ($(id)) $(id).hidden = true;
    if ($("#agentTopbarSlot")) $("#agentTopbarSlot").innerHTML = "";
    const expertAgentLayer = $("#agentRuntimeLayer");
    if (expertAgentLayer?.classList.contains("expert-agent-runtime")) {
      expertAgentLayer.hidden = true; expertAgentLayer.replaceChildren(); expertAgentLayer.className = "agent-runtime-layer";
      document.body.classList.remove("expert-agent-open");
    }
    $("#companyName").textContent = "Lumino";
    if ($("#companyContextLabel")) { $("#companyContextLabel").textContent = "当前工作区"; $("#companyContextLabel").hidden = false; }
    if ($("#companyMark")) $("#companyMark").textContent = "L";
    const profile = realStaffProfile();
    const staffName = profile?.name || "";
    $("#profileName").textContent = staffName || config.title;
    $("#profileInitial").textContent = (staffName || config.title).slice(0, 1);
    // A reviewer works in the expert workbench but is named for what they do.
    const reviewerOnly = state.role === "expert" && profile?.roles.includes("reviewer") && !profile.roles.includes("expert");
    $("#profileRole").textContent = state.role === "ops" && isStaffAdmin() ? "平台管理员" : reviewerOnly ? "CBAM 复核专家" : config.title;
    // Colleagues with several roles switch views here.
    const views = staffViews();
    const roleWrap = $("#staffRoleWrap");
    if (roleWrap) {
      roleWrap.hidden = views.length < 2;
      const label = { ops: profile?.roles.includes("admin") ? "管理员 / 运营" : "运营", expert: "CBAM 专家", sales: "商务" };
      $("#staffRoleSelect").innerHTML = views.map((view) => `<option value="${view}"${view === state.role ? " selected" : ""}>${label[view]}</option>`).join("");
    }
    const demoRole = $("#roleSelect")?.closest("label");
    if (demoRole) demoRole.hidden = true;
    const rail = $("#shellRail");
    const channel = $("#sidebarChannel");
    const layout = document.querySelector(".portal-layout");
    const sidebar = $("#sidebar");
      layout?.classList.remove("portal-layout--rail-only");
      sidebar.hidden = false;
      rail.innerHTML = roleNav(state.role).map(([id, icon, label]) => {
        const known = { "◉": "circle-dot", "▣": "layout-grid", "✓": "list-checks", "!": "triangle-alert", "□": "package-check", "∿": "chart-no-axes-column", "◎": "users", "→": "route", "◇": "factory", "▦": "table-2" };
        return railButton(id, known[icon] || "circle", label, { short: ({ "客户与项目": "客户", "线索收件箱": "线索", "员工账号": "员工", "企业管理": "企业", "操作日志": "日志", "系统状态": "系统", "订单履约": "履约", "状态与责任": "状态", "项目组合": "组合", "交接中心": "交接", "SLA 与阻塞": "SLA", "资源与异常": "资源", "报价与合同": "报价", "客户关系": "客户" })[label] || (label.length > 4 ? label.slice(0, 4) : label) });
      }).join("");
      channel.hidden = false;
      channel.innerHTML = `<p class="sidebar-channel__eyebrow">${["importer", "verifier", "supplier"].includes(state.role) ? "共享空间" : "工作队列"}</p><strong>${safe(state.role === "ops" && isStaffAdmin() ? "平台管理员" : reviewerOnly ? "CBAM 复核专家" : config.title)}</strong><span>${safe(config.company)}</span>`;
      $("#roleNav").innerHTML = roleNav(state.role).map(([id, icon, label, badge]) => `
        <button class="nav-item ${state.page === id ? "active" : ""}" type="button" data-page="${id}" ${state.page === id ? 'aria-current="page"' : ""}>
          <span class="nav-icon" aria-hidden="true">${icon}</span><span>${label}</span>${badge ? `<span class="nav-badge">${badge}</span>` : ""}
        </button>`).join("");
    if ($("#settingsButton")) $("#settingsButton").hidden = true;
  }

  // Lumino staff pages. Customers use the tenant pages (portal-events.js showCustomerWorkspace);
  // the prototype's pages live only in apps/portal-prototype (docs/pitfalls.md #1).
  function render() {
    syncShell();
    if (state.role === "expert") renderExpert();
    if (state.role === "ops") renderOps();
    if (state.role === "sales") renderSales();
    const pageLabel = roleNav(state.role).find(([id]) => id === state.page)?.[2];
    document.title = `${pageLabel || "企业工作门户"} · Lumino`;
  }


  function nextAction(kicker, title, description, label, attributes, tone = "primary") {
    return `<section class="next-action" aria-label="下一步"><div><small>${kicker}</small><strong>${title}</strong><p>${description}</p></div><button class="button button--${tone}" type="button" ${attributes}>${label}<span aria-hidden="true">→</span></button></section>`;
  }









  let drawerReturnFocus = null;

  function closeDrawer() {
    $("#drawerLayer").hidden = true;
    $("#drawerLayer").classList.remove("drawer-layer--wide");
    $("#portal").inert = false;
    $("#portal").removeAttribute("aria-hidden");
    document.body.classList.remove("drawer-open");
    state.drawer = null;
    const target = drawerReturnFocus;
    drawerReturnFocus = null;
    queueMicrotask(() => {
      if (target && document.contains(target) && typeof target.focus === "function") target.focus({ preventScroll: true });
      else $("#main")?.focus?.({ preventScroll: true });
    });
  }
