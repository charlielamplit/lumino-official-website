"use strict";

  // Real Lumino experts: the customer projects assigned to them, with the confirmed
  // scope, the snapshot inputs and the internal estimate, and one decision per estimate.
  const expertReview = { projects: null, detail: null, selected: null, error: "", loading: false };
  async function expertApi(query, init = {}) {
    const token = LuminoAuthStore.getItem("lumino-staff-session-token") || "";
    const response = await fetch(`/api/portal-workspace?as=expert${query}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.ok === false) throw Object.assign(new Error(body.error?.message || "请求失败"), { code: body.error?.code });
    return body.data;
  }
  async function loadExpertReview(projectId = expertReview.selected) {
    expertReview.loading = true;
    try {
      expertReview.projects = (await expertApi("")).projects;
      expertReview.selected = projectId || expertReview.projects[0]?.projectId || null;
      expertReview.detail = expertReview.selected ? await expertApi(`&projectId=${encodeURIComponent(expertReview.selected)}`) : null;
      expertReview.error = "";
    } catch (error) { expertReview.error = error.code === "AUTH_REQUIRED" ? "请用 Lumino 专家账号登录。" : error.message; }
    expertReview.loading = false;
    if (state.page === "cbam-reviews") renderExpertReviews();
  }
  // 04 on the expert side: draft from the confirmed scope, edit, publish, answer comments.
  function expertPlan(d) {
    const state = d.monitoringPlan;
    const latest = state?.latest;
    const scopeReady = d.scope.confirmation?.current;
    const canDraft = scopeReady && (!latest || latest.status === "CHANGES_REQUESTED" || (latest.status !== "DRAFT" && !latest.current));
    const draftButton = canDraft ? `<div class="action-bar"><button class="button button--primary" type="button" data-plan-draft="${safe(d.projectId)}">${latest ? "起草新版本" : "起草监测计划"}</button></div>` : "";
    if (!latest) return `<div class="evidence-box expert-plan"><h3>监测计划</h3><p>${scopeReady ? "根据已确认的年度范围起草；起草后可逐项修改，再发布给客户签收。" : "客户确认年度范围后才能起草。"}</p>${draftButton}<p class="expert-review-feedback" role="status"></p></div>`;
    const editable = latest.status === "DRAFT";
    const shown = editable ? latest : state.published || latest;
    return `<div class="evidence-box expert-plan"><h3>监测计划</h3>${monitoringPlanHtml(shown, { editable, projectId: d.projectId })}
      ${editable ? `<div class="action-bar"><button class="button button--primary" type="button" data-plan-publish="${safe(d.projectId)}">发布给客户签收</button></div>` : ""}
      ${shown.status === "PUBLISHED" ? `<form class="plan-comment" data-plan-comment-expert="${safe(d.projectId)}"><label>回复批注<textarea name="text" rows="2" maxlength="2000" required></textarea></label>
        <div class="action-bar"><button class="button button--secondary button--sm" type="submit">提交</button></div></form>` : ""}
      ${draftButton}<p class="expert-review-feedback" role="status"></p></div>`;
  }

  // 09 on the expert side: open the case, record findings, closures and the conclusion.
  function expertVerification(d, cbam, facilities) {
    const current = d.verification;
    const signed = cbam.review?.current && cbam.review.decision === "APPROVED";
    if (!current || current.status === "CLOSED" && signed && current.snapshotId !== cbam.snapshots?.[0]?.id) {
      const short = (cbam.snapshots?.[0]?.coverage || []).filter((line) => line.coveredDays < line.daysInYear);
      const last = current ? `<p>上次：${safe(verificationConclusion[current.conclusion])} · 报告 ${safe(current.reportRef)}${current.packageFrozen ? ` <button class="text-button" type="button" data-expert-package="${safe(d.projectId)}">下载当时的核查资料包</button>` : ""}</p>` : "";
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
      <div class="verification-findings">${verificationFindings(current, { bindings, facilities, canRespond: true, lumino: true, projectId: d.projectId })}</div>
      ${open ? `<form class="expert-finding-add" data-project="${safe(d.projectId)}"><h4>录入核查机构提出的发现</h4>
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
    const codes = [...new Set([...(cbam.missingFactors || []), ...Object.keys(cbam.fuelFactors || {})])];
    if (!codes.length) return "";
    const rows = codes.map((code) => {
      const set = cbam.fuelFactors?.[code];
      const ref = d.fuelReference?.[code] || {};
      return `<form class="expert-factor" data-project="${safe(d.projectId)}" data-item="${safe(code)}"><h4>${safe(factorNames[code] || code)}（每 ${safe(ref.unit || "单位")}）${set ? ` <span class="status-chip">已确定 · ${safe(set.approvedBy)}</span>` : ' <span class="status-chip warn">待确定</span>'}</h4>
        <label>低位发热量（GJ/${safe(ref.unit || "单位")}）<input name="ncv" inputmode="decimal" value="${safe(set?.ncv || ref.ncv || "")}" required></label>
        <label>排放因子（t CO₂/GJ）<input name="ef" inputmode="decimal" value="${safe(set?.ef || ref.ef || "")}" required></label>
        <label class="expert-factor__source">出处<textarea name="source" rows="2" maxlength="500" required>${safe(set?.source || [ref.ncvNote, ref.efNote].filter(Boolean).join("；"))}</textarea></label>
        <div class="action-bar"><button class="button button--secondary button--sm" type="submit">${set ? "改用新值" : "以我的名义确定"}</button></div><p class="expert-review-feedback" role="status"></p></form>`;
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
    return `<small title="${safe(places.map(text).join("\n"))}">${safe(text(places[0]))}${places.length > 1 ? ` 等 ${places.length} 处` : ""}</small>`;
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
  function expertSteps(d, cbam) {
    const plan = d.monitoringPlan?.latest;
    const snapshot = cbam.snapshots?.[0];
    const steps = [
      ["范围", d.scope.confirmation?.current ? "done" : "wait", d.scope.confirmation?.current ? `第 ${d.scope.confirmation.revision} 版已确认` : "等客户确认"],
      ["监测计划", plan?.status === "SIGNED" ? "done" : plan ? "open" : d.scope.confirmation?.current ? "open" : "wait", plan?.status === "SIGNED" ? "客户已签收" : plan?.status === "DRAFT" ? "草稿未发布" : plan ? "等客户签收" : "待起草"],
      ["数据与原件", snapshot?.current ? "done" : snapshot ? "open" : "wait", snapshot ? `快照第 ${snapshot.revision} 版${snapshot.current ? "" : " · 已过期"}` : "等客户锁定快照"],
      ["排放因子", (cbam.missingFactors || []).length ? "open" : "done", (cbam.missingFactors || []).length ? `${cbam.missingFactors.length} 项待确定` : "已确定"],
      ["测算", cbam.estimate ? "done" : "wait", cbam.estimate ? "已测算" : "等客户测算"],
      ["签字", cbam.review?.current && cbam.review.decision === "APPROVED" ? "done" : cbam.estimate ? "open" : "wait", cbam.review?.current ? (cbam.review.decision === "APPROVED" ? `${cbam.review.reviewer} 已签字` : "已退回") : "待复核"],
    ];
    const targets = ["", ".expert-plan", "#expertData", "#expertFactorsAnchor", "#expertEstimate", ".expert-decision"];
    return `<ol class="expert-steps">${steps.map(([name, state, note], index) => `<li class="is-${state}"><button type="button" ${targets[index] ? `data-expert-jump="${targets[index]}"` : "disabled"}><span>${index + 1}</span><strong>${safe(name)}</strong><small>${safe(note)}</small></button></li>`).join("")}</ol>`;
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

  function renderExpertReviews() {
    if (expertReview.projects === null && !expertReview.loading && !expertReview.error) { void loadExpertReview(); }
    const d = expertReview.detail;
    const projects = expertReview.projects || [];
    const due = projects.filter((item) => ["FINDINGS", "FACTORS", "REVIEW", "PLAN", "PLAN_REVISE"].includes(item.attention)).length;
    const switcher = projects.length ? `<label class="expert-switch">项目<select data-expert-switch>${projects.map((item) => `<option value="${safe(item.projectId)}"${item.projectId === expertReview.selected ? " selected" : ""}>${safe(item.tenantName)} · ${safe(item.year)}${item.attentionLabel ? ` · ${safe(item.attentionLabel)}` : ""}</option>`).join("")}</select></label>` : "";
    let body = `<section class="panel"><p class="workbench-quiet">${safe(expertReview.error || (expertReview.loading ? "加载中…" : "暂无指派给你的项目。"))}</p></section>`;
    if (d) {
      const facilities = new Map(d.content.facilities.map((item) => [item.id, item.name]));
      const cbam = d.cbam || { bindings: [], snapshots: [] };
      const snapshot = cbam.snapshots?.[0];
      const groups = expertGroups(d, cbam);
      const checks = expertChecks(d, cbam, groups);
      const canDecide = Boolean(snapshot && cbam.estimate && !cbam.review?.current);
      const unsigned = (cbam.estimate?.products || []).filter((item) => item.see === null && !item.issues.some((issue) => ["RESALE_PRODUCT", "SECTOR_NOT_SUPPORTED"].includes(issue.code)));
      const history = d.reviews.map((item) => `<li>${safe(new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false }))} · ${safe(item.reviewer)} · ${item.decision === "APPROVED" ? "复核通过并签字" : `退回：${safe(item.comment)}`}</li>`).join("");
      const checkList = checks.length ? `<ul class="expert-checks">${checks.map((item) => `<li class="is-${item.level}"><span>${item.level === "warn" ? "留意" : "提示"}</span>${safe(item.text)}</li>`).join("")}</ul>`
        : '<p class="workbench-quiet">没有发现需要特别留意的地方：各季度齐全、波动在 30% 以内、单耗在常见范围内。</p>';
      body = `${expertSteps(d, cbam)}
        <section class="panel expert-panel"><div class="panel-head"><div><h2>需要留意</h2><small>按固定规则检查：手工补录、缺季度、季度波动超过 30%、前体单耗超出 1.0–1.3、使用默认值。规则检查，不调用模型。</small></div><span class="status-chip ${checks.some((item) => item.level === "warn") ? "warn" : ""}">${checks.length} 项</span></div>${checkList}</section>
        <section class="panel expert-panel" id="expertData"><div class="panel-head"><div><h2>数据与原件</h2><small>${snapshot ? `快照第 ${safe(snapshot.revision)} 版 · ${safe(snapshot.createdBy)} · ${safe(String(snapshot.createdAt).slice(0, 10))}${snapshot.current ? "" : " · 客户的输入已变化，等待新快照"}` : "客户尚未锁定快照"} · 每个数值都可看原文出处并打开原件（打开会留下记录）</small></div></div>
          ${snapshot?.periodException ? `<p class="estimate-review is-warn">前体与产量的季度不一致：${snapshot.periodException.mismatches.map((item) => `产量 ${safe(item.production.join("、") || "无")}，前体 ${safe(item.precursor.join("、") || "无")}`).join("；")}。客户说明（${safe(snapshot.periodException.acceptedBy)}）：${safe(snapshot.periodException.reason)}</p>` : ""}
          <p class="expert-groups-note">共 ${groups.length} 组、${(cbam.bindings || []).length} 条数值；点开一组看每条的原文出处和原件。有提示的组已展开。</p><div class="expert-groups">${expertDataTable(d, cbam, groups, new Set(checks.map((item) => item.target)))}</div></section>
        <div id="expertEstimate">${cbam.estimate ? customerEstimate(cbam, snapshot, false, facilities, "") : '<section class="panel"><p class="workbench-quiet">最新快照还没有内部测算。</p></section>'}</div>
        <div id="expertFactorsAnchor">${expertFactors(d, cbam)}</div>
        ${d.monitoringPlan?.latest?.status === "SIGNED" ? `<details class="expert-fold"><summary>监测计划 · 第 ${safe(d.monitoringPlan.latest.revision || "")} 版已由客户签收（点开查看全文）</summary>${expertPlan(d)}</details>` : expertPlan(d)}
        ${expertVerification(d, cbam, facilities)}
        <section class="panel expert-panel expert-decision"><div class="panel-head"><div><h2>复核结论</h2><small>签字后交付包可下载；退回时写明意见，客户可见。</small></div>${cbam.review?.current ? `<span class="status-chip ${cbam.review.decision === "APPROVED" ? "" : "warn"}">${cbam.review.decision === "APPROVED" ? "本版已签字" : "本版已退回"}</span>` : ""}</div>
          ${history ? `<ul class="expert-history">${history}</ul>` : ""}
          ${cbam.review?.current && cbam.review.decision === "APPROVED" ? `<div class="action-bar"><button class="button button--secondary" type="button" data-expert-deliverable="${safe(d.projectId)}">下载交付包（Excel）</button></div>` : ""}
          ${canDecide && unsigned.length ? `<p class="estimate-review is-warn">${unsigned.length} 项产品没有算出数值（${unsigned.map((item) => safe(item.name)).join("、")}），不能签字。请先确定排放因子，或写明意见退回给客户。</p>` : ""}
          ${canDecide ? `<form class="expert-review-form" data-expert-review="${safe(d.projectId)}" data-snapshot="${safe(snapshot.id)}" data-sha="${safe(cbam.estimate.sha256)}">
            <label>复核意见（退回时必填，客户可见）<textarea name="comment" rows="3" maxlength="2000"></textarea></label>
            <div class="action-bar">${unsigned.length ? "" : '<button class="button button--primary" type="button" data-expert-decision="APPROVED">复核通过并签字</button>'}<button class="button button--secondary" type="button" data-expert-decision="RETURNED">退回给客户</button></div>
            <p class="expert-review-feedback" role="status"></p></form>` : (cbam.review?.current ? "" : '<p class="workbench-quiet">客户锁定快照并完成测算后，在这里签字或退回。</p>')}</section>`;
    }
    const title = d ? `${d.tenantName} · ${d.year} 年度` : "指派给我的项目";
    $("#main").innerHTML = `<div data-template="T1" class="expert-workbench">${pageHeader("CBAM 复核 · 制备专家", title, `<div class="head-actions">${switcher}</div>`)}
      <p class="expert-note">${due ? `待你处理 ${due} 项。` : "目前没有待你处理的项目。"}只显示指派给你的项目；你的结论记在客户项目里，客户可见。</p>
      ${projects.length > 0 ? `<section class="expert-queue ds-card" aria-label="判断队列"><header class="ds-card__head"><h2>判断队列</h2><span>指派给你的全部项目 · 最急的在前</span></header>
        <ul class="cbam-work__list">${projects.map((item) => { const urgent = ["FINDINGS", "FACTORS", "REVIEW", "PLAN", "PLAN_REVISE"].includes(item.attention); return `<li><button type="button" class="cbam-work__row${item.projectId === expertReview.selected ? " is-current" : ""}" data-expert-open="${safe(item.projectId)}">
          <span class="cbam-work__row-copy"><strong>${safe(item.tenantName)} · ${safe(item.year)} 年度</strong><small>${safe(item.attentionLabel || "")}</small></span>
          ${statusChip(urgent ? "待你处理" : item.attention === "DONE" ? "已签字" : "等待客户", urgent ? "warn" : item.attention === "DONE" ? "" : "locked")}<span class="cbam-work__go">${item.projectId === expertReview.selected ? "当前" : "打开 →"}</span></button></li>`; }).join("")}</ul></section>` : ""}
      ${body}</div>`;
  }
  document.addEventListener("click", async (event) => {
    const open = event.target.closest("[data-expert-open]");
    if (open && open.dataset.expertOpen !== expertReview.selected) { expertReview.selected = open.dataset.expertOpen; await loadExpertReview(open.dataset.expertOpen); }
  });
  document.addEventListener("change", async (event) => {
    const select = event.target.closest("[data-expert-switch]");
    if (select) { expertReview.selected = select.value; await loadExpertReview(select.value); }
  });
  const expertSubmit = async (form, body, question) => {
    const feedback = form.querySelector(".expert-review-feedback") || form.querySelector(".scope-candidate__feedback");
    if (question && !window.confirm(question)) return;
    try { form.querySelectorAll("button").forEach((item) => { item.disabled = true; }); await expertApi("", { method: "PATCH", body: JSON.stringify(body) }); await loadExpertReview(); }
    catch (error) { if (feedback) feedback.textContent = error.message; form.querySelectorAll("button").forEach((item) => { item.disabled = false; }); }
  };
  document.addEventListener("submit", (event) => {
    const comment = event.target.closest("[data-plan-comment-expert]");
    if (comment) { event.preventDefault(); void expertSubmit(comment, { operation: "comment_plan", projectId: comment.dataset.planCommentExpert, section: "全文", text: comment.elements.text.value.trim() }); }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target.closest(".expert-verify-open, .expert-finding-add, .expert-verify-close, .expert-factor");
    if (!form) return;
    event.preventDefault();
    const projectId = form.dataset.project;
    const field = (name) => form.elements[name].value.trim();
    if (form.matches(".expert-factor")) void expertSubmit(form, { operation: "approve_fuel_factor", projectId, dataItemCode: form.dataset.item, ncv: field("ncv"), ef: field("ef"), source: field("source") },
      "以你的名义确定这一排放因子？之后客户须重新锁定快照并测算。");
    if (form.matches(".expert-verify-open")) void expertSubmit(form, { operation: "open_verification", projectId, verifier: field("verifier") }, "发起第三方核查？之后客户可以看到核查发现并回复。");
    if (form.matches(".expert-finding-add")) void expertSubmit(form, { operation: "add_finding", projectId, ref: field("ref"), severity: field("severity"), bindingId: field("bindingId") || null, text: field("text") });
    if (form.matches(".expert-verify-close")) void expertSubmit(form, { operation: "close_verification", projectId, conclusion: field("conclusion"), reportRef: field("reportRef"), reportDate: field("reportDate") }, "记录核查结论并结束本次核查？结束后不能再录入发现。");
  });
  document.addEventListener("click", async (event) => {
    const planButton = event.target.closest("[data-plan-draft], [data-plan-publish], [data-plan-save]");
    if (planButton) {
      const box = planButton.closest(".expert-plan");
      if (planButton.dataset.planDraft) return void expertSubmit(box, { operation: "draft_plan", projectId: planButton.dataset.planDraft });
      // Every edited row is saved, not only the one clicked: a re-render must not drop typed values.
      const projectId = planButton.dataset.planPublish || planButton.dataset.planSave;
      const value = (row, name) => row.querySelector(`[name="${name}"]`)?.value ?? "";
      const edited = [...box.querySelectorAll("[data-plan-item]")].filter((row) => {
        const before = JSON.parse(row.dataset.original || "{}");
        return ["method", "frequency", "owner", "note"].some((name) => value(row, name) !== (before[name] ?? ""));
      });
      const saveEdited = async () => {
        for (const row of edited) await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "update_plan_item", projectId, key: row.dataset.planItem,
          method: value(row, "method"), frequency: value(row, "frequency"), owner: value(row, "owner"), note: value(row, "note") }) });
      };
      if (planButton.dataset.planPublish) {
        // Items without an owner are named before publishing; nobody is then asked for them.
        const ownerless = [...box.querySelectorAll("[data-plan-item]")].filter((row) => !value(row, "owner").trim()).map((row) => row.cells[1]?.innerText.split("\n")[0].trim()).filter(Boolean);
        const warning = ownerless.length ? `有 ${ownerless.length} 项没有负责人（${ownerless.slice(0, 3).join("、")}${ownerless.length > 3 ? "等" : ""}），客户签收后不知道该由谁提供。` : "";
        if (!window.confirm(`${warning}把这一版监测计划发布给客户签收？发布后内容不能再改，修改需起草新版本。`)) return;
        try { await saveEdited(); } catch (error) { toast(error.message); return; }
        return void expertSubmit(box, { operation: "publish_plan", projectId });
      }
      try { planButton.disabled = true; await saveEdited(); await loadExpertReview(); toast(edited.length ? `已保存 ${edited.length} 行修改。` : "没有需要保存的修改。"); }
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
    const deliverable = event.target.closest("[data-expert-deliverable]");
    if (deliverable) {
      try { await window.LuminoDownloadFile(`/api/portal-workspace?as=expert&export=deliverable&projectId=${encodeURIComponent(deliverable.dataset.expertDeliverable)}`,
        LuminoAuthStore.getItem("lumino-staff-session-token") || "", "CBAM交付包.xlsx"); } catch (error) { toast(error.message); }
      return;
    }
    const pick = event.target.closest("[data-expert-project]");
    if (pick) { expertReview.selected = pick.dataset.expertProject; await loadExpertReview(pick.dataset.expertProject); return; }
    const jump = event.target.closest("[data-expert-jump]");
    if (jump) { const target = document.querySelector(jump.dataset.expertJump); if (target) { if (target.closest("details")) target.closest("details").open = true; target.scrollIntoView({ behavior: "smooth", block: "start" }); } return; }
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
    if (!window.confirm(decision === "APPROVED" ? "以你的名义对这一版测算复核通过并签字？" : "以你的名义把这一版测算退回给客户？")) return;
    try {
      form.querySelectorAll("button").forEach((item) => { item.disabled = true; });
      await expertApi("", { method: "PATCH", body: JSON.stringify({ operation: "review_estimate", projectId: form.dataset.expertReview, snapshotId: form.dataset.snapshot,
        estimateSha256: form.dataset.sha, decision, comment: comment || null }) });
      await loadExpertReview();
    } catch (error) {
      feedback.textContent = error.code === "CONFLICT" ? "客户已更新快照或测算，或这一版已有结论，请刷新。" : error.message;
      form.querySelectorAll("button").forEach((item) => { item.disabled = false; });
    }
  });

  function renderExpert() {
    if (state.page === "cbam-reviews") return renderExpertReviews();
    if (state.page !== "queue") return renderStaffSecondary("expert");
    $("#main").innerHTML = `
      <div data-template="T1">
      ${pageHeader("工作队列 · 制备专家", "今天最重要：确认钢坯前体来源", '<p class="head-note">按计算影响、截止日期和置信度排序。任何修改都保留理由、规则版本与重算记录。</p>')}
      <div class="metric-line"><div><span>待判断</span><strong>12</strong><small>项</small></div><div><span>阻塞核算</span><strong>5</strong><small>项</small></div><div><span>本周到期</span><strong>7</strong><small>项</small></div><div><span>待独立复核</span><strong>3</strong><small>项</small></div></div>
      <div class="staff-layout">
        <section class="panel"><div class="panel-head"><h2>案件队列</h2><button class="text-button" type="button" data-drawer="record-detail" data-drawer-label="判断队列筛选">筛选 ▾</button></div><div class="case-list">
          <button class="case-item active" type="button" data-drawer="record-detail" data-drawer-label="确认钢坯前体来源" data-drawer-object="华星钢铁 · 2026 Q3" data-drawer-status="阻塞正式核算" data-drawer-action="进入案件工作台"><span><strong>华星钢铁 · 2026 Q3</strong><em>高影响</em></span><p>确认钢坯前体来源</p><small>阻塞正式核算 · 今天</small></button>
          <button class="case-item" type="button" data-drawer="record-detail" data-drawer-label="分配方法与产量口径" data-drawer-object="远航铝业 · 2026" data-drawer-status="Finding #24"><span><strong>远航铝业 · 2026</strong><em>核查中</em></span><p>分配方法与产量口径不一致</p><small>Finding #24 · 4 小时后</small></button>
          <button class="case-item" type="button" data-drawer="record-detail" data-drawer-label="CN Code 候选冲突" data-drawer-object="新锐紧固件 · 2027"><span><strong>新锐紧固件 · 2027</strong></span><p>CN Code 候选存在冲突</p><small>需查看产品说明 · 明天</small></button>
          <button class="case-item" type="button" data-drawer="record-detail" data-drawer-label="供应商排放数据边界" data-drawer-object="北辰化工 · 2027"><span><strong>北辰化工 · 2027</strong></span><p>供应商排放数据边界不完整</p><small>证据已上传 · 周五</small></button>
        </div></section>
        <section class="panel case-detail"><div class="case-meta"><span class="status-chip warn">阻塞核算</span><span class="status-chip">置信度 71%</span></div><h2>钢坯是自产，还是外购前体？</h2><p>客户原话：“一部分从集团北方厂调过来，一部分从本地供应商买。”Agent 判断不能用单一答案覆盖全部批次。</p>
          <div class="comparison"><article><small>Agent Proposal</small><strong>按采购台账将 63% 标记为外购，37% 标记为集团内部供应。</strong></article><article><small>Canonical Data</small><strong>尚未确认 · 当前年度核算被阻塞</strong></article></div>
          <div class="evidence-box"><h3>依据与版本</h3><p>采购台账_2026_Q3.xlsx · Sheet 供应商明细；生产说明_v2.pdf；Rulepack EU-CBAM-2026.3。Q3 新增“北方特钢”来源。</p></div>
          <div class="action-bar"><button class="button button--primary" type="button" data-staff-action="接受并拆分来源">接受并拆分来源</button><button class="button button--secondary" type="button" data-staff-action="修改 Agent 建议">修改建议</button><button class="button button--secondary" type="button" data-staff-action="退回客户确认并说明所需业务事实">退回客户确认</button></div>
        </section>
      </div>
      </div>`;
  }

  // Lumino operations: every customer and annual project, where it stands and who it waits
  // on, opening a new customer with a one-time setup link, and the expert for each project.
  const opsView = { data: null, error: "", link: null, prefill: null, token: null };
  async function opsApi(init = {}, query = "") {
    const token = LuminoAuthStore.getItem("lumino-staff-session-token") || "";
    const response = await fetch(`/api/portal-workspace?as=ops${query}`, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.ok === false) throw Object.assign(new Error(body.error?.message || "请求失败"), { code: body.error?.code });
    return body.data;
  }
  const opsError = (error, meanings) => meanings[error.code] || error.message;
  async function loadOpsCustomers() {
    const token = opsView.token;
    try {
      const data = await opsApi();
      if (opsView.token !== token) return;
      opsView.data = data; opsView.error = "";
    } catch (error) {
      if (opsView.token !== token) return;
      opsView.error = error.code === "AUTH_REQUIRED" ? "请用 Lumino 运营账号登录。" : error.message;
    }
    if (state.page === "customers") renderOpsCustomers();
  }
  const opsSetupUrl = (token) => `${window.location.origin}${window.location.pathname}?setup=${encodeURIComponent(token)}`;
  function renderOpsCustomers() {
    const token = LuminoAuthStore.getItem("lumino-staff-session-token") || "";
    if (opsView.token !== token) {
      opsView.token = token;
      opsView.data = null;
      opsView.error = "";
    }
    const d = opsView.data;
    if (!d) {
      $("#main").innerHTML = `${pageHeader("客户与项目", "客户与项目")}<p class="muted">${safe(opsView.error || "正在读取…")}</p>`;
      if (!opsView.error) void loadOpsCustomers();
      return;
    }
    const experts = d.experts || [];
    const activeExperts = experts.filter((item) => item.active);
    const rows = d.customers.flatMap((customer) => customer.projects.length ? customer.projects.map((project) => ({ customer, project })) : [{ customer, project: null }]);
    // What needs a hand first: no expert, then the longest quiet, then by name.
    const weight = ({ project }) => !project ? 1 : !project.experts.length ? 0 : project.stage === "DONE" ? 3 : 2;
    rows.sort((a, b) => weight(a) - weight(b) || (b.project?.idleDays ?? 0) - (a.project?.idleDays ?? 0) || a.customer.name.localeCompare(b.customer.name, "zh-CN"));
    const open = rows.filter((row) => row.project && row.project.stage !== "DONE");
    const quiet = open.filter((row) => (row.project.idleDays ?? 0) >= 7).length;
    const unassigned = open.filter((row) => !row.project.experts.length).length;
    const expertSelect = (project) => {
      const current = project.experts[0]?.userId || "";
      const gone = project.experts.filter((item) => !activeExperts.some((expert) => expert.userId === item.userId));
      return `<select data-ops-expert="${safe(project.projectId)}" aria-label="指派专家"><option value="">未指派</option>${gone.map((item) => `<option value="${safe(item.userId)}" selected>${safe(item.name)}（已停用）</option>`).join("")}
        ${activeExperts.map((item) => `<option value="${safe(item.userId)}" ${item.userId === current ? "selected" : ""}>${safe(item.name)}</option>`).join("")}</select>`;
    };
    const adminCell = (customer) => {
      const pending = customer.admins.filter((item) => item.pending && item.active);
      return pending.length ? pending.map((item) => `<small class="account-pending">管理员 ${safe(item.name)} 未设置密码 · <button class="text-button" type="button" data-ops-admin-link="${safe(item.userId)}" data-tenant="${safe(customer.tenantId)}" data-email="${safe(item.email)}">生成新链接</button></small>`).join("")
        : `<small>${safe(customer.memberCount)} 位成员</small>`;
    };
    const tableRows = rows.map(({ customer, project }) => `<tr class="shared-row">
      <td data-label="企业"><strong>${safe(customer.name)}</strong>${adminCell(customer)}${customer.leadId ? `<small>来自线索 ${safe(customer.leadId)}</small>` : ""}<button class="text-button ops-view-link" type="button" data-ops-view-tenant="${safe(customer.tenantId)}">只读查看 →</button></td>
      <td data-label="年度">${project ? safe(project.year) : "—"}</td>
      <td data-label="阶段">${project ? `<strong>${safe((window.LuminoCbamProgress?.PHASES || []).find((phase) => phase.stages.includes(project.stageId))?.title || "已完成")}</strong><small>${safe(project.stageId)} ${safe(project.stageTitle)}</small>${project.waitingOn && project.waitingOn !== "—" ? `<small>等${safe(project.waitingOn)}</small>` : ""}` : "<small>客户尚未创建年度项目</small>"}</td>
      <td data-label="专家">${project ? expertSelect(project) : "—"}</td>
      <td data-label="最近动静">${project?.lastActivity ? `${project.idleDays === 0 ? "今天" : `${safe(project.idleDays)} 天前`}${project.idleDays >= 7 && project.stage !== "DONE" ? ` ${statusChip("停滞", "warn")}` : ""}` : "—"}</td></tr>`).join("");
    const link = opsView.link ? `<div class="member-link" role="status"><strong>${safe(opsView.link.title)}</strong><p>把链接发给 ${safe(opsView.link.email)}。只能用一次，${safe(new Date(opsView.link.expiresAt).toLocaleString("zh-CN", { hour12: false }))} 前有效；系统不会代发邮件。</p>
      <div class="member-link__row"><input readonly value="${safe(opsSetupUrl(opsView.link.token))}" aria-label="设置密码链接" data-ops-link-input><button class="button button--secondary button--sm" type="button" data-ops-copy>复制链接</button></div></div>` : "";
    const expertRows = experts.map((item) => `<li><span>${safe(item.name)} · ${safe(item.email)}</span>${statusChip(item.active ? "在用" : "已停用", item.active ? "ok" : "muted")}
      ${d.canManageStaff ? `<button class="text-button" type="button" data-ops-staff="${safe(item.userId)}" data-active="${item.active ? "0" : "1"}" data-name="${safe(item.name)}">${item.active ? "停用账号" : "恢复"}</button>` : ""}</li>`).join("");
    $("#main").innerHTML = `<div class="list-page-shell" data-template="T2">
      ${pageHeader("LUMINO 运营", "客户与项目", '<p class="head-note">阶段按客户已保存的内容推算；详细进度以客户页面为准。</p>')}
      <div class="metric-line"><div><span>客户</span><strong>${safe(d.customers.length)}</strong><small>家</small></div><div><span>进行中项目</span><strong>${safe(open.length)}</strong><small>个</small></div>
        <div><span>未指派专家</span><strong>${safe(unassigned)}</strong><small>个</small></div><div><span>7 天无动静</span><strong>${safe(quiet)}</strong><small>个</small></div></div>
      ${link}
      <section class="ds-table shared-list account-list" aria-label="客户与项目"><table><thead><tr><th>企业</th><th>年度</th><th>阶段</th><th>专家</th><th>最近动静</th></tr></thead>
        <tbody>${tableRows || `<tr class="shared-empty-row"><td colspan="5">还没有客户。在下面开通第一家。</td></tr>`}</tbody></table></section>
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
    const select = event.target.closest("[data-ops-expert]");
    if (!select) return;
    const name = select.selectedOptions[0]?.textContent || "";
    if (!select.value && !window.confirm("撤销这个项目的专家？撤销后该专家看不到此项目。")) return renderOpsCustomers();
    select.disabled = true;
    try {
      await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "set_project_expert", projectId: select.dataset.opsExpert, expertUserId: select.value || null }) });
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
  const STAFF_ROLE_LABELS = { admin: "管理员", ops: "运营", expert: "CBAM 专家", sales: "商务" };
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
        <td><button class="admin-switch${row.agentEnabled ? " is-on" : ""}" type="button" role="switch" aria-checked="${row.agentEnabled}" data-tenant-agent="${safe(row.tenantId)}" data-on="${row.agentEnabled ? "1" : "0"}" data-name="${safe(row.name)}"${row.suspended ? " disabled" : ""}><span></span>${row.agentEnabled ? "已开启" : "关闭"}</button></td>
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
    const agent = event.target.closest("[data-tenant-agent]");
    if (agent) {
      const on = agent.dataset.on !== "1";
      if (!window.confirm(on ? `为 ${agent.dataset.name} 开启 Agent？开启后会把该企业上传的资料文字发给模型服务商读取。请确认已取得客户同意、模型数据条款已确认。` : `关闭 ${agent.dataset.name} 的 Agent？之后的资料需要手工录入数值。`)) return;
      try { await opsApi({ method: "PATCH", body: JSON.stringify({ operation: "set_tenant_agent", tenantId: agent.dataset.tenantAgent, enabled: on }) }); adminView.tenants = null; await loadAdminTenants(); }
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
    "portal.cbam.fuel_factor.approve": "确定排放因子", "portal.cbam.deliverable.approve": "批准交付包", "portal.cbam.deliverable.dispatch": "记录发给进口商", "portal.cbam.deliverable.download": "下载交付包",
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
      <p class="support-note">以只读方式查看客户看到的进度与资料状态，不能修改；本次查看已记录在该企业的操作日志里。${d.tenant.suspended ? " 该企业已停用。" : ""} Agent 读资料：${d.tenant.agentEnabled ? "已开启" : "关闭"}。</p>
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
        <td>${item.status === "FAILED" ? `<button class="text-button" type="button" data-retry-job="${safe(item.jobId)}" data-stage="${safe(item.key)}">重试</button>` : '<small class="muted">由客户补录或重传</small>'}</td></tr>`).join("") : "";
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
    if (state.page === "customers") return renderOpsCustomers();
    if (!state.demoWorkspace && state.page === "admin-staff") return renderAdminStaff();
    if (!state.demoWorkspace && state.page === "admin-tenants") return renderAdminTenants();
    if (!state.demoWorkspace && state.page === "admin-audit") return renderAdminAudit();
    if (!state.demoWorkspace && state.page === "admin-system") return renderAdminSystem();
    if (!state.demoWorkspace && state.page === "customer-view") return renderCustomerView();
    if (!state.demoWorkspace && !["leads", "knowledge"].includes(state.page)) { state.page = "customers"; return renderOpsCustomers(); }
    if (state.page === "leads") return renderLeadsInbox();
    if (state.page === "knowledge") return renderKnowledgeInbox();
    if (state.page === "workflow-governance") return renderWorkflowGovernance();
    if (state.page !== "portfolio") return renderStaffSecondary("ops");
    $("#main").innerHTML = `
      ${pageHeader("OPERATIONS PORTFOLIO", "本周有 8 个项目需要干预。", '<p class="head-note">这里显示节奏、责任人和阻塞类别，不默认展示客户 BOM、账单全文或供应商价格。</p>')}
      <div class="metric-line"><div><span>数据采集</span><strong>18</strong><small>项目</small></div><div><span>内部复核</span><strong>7</strong><small>项目</small></div><div><span>核查中</span><strong>5</strong><small>项目</small></div><div><span>SLA 风险</span><strong>8</strong><small>项目</small></div></div>
      <div class="callout"><strong>建议动作：</strong> 两名专家本周负载超过 90%。将 3 个低复杂度 CN Code 复核任务转派给备用专家，可恢复 2 个项目的交付日期。</div>
      <section class="panel wide-panel"><div class="panel-head"><h2>项目组合</h2><button class="text-button" type="button" data-staff-action="生成仅含项目状态、SLA 与责任人的进度摘要">导出进度摘要</button></div><table class="data-table"><thead><tr><th>客户 / 年度</th><th>阶段</th><th>准备度</th><th>主要阻塞</th><th>负责人</th><th>SLA</th></tr></thead><tbody>
        <tr><td><strong>华星钢铁</strong><small>2026 · Q3</small></td><td><span class="status-chip">数据采集</span></td><td class="bar-cell">68%<span class="mini-bar"><i style="width:68%"></i></span></td><td>供应商来源待确认</td><td>王晨</td><td>2 天</td></tr>
        <tr><td><strong>远航铝业</strong><small>2026</small></td><td><span class="status-chip warn">核查整改</span></td><td class="bar-cell">88%<span class="mini-bar"><i style="width:88%"></i></span></td><td>Finding #24</td><td>李明</td><td><strong class="text-danger">今天</strong></td></tr>
        <tr><td><strong>新锐紧固件</strong><small>2027</small></td><td><span class="status-chip">范围确认</span></td><td class="bar-cell">31%<span class="mini-bar"><i style="width:31%"></i></span></td><td>CN Code 待专家判断</td><td>王晨</td><td>4 天</td></tr>
        <tr><td><strong>北辰化工</strong><small>2027</small></td><td><span class="status-chip warn">采集延期</span></td><td class="bar-cell">48%<span class="mini-bar"><i style="width:48%"></i></span></td><td>外部供应商未回复</td><td>周敏</td><td><strong class="text-danger">逾期 1 天</strong></td></tr>
      </tbody></table></section>`;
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
    if (state.demoWorkspace || state.role !== "ops") return "";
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
              ? `<button class="button button--primary" type="button" data-lead-open-customer="${safe(selected.id)}" ${selected.email ? "" : 'disabled title="线索没有邮箱，先联系客户补充"'}>开通为客户</button>` : ""}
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
    if (!state.demoWorkspace && state.page !== "knowledge") state.page = "leads";
    if (state.page === "leads") return renderLeadsInbox();
    if (state.page === "knowledge") return renderKnowledgeInbox();
    return renderStaffSecondary("sales");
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

  function renderStaffSecondary(role) {
    if (role === "expert" && state.page === "case-workspace") {
      $("#main").innerHTML = `${pageHeader("AUTHORIZED CASE WORKSPACE", "华星钢铁 · 2026 Q3", statusChip("WP-CALC-026 · 已分派"))}
        <div class="privacy-band"><strong>授权边界</strong><span>SO-2026-018 · 2 座设施 · 4 个产品 · 有效至 2027-03-31。合同价格、回款与商务备注不可见。</span></div>
        <section class="case-ledger"><div><small>服务订单</small><strong>SO-2026-018</strong><span>年度全流程服务</span></div><div><small>工作包</small><strong>WP-CALC-026</strong><span>计算与报告制备</span></div><div><small>当前规则</small><strong>EU-CBAM-2026.3</strong><span>Report Schema 3.2</span></div><div><small>专业 SLA</small><strong>余 1 天 6 小时</strong><span>运营：林晓</span></div></section>
        <div class="content-split case-workspace"><section class="panel"><div class="panel-head"><div><h2>对象与证据关系</h2><span>同一事实，不同视图</span></div><button class="text-button" type="button" data-staff-action="已打开证据定位器">查看原件</button></div><div class="relationship-map"><div><small>产品</small><strong>热轧非合金钢卷</strong><span>CN 7208 · 已确认</span></div><i>→</i><div><small>生产配置</small><strong>上海一厂 · 外购钢坯</strong><span>43% 年度产量</span></div><i>→</i><div><small>前体</small><strong>北方特钢钢坯</strong><span>Communication Form 待补</span></div></div><div class="comparison"><article><small>客户业务回答</small><strong>“集团北方厂和本地供应商都有，需要按采购批次区分。”</strong></article><article><small>Canonical Data</small><strong>63% 外购 / 37% 集团内部供应 · 待复核</strong></article></div></section><aside class="panel"><div class="panel-head"><h2>计算与修订</h2></div><ol class="compact-checklist"><li><span>04</span><div><strong>Calculation Run 04</strong><small>当前认可 · 2026-10-08</small></div></li><li><span>03</span><div><strong>Run 03</strong><small>供应商映射调整后失效</small></div></li><li><span>!</span><div><strong>1 个开放 Finding</strong><small>供应商边界说明不完整</small></div></li></ol><div class="action-bar"><button class="button button--primary" type="button" data-staff-action="已创建带理由的重算请求">发起重算</button><button class="button button--secondary" type="button" data-page="findings">查看 Finding</button></div></aside></div>`;
      return;
    }
    if (role === "expert" && state.page === "findings") {
      $("#main").innerHTML = `${pageHeader("EXPERT FINDINGS", "Findings", '<p class="head-note">Finding 只能在证据、规则或具名风险接受满足条件后关闭，Agent 无权自行关闭。</p>')}
        <div class="metric-line"><div><span>开放</span><strong>7</strong></div><div><span>客户响应中</span><strong>4</strong></div><div><span>等待重算</span><strong>2</strong></div><div><span>逾期</span><strong>1</strong></div></div>
        <section class="panel wide-panel"><div class="panel-head"><h2>跨项目发现</h2><button class="text-button" type="button">严重性 ▾</button></div><table class="data-table"><thead><tr><th>Finding</th><th>客户 / 年度</th><th>影响</th><th>负责人</th><th>状态</th><th>下一步</th></tr></thead><tbody>
          <tr><td><strong>PRE-004</strong><small>供应商排放数据缺失</small></td><td>华星钢铁 · 2026 Q3</td><td>37% 总排放</td><td>王晨</td><td><span class="record-state warn">已响应</span></td><td><button class="text-button" type="button" data-staff-action="已发起证据复核">复核证据</button></td></tr>
          <tr><td><strong>VER-018</strong><small>月度电耗异常</small></td><td>远航铝业 · 2026</td><td>核查结论</td><td>李明</td><td><span class="record-state warn">待客户</span></td><td>今天到期</td></tr>
          <tr><td><strong>CLS-009</strong><small>CN Code 候选冲突</small></td><td>新锐紧固件 · 2027</td><td>适用范围</td><td>王晨</td><td><span class="record-state">专家判断</span></td><td>查看产品说明</td></tr>
          <tr><td><strong>ENE-012</strong><small>账单未关联设施</small></td><td>华星钢铁 · 2026 Q3</td><td>间接排放</td><td>周岚</td><td><span class="record-state">非阻塞</span></td><td>客户确认</td></tr>
        </tbody></table></section>`;
      return;
    }
    if (role === "reviewer" && state.page === "review") {
      const pcfCase = workflowEngine.get("PCF-2026-001");
      const pcfReport = workflowEngine.get("PCF-RPT-2026-001-R1");
      if (pcfCase?.status === "EXPERT_REVIEW") {
        $("#main").innerHTML = reviewSuiteShell({
          meta: "INDEPENDENT PCF REVIEW",
          title: "复核与锁定",
          aside: statusChip("1 个 PCF 待复核", "warn"),
          note: "客户已确认业务事实，计算引擎已生成可重现草稿；只有独立复核员可以批准并锁定本报告版本。",
          queueTitle: "待复核交付件",
          queueMeta: '<span class="record-state warn">优先</span>',
          queueItems: `
            <div class="stack-row active"><span>华星钢铁 · 产品碳足迹</span><strong>热轧非合金钢卷 PCF 报告</strong><small>${safe(pcfReport?.id || "PCF-RPT-2026-001-R1")} · ${safe(pcfReport ? workflowStateLabel(pcfReport.status) : "草稿待生成")}</small></div>
            <div class="stack-row"><span>华星钢铁 · 2026 Q3</span><strong>CBAM 数据包 Rev 2</strong><small>制备：王晨 · 常规队列</small></div>`,
          decisionKicker: "PCF REPORT · REV 1 DRAFT",
          decisionTitle: "热轧非合金钢卷产品碳足迹报告",
          decisionLead: "计算运行 ARUN-PCF-001 已固定输入快照；批准后将锁定报告与 SNAP-PCF-HRC-01，不再静默替换输入版本。",
          decisionPoints: `
            <li><span>✓</span><div><strong>目标、功能单位与边界一致</strong><small>从摇篮到大门 · 1 吨产品</small></div></li>
            <li><span>✓</span><div><strong>证据与服务绑定可追溯</strong><small>企业资产确认与 PCF 使用确认相互独立</small></div></li>
            <li><span>✓</span><div><strong>确定性计算可重现</strong><small>ARUN-PCF-001 · CN-EF-2026.1</small></div></li>
            <li><span>4</span><div><strong>复核限制、不确定性与版本声明</strong><small>由当前独立复核员具名完成</small></div></li>`,
          approveLabel: "批准并锁定 Rev 1",
          approveAttrs: 'data-action="pcf-complete-review"',
          secondaryLabel: "查看报告草稿",
          secondaryAttrs: 'data-drawer="pcf-report-preview"',
        });
        return;
      }
      $("#main").innerHTML = reviewSuiteShell({
        meta: "INDEPENDENT REVIEW",
        title: "复核与锁定",
        aside: statusChip("3 个待复核", "warn"),
        note: "你不能批准自己制备的最终交付件。下列项目已自动排除制单人与复核人相同的情况。",
        queueTitle: "待复核交付件",
        queueMeta: '<button class="text-button" type="button" data-drawer="record-detail" data-drawer-label="复核队列排序">按风险排序</button>',
        queueItems: `
          <button type="button" class="stack-row active" data-drawer="record-detail" data-drawer-label="Q3 计算与数据包 Rev 2" data-drawer-object="华星钢铁 · 2026 Q3" data-drawer-status="待独立复核"><span>华星钢铁 · 2026 Q3</span><strong>Q3 计算与数据包 Rev 2</strong><small>制备：王晨 · 与当前复核人不同</small></button>
          <button type="button" class="stack-row" data-drawer="record-detail" data-drawer-label="排放报告 Amendment 2" data-drawer-object="远航铝业 · 2026"><span>远航铝业 · 2026</span><strong>排放报告 Amendment 2</strong><small>制备：李明 · 1 小时前</small></button>
          <button type="button" class="stack-row" data-drawer="record-detail" data-drawer-label="Calculation Run 08" data-drawer-object="北辰化工 · 2027"><span>北辰化工 · 2027</span><strong>Calculation Run 08</strong><small>制备：周敏 · 昨天</small></button>`,
        decisionKicker: "QUARTERLY PACKAGE · REV 2",
        decisionTitle: "华星钢铁 2026 Q3 数据包",
        decisionLead: "22 项要素中 21 项已通过结构校验；1 项采用具名风险接受。",
        decisionPoints: `
          <li><span>✓</span><div><strong>范围与工艺一致</strong><small>4 个产品、2 个设施均有确认关系</small></div></li>
          <li><span>✓</span><div><strong>证据血缘完整</strong><small>42 条事实可回溯至 28 份材料</small></div></li>
          <li><span>!</span><div><strong>供应商数据仍使用默认值</strong><small>客户已批准保守路径，Finding 保持开放</small></div></li>`,
        approveLabel: "复核通过",
        approveAttrs: 'data-action="cbam-review-calculation"',
        rejectLabel: "退回修改",
        rejectAttrs: 'data-staff-action="退回复核件并要求制备人修改"',
      });
      return;
    }
    if (role === "ops" && state.page === "engagements") {
      $("#main").innerHTML = `${pageHeader("SERVICE ORDER DELIVERY", "订单履约", statusChip("3 个需要运营动作", "warn"))}
        <div class="privacy-band"><strong>运营可见范围</strong><span>可管理服务范围、SLA、团队与交接；不展示合同价格、客户 BOM、供应商价格或原始凭证正文。</span></div>
        <section class="panel wide-panel"><div class="panel-head"><div><h2>履约中的服务订单</h2><span>合同签署后由商务正式移交</span></div><button class="text-button" type="button">服务负责人 ▾</button></div><table class="data-table"><thead><tr><th>服务订单</th><th>客户 / 年度</th><th>购买范围</th><th>团队</th><th>SLA / 健康度</th><th>运营动作</th></tr></thead><tbody><tr><td><strong>SO-2026-018</strong><small>年度全流程</small></td><td>华星钢铁 · 2026 Q3</td><td>2 设施 · 4 产品 · 3 进口商</td><td>林晓 / 王晨 / 李娜</td><td><span class="record-state ok">正常</span><small>下次交付 10 月 18 日</small></td><td><button class="text-button" type="button" data-staff-action="已打开华星钢铁履约详情">管理履约</button></td></tr><tr><td><strong>SO-2026-011</strong><small>核查支持</small></td><td>远航铝业 · 2026</td><td>1 设施 · 2 产品</td><td>孙宁 / 李明</td><td><span class="record-state warn">Finding 逾期</span></td><td><button class="text-button" type="button" data-staff-action="已创建运营升级单">创建升级单</button></td></tr><tr><td><strong>SO-2027-022</strong><small>首年建档</small></td><td>北辰化工 · 2027</td><td>范围待客户确认</td><td>待分配专家</td><td><span class="record-state warn">待启动</span></td><td><button class="text-button" type="button" data-staff-action="已进入项目启动与人员分派">启动项目</button></td></tr></tbody></table></section>`;
      return;
    }
    if (role === "ops" && state.page === "handoffs") {
      $("#main").innerHTML = `${pageHeader("CONTROLLED HANDOFFS", "交接中心", statusChip("2 项等待接收", "warn"))}
        <section class="handoff-flow" aria-label="标准交接链"><span class="done">商务</span><i>→</i><span class="current">运营</span><i>→</i><span>制备专家</span><i>→</i><span>独立复核</span><i>→</i><span>客户审批</span></section>
        <section class="panel wide-panel"><div class="panel-head"><div><h2>待处理交接</h2><span>每次交接都有范围、资料、完成条件和接收确认</span></div></div><table class="data-table"><thead><tr><th>交接单</th><th>从 / 到</th><th>服务订单</th><th>交接内容</th><th>完成条件</th><th>状态</th></tr></thead><tbody><tr><td><strong>HO-2027-043</strong><small>今天 09:20</small></td><td>商务 → 运营</td><td>SO-2027-022</td><td>已签合同、客户联系人、首年建档范围</td><td>运营确认团队与启动日</td><td><button class="button button--primary" type="button" data-staff-action="已接收交接并启动 SLA">接收</button></td></tr><tr><td><strong>HO-2026-041</strong><small>昨天</small></td><td>专家 → 客户</td><td>SO-2026-018</td><td>供应商默认值风险路径</td><td>客户审批人具名决定</td><td><span class="record-state warn">等待客户</span></td></tr></tbody></table></section>`;
      return;
    }
    if (role === "ops" && state.page === "sla") {
      $("#main").innerHTML = `${pageHeader("SERVICE LEVEL CONTROL", "SLA 与阻塞", '<p class="head-note">运营看到“哪类材料、谁负责、何时到期”，不会展开材料正文或逐项排放底稿。</p>')}
        <div class="metric-line"><div><span>今日到期</span><strong>5</strong></div><div><span>已逾期</span><strong>2</strong></div><div><span>等待客户</span><strong>9</strong></div><div><span>等待专家</span><strong>6</strong></div></div>
        <section class="panel wide-panel"><div class="panel-head"><h2>需要干预</h2><button class="text-button" type="button">责任方 ▾</button></div><table class="data-table"><thead><tr><th>项目</th><th>阻塞类别</th><th>责任方</th><th>已等待</th><th>承诺时间</th><th>运营动作</th></tr></thead><tbody>
          <tr><td><strong>远航铝业 · 2026</strong><small>核查整改</small></td><td>客户解释月度异常</td><td>孙哲 · EHS</td><td>3 天</td><td class="text-danger">今天 16:00</td><td><button class="text-button" type="button" data-staff-action="已发送温和提醒">提醒</button></td></tr>
          <tr><td><strong>华星钢铁 · 2026 Q3</strong><small>数据采集</small></td><td>供应商来源确认</td><td>周岚 · 协调人</td><td>18 小时</td><td>明天</td><td>已安排 Agent 任务</td></tr>
          <tr><td><strong>北辰化工 · 2027</strong><small>供应商协同</small></td><td>外部回函</td><td>采购部</td><td>6 天</td><td class="text-danger">逾期 1 天</td><td><button class="text-button" type="button" data-staff-action="已升级给客户协调人">升级</button></td></tr>
        </tbody></table></section>`;
      return;
    }
    if (role === "ops" && state.page === "resources") {
      $("#main").innerHTML = `${pageHeader("CAPACITY & EXCEPTIONS", "资源与异常", statusChip("2 项需调度", "warn"))}
        <div class="content-split"><section class="panel workload-panel"><div class="panel-head"><h2>专家本周负载</h2><button class="text-button" type="button" data-drawer="record-detail" data-drawer-label="专家排期与容量" data-drawer-object="本周全部工作包" data-drawer-action="发起任务调度">查看排期</button></div><div class="workload-list">
          <div><span><strong>王晨</strong><small>钢铁 · 6 个项目</small></span><b>94%</b><i><em style="width:94%"></em></i></div>
          <div><span><strong>李明</strong><small>铝 · 5 个项目</small></span><b>88%</b><i><em style="width:88%"></em></i></div>
          <div><span><strong>周敏</strong><small>化工 · 4 个项目</small></span><b>71%</b><i><em style="width:71%"></em></i></div>
          <div><span><strong>赵宁</strong><small>钢铁 · 2 个项目</small></span><b>46%</b><i><em style="width:46%"></em></i></div>
        </div></section><aside class="panel"><div class="panel-head"><h2>系统与人工升级</h2></div><div class="stack-list"><div class="stack-row"><span>文件解析</span><strong>1 个 Excel 列头无法识别</strong><small>已转人工映射 · 12 分钟前</small></div><div class="stack-row"><span>权限</span><strong>供应商任务链接即将过期</strong><small>北辰化工 · 余 4 小时</small></div><div class="stack-row"><span>规则</span><strong>2027 Rulepack 校验完成</strong><small>无失败运行</small></div></div></aside></div>`;
      return;
    }
    if (role === "sales" && state.page === "quotes") {
      $("#main").innerHTML = `${pageHeader("COMMERCIAL PIPELINE", "报价与合同", statusChip("4 个等待反馈", "warn"))}
        <section class="panel wide-panel"><div class="panel-head"><h2>进行中的方案</h2><button class="button button--primary" type="button" data-staff-action="已创建方案草稿">新建方案</button></div><table class="data-table"><thead><tr><th>客户</th><th>服务范围</th><th>方案阶段</th><th>预计启动</th><th>合规数据</th><th>下一动作</th></tr></thead><tbody>
          <tr><td><strong>华星钢铁</strong><small>Q-2027-041</small></td><td>2 设施 · 4 产品 · 年度服务</td><td><span class="record-state warn">客户评审</span></td><td>2026-11-01</td><td class="privacy-cell">仅里程碑摘要</td><td>周五跟进</td></tr>
          <tr><td><strong>新锐紧固件</strong><small>Q-2027-044</small></td><td>适用性诊断 + 首年建档</td><td><span class="record-state">准备中</span></td><td>待确认</td><td class="privacy-cell">尚未授权</td><td>完成产品范围</td></tr>
          <tr><td><strong>北辰化工</strong><small>Q-2027-038</small></td><td>核算 + 核查支持</td><td><span class="record-state ok">已签署</span></td><td>2026-10-15</td><td class="privacy-cell">项目状态可见</td><td><button class="text-button" type="button" data-staff-action="已生成服务订单 SO-2027-022 与交接单 HO-2027-043">合同转订单</button></td></tr>
        </tbody></table></section>`;
      return;
    }
    if (role === "sales" && state.page === "accounts") {
      $("#main").innerHTML = `${pageHeader("ACCOUNT RELATIONSHIPS", "客户关系", '<p class="head-note">仅显示客户授权的结果摘要、服务里程碑与商业动作；专家意见和生产底稿不会出现在这里。</p>')}
        <div class="account-grid"><article><small>年度服务客户</small><h2>华星钢铁</h2><p>2026 Q1、Q2 已完成，Q3 数据采集达到 68%；2027 年度已进入可准备状态。</p><dl><div><dt>关系负责人</dt><dd>陈宇</dd></div><div><dt>下次会议</dt><dd>10 月 12 日</dd></div><div><dt>续费信号</dt><dd>2027 年度准备</dd></div></dl><button class="button button--primary" type="button" data-staff-action="已记录客户沟通">记录沟通</button></article><article><small>核查支持客户</small><h2>远航铝业</h2><p>2026 正在核查整改。商务只看到可能影响交付日期，不展示 Finding 证据内容。</p><dl><div><dt>关系负责人</dt><dd>陈宇</dd></div><div><dt>项目里程碑</dt><dd>核查整改</dd></div><div><dt>续费时间</dt><dd>12 月</dd></div></dl><button class="button button--secondary" type="button" data-drawer="record-detail" data-drawer-label="远航铝业商务记录" data-drawer-scope="会议、报价、合同与续费信号">查看商务记录</button></article></div>`;
    }
  }

  function renderExternalRole() {
    if (state.role === "importer") {
      if (state.page === "importer-questions") {
        $("#main").innerHTML = `${pageHeader("RECIPIENT QUESTIONS", "问题与回执", statusChip("1 项等待确认", "warn"))}
          ${objectContext([["接收方", "NordWerk GmbH"], ["期间", "2026 Q3"], ["产品范围", "热轧卷、镀层板"], ["访问有效期", "2026-12-31"]])}
          <section class="panel wide-panel"><div class="panel-head"><div><h2>与数据包有关的问题</h2><span>只展示本进口商获授权的范围</span></div></div><div class="record-list"><article class="record"><span class="record-code">Q-03</span><div><strong>请确认 Q3 发运数量是否包含退运批次</strong><p>Lumino 运营已回应：退运批次 SH-091 已排除，修订版 Package Rev 2 等待你确认。</p></div><button class="button button--primary" type="button" data-staff-action="已确认收到 Package Rev 2">确认收到修订版</button></article></div></section>`;
        return;
      }
      $("#main").innerHTML = `${pageHeader("AUTHORIZED RECIPIENT VIEW", "收到的数据包", statusChip("仅限 NordWerk 范围"))}
        <div class="responsibility-notice"><strong>正式申报由你方授权 CBAM 申报人完成。</strong><p>Lumino 和出口商提供经批准或核查的数据支持包；平台不会把“收到数据包”自动标记为“已完成法定申报”。</p></div>
        ${objectContext([["出口商", "华星钢铁有限公司"], ["进口商", "NordWerk GmbH"], ["授权范围", "2 个产品 · 18 批发运"], ["分享授权", "DS-2026-031"]])}
        <section class="panel wide-panel"><div class="panel-head"><div><h2>可接收文件</h2><span>每个版本均记录分享、下载和接收回执</span></div></div><table class="data-table"><thead><tr><th>文件</th><th>期间 / 范围</th><th>版本</th><th>数据状态</th><th>接收状态</th><th>动作</th></tr></thead><tbody><tr><td><strong>Communication Package</strong><small>进口商字段映射</small></td><td>2026 Q3 · 热轧卷、镀层板</td><td>Rev 2</td><td><span class="record-state ok">已批准</span></td><td><span class="record-state warn">已分享 · 待回执</span></td><td><button class="button button--primary" type="button" data-staff-action="已下载并确认收到 2026 Q3 Package Rev 2">下载并确认收到</button></td></tr><tr><td><strong>年度申报支持包</strong><small>不是申报回执</small></td><td>2026 全年</td><td>—</td><td><span class="record-state">未开始</span></td><td>—</td><td>等待年度核查</td></tr></tbody></table></section>`;
      return;
    }
    if (state.role === "verifier") {
      const findings = state.page === "verification-findings";
      $("#main").innerHTML = findings ? `${pageHeader("EXTERNAL VERIFICATION FINDINGS", "核查发现", statusChip("3 项开放", "warn"))}
        ${objectContext([["核查机构", "Veritas Climate GmbH"], ["设施", "上海浦东一厂"], ["年度", "2026"], ["快照", "VS-2026-02 · 已锁定"]])}
        <section class="panel wide-panel"><div class="panel-head"><div><h2>核查发现</h2><span>客户与 Lumino 不能通过内部风险接受关闭</span></div><button class="button button--primary" type="button" data-staff-action="已创建外部核查 Finding">提出 Finding</button></div><table class="data-table"><thead><tr><th>编号</th><th>问题</th><th>状态</th><th>等待谁</th><th>下一步</th></tr></thead><tbody><tr><td>VER-018</td><td><strong>5 月电耗异常</strong><small>需说明产量或检修影响</small></td><td><span class="record-state warn">已回应 · 验证中</span></td><td>核查员</td><td><button class="text-button" type="button" data-staff-action="已验证回应并关闭 VER-018">验证并关闭</button></td></tr><tr><td>VER-021</td><td><strong>钢坯边界证明不足</strong></td><td><span class="record-state">已分派</span></td><td>客户</td><td>等待材料</td></tr></tbody></table></section>` : `${pageHeader("AUTHORIZED VERIFICATION", "核查案件", statusChip("2 个获授权案件"))}
        <div class="privacy-band"><strong>核查授权边界</strong><span>只能查看被锁定的设施快照与抽样证据。客户其他年度、进口商商业信息和未授权原始材料不可见。</span></div>
        <section class="panel wide-panel"><div class="panel-head"><h2>我的核查案件</h2></div><table class="data-table"><thead><tr><th>设施 / 年度</th><th>快照</th><th>排放报告</th><th>抽样</th><th>状态</th><th>动作</th></tr></thead><tbody><tr><td><strong>上海浦东一厂 · 2026</strong><small>华星钢铁</small></td><td>VS-2026-02</td><td>OER Rev 2 · 已锁定</td><td>12 / 18 项</td><td><span class="record-state warn">核查中</span></td><td><button class="text-button" type="button" data-page="verification-findings">查看 Findings</button></td></tr><tr><td><strong>江苏二厂 · 2026</strong><small>华星钢铁</small></td><td>VS-2026-01</td><td>OER Rev 1 · 已锁定</td><td>未开始</td><td><span class="record-state">已计划</span></td><td>10 月 19 日开始</td></tr></tbody></table></section>`;
      return;
    }
    const history = state.page === "supplier-history";
    $("#main").innerHTML = history ? `${pageHeader("SUPPLIER SUBMISSIONS", "已提交记录", statusChip("仅限北方特钢供货范围"))}
      <section class="panel wide-panel"><div class="panel-head"><div><h2>版本与处理结果</h2><span>提交后由客户或专家复核，不会直接成为已核查数据</span></div></div><table class="data-table"><thead><tr><th>请求</th><th>供货期间</th><th>提交版本</th><th>处理状态</th><th>下一步</th></tr></thead><tbody><tr><td>SR-2026-014</td><td>2026 Q1–Q2</td><td>Rev 2 · 9 月 28 日</td><td><span class="record-state ok">已接受</span></td><td>无需操作</td></tr><tr><td>SR-2026-019</td><td>2026 Q3</td><td>Rev 1 · 10 月 8 日</td><td><span class="record-state warn">需澄清边界</span></td><td><button class="text-button" type="button" data-page="supplier-requests">补充说明</button></td></tr></tbody></table></section>` : `${pageHeader("SUPPLIER DATA REQUESTS", "数据请求", statusChip("2 项待处理", "warn"))}
      <div class="responsibility-notice"><strong>你只需提供自己供货范围内的事实和证明。</strong><p>平台不会向你展示买方的其他供应商、产品成本或完整年度排放。专业字段可由 Agent 从材料中提取，再请你确认。</p></div>
      <section class="panel wide-panel"><div class="panel-head"><h2>待处理请求</h2></div><div class="record-list"><article class="record"><span class="record-code">Q3</span><div><strong>外购非合金钢坯排放数据</strong><p>供货给华星钢铁 · 2026 Q3 · 采购批次 PO-73•• 至 PO-91••</p></div><button class="button button--primary" type="button" data-drawer="generic-action" data-drawer-label="提交 Q3 供应商数据">上传现有材料</button></article><article class="record"><span class="record-code">CL</span><div><strong>说明钢坯系统边界</strong><p>专家希望确认是否包含石灰与合金材料排放；可用日常生产语言回答。</p></div><button class="button button--secondary" type="button" data-drawer="generic-action" data-drawer-label="回答系统边界问题">回答问题</button></article></div></section>`;
  }

  function renderPlatformRole() {
    if (state.page === "knowledge") return renderKnowledgeInbox();
    if (state.role === "support") {
      const jobs = state.page === "job-health";
      $("#main").innerHTML = jobs ? `${pageHeader("PROCESSING JOBS", "任务运行", statusChip("1 个失败运行", "warn"))}
        <div class="privacy-band"><strong>默认脱敏</strong><span>支持人员可查看作业编号、租户、错误码和元数据；查看客户文件正文需要限时紧急访问并经批准。</span></div>
        <section class="panel wide-panel"><div class="panel-head"><h2>解析与计算任务</h2></div><table class="data-table"><thead><tr><th>作业</th><th>租户</th><th>类型</th><th>状态</th><th>错误</th><th>恢复</th></tr></thead><tbody><tr><td>JOB-88142</td><td>华星钢铁</td><td>Excel 解析</td><td><span class="record-state warn">失败</span></td><td>列头无法识别 · 不含正文</td><td><button class="text-button" type="button" data-staff-action="已使用相同输入重试 JOB-88142">重试</button></td></tr><tr><td>JOB-88138</td><td>北辰化工</td><td>计算运行</td><td><span class="record-state ok">成功</span></td><td>—</td><td>无需操作</td></tr></tbody></table></section>` : `${pageHeader("PLATFORM SUPPORT", "支持工单", statusChip("4 个处理中"))}
        <section class="panel wide-panel"><div class="panel-head"><div><h2>按最小权限处理</h2><span>账号、配置和故障支持不等于客户数据访问权</span></div></div><table class="data-table"><thead><tr><th>工单</th><th>租户</th><th>问题</th><th>可见范围</th><th>状态</th><th>动作</th></tr></thead><tbody><tr><td>SUP-2041</td><td>华星钢铁</td><td>成员邀请未收到</td><td>账号与邀请元数据</td><td><span class="record-state warn">处理中</span></td><td><button class="text-button" type="button" data-staff-action="已重新发送成员邀请">重新发送</button></td></tr><tr><td>SUP-2038</td><td>远航铝业</td><td>文件解析失败</td><td>作业元数据</td><td><span class="record-state">等待客户</span></td><td>请客户重传</td></tr></tbody></table></section>`;
      return;
    }
    const content = state.page === "rulepacks" ? `${pageHeader("RULEPACK GOVERNANCE", "规则包", statusChip("EU-CBAM-2027.1 · 生效"))}
      <section class="panel wide-panel"><div class="panel-head"><div><h2>发布与回滚</h2><span>规则包变更不会静默覆盖历史计算</span></div><button class="button button--primary" type="button" data-staff-action="已创建规则包候选版本">创建候选版本</button></div><table class="data-table"><thead><tr><th>规则包</th><th>状态</th><th>影响范围</th><th>验证</th><th>动作</th></tr></thead><tbody><tr><td>EU-CBAM-2027.1</td><td><span class="record-state ok">生效</span></td><td>2027 新计算运行</td><td>128 / 128 通过</td><td>查看发布记录</td></tr><tr><td>EU-CBAM-2027.2-rc1</td><td><span class="record-state warn">候选</span></td><td>影子运行</td><td>124 / 128</td><td><button class="text-button" type="button" data-staff-action="已打开失败用例">查看 4 个失败</button></td></tr></tbody></table></section>` : state.page === "audit-events" ? `${pageHeader("AUDIT & BREAK-GLASS", "审计与紧急访问", statusChip("1 项待复核", "warn"))}
      <div class="responsibility-notice"><strong>平台管理员默认不能读取客户业务内容。</strong><p>紧急访问必须说明原因、限定对象与时长，由另一名授权人批准，并对客户可见。</p></div><section class="panel wide-panel"><div class="panel-head"><h2>访问事件</h2></div><table class="data-table"><thead><tr><th>事件</th><th>对象</th><th>原因</th><th>时限</th><th>状态</th></tr></thead><tbody><tr><td>BG-2027-008</td><td>JOB-88142 · 单一文件</td><td>排查重复解析失败</td><td>15 分钟</td><td><span class="record-state warn">等待双人批准</span></td></tr><tr><td>AUD-82911</td><td>租户配置</td><td>更新 SSO 域名</td><td>已完成</td><td><span class="record-state ok">已审计</span></td></tr></tbody></table></section>` : `${pageHeader("TENANT GOVERNANCE", "租户治理", statusChip("业务内容默认不可见"))}
      <section class="panel wide-panel"><div class="panel-head"><div><h2>租户与身份状态</h2><span>这里只显示治理元数据</span></div></div><table class="data-table"><thead><tr><th>租户</th><th>身份</th><th>数据区域</th><th>保留策略</th><th>健康度</th></tr></thead><tbody><tr><td><strong>华星钢铁</strong><small>TNT-0018</small></td><td>SSO 已配置 · 14 成员</td><td>EU + CN 元数据</td><td>4 年 + 合同约定</td><td><span class="record-state ok">正常</span></td></tr><tr><td><strong>北辰化工</strong><small>TNT-0022</small></td><td>密码登录 · 7 成员</td><td>EU</td><td>配置待确认</td><td><span class="record-state warn">需检查</span></td></tr></tbody></table></section>`;
    $("#main").innerHTML = content;
  }
