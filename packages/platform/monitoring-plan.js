"use strict";

const { stepStatus } = require("./outsourced-steps.js");
const { annexItems } = require("./monitoring-plan-annex.js");

// Drafts the monitoring plan from the confirmed scope. The draft says, per facility,
// which data are collected, how, from which documents and how often; Lumino edits it,
// the customer signs it, and signing creates the material plans. Earlier edits of an
// item (same key) are kept when the scope changes and a new revision is drafted.
const STEPS = { COATING: "喷涂", HEAT_TREATMENT: "热处理", BLASTING: "喷砂", GALVANIZING: "热浸镀锌", PLATING: "电镀", OTHER: "其他" };
const FREQUENCIES = ["PER_BATCH", "DAILY", "MONTHLY", "QUARTERLY", "ANNUAL", "ON_CHANGE"];
const LEGACY_PRECURSOR_METHOD = "向供应商索取本年度经第三方核查的排放声明与核查报告；上一年度的声明不能用于本年度，没有时使用欧盟默认值。";
const precursorMethod = (year) => `前体实际值按生产年份判断：有生产年份证据和该年份经核查排放报告时可采用；没有生产年份证据时按本报告年度判断。${Number(year) === 2026
  ? "2026 年期初外购库存按 2026 默认值处理；期初自产库存可用 2026 年实际值作代理（手册允许，待前体库存核算功能接通）。"
  : "上年库存有上年经核查排放报告时可按该报告 K 表结转；没有时须逐条录入，不能按 stocks 处理。"}当前平台尚未完成跨年生产年份证据联动，历史声明先存档核实，不能仅凭声明年份认定适用；缺合格实际值时使用欧盟默认值。`;
const CONTROL_TYPES = [
  ["MEASUREMENT", "计量设备质量保证", "说明仪表检查、校准、溯源及无法校准时的替代措施"],
  ["DATA_FLOW", "数据流风险评估", "说明从原始记录到报告数值的错误风险和核对方法"],
  ["IT_SYSTEM", "信息系统质量保证", "说明相关系统的权限、变更、备份及数据完整性检查"],
  ["DUTIES", "职责分离与人员能力", "说明数据录入、确认、复核的岗位及所需能力"],
  ["REVIEW", "内部复核与数据验证", "说明交叉核对、异常复核和复核结果记录"],
  ["CORRECTION", "纠正与纠正措施", "说明发现错误后如何更正、追因和验证措施有效性"],
  ["OUTSOURCED", "外包过程控制", "说明外协数据如何取得、核对及追证；不适用时说明原因"],
  ["RECORDS", "记录与文档版本管理", "说明原件、校准、复核、修订记录的保管与版本关系"],
];

const controlText = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
function controlComplete(control) {
  const unresolved = (value) => /\[\[|待核|待确认|待企业|建议程序/.test(String(value || ""));
  if (control.applicability === "NOT_APPLICABLE") return control.reason.length >= 5 && !unresolved(control.reason);
  return control.applicability === "APPLICABLE" && control.procedure.length >= 8
    && control.frequency.length >= 2 && control.ownerRole.length >= 2 && control.record.length >= 2
    && ![control.procedure, control.frequency, control.ownerRole, control.record].some(unresolved);
}

function controlProposal(plan, item) {
  const data = plan.sections.find((section) => section.id === "data")?.items.filter((row) => row.facilityId === item.facilityId) || [];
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
    frequency: `计划数据收集周期：${cadence}；控制执行频次待企业核对`,
    ownerRole: owners ? `${owners}；控制责任岗位待企业核对` : "待企业核对责任岗位",
    record: `${documents}；[[实际记录及存放位置待企业核对]]`, reason: "" };
}

function editControl(plan, key, fields = {}) {
  const control = plan.sections.find((section) => section.id === "controls")?.items.find((item) => item.key === key);
  if (!control) return null;
  const applicability = fields.applicability === undefined ? control.applicability : String(fields.applicability);
  if (!["UNDECIDED", "APPLICABLE", "NOT_APPLICABLE"].includes(applicability)) return null;
  Object.assign(control, { applicability,
    procedure: controlText(fields.procedure ?? control.procedure, 800),
    frequency: controlText(fields.frequency ?? control.frequency, 120),
    ownerRole: controlText(fields.ownerRole ?? control.ownerRole, 120),
    record: controlText(fields.record ?? control.record, 300),
    reason: controlText(fields.reason ?? control.reason, 300) });
  control.reviewed = controlComplete(control);
  control.confirmed = false;
  const qualityChapter = plan.sections.find((section) => section.id === "annex")?.items.find((row) => row.number === 22);
  if (qualityChapter) qualityChapter.confirmed = false;
  return control;
}

function draftPlan(content, { year, previous = null, scopeChanged = false } = {}) {
  const products = new Map(content.products.map((item) => [item.id, item]));
  const label = (item) => `${item.name}${item.variant ? ` · ${item.variant}` : ""}（CN ${item.cnCode}）`;
  const kept = new Map((previous?.sections?.find((section) => section.id === "data")?.items || []).map((item) => [item.key, item]));
  const keptControls = new Map((previous?.sections?.find((section) => section.id === "controls")?.items || []).map((item) => [item.key, item]));
  const items = [];
  const add = (item) => {
    const before = kept.get(item.key);
    items.push(before ? { ...item, method: item.dataItemCode === "PRECURSOR_SEE" && before.method === LEGACY_PRECURSOR_METHOD ? item.method : before.method,
      frequency: before.frequency, owner: before.owner, note: before.note, source: before.source || "", check: before.check || "", confirmed: false }
      : { owner: "", note: "", source: "", check: "", ...item, confirmed: false });
  };
  const routes = [];
  const suppliers = [];
  const controls = [];

  for (const product of content.products.filter((item) => item.cbamMethod === "EU_DEFAULT")) {
    routes.push(`${label(product)}：成品采用欧盟默认值；原产国 ${product.country || "待确认"}，申报数量 ${product.quantityTonnes || "待确认"} 吨。`);
    add({ key: `${product.id}|EU_DEFAULT`, facilityId: null, facilityName: "申报资料", dataItemCode: "SCOPE_DOCUMENTS", stage: "SCOPE",
      title: `${product.name} · 默认值来源与申报留档`,
      method: "核对 CN 编码、原产国、申报数量及欧盟当年默认值和生产路线；上传报关或发运数量凭证，默认值表版本与具名确认记录随测算留存。",
      documents: ["报关单", "发运台账或申报数量凭证", "系统留存的欧盟默认值表版本"], frequency: "ANNUAL", request: true });
  }

  for (const facility of content.facilities) {
    const links = content.links.filter((link) => link.facilityId === facility.id && products.get(link.productId)?.cbamMethod !== "EU_DEFAULT");
    if (!links.length) continue;
    for (const [code, title, prompt] of CONTROL_TYPES) {
      const key = `${facility.id}|${code}`;
      const before = keptControls.get(key);
      controls.push({ key, facilityId: facility.id, facilityName: facility.name, code, title, prompt,
        applicability: before?.applicability || "UNDECIDED", procedure: before?.procedure || "", frequency: before?.frequency || "",
        ownerRole: before?.ownerRole || "", record: before?.record || "", reason: before?.reason || "", reviewed: false, confirmed: false });
    }
    const made = links.map((link) => products.get(link.productId)).filter(Boolean);
    const precursors = made.flatMap((product) => product.precursors || []);
    routes.push(`${facility.name}（${facility.location}）生产：${made.map(label).join("；")}。`);
    for (const link of links) {
      for (const step of link.outsourced || []) {
        routes.push(`${facility.name} · ${label(products.get(link.productId))} 外协${STEPS[step.step] || step.step}（${step.contractor}）：${{ COUNTED: "计入，收集外协厂用气", EXCLUDED: "按法规不计入", INDIRECT_ONLY: "用电，不计入", REVIEW: "待专业判断", FUEL_NOT_SUPPORTED: "燃料暂不支持，待专业判断", ENERGY_UNKNOWN: "用能待确认" }[stepStatus(step)]}。`);
        add({ key: `${facility.id}|OUTSOURCED_MOVEMENT|${link.productId}|${step.step}|${step.contractor}`, facilityId: facility.id, facilityName: facility.name,
          dataItemCode: "OUTSOURCED_MOVEMENT", stage: "OUTSOURCING", title: `外协往返 · ${STEPS[step.step] || step.step} · ${products.get(link.productId)?.name || ""}`,
          method: "按产品和批次分别核对发出、回厂及损耗，关联外协厂和工序；排放归属仍由专家按实际边界判断。",
          documents: ["外发送货单", "回厂验收单", "差异及质检记录"], frequency: "PER_BATCH", request: true });
        if (stepStatus(step) === "COUNTED") add({ key: `${facility.id}|OUTSOURCED_GAS_NM3|${link.productId}|${step.step}|${step.contractor}`, facilityId: facility.id, facilityName: facility.name, stage: "OUTSOURCING",
          dataItemCode: "OUTSOURCED_GAS_NM3", title: `外协${STEPS[step.step]}用气 · ${step.contractor} · ${products.get(link.productId)?.name || ""}`,
          method: "外协厂按批次计量的用气，或年度用气总量按件数、重量或面积分摊到本企业产品；分摊依据须可核查。", documents: ["外协厂批次计量记录", "外协厂年度数据确认函", "外协厂燃气账单"], frequency: "ANNUAL", request: true });
      }
    }
    if (precursors.length) {
      add({ key: `${facility.id}|RAW_RECEIPT`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "RAW_RECEIPT", stage: "MATERIAL",
        title: "原材料采购与入库", method: "逐批记录采购、实际到货、验收入库和供应商/实际生产厂；采购量与入库量分别留存，不自动作为本期消耗量。",
        documents: ["采购合同与发票", "到货及入库单", "称重与质保书"], frequency: "PER_BATCH", request: true });
      add({ key: `${facility.id}|PRECURSOR_T`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "PRECURSOR_T", stage: "MATERIAL", title: "前体领用与实际消耗",
        method: "按产品、前体及生产批次记录实际领用；与采购、入库、退料、库存变化及边角料交叉核对。缺少领料记录时，由专家核定可追溯的替代方法，不将采购或入库量直接等同消耗量。", documents: ["生产领料单", "原料入库单", "采购发票", "期初期末库存及退料记录", "边角料记录"], frequency: "PER_BATCH", request: true });
      add({ key: `${facility.id}|RAW_BALANCE`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "RAW_BALANCE", stage: "MATERIAL",
        title: "原料库存、退料与边角料对账", method: "按前体核对期初库存、入库、领用、退料、期末库存和边角料；在制品与损耗单列，差异由企业调查并留痕，阈值由专家按实际流程确定。",
        documents: ["期初期末盘点记录", "退料与边角料记录", "月度对账单"], frequency: "MONTHLY", request: true });
    }
    add({ key: `${facility.id}|PRODUCTION_T`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "PRODUCTION_T", stage: "PRODUCTION", title: "产品合格产量",
      method: "按产品和生产批次统计合格品产量，以生产记录及成品入库为主要来源；与出库、出口和库存变化交叉核对。缺少直接记录时，由专家核定替代方法，不将出口量直接等同产量。", documents: ["生产及合格品入库记录", "成品出库台账", "出口报关单", "库存记录"], frequency: "PER_BATCH", request: true });
    add({ key: `${facility.id}|FINISHED_MOVEMENT`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "FINISHED_MOVEMENT", stage: "FINISHED",
      title: "成品入库、出库与出口", method: "按产品、CN、批次分别记录合格品入库、出库、出口目的地与数量，并与期初期末库存、报关及销售单据核对；不把出库或出口自动等同生产。",
      documents: ["成品入库及出库台账", "装箱单与称重单", "出口报关单与销售发票"], frequency: "PER_BATCH", request: true });
    if (precursors.some((item) => item.sourcing === "PURCHASED")) {
      add({ key: `${facility.id}|PRECURSOR_SEE`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "PRECURSOR_SEE", stage: "MATERIAL", title: "供应商排放声明",
        method: precursorMethod(year), documents: ["供应商排放声明", "第三方核查报告"], frequency: "ANNUAL", request: true });
    }
    for (const precursor of precursors.filter((item) => item.sourcing === "PURCHASED")) {
      suppliers.push(`${facility.name}：前体 CN ${precursor.cnCode}，供应商 ${precursor.supplier}${precursor.producer ? `，实际生产厂 ${precursor.producer}` : ""}${precursor.country ? `（${precursor.country}）` : ""}。`);
    }
    add({ key: `${facility.id}|ELECTRICITY_FLOW`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "ELECTRICITY_FLOW", stage: "ENERGY",
      title: "电力购入、自发自用与外送", method: "企业核对总表、购电、自发电、自用和外送的实际记录；由专家判断本年度间接排放及披露口径，不自动计入直接排放。",
      documents: ["电表读数与电费单", "自发电及上网结算记录", "计量器具与校准记录"], frequency: "MONTHLY", request: true });
    add(facility.noFuelYear === String(year)
      ? { key: `${facility.id}|FUEL`, facilityId: facility.id, facilityName: facility.name, dataItemCode: null, stage: "ENERGY", title: "厂内燃料", method: `企业已声明 ${year} 年厂内无燃料燃烧；如有变化须更正声明。`, documents: [], frequency: "ANNUAL", request: false }
      : { key: `${facility.id}|FUEL`, facilityId: facility.id, facilityName: facility.name, dataItemCode: null, stage: "ENERGY", title: "厂内燃料（天然气、煤、焦炭、柴油、液化石油气等）",
        method: "逐月账单或计量读数；天然气注明体积的温度基准。没有燃料燃烧须书面声明。可直接上传账单，由 Agent 判断归属。", documents: ["能源账单", "仪表读数", "用量台账"], frequency: "QUARTERLY", request: false });
  }

  return {
    version: 3,
    languageWorkflow: "ZH_FIRST",
    ledgerFormReviews: Object.fromEntries(Object.entries(previous?.ledgerFormReviews || {}).map(([key, row]) => [key, { fields: row.fields, confirmed: false }])),
    year: String(year),
    sections: [
      { id: "scope", title: "1 · 范围与边界", lines: [
        `申报年度：${year}。纳入的产品：${content.products.map(label).join("；") || "无"}。`,
        "系统边界、直接或间接排放及每项工序的归属，须按适用货物和实际生产路线逐项由专家判断，并保留依据。",
        "外协工序和排除项不能仅凭工序名称或是否外包自动判定。"] },
      { id: "routes", title: "2 · 设施与生产路线", lines: routes },
      { id: "data", title: "3 · 数据链与收集方法", items },
      { id: "suppliers", title: "4 · 供应商与前体", lines: suppliers.length ? [...new Set(suppliers)] : ["没有外购前体。"] },
      { id: "defaults", title: "5 · 默认值的使用", lines: [
        "前体实际值、适用年度及默认值路径应逐项核对证据和规则，不能把缺少供应商声明直接视为已批准默认值。",
        "出现外协或其他数据缺口时，应登记缺口、追补证据并由专家评估适用的保守替代方法；不得自动将整件产品切换为默认值。"] },
      { id: "quality", title: "6 · 数据质量要求", lines: [
        "每个数值都要有原始单据，并由企业具名人员确认后才用于计算。",
        "采购量、入库量、领用量分开记录，不相加；优先领用量。",
        "数据须覆盖全年；跨期间或缺月的须说明原因。"] },
      { id: "controls", title: "7 · 数据质量控制体系", items: controls },
      { id: "annex", title: "附件 II A.5 · 中文确认稿章节", items: annexItems(previous?.sections?.find((section) => section.id === "annex")?.items, scopeChanged, true) },
    ],
  };
}

// Keys and suggested documents stay bound to the confirmed scope; actual sources and checks are expert-reviewed fields.
function editItem(plan, key, { method, owner, frequency, note, source, check }) {
  const data = plan.sections.find((section) => section.id === "data");
  const item = data?.items.find((row) => row.key === key);
  if (!item) return null;
  const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  if (method !== undefined) item.method = text(method, 500) || item.method;
  if (owner !== undefined) item.owner = text(owner, 60);
  if (note !== undefined) item.note = text(note, 300);
  if (source !== undefined) item.source = text(source, 300);
  if (check !== undefined) item.check = text(check, 500);
  if (frequency !== undefined && FREQUENCIES.includes(frequency)) item.frequency = frequency;
  item.confirmed = false;
  const formReviews = plan.ledgerFormReviews || {};
  for (const [formKey, review] of Object.entries(formReviews)) if (formKey.startsWith(`${item.facilityId}|`)) review.confirmed = false;
  const methodChapter = plan.sections.find((section) => section.id === "annex")?.items.find((row) => row.number === 7);
  if (methodChapter) methodChapter.confirmed = false;
  return plan;
}

module.exports = { draftPlan, editItem, editControl, controlComplete, controlProposal, CONTROL_TYPES, FREQUENCIES };
