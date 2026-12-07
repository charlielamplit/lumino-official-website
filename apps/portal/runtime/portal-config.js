"use strict";

  // Lumino staff views (titles shown in the shell); names come from the signed-in account.
  const roleConfig = {
    expert: { title: "CBAM 制备专家", company: "Lumino 服务团队" },
    ops: { title: "客户运营", company: "Lumino 项目中心" },
    sales: { title: "商务顾问", company: "Lumino 商务中心" },
  };

  /* 图标轨：Lucide 图标名 + 短标签（框架 1d）；侧栏仍用完整文案 */
  const customerGlobalNav = [
    ["workbench", "layout-dashboard", "工作台", "工作台"],
    ["shared-tasks", "list-checks", "我的任务", "任务"],
    ["shared-files", "database", "数据资产", "资产"],
    ["shared-deliverables", "package-check", "交付中心", "交付"],
  ];
  const customerRailExtras = {
    services: ["services-hub", "plus", "服务目录", "服务"],
    settings: ["org-settings", "settings", "企业与权限", "企业"],
  };
  const lucideIcon = (name) => `https://unpkg.com/lucide-static@0.454.0/icons/${name}.svg`;

  const serviceRegistry = {
    cbam: {
      ...window.LuminoServiceContract.cbam,
      id: "cbam", serviceId: "cbam", code: "CBAM", name: "欧盟碳边境合规", status: "active", statusLabel: "已开通",
      agent: "CBAM Agent", description: "从年度范围、季度数据到核查和进口商交付。",
      entryPage: "work", roles: ["customer_admin", "customer_owner", "customer_contrib", "customer_approver"],
      primaryAction: { default: "继续当前工作", customer_contrib: "查看分配给我", customer_approver: "处理待审批事项" }, consultation: { enabled: false },
      nav: [
        ["work", "◉", "当前工作", "1"], ["annual-project", "○", "年度项目"], ["products", "◇", "产品与设施"],
        ["data-calculation", "▦", "数据与核算", "2"], ["deliverables", "□", "报告与交付"],
      ],
    },
    pcf: {
      ...window.LuminoServiceContract.pcf,
      id: "pcf", serviceId: "pcf", code: "PCF", name: "产品碳足迹", status: "pilot", statusLabel: "试点",
      agent: "PCF Agent", description: "建立产品边界、活动数据和可追溯的碳足迹报告。",
      entryPage: "pcf-scope", roles: ["customer_admin", "customer_owner", "customer_contrib", "customer_approver"],
      primaryAction: { default: "开始或继续 PCF 项目" }, consultation: { enabled: false },
      nav: [
        ["pcf-scope", "◎", "核算声明"], ["pcf-boundary", "◇", "系统边界"], ["pcf-data", "▦", "活动数据", "1"],
        ["pcf-results", "∿", "计算与热点"], ["pcf-report", "□", "复核与受控报告"],
      ],
    },
    esg: { ...window.LuminoServiceContract.esg, serviceId: "esg", code: "ESG", agent: "ESG Agent", description: "组织议题、指标、证据与披露内容协同。", entryPage: null, roles: [], primaryAction: { default: "预约咨询" }, consultation: { enabled: true, requestType: "service_consultation" } },
    inventory: { ...window.LuminoServiceContract.inventory, serviceId: "inventory", code: "GHG", agent: "盘查 Agent", description: "组织边界、排放源、活动数据与盘查报告。", entryPage: null, roles: [], primaryAction: { default: "预约咨询" }, consultation: { enabled: true, requestType: "service_consultation" } },
    assets: { ...window.LuminoServiceContract.assets, serviceId: "assets", code: "EAC", agent: "资产 Agent", description: "碳资产与绿色电力证书的需求梳理和履约支持。", entryPage: null, roles: [], primaryAction: { default: "预约咨询" }, consultation: { enabled: true, requestType: "service_consultation" } },
    export: { ...window.LuminoServiceContract.export, serviceId: "export", code: "TRADE", agent: "出口合规 Agent", description: "面向出口法规、材料与交付要求的协同支持。", entryPage: null, roles: [], primaryAction: { default: "预约咨询" }, consultation: { enabled: true, requestType: "service_consultation" } },
  };


  const years = {
    "2027": { label: "2027 · 待开始", short: "待开始 · 可准备", progress: 8, chip: "warn" },
    "2026": { label: "2026 · Q3 进行中", short: "Q3 数据采集中", progress: 68, chip: "active" },
    "2025": { label: "2025 · 完整归档", short: "已完成 · 已封存", progress: 100, chip: "locked" }
  };





  const incoming = new URLSearchParams(window.location.search);
  const incomingYear = incoming.get("year") || "2027";
  const incomingCnCode = incoming.get("cnCode") || "72081000";
  const incomingSector = incoming.get("sector") || "Iron and Steel";
  const incomingQuantity = Number(incoming.get("quantity"));
  const incomingEstimate = Number(incoming.get("estimatedCostCny"));
  const importedTrial = incoming.get("source") === "calculator" ? {
    year: /^20\d{2}$/.test(incomingYear) ? incomingYear : "2027",
    cnCode: /^\d{4,10}$/.test(incomingCnCode) ? incomingCnCode : "72081000",
    sector: incomingSector.replace(/[<>]/g, "").slice(0, 80) || "Iron and Steel",
    quantity: Number.isFinite(incomingQuantity) && incomingQuantity > 0 ? Math.min(incomingQuantity, 1e9) : 10000,
    estimatedCostCny: Number.isFinite(incomingEstimate) && incomingEstimate >= 0 ? Math.min(incomingEstimate, 1e12) : 3822222,
  } : null;
  const portalStateStorageKey = "lumino-portal-staff-page";
  let restoredPortalState = {};
  try { restoredPortalState = JSON.parse(window.sessionStorage.getItem(portalStateStorageKey) || "{}"); } catch (_) { restoredPortalState = {}; }
  // Lumino staff pages only; customers use the tenant workspace (portal-events.js).
  const state = {
    role: null, page: null, currentService: null, loggedIn: false, importedTrial, online: navigator.onLine,
    publicLeads: [], leadsSource: null, leadsError: "", leadsHydrated: false, selectedLeadId: null,
    knowledgeArticles: [], knowledgeSource: null, knowledgeHydrated: false, selectedKnowledgeId: null,
    ...restoredPortalState,
  };
  const $ = (selector) => document.querySelector(selector);
