"use strict";

const { stepStatus } = require("./outsourced-steps.js");

// Drafts the monitoring plan from the confirmed scope. The draft says, per facility,
// which data are collected, how, from which documents and how often; Lumino edits it,
// the customer signs it, and signing creates the material plans. Earlier edits of an
// item (same key) are kept when the scope changes and a new revision is drafted.
const STEPS = { COATING: "喷涂", HEAT_TREATMENT: "热处理", BLASTING: "喷砂", GALVANIZING: "热浸镀锌", PLATING: "电镀", OTHER: "其他" };
const FREQUENCIES = ["QUARTERLY", "ANNUAL"];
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
  if (control.applicability === "NOT_APPLICABLE") return control.reason.length >= 5;
  return control.applicability === "APPLICABLE" && control.procedure.length >= 8
    && control.frequency.length >= 2 && control.ownerRole.length >= 2 && control.record.length >= 2;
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
  return control;
}

function draftPlan(content, { year, previous = null } = {}) {
  const products = new Map(content.products.map((item) => [item.id, item]));
  const label = (item) => `${item.name}${item.variant ? ` · ${item.variant}` : ""}（CN ${item.cnCode}）`;
  const kept = new Map((previous?.sections?.find((section) => section.id === "data")?.items || []).map((item) => [item.key, item]));
  const keptControls = new Map((previous?.sections?.find((section) => section.id === "controls")?.items || []).map((item) => [item.key, item]));
  const items = [];
  const add = (item) => {
    const before = kept.get(item.key);
    items.push(before ? { ...item, method: item.dataItemCode === "PRECURSOR_SEE" && before.method === LEGACY_PRECURSOR_METHOD ? item.method : before.method,
      frequency: before.frequency, owner: before.owner, note: before.note } : { owner: "", note: "", ...item });
  };
  const routes = [];
  const suppliers = [];
  const controls = [];

  for (const product of content.products.filter((item) => item.cbamMethod === "EU_DEFAULT")) {
    routes.push(`${label(product)}：成品采用欧盟默认值；原产国 ${product.country || "待确认"}，申报数量 ${product.quantityTonnes || "待确认"} 吨。`);
    add({ key: `${product.id}|EU_DEFAULT`, facilityId: null, facilityName: "申报资料", dataItemCode: "SCOPE_DOCUMENTS",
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
        ownerRole: before?.ownerRole || "", record: before?.record || "", reason: before?.reason || "", reviewed: false });
    }
    const made = links.map((link) => products.get(link.productId)).filter(Boolean);
    routes.push(`${facility.name}（${facility.location}）生产：${made.map(label).join("；")}。`);
    for (const link of links) {
      for (const step of link.outsourced || []) {
        routes.push(`${facility.name} · ${label(products.get(link.productId))} 外协${STEPS[step.step] || step.step}（${step.contractor}）：${{ COUNTED: "计入，收集外协厂用气", EXCLUDED: "按法规不计入", INDIRECT_ONLY: "用电，不计入", REVIEW: "待专业判断", FUEL_NOT_SUPPORTED: "燃料暂不支持，待专业判断", ENERGY_UNKNOWN: "用能待确认" }[stepStatus(step)]}。`);
        if (stepStatus(step) === "COUNTED") add({ key: `${facility.id}|OUTSOURCED_GAS_NM3|${link.productId}|${step.step}|${step.contractor}`, facilityId: facility.id, facilityName: facility.name,
          dataItemCode: "OUTSOURCED_GAS_NM3", title: `外协${STEPS[step.step]}用气 · ${step.contractor} · ${products.get(link.productId)?.name || ""}`,
          method: "外协厂按批次计量的用气，或年度用气总量按件数、重量或面积分摊到本企业产品；分摊依据须可核查。", documents: ["外协厂批次计量记录", "外协厂年度数据确认函", "外协厂燃气账单"], frequency: "ANNUAL", request: true });
      }
    }
    add({ key: `${facility.id}|PRODUCTION_T`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "PRODUCTION_T", title: "产品产量",
      method: "按产品统计合格品产量；没有排产或生产记录时以海关出口量为依据并注明。", documents: ["排产或生产记录", "出口报关单"], frequency: "QUARTERLY", request: true });
    const precursors = made.flatMap((product) => product.precursors || []);
    if (precursors.length) {
      add({ key: `${facility.id}|PRECURSOR_T`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "PRECURSOR_T", title: "前体用量",
        method: "按产品统计前体领用量；没有领料单时依次用入库量、采购量，并说明库存变化。", documents: ["生产领料单", "入库单", "采购发票"], frequency: "QUARTERLY", request: true });
    }
    if (precursors.some((item) => item.sourcing === "PURCHASED")) {
      add({ key: `${facility.id}|PRECURSOR_SEE`, facilityId: facility.id, facilityName: facility.name, dataItemCode: "PRECURSOR_SEE", title: "供应商排放声明",
        method: precursorMethod(year), documents: ["供应商排放声明", "第三方核查报告"], frequency: "ANNUAL", request: true });
    }
    for (const precursor of precursors.filter((item) => item.sourcing === "PURCHASED")) {
      suppliers.push(`${facility.name}：前体 CN ${precursor.cnCode}，供应商 ${precursor.supplier}${precursor.producer ? `，实际生产厂 ${precursor.producer}` : ""}${precursor.country ? `（${precursor.country}）` : ""}。`);
    }
    add(facility.noFuelYear === String(year)
      ? { key: `${facility.id}|FUEL`, facilityId: facility.id, facilityName: facility.name, dataItemCode: null, title: "厂内燃料", method: `企业已声明 ${year} 年厂内无燃料燃烧；如有变化须更正声明。`, documents: [], frequency: "ANNUAL", request: false }
      : { key: `${facility.id}|FUEL`, facilityId: facility.id, facilityName: facility.name, dataItemCode: null, title: "厂内燃料（天然气、煤、焦炭、柴油、液化石油气等）",
        method: "逐月账单或计量读数；天然气注明体积的温度基准。没有燃料燃烧须书面声明。可直接上传账单，由 Agent 判断归属。", documents: ["能源账单", "仪表读数", "用量台账"], frequency: "QUARTERLY", request: false });
  }

  return {
    version: 2,
    year: String(year),
    sections: [
      { id: "scope", title: "1 · 范围与边界", lines: [
        `申报年度：${year}。纳入的产品：${content.products.map(label).join("；") || "无"}。`,
        "系统边界按（EU）2025/2547 附件 I 对各类货物的规定；钢铁、铝产品只计直接排放。",
        "热浸镀锌、喷涂、热处理计入；电镀、切割、焊接、精整不计入。"] },
      { id: "routes", title: "2 · 设施与生产路线", lines: routes },
      { id: "data", title: "3 · 你需要提供的材料", items },
      { id: "suppliers", title: "4 · 供应商与前体", lines: suppliers.length ? [...new Set(suppliers)] : ["没有外购前体。"] },
      { id: "defaults", title: "5 · 默认值的使用", lines: [
        "前体没有供应商经核查的排放声明时，使用欧盟默认值（含年度加价），通常会提高隐含排放和证书成本。",
        "外协工序缺少可核查的用气数据时，不回填数值，该产品改按欧盟默认值整体估算并注明。"] },
      { id: "quality", title: "6 · 数据质量要求", lines: [
        "每个数值都要有原始单据，并由企业具名人员确认后才用于计算。",
        "采购量、入库量、领用量分开记录，不相加；优先领用量。",
        "数据须覆盖全年；跨期间或缺月的须说明原因。"] },
      { id: "controls", title: "7 · 数据质量控制体系", items: controls },
    ],
  };
}

// Owners and methods are the editable parts; keys, data items and documents are not.
function editItem(plan, key, { method, owner, frequency, note }) {
  const data = plan.sections.find((section) => section.id === "data");
  const item = data?.items.find((row) => row.key === key);
  if (!item) return null;
  const text = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  if (method !== undefined) item.method = text(method, 500) || item.method;
  if (owner !== undefined) item.owner = text(owner, 60);
  if (note !== undefined) item.note = text(note, 300);
  if (frequency !== undefined && FREQUENCIES.includes(frequency)) item.frequency = frequency;
  return plan;
}

module.exports = { draftPlan, editItem, editControl, controlComplete, CONTROL_TYPES, FREQUENCIES };
