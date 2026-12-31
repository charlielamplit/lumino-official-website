(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LuminoCbamProgress = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // The ten CBAM stages (design draft "CBAM 从零开始 · 流程与 Agent", 00–09), worked out
  // from what an enterprise has actually saved. Stages the system does not run yet are
  // OFFLINE: Lumino does them outside the system, and they never block the next step.
  const STAGES = Object.freeze([
    ["00", "账号与企业主档", "企业管理员"],
    ["01", "开通 CBAM 服务", "Lumino 客户成功"],
    ["02", "创建年度项目", "企业管理员"],
    ["03", "确认年度范围", "项目协调人"],
    ["04", "监测计划", "Lumino 编制 · 客户签收"],
    ["05", "邀请数据贡献者", "企业管理员"],
    ["06", "季度数据采集", "贡献者上传 · 协调人确认"],
    ["07", "计算与复核", "Lumino 专家 · 客户审阅"],
    ["08", "季度数据包交付", "审批人批准 · 协调人发出"],
    ["09", "年度报告、核查与封存", "Lumino 专家 · 核查机构 · 客户"],
  ]);
  const EDITORS = ["customer_admin", "customer_owner"];
  // Uploading is also the data contributor's; everything else is the coordinator's or admin's.
  // An enterprise that does not split roles has its administrator do every step.
  const UPLOADERS = ["customer_admin", "customer_owner", "customer_contrib"];
  const ROLE_LABELS = { customer_admin: "企业管理员", customer_owner: "负责人", customer_contrib: "资料员", customer_approver: "审批人" };
  const FUEL_ITEMS = new Set(["NATURAL_GAS_NM3", "ANTHRACITE_T", "BITUMINOUS_T", "COAL_T", "COKE_T", "DIESEL_L", "LPG_T"]);

  // One open item: what to do, why, where, and whether this user can do it.
  // Where on the page a task is done, so "去处理" lands there and not just on the page.
  const FOCUS = [[/关联生产设施/, "#customerProductionLinkForm"], [/外协工序/, "#customerOutsourcedForm"], [/项产品的前体/, "#customerPrecursorForm"], [/报关单或产品清单/, "#customerScopeUploadForm"], [/归类/, "#customerFilingPanel"], [/补录/, "[data-ledger]"], [/确认 \d+ 条/, "[data-ledger]"], [/上传/, ".customer-evidence"],
    [/燃料/, "#customerFuelTitle, .customer-cbam-snapshot"], [/选择|改用|选用/, ".customer-usage"], [/前体与产量/, ".period-mismatch"], [/锁定|测算/, "#customerCbamSnapshotTitle, .customer-cbam-snapshot"],
    [/签收/, ".monitoring-plan, .plan-section"], [/封存/, ".annual-archive"], [/核查/, ".verification-panel"], [/批准/, ".deliverable-approval"], [/候选|采用/, ".scope-agent"], [/确认 \d{4} 年度范围|重新确认/, ".scope-confirmation, [data-scope-confirm]"]];
  const task = (title, detail, view, roles = null) => ({ title, detail, view, focus: (FOCUS.find(([pattern]) => pattern.test(title)) || [null, null])[1], ...(roles ? { roles } : {}) });

  function scopeTasks(records, candidates, canUpload = true) {
    const products = records.filter((record) => record.kind === "product");
    const links = records.filter((record) => record.kind === "production_link");
    const review = candidates.length ? [task(`处理 ${candidates.length} 条 Agent 候选`, "Agent 从上传的资料中读出了产品、前体或外协工序，采用后才写入年度范围。", "products")] : [];
    if (!products.length) return review.length ? review : canUpload
      ? [task("上传报关单或产品清单", "Agent 会读出出口欧盟的产品和 CN 编码候选；也可以直接登记。", "products")]
      : [{ ...task("登记产品 CN 编码", "当前工作区未开启资料上传，先从完整 CN 目录登记产品。", "setup"), setupStep: "product" }];
    // Resold goods are not made here and have no facility.
    const unlinked = products.filter((product) => product.origin !== "RESALE" && product.cbamMethod !== "EU_DEFAULT" && !links.some((link) => link.productId === product.id));
    const hasFacility = records.some((record) => record.kind === "facility");
    const noPrecursors = products.filter((product) => product.origin !== "RESALE" && product.cbamMethod !== "EU_DEFAULT" && !(product.precursors || []).length);
    const undeclared = links.filter((link) => products.some((product) => product.id === link.productId && product.cbamMethod !== "EU_DEFAULT") && !Array.isArray(link.outsourced));
    return [
      ...review,
      ...(unlinked.length ? [hasFacility ? task(`为 ${unlinked.length} 项产品关联生产设施`, "材料和数据要指向实际生产的设施。", "products")
        : { ...task("先登记生产设施", "登记实际生产这些产品的设施后，再建立产品与设施的关系。", "setup"), setupStep: "facility" }] : []),
      ...(noPrecursors.length ? [task(`说明 ${noPrecursors.length} 项产品的前体`, "自产产品要列出外购前体；外购转售的产品不列前体。", "products")] : []),
      ...(undeclared.length ? [task(`说明 ${undeclared.length} 条生产关系有无外协工序`, "没有外协也要声明；用天然气的外协工序要收集用气资料。", "products")] : []),
    ];
  }

  // Answered is not confirmed: a named editor confirms the whole scope, and any later
  // change asks for a new confirmation.
  function scopeStage(data, project, records) {
    const tasks = scopeTasks(records, (data.scope?.candidates || []).filter((item) => item.projectId === project.id && item.status === "READY_FOR_REVIEW"), data.capabilities?.evidenceUpload !== false);
    if (tasks.length) return { state: "OPEN", summary: tasks[0].title, tasks };
    const scope = (data.scope?.states || []).find((item) => item.projectId === project.id);
    if (!scope) return { state: "DONE", summary: "产品、设施、前体与外协已说明", tasks: [] };
    const confirmation = scope.confirmation;
    if (confirmation?.current) return { state: "DONE", summary: `第 ${confirmation.revision} 版范围已由${confirmation.confirmedBy}确认`, tasks: [] };
    const item = confirmation
      ? task(`重新确认 ${project.year} 年度范围`, `第 ${confirmation.revision} 版确认后范围有改动，需要再次具名确认。`, "products")
      : task(`确认 ${project.year} 年度范围`, "产品、设施、前体与外协都已说明，由项目协调人具名确认后，本步骤才算完成。", "products");
    return { state: "OPEN", summary: item.title, tasks: [item] };
  }

  function dataTasks(data, project, records) {
    if (records.some((record) => record.kind === "product" && record.origin !== "RESALE") && records.filter((record) => record.kind === "product" && record.origin !== "RESALE").every((record) => record.cbamMethod === "EU_DEFAULT")) return [];
    // Scope documents belong to 03; unfiled ones wait to be filed, not read.
    const requests = records.filter((record) => record.kind === "material_request" && !["SCOPE_DOCUMENTS", "UNFILED_DOCUMENTS"].includes(record.dataItemCode));
    const inbox = new Set(records.filter((record) => record.kind === "material_request" && record.dataItemCode === "UNFILED_DOCUMENTS").map((record) => record.id));
    const evidence = (data.evidence || []).filter((item) => item.projectId === project.id);
    // A file blocked by the security check is never filed; it can only be voided.
    const unfiled = evidence.filter((item) => inbox.has(item.materialRequestId) && item.scanStatus !== "REJECTED");
    const filing = unfiled.length ? [task(`归类 ${unfiled.length} 份待归类资料`, "Agent 会判断资料类型、设施和季度；确认归类后才识别用量。", "data-calculation")] : [];
    if (!requests.length) return filing.length ? filing : [task("上传本年度的用量资料", "可以直接上传，交给 Agent 判断归属；也可以先建立材料计划。", "data-calculation", EDITORS)];
    const facilities = new Set(records.filter((record) => record.kind === "facility").map((record) => record.id));
    const candidates = (data.usage?.candidates || []).filter((item) => item.projectId === project.id);
    const facts = (data.usage?.facts || []).filter((fact) => facilities.has(fact.facilityRecordId));
    const state = (data.cbam || []).find((item) => item.projectId === project.id) || { bindings: [], coverage: [] };
    const bound = new Set(state.bindings.map((item) => item.factId));
    const linked = new Set(records.filter((record) => record.kind === "production_link").map((link) => link.facilityId));
    // Supplier declarations are optional: without one the EU default value is used.
    // A quarter is covered by its own file, or by values of a year document for that facility and quarter.
    const quarterOf = (period) => /^(\d{4})-Q([1-4])$/.exec(String(period || ""));
    const covered = (request) => {
      const match = quarterOf(request.period);
      if (!match) return false;
      const from = `${match[1]}-${String(match[2] * 3 - 2).padStart(2, "0")}-01`;
      const to = `${match[1]}-${String(match[2] * 3).padStart(2, "0")}-31`;
      return [...candidates, ...facts].some((item) => item.dataItemCode === request.dataItemCode && (item.facilityRecordId || item.facilityId) === request.facilityId
        && item.periodStart <= to && item.periodEnd >= from);
    };
    const empty = requests.filter((request) => request.dataItemCode !== "PRECURSOR_SEE" && !evidence.some((item) => item.materialRequestId === request.id) && !covered(request));
    const noDeclaration = requests.filter((request) => request.dataItemCode === "PRECURSOR_SEE" && !evidence.some((item) => item.materialRequestId === request.id));
    // Files the Agent could not read, or did not read values from (production records are
    // not read yet), wait for a person to enter the values from the original.
    const reading = new Map((data.usage?.extractions || []).map((item) => [item.evidenceId, item.status]));
    const replaced = new Set(evidence.map((item) => item.supersedesEvidenceId).filter(Boolean));
    const planned = new Set(requests.map((request) => request.id));
    // Supporting files (the contractor's bill behind a share, a verification report) carry no values of their own.
    const support = new Set([...candidates, ...facts].flatMap((item) => [item.sourceLocators?.allocation?.evidenceId, item.verification?.evidenceId]).filter(Boolean));
    // Values a person returned: entered again from the original, with the reason given.
    const returned = (data.usage?.returned || []).filter((item) => evidence.some((file) => file.id === item.evidenceId));
    const returnedFiles = new Set(returned.map((item) => item.evidenceId));
    // Quarterly usage and production are counted month by month against the plan's period
    // (2026-12-15): a file with one month entered still shows the two months it lacks, and
    // what waits for confirmation counts as entered, so entering and confirming run side by side.
    const MONTHLY = new Set(["NATURAL_GAS_NM3", "PRODUCTION_T", ...FUEL_ITEMS]);
    const monthsOf = (period) => {
      const match = quarterOf(period);
      return match ? [0, 1, 2].map((step) => `${match[1]}-${String(match[2] * 3 - 2 + step).padStart(2, "0")}`) : null;
    };
    const productsAt = (facilityId) => records.filter((record) => record.kind === "production_link" && record.facilityId === facilityId).map((link) => link.productId);
    const monthGaps = (request) => {
      const months = monthsOf(request.period);
      if (!months || !MONTHLY.has(request.dataItemCode)) return null;
      const keys = request.dataItemCode === "PRODUCTION_T" ? productsAt(request.facilityId) : [null];
      const missing = [];
      for (const key of keys) for (const month of months) {
        const has = [...candidates, ...facts].some((item) => item.dataItemCode === request.dataItemCode
          && (item.facilityRecordId || item.facilityId) === request.facilityId && (key === null || item.productRecordId === key)
          && String(item.periodStart) <= `${month}-31` && String(item.periodEnd) >= `${month}-01`);
        if (!has) missing.push({ month, productId: key });
      }
      return missing;
    };
    const stillReading = (request) => evidence.some((item) => item.materialRequestId === request.id && ["QUEUED", "RUNNING"].includes(reading.get(item.id)));
    const monthly = requests.filter((request) => MONTHLY.has(request.dataItemCode) && monthsOf(request.period)
      && evidence.some((item) => item.materialRequestId === request.id && !replaced.has(item.id) && item.scanStatus === "CLEAN") && !stillReading(request))
      .map((request) => ({ request, missing: monthGaps(request) })).filter((entry) => entry.missing.length);
    const monthlyRequests = new Set(requests.filter((request) => MONTHLY.has(request.dataItemCode) && monthsOf(request.period)).map((request) => request.id));
    const unreadable = evidence.filter((item) => planned.has(item.materialRequestId) && !monthlyRequests.has(item.materialRequestId) && !replaced.has(item.id) && item.scanStatus === "CLEAN" && !returnedFiles.has(item.id)
      && !support.has(item.id) && item.declaredDocumentType !== "VERIFICATION_REPORT"
      && (item.parseStatus === "NEEDS_MANUAL_REVIEW" || (item.parseStatus === "SUCCEEDED" && !["QUEUED", "RUNNING"].includes(reading.get(item.id))))
      && !candidates.some((candidate) => candidate.evidenceId === item.id) && !facts.some((fact) => fact.evidenceId === item.id));
    // Supplier declarations without a current verification report cannot be used.
    const usable = (fact) => fact.dataItemCode !== "PRECURSOR_SEE" || (fact.verification && !fact.verification.outdated);
    const unused = facts.filter((fact) => !bound.has(fact.id) && usable(fact) && linked.has(fact.facilityRecordId));
    const fuelUnknown = records.filter((record) => record.kind === "facility" && linked.has(record.id) && record.noFuelYear !== project.year
      && !facts.some((fact) => fact.facilityRecordId === record.id && FUEL_ITEMS.has(fact.dataItemCode)));
    const gaps = state.coverage.filter((item) => item.coveredDays < item.daysInYear);
    // A confirmed value was corrected after it was chosen for the year.
    const corrected = state.bindings.filter((item) => item.latestRevision && item.revision !== item.latestRevision);
    // What can be done now comes first; uploads for later quarters and coverage are
    // ongoing and give way to later stages (see cbamProgress).
    return [
      ...filing,
      ...(candidates.length ? [task(`确认 ${candidates.length} 条待确认数据`, "读出或补录的数值要由具名人员核对后才算数。", "data-calculation")] : []),
      ...(returned.length ? [{ ...task(`按退回意见重新录入 ${returned.length} 条数据`,
        `${returned[0].decidedBy} 退回了 ${returned[0].filename}${returned[0].enteredBySelf ? "（你录入的）" : returned[0].enteredBy ? `（${returned[0].enteredBy} 录入）` : ""}：${returned[0].note}`, "data-calculation", UPLOADERS),
        focus: "#customerUsageForm", returnedToMe: returned.some((item) => item.enteredBySelf) }] : []),
      ...(monthly.length ? [{ ...task(`补录 ${monthly.length} 项资料缺的月份`,
        `${monthly.slice(0, 3).map((entry) => {
          const months = [...new Set(entry.missing.map((gap) => Number(gap.month.slice(5))))].sort((x, y) => x - y);
          const products = new Set(entry.missing.map((gap) => gap.productId).filter(Boolean)).size;
          return `${entry.request.title || entry.request.period}：缺 ${months.join("、")} 月${products > 1 ? `（${products} 项产品）` : ""}`;
        }).join("；")}${monthly.length > 3 ? " 等" : ""}。已上传的文件里没读出或还没录入的月份，请对照原件补录；待确认的也算已录入。`, "data-calculation", UPLOADERS),
        gaps: monthly.map((entry) => ({ requestId: entry.request.id, missing: entry.missing })) }] : []),
      ...(unreadable.length ? [task(`补录 ${unreadable.length} 份文件的数值`, "Agent 没有从这些文件读出数值（扫描件、图片或原文没写明的），请在“数据与核算”页对照原件补录。", "data-calculation", UPLOADERS)] : []),
      ...(state.blockers?.includes("PERIOD_MISMATCH") ? [task("核对前体与产量的季度", "两者覆盖的季度不一致，单位排放会算错；补齐缺少的季度，或写明原因后锁定。", "data-calculation")] : []),
      ...(corrected.length ? [task(`改用 ${corrected.length} 条数据的更正版本`, "这些数据选用后又被更正；改用新版本后才能重新锁定快照。", "data-calculation")] : []),
      ...(unused.length ? [task(`选择 ${unused.length} 条已确认数据用于本年度`, "已确认的数据要选入本年度 CBAM 才会参与核算。", "data-calculation")] : []),
      ...(fuelUnknown.length ? [task(`说明 ${fuelUnknown.length} 座设施的厂内燃料`, "有燃料就上传用量资料；没有燃料要声明。", "data-calculation")] : []),
      ...(empty.length ? [{ ...task(`上传 ${empty.length} 项材料计划的文件`, "每项材料计划至少要有一份原始单据；清单见“我的任务”", "tasks", UPLOADERS), focus: ".plan-checklist", ongoing: true, uploads: true }] : []),
      ...(noDeclaration.length ? [{ ...task(`可选：上传 ${noDeclaration.length} 项供应商排放声明`, "没有经核查的供应商声明时，按欧盟默认值（含加价）计算，结果通常偏高。", "tasks", UPLOADERS), focus: ".plan-checklist", ongoing: true, optional: true, uploads: true }] : []),
      ...(gaps.length ? [{ ...task(`补齐 ${gaps.length} 项数据的覆盖期间`, "已选用的数据还没有覆盖全年。", "data-calculation"), ongoing: true }] : []),
    ];
  }

  function calculationTasks(data, project) {
    const state = (data.cbam || []).find((item) => item.projectId === project.id);
    if (!state?.ready && !state?.bindings?.length && !state?.snapshots?.length) return { tasks: [], summary: "等待季度数据" };
    const snapshot = state.snapshots?.[0];
    if (!snapshot?.current) {
      return state.ready
        ? { tasks: [task("锁定输入快照", "快照固定本次核算使用的数据版本。", "data-calculation")], summary: "数据已可锁定" }
        : { tasks: [], summary: state.bindings.some((item) => item.latestRevision && item.revision !== item.latestRevision) ? "有数据已更正，改用新版本后重新锁定" : "选用的数据还有问题，处理后才能锁定" };
    }
    // The estimate shown is always for the latest snapshot.
    if (!state.estimate) {
      return { tasks: [task("按最新快照进行内部测算", "测算只供内部参考，不是经核查的排放结果。", "data-calculation")], summary: "快照已锁定" };
    }
    // The expert's review covers one snapshot and estimate; anything newer needs another.
    const review = state.review?.current ? state.review : null;
    if (review?.decision === "APPROVED" && state.approvalReturn?.current) {
      return { tasks: [{ ...task("处理审批退回意见", `${state.approvalReturn.returnedBy}：${/[。．.!！?？]$/.test(String(state.approvalReturn.reason).trim()) ? String(state.approvalReturn.reason).trim() : `${String(state.approvalReturn.reason).trim()}。`}补充资料或请专家说明处理结果，再由专家重新签字。`, "data-calculation"), returned: true }], summary: "审批人已退回" };
    }
    if (review?.decision === "APPROVED") return { tasks: [], summary: `快照第 ${snapshot.revision} 版已由 ${review.reviewer} 复核签字`, done: true };
    if (review?.decision === "RETURNED") return { tasks: [{ ...task("处理专家退回意见", `${review.reviewer}：${review.comment}`, "data-calculation"), returned: true }], summary: "专家已退回" };
    return { tasks: [], summary: state.missingFactors?.length ? "等待 Lumino 专家确定燃料排放因子，之后重新锁定快照并测算"
      : state.estimatePreparation ? "制备专家已提交，等待复核人处理" : "内部测算已完成，等待制备专家核对并提交复核" };
  }

  // Lumino drafts and publishes the plan; the customer signs the published revision.
  function planStage(data, project) {
    const plan = (data.monitoringPlan || []).find((item) => item.projectId === project.id) || {};
    const scope = (data.scope?.states || []).find((item) => item.projectId === project.id);
    const latest = plan.published;
    if (plan.signed?.current && latest?.status === "SIGNED") return { state: "DONE", summary: `第 ${plan.signed.revision} 版已由 ${plan.signed.decidedBy} 签收`, tasks: [] };
    if (latest?.status === "PUBLISHED" && latest.current) {
      return { state: "OPEN", summary: `审阅并签收监测计划（第 ${latest.revision} 版）`,
        tasks: [task(`审阅并签收监测计划（第 ${latest.revision} 版）`, "确认计划中的材料、方法和负责人符合实际；签收后自动建立材料计划。", "plan")] };
    }
    if (latest?.status === "CHANGES_REQUESTED") return { state: "WAITING", summary: "已要求修改，Lumino 修订中", tasks: [] };
    if (!scope?.confirmation?.current) return { state: "WAITING", summary: "年度范围确认后，Lumino 起草监测计划", tasks: [] };
    if (plan.reviewing) return { state: "WAITING", summary: "监测计划已提交，等待复核人处理", tasks: [] };
    if (latest) return { state: "WAITING", summary: "年度范围有改动，Lumino 修订监测计划中", tasks: [] };
    const expert = (data.cbam || []).find((item) => item.projectId === project.id)?.expert;
    return { state: "WAITING", summary: expert ? `Lumino 专家 ${expert} 正在起草监测计划` : "等待 Lumino 指派专家起草监测计划；超过 1 个工作日未开始请联系客户成功", tasks: [] };
  }

  // Third-party verification: Lumino records what the verifier raises; the customer answers.
  const CONCLUSION = { VERIFIED: "核查通过", VERIFIED_WITH_COMMENTS: "核查通过（附意见）", NOT_VERIFIED: "核查未通过" };
  function verificationStage(data, project) {
    const current = (data.verification || []).find((item) => item.projectId === project.id)?.case;
    if (!current) return { state: "WAITING", summary: !byStageSigned(data, project) ? "专家签字后交付第三方核查" : fullYear(data, project) ? "等待 Lumino 发起第三方核查" : "全年数据覆盖并经专家签字后，发起年度核查", tasks: [] };
    // A conclusion is about the snapshot that was verified; a newer signed one needs its own.
    const cbam = (data.cbam || []).find((item) => item.projectId === project.id);
    const latest = cbam?.snapshots?.[0];
    if (current.status === "CLOSED" && current.conclusion !== "NOT_VERIFIED" && latest
      && (!latest.current || (current.snapshotId && current.snapshotId !== latest.id)
        || (current.estimateSha256 && cbam?.estimate?.sha256 !== current.estimateSha256))) {
      return { state: "WAITING", summary: !byStageSigned(data, project) ? "数据已更新，专家签字后重新核查" : fullYear(data, project) ? "数据已更新，等待 Lumino 重新发起核查" : "数据已更新；全年数据覆盖后重新核查", tasks: [] };
    }
    if (current.status === "CLOSED") {
      const summary = `${CONCLUSION[current.conclusion]} · 报告 ${current.reportRef}`;
      if (current.conclusion === "NOT_VERIFIED") return { state: "OPEN", summary, tasks: [task("按核查意见修改后重新核查", "修改数据、重新锁定快照并测算，经专家签字后再交核查。", "data-calculation")] };
      // Verified: the year is finished only once this version is sealed.
      return project.sealedAt ? { state: "DONE", summary: `${summary} · 已封存`, tasks: [] }
        : { state: "OPEN", summary, tasks: [{ ...task(`封存 ${project.year} 年度`, "交付和第三方核查都已完成。封存后本年度数据只读，留作进口商申报和日后核查的依据；需要修改时开启更正版本。", "cbam-deliverables"), seal: true }] };
    }
    const open = current.findings.filter((item) => item.status === "OPEN");
    if (open.length) return { state: "OPEN", summary: `回复 ${open.length} 条核查发现`, tasks: [task(`回复 ${open.length} 条核查发现`, `${current.verifier} 提出的问题需要企业说明或补充资料。`, "cbam-deliverables")] };
    const waiting = current.findings.filter((item) => item.status !== "CLOSED").length;
    return { state: "WAITING", summary: waiting ? `核查进行中：${waiting} 条发现待核查机构关闭` : `核查进行中（${current.verifier}）`, tasks: [] };
  }

  // The annual report is verified once the signed snapshot covers the whole year.
  function fullYear(data, project) {
    const state = (data?.cbam || []).find((item) => item.projectId === project.id);
    return (state?.snapshots?.[0]?.coverage || []).every((line) => line.coveredDays >= line.daysInYear);
  }

  // The enterprise's approver releases the signed version; sending it is still done outside.
  function deliveryStage(data, project) {
    const state = (data.cbam || []).find((item) => item.projectId === project.id);
    if (state?.approvalReturn?.current) return { state: "WAITING", summary: `审批人 ${state.approvalReturn.returnedBy} 已退回：${state.approvalReturn.reason}；等待补充和专家重新签字`, tasks: [] };
    if (!byStageSigned(data, project)) return { state: "OFFLINE", summary: "专家签字后可下载交付包；发给进口商暂在系统外进行", tasks: [] };
    // The inputs changed after the signed snapshot: what was approved is no longer the data.
    if (!state.snapshots?.[0]?.current) return { state: "WAITING", summary: state.approval?.current ? "已批准的交付包基于旧数据；重新测算并经专家签字后需重新批准" : "数据已变化，重新测算并经专家签字后再批准", tasks: [] };
    // Approved is not delivered: the coordinator sends it and records to whom and when.
    if (state.approval?.current) {
      const sent = state.approval.dispatches || [];
      if (sent.length) return { state: "DONE", summary: `已由 ${state.approval.approvedBy} 批准；${sent.map((item) => `${item.sentOn} 发给 ${item.importer}`).join("，")}`, tasks: [] };
      const item = { ...task("把交付包发给进口商并记录", `${state.approval.approvedBy} 已批准这一版。发出后记下进口商和发出日期，这一步才算完成。`, "cbam-deliverables"), focus: ".deliverable-dispatch" };
      return { state: "OPEN", summary: item.title, tasks: [item] };
    }
    const item = task("批准交付包发给进口商", "审阅 Lumino 专家签字的交付包；批准后由项目协调人发给进口商。", "approvals", state.approvalRoles || ["customer_approver", "customer_owner"]);
    return { state: "OPEN", summary: item.title, tasks: [item] };
  }

  // Who does a task here: the members holding its roles, by name. Without the member list
  // (the sample workspace), the role names.
  function whoFor(data, roles) {
    const team = data?.team;
    if (!Array.isArray(team) || !team.length) return roles.map((role) => ROLE_LABELS[role] || role).join("或");
    const people = team.filter((member) => member.roles.some((role) => roles.includes(role)));
    return people.length ? people.map((member) => `${member.name}（${member.roles.map((role) => ROLE_LABELS[role]).filter(Boolean).join("、")}）`).join("或") : "企业管理员";
  }

  // Contributors are optional: without one, the administrator or coordinator uploads.
  function contributorsStage(data) {
    const team = data?.team;
    if (!Array.isArray(team)) return { state: "OFFLINE", summary: "成员由企业管理员邀请", tasks: [] };
    const contributors = team.filter((member) => member.roles.includes("customer_contrib"));
    return contributors.length
      ? { state: "DONE", summary: `已有 ${contributors.length} 位资料员：${contributors.map((member) => member.name).join("、")}`, tasks: [] }
      : { state: "DONE", summary: "未邀请资料员：资料由企业管理员或负责人上传；需要时可在“成员与权限”邀请", tasks: [] };
  }

  function byStageSigned(data, project) {
    const state = project && (data?.cbam || []).find((item) => item.projectId === project.id);
    return Boolean(state?.review?.current && state.review.decision === "APPROVED" && !state.approvalReturn?.current);
  }

  function cbamProgress(data, projectId) {
    const project = (data?.projects || []).find((item) => item.id === projectId) || (data?.projects || [])[0] || null;
    const records = project ? (data.records || []).filter((record) => record.projectId === project.id) : [];
    const roles = data?.user?.roles || [];
    const contributorOnly = roles.includes("customer_contrib") && !roles.some((role) => ["customer_admin", "customer_owner", "customer_approver"].includes(role));
    const canEdit = (data?.user?.roles || []).some((role) => EDITORS.includes(role));
    const defaultsOnly = records.some((record) => record.kind === "product" && record.origin !== "RESALE")
      && records.filter((record) => record.kind === "product" && record.origin !== "RESALE").every((record) => record.cbamMethod === "EU_DEFAULT");
    const facilities = defaultsOnly || (data?.masters || []).some((item) => item.kind === "facility") || records.some((record) => record.kind === "facility");
    const offline = (summary) => ({ state: "OFFLINE", summary, tasks: [] });
    // Only optional work left: the stage is done, and the option stays listed.
    const open = (tasks, summary) => (tasks.every((item) => item.optional)
      ? { state: "DONE", summary: tasks.length ? `${summary}（${tasks[0].title}）` : summary, tasks: [] }
      : { state: "OPEN", summary: tasks[0].title, tasks });

    const byStage = {
      "00": facilities ? { state: "DONE", summary: "企业与生产设施已登记", tasks: [] } : open([{ ...task("登记生产设施", "请登记实际生产设施；如果尚未确定，可先保存年度项目草稿并上传范围资料。", "setup"), setupStep: project ? "facility" : "identity" }]),
      "01": { state: "DONE", summary: "CBAM 服务已开通", tasks: [] },
      "02": project ? { state: "DONE", summary: `${project.year} 年度项目已建立`, tasks: [] } : open([task("建立 CBAM 年度项目", "确认年度、产品和生产设施后开始收集材料。", "setup")]),
      "03": project ? scopeStage(data, project, records) : { state: "WAITING", summary: "等待年度项目", tasks: [] },
      "04": project ? planStage(data, project) : { state: "WAITING", summary: "等待年度项目", tasks: [] },
      "05": contributorsStage(data),
      "06": project ? defaultsOnly ? { state: "DONE", summary: "全默认值路径无须设施实际用量；留存报关与数量凭证", tasks: [] }
        : open(dataTasks(data, project, records), "本年度数据已确认并选用") : { state: "WAITING", summary: "等待年度项目", tasks: [] },
      "07": project ? (() => { const result = calculationTasks(data, project); return { state: result.done ? "DONE" : result.tasks.length ? "OPEN" : "WAITING", summary: result.tasks[0]?.title || result.summary, tasks: result.tasks }; })() : { state: "WAITING", summary: "等待年度项目", tasks: [] },
      // Delivery to the importer and its receipt are not recorded in the system yet.
      "08": project ? deliveryStage(data, project) : offline("专家签字后可下载交付包；发给进口商暂在系统外进行"),
      "09": project ? defaultsOnly ? { state: "OFFLINE", summary: "成品采用欧盟默认值；不生成企业实测排放核查结论，申报凭证须留档", tasks: [] }
        : verificationStage(data, project) : { state: "WAITING", summary: "等待年度项目", tasks: [] },
    };
    if (contributorOnly) {
      for (const id of ["03", "04", "07", "08", "09"]) byStage[id] = { state: "WAITING", summary: "由项目协调人管理", tasks: [] };
      if (!records.some((record) => record.kind === "material_request" && record.dataItemCode !== "UNFILED_DOCUMENTS"))
        byStage["06"] = { state: "WAITING", summary: "等待项目协调人分配材料", tasks: [] };
    }
    const stages = STAGES.map(([id, title, owner]) => ({ id, title, owner, ...byStage[id] }));
    // Every task says who can do it and names those people in this enterprise.
    for (const stage of stages) for (const item of stage.tasks) {
      // Customers see the phase of the year, not the stage number.
      item.phaseTitle = (PHASES.find((phase) => phase.stages.includes(stage.id)) || {}).title || stage.title;
      item.roles = item.roles || EDITORS;
      item.who = whoFor(data, item.roles);
      item.canAct = item.roles.some((role) => roles.includes(role));
    }
    // Someone outside is waiting on a reply to a verification finding or an expert's return;
    // otherwise the first open stage, except that 06 only waiting on later quarters gives way
    // to a later stage with work that can be done now.
    const waitedOn = stages.find((stage) => stage.state === "OPEN" && ((stage.id === "09" && !stage.tasks[0]?.seal) || (stage.id === "07" && stage.tasks[0]?.returned)));
    const firstOpen = stages.find((stage) => stage.state === "OPEN" && !stage.tasks.every((item) => item.ongoing));
    const current = waitedOn || firstOpen || stages.find((stage) => stage.state === "OPEN") || null;
    const next = current ? { stageId: current.id, stageTitle: current.title, phaseTitle: (PHASES.find((phase) => phase.stages.includes(current.id)) || {}).title, owner: current.owner, who: current.tasks[0]?.who || current.owner,
      ...current.tasks[0], canAct: current.tasks[0] ? current.tasks[0].canAct : canEdit } : null;
    // What this person can do now, in stage order; optional work last.
    const mine = stages.filter((stage) => stage.state === "OPEN").flatMap((stage) => stage.tasks.filter((item) => item.canAct)
      .map((item) => ({ ...item, stageId: stage.id, stageTitle: stage.title })))
      // Returned to the person who entered it comes first for them; optional work last.
      .sort((a, b) => Number(Boolean(b.returnedToMe)) - Number(Boolean(a.returnedToMe)) || Number(Boolean(a.optional)) - Number(Boolean(b.optional)));
    return { project, stages, next, mine, phases: phasesOf(stages, next, project) };
  }

  // What the customer sees: five phases of the year (the demo workspace's full-year flow).
  // Each phase groups stages 00–09; those stay available as the detailed progress.
  const PHASES = Object.freeze([
    { n: "01", title: "年度范围", stages: ["00", "01", "02", "03"], when: (y) => `${y} 年 1 月`, who: "你 · Lumino 专家",
      desc: "确认出口欧盟的产品与 CN 编码、实际生产的设施、前体和外协工序。产品与设施是跨年度主档，年度项目只引用。",
      outputs: ["出口欧盟的产品与 CN 编码", "生产设施与生产关系", "前体与外协工序", "具名确认的年度范围"], gate: "开通服务后开始", view: "products" },
    { n: "02", title: "监测计划", stages: ["04"], when: (y) => `${y} 年 1–2 月`, who: "Lumino 专家编制 · 你签收",
      desc: "每类数据用什么方法、从哪里来、由谁负责；没有实测数据时怎样使用默认值。签收后系统按计划建立材料清单。",
      outputs: ["监测计划", "材料清单与负责人", "默认值使用规则"], gate: "需要年度范围确认", view: "plan" },
    { n: "03", title: "季度数据循环", stages: ["05", "06"], when: (y) => `${y} Q1–Q4`, who: "上传资料 · Agent 读出 · 管理员或协调人确认", quarters: true,
      desc: "每季度重复：上传资料 → Agent 读出用量并标明原文出处 → 具名确认 → 选用于本年度。缺的资料，Agent 会提醒。",
      outputs: ["每季度已确认的产量、前体与能源数据"], gate: "年度项目启动后即可收资", view: "data-calculation" },
    { n: "04", title: "计算与年度报告", stages: ["07"], when: (y) => `${Number(y) + 1} 年 1–2 月`, who: "你锁定输入 · Lumino 专家复核签字",
      desc: "锁定全年已确认的数据，计算每个产品的隐含排放和证书成本，并与欧盟默认值比较；Lumino 专家复核签字后形成交付包。",
      outputs: ["输入快照", "单位产品隐含排放与证书成本", "专家复核签字"], gate: "需要全年数据确认并选用", view: "data-calculation" },
    { n: "05", title: "核查与交付", stages: ["08", "09"], when: (y) => `${Number(y) + 1} 年 3–4 月`, who: "内部审批人批准 · 第三方核查 · 你发给进口商",
      desc: "审批人批准交付包；第三方核查员审阅数据与原件并出具结论；交付包发给进口商用于其年度申报。",
      outputs: ["审批后的交付包", "第三方核查结论", "发给进口商的记录"], gate: "需要专家复核签字", view: "cbam-deliverables" },
  ]);

  function phasesOf(stages, next, project) {
    const year = project?.year || new Date().getFullYear();
    const byId = new Map(stages.map((stage) => [stage.id, stage]));
    const list = PHASES.map((phase) => {
      const own = phase.stages.map((id) => byId.get(id)).filter(Boolean);
      const done = own.every((stage) => stage.state === "DONE");
      const offline = !done && own.every((stage) => ["DONE", "OFFLINE"].includes(stage.state));
      const current = Boolean(next && phase.stages.includes(next.stageId));
      const open = own.some((stage) => stage.state === "OPEN");
      const state = done ? "DONE" : current ? "CURRENT" : open ? "OPEN" : offline ? "OFFLINE" : "TODO";
      return { n: phase.n, title: phase.title, when: phase.when(year), who: phase.who, desc: phase.desc, outputs: phase.outputs, gate: phase.gate,
        view: phase.view, quarters: Boolean(phase.quarters), state, stages: own };
    });
    const current = list.find((phase) => phase.state === "CURRENT") || list.find((phase) => phase.state === "OPEN") || null;
    return { list, current, done: list.filter((phase) => phase.state === "DONE").length };
  }

  return { STAGES, PHASES, cbamProgress };
});
