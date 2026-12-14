"use strict";

// Record details, search and notifications for the customer portal (#243).
// Pure functions over the workspace the server returned: nothing here fetches or writes,
// and a person only finds what the server already let them see.
(function (root) {
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const ITEM = { PRODUCTION_T: "产量", PRECURSOR_T: "前体用量", PRECURSOR_SEE: "供应商排放声明", NATURAL_GAS_NM3: "天然气",
    OUTSOURCED_GAS_NM3: "外协工序用气", SCOPE_DOCUMENTS: "年度范围资料", UNFILED_DOCUMENTS: "待归类资料" };
  const DOC = { UNCLASSIFIED: "种类待确认", ENERGY_INVOICE: "能源账单", METER_RECORD: "仪表读数", USAGE_LEDGER: "用量台账", PRODUCTION_RECORD: "排产或生产记录",
    CUSTOMS_EXPORT: "海关出口单据", PURCHASE_INVOICE: "采购发票", GOODS_RECEIPT: "入库单", MATERIAL_ISSUE: "生产领料单", CONTRACTOR_BATCH_RECORD: "外协厂批次计量记录",
    CONTRACTOR_CONFIRMATION: "外协厂年度数据确认函", SUPPLIER_DECLARATION: "供应商排放声明", VERIFICATION_REPORT: "第三方核查报告", SHIPMENT_LEDGER: "发运台账",
    PRODUCT_LIST: "产品清单", BILL_OF_MATERIALS: "物料清单", OUTSOURCING_ORDER: "外发加工单", OTHER: "其他资料" };
  const LOCATOR = { quantity: "数值", period: "期间", product: "产品", metric: "名目", unit: "单位", document: "单据号", supplier: "供应商", facility: "设施", allocation: "分摊依据" };
  const itemLabel = (code) => ITEM[code] || "数据";
  const when = (value) => (value ? new Date(value).toLocaleString("zh-CN", { hour12: false }).replace(/:\d{2}$/, "") : "—");
  const period = (fact) => (fact.periodStart === fact.periodEnd ? fact.periodStart : `${fact.periodStart} 至 ${fact.periodEnd}`);
  const amount = (fact) => `${Number(fact.value).toLocaleString("zh-CN", { maximumFractionDigits: 6 })} ${fact.unit}`;
  const where = (locator) => [locator.sheet ? `工作表“${locator.sheet}”` : "", locator.page ? `第 ${locator.page} 页` : "", locator.line ? `第 ${locator.line} 行` : "", locator.ocr ? "扫描识别" : ""].filter(Boolean).join(" · ") || locator.ref || "";

  function cbamState(data, projectId) { return (data.cbam || []).find((item) => item.projectId === projectId) || null; }
  function factUse(data, fact, projectId) {
    const cbam = cbamState(data, projectId);
    const snapshot = cbam?.snapshots?.[0];
    const inSnapshot = snapshot?.inputs?.some((input) => input.factVersionId === fact.versionId);
    const bound = (cbam?.bindings || []).some((binding) => binding.factVersionId === fact.versionId);
    if (inSnapshot) return `已用于本年度计算 · 输入快照第 ${snapshot.revision} 版${snapshot.current ? "" : "（已不是当前版本）"}`;
    if (bound) return "已选用于本年度，尚未锁定进快照";
    return "未选用于本年度计算";
  }

  // One original: what it is, its versions, what was read from it and where that went.
  function evidenceDetail(data, evidenceId) {
    const evidence = (data.evidence || []).find((item) => item.id === evidenceId);
    if (!evidence) return null;
    const request = (data.records || []).find((item) => item.id === evidence.materialRequestId);
    const older = (data.evidence || []).find((item) => item.id === evidence.supersedesEvidenceId);
    const newer = (data.evidence || []).find((item) => item.supersedesEvidenceId === evidence.id);
    const facts = (data.usage?.facts || []).filter((item) => item.evidenceId === evidence.id);
    const pending = (data.usage?.candidates || []).filter((item) => item.evidenceId === evidence.id && !item.outdated).length;
    const read = (data.usage?.extractions || []).find((item) => item.evidenceId === evidence.id);
    const state = evidence.scanStatus !== "CLEAN" ? `安全检查：${evidence.scanStatus === "PENDING" ? "进行中" : "未通过"}`
      : evidence.parseStatus && evidence.parseStatus !== "SUCCEEDED" ? `解析：${evidence.parseStatus === "FAILED" ? "失败" : "进行中"}`
        : read?.status === "SUCCEEDED" ? "Agent 已读取" : read?.status === "FAILED" ? "Agent 未能读取，需对照原件手工录入" : read ? "Agent 读取中" : "已保存";
    const rows = [
      ["资料种类", DOC[evidence.declaredDocumentType] || evidence.declaredDocumentType, "上传时声明"],
      ["所属材料计划", request?.title || "—", ""],
      ["版本", `第 ${evidence.version} 版${newer ? " · 已被新版本替换" : ""}`, older ? `替换了 ${older.filename}` : ""],
      ["上传时间", when(evidence.storedAt || evidence.createdAt), ""],
      ["处理状态", state, pending ? `${pending} 条读出的数值等待确认` : ""],
      ["文件校验码", `SHA-256 ${evidence.sha256.slice(0, 16)}…`, "原件不可修改；更正请上传新版本"],
    ];
    const factList = facts.length ? `<ul class="record-detail__list">${facts.map((fact) => `<li><button class="text-button" type="button" data-customer-detail="fact:${esc(fact.id)}">${esc(itemLabel(fact.dataItemCode))}${fact.productName ? ` · ${esc(fact.productName)}` : ""} · ${esc(amount(fact))}</button><small>${esc(period(fact))} · ${esc(fact.confirmedBy)} 确认 · ${esc(factUse(data, fact, evidence.projectId))}</small></li>`).join("")}</ul>`
      : `<p class="muted">${pending ? "读出的数值还没有确认。" : "这份原件还没有确认过的数值。"}</p>`;
    return {
      eyebrow: "原件详情", title: evidence.filename,
      html: `<dl class="record-detail__facts">${rows.map(([label, value, note]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}${note ? `<small>${esc(note)}</small>` : ""}</dd></div>`).join("")}</dl>
        <section class="record-detail__section"><h3>从这份原件确认的数值 · ${facts.length}</h3>${factList}</section>
        <div class="action-bar"><button class="text-button" type="button" data-customer-evidence-download="${esc(evidence.id)}" ${evidence.scanStatus === "CLEAN" ? "" : "disabled"}>下载原件</button>
        ${newer ? `<button class="text-button" type="button" data-customer-detail="evidence:${esc(newer.id)}">查看新版本</button>` : ""}${older ? `<button class="text-button" type="button" data-customer-detail="evidence:${esc(older.id)}">查看上一版</button>` : ""}</div>`,
    };
  }

  // One confirmed value: where in the original it came from, who confirmed it, where it is used.
  function factDetail(data, factId) {
    const fact = (data.usage?.facts || []).find((item) => item.id === factId);
    if (!fact) return null;
    const evidence = (data.evidence || []).find((item) => item.id === fact.evidenceId);
    // Fields read from the same line are one quote: “数值、期间、单位 · 第 5 行”.
    const places = new Map();
    for (const [key, value] of Object.entries(fact.sourceLocators || {})) {
      if (["manual", "allocation"].includes(key) || !value || !(value.quote || value.ref)) continue;
      const at = `${value.ref}|${value.quote || ""}`;
      places.set(at, { value, labels: [...(places.get(at)?.labels || []), LOCATOR[key] || key] });
    }
    const order = Object.values(LOCATOR);
    for (const place of places.values()) place.labels.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const locators = [...places.values()].sort((a, b) => Math.min(...a.labels.map((l) => order.indexOf(l))) - Math.min(...b.labels.map((l) => order.indexOf(l))));
    const sameAsRead = Number(String(fact.rawValue).replace(/,/g, "")) === Number(fact.value) && String(fact.rawUnit || "").replace("³", "3").replace(/^吨$/, "t") === fact.unit;
    const manual = fact.sourceLocators?.manual?.note;
    const allocation = fact.sourceLocators?.allocation;
    const rows = [
      ["数值", amount(fact), fact.rawValue && !sameAsRead ? `原文 ${fact.rawValue} ${fact.rawUnit}` : ""],
      ["期间", period(fact), ""],
      ["设施与产品", [fact.facilityName, fact.productName ? `${fact.productName}${fact.productCn ? ` · CN ${fact.productCn}` : ""}` : ""].filter(Boolean).join(" · "), ""],
      ["来源", fact.origin === "MANUAL" ? `手工录入${fact.enteredBy ? ` · ${fact.enteredBy}` : ""}` : "Agent 从原件读出", fact.origin === "MANUAL" ? "对照原件录入，由具名人员确认" : "数值已由服务器回到原文核对"],
      ["确认", `${fact.confirmedBy} · ${when(fact.confirmedAt)}`, `第 ${fact.revision} 版`],
      ["本年度使用", factUse(data, fact, evidence?.projectId), ""],
    ].filter(([, value]) => value);
    return {
      eyebrow: "数值详情", title: `${itemLabel(fact.dataItemCode)}${fact.productName ? ` · ${fact.productName}` : fact.facilityName ? ` · ${fact.facilityName}` : ""}`,
      html: `<dl class="record-detail__facts">${rows.map(([label, value, note]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}${note ? `<small>${esc(note)}</small>` : ""}</dd></div>`).join("")}</dl>
        <section class="record-detail__section"><h3>原文出处</h3>
          ${evidence ? `<p><button class="text-button" type="button" data-customer-detail="evidence:${esc(evidence.id)}">${esc(evidence.filename)}</button></p>` : ""}
          ${locators.length ? `<ul class="record-detail__list">${locators.map(({ value, labels }) => `<li><strong>${esc(labels.join("、"))}</strong><small>${esc(where(value))}${value.quote ? `：“${esc(value.quote)}”` : ""}</small></li>`).join("")}</ul>` : ""}
          ${manual ? `<p class="muted">录入说明：${esc(manual)}</p>` : ""}
          ${allocation ? `<p class="muted">分摊：本企业 ${esc(allocation.ownBase)} / 总量 ${esc(allocation.totalBase)}（${esc({ T: "吨", KG: "千克", PIECES: "件", M2: "平方米" }[allocation.baseUnit] || allocation.baseUnit)}）</p>` : ""}
        </section>`,
    };
  }

  // Everything a person can jump to: pages, products and facilities, materials and originals.
  function searchItems(data, project, pages = []) {
    const items = pages.map(([view, label]) => ({ group: "页面", label, hint: "", action: { view } }));
    const records = (data.records || []).filter((item) => item.projectId === project?.id);
    for (const record of records) {
      if (record.kind === "product") items.push({ group: "产品", label: record.name, hint: record.cnCode ? `CN ${record.cnCode}` : "", action: { view: "products" } });
      if (record.kind === "facility") items.push({ group: "设施", label: record.name, hint: record.location || "", action: { view: "products" } });
      if (record.kind === "material_request" && !["SCOPE_DOCUMENTS", "UNFILED_DOCUMENTS"].includes(record.dataItemCode))
        items.push({ group: "材料计划", label: record.title, hint: itemLabel(record.dataItemCode), action: { view: "tasks" } });
    }
    const replaced = new Set((data.evidence || []).map((item) => item.supersedesEvidenceId).filter(Boolean));
    for (const evidence of (data.evidence || []).filter((item) => item.projectId === project?.id && !replaced.has(item.id)))
      items.push({ group: "原件", label: evidence.filename, hint: DOC[evidence.declaredDocumentType] || "", action: { detail: `evidence:${evidence.id}` } });
    return items;
  }

  function searchFilter(items, query, limit = 20) {
    const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    const found = words.length ? items.filter((item) => words.every((word) => `${item.label} ${item.hint} ${item.group}`.toLowerCase().includes(word)))
      : items.filter((item) => item.group === "页面");
    return found.slice(0, limit);
  }

  // What needs this person's attention now; the bell's number is the length of this list.
  function notifications(data, project) {
    const roles = data.user?.roles || [];
    const coordinator = roles.some((role) => ["customer_admin", "customer_owner"].includes(role));
    const list = [];
    for (const item of data.deadlineNotifications || []) {
      const stage = item.kind === "natural_seal" ? "到期自动封存" : item.stage?.startsWith("OVERDUE") ? "已逾期" : item.stage === "DUE" ? "即将到期" : "7 天内到期";
      list.push({ kind: "deadline", title: item.title, detail: `${stage} · ${item.dueDate}`, action: { view: item.kind === "material" ? "tasks" : item.kind === "natural_seal" ? "annual" : "cbam-deliverables", projectId: item.projectId } });
    }
    for (const question of (data.questions || []).filter((item) => item.status === "OPEN" && item.projectId === project?.id))
      list.push({ kind: "question", title: `专家提问：${question.materialTitle || question.title || "材料"}`, detail: question.question || question.text || "请回复专家", action: { view: "tasks" } });
    if (coordinator && project) {
      const values = (data.usage?.candidates || []).filter((item) => item.projectId === project.id && !item.outdated).length;
      if (values) list.push({ kind: "values", title: `${values} 条读出的数值待确认`, detail: "Agent 从原件读出，确认后才算数", action: { view: "data-calculation" } });
      const scope = (data.scope?.candidates || []).filter((item) => item.projectId === project.id && item.status === "READY_FOR_REVIEW").length;
      if (scope) list.push({ kind: "scope", title: `${scope} 条产品或前体候选待采用`, detail: "Agent 从报关单、物料清单读出", action: { view: "products" } });
      const filing = (data.filing?.candidates || data.filing || []);
      const unfiled = Array.isArray(filing) ? filing.filter((item) => item.projectId === project.id).length : 0;
      if (unfiled) list.push({ kind: "filing", title: `${unfiled} 份资料待归类`, detail: "Agent 已给出归属建议", action: { view: "cbam" } });
    }
    return list;
  }

  const api = { evidenceDetail, factDetail, searchItems, searchFilter, notifications };
  root.LuminoCustomerFinder = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
