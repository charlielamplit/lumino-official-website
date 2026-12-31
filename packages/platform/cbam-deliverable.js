"use strict";

const { writeXlsx } = require("./xlsx-writer.js");
const { DATA_ITEMS } = require("./data-items.js");

// The deliverable of one signed estimate: an emissions communication draft laid out by
// the fields of the EU communication template, and the calculation workpaper behind it.
// Built only from the frozen snapshot, its estimate and the expert's signature, so the
// same inputs always give the same file.
const BASIS = { QUALIFIED_OUTPUT: "合格品产量", TOTAL_OUTPUT: "总产出", EXPORTED_QUANTITY: "海关出口量", PURCHASED_QUANTITY: "采购量", RECEIVED_QUANTITY: "入库量",
  ISSUED_QUANTITY: "领用量", DIRECT_SEE: "单位直接排放", EMBEDDED_ALLOCATION: "单位免费配额", BATCH_METERED: "批次计量", SHARE_ALLOCATED: "按份额分摊" };
const SOURCE = { VERIFIED_SUPPLIER: "供应商已核查声明", EU_DEFAULT: "欧盟默认值（含加价）" };
const METHODS = { EU_DEFAULT: "成品欧盟默认值", MIXED: "成品实际值、前体默认值", ACTUAL: "成品与前体实际值", LEGACY_ACTUAL: "历史实际数据路径" };
const STEPS = { COATING: "喷涂", HEAT_TREATMENT: "热处理", BLASTING: "喷砂", GALVANIZING: "热浸镀锌", PLATING: "电镀", OTHER: "其他" };
const ENERGY = { ELECTRIC: "用电", NATURAL_GAS: "天然气", OTHER_FUEL: "其他燃料", UNKNOWN: "不清楚" };
const STEP_STATUS = { COUNTED: "计入", EXCLUDED: "不计入（法规排除）", INDIRECT_ONLY: "不计入（仅间接排放）", REVIEW: "待专业判断", FUEL_NOT_SUPPORTED: "燃料暂不支持", ENERGY_UNKNOWN: "用能不明" };
const NOTES = { INTERNAL_ONLY: "内部测算，不是经第三方核查的排放结果，不能直接用于申报。", DIRECT_ONLY: "只计直接排放。", DEFAULT_GOODS: "成品采用欧盟默认值，保留原产地、数量和默认值来源；未产生企业实测排放报告。", OUTSOURCED_AS_DECLARED: "外协工序以企业声明为准。",
  COST_PER_TONNE: "证书数按每吨产品计。", LISTED_PRECURSORS_ONLY: "只计已列出的前体。", STOCK_CHANGE_NOT_INCLUDED: "按采购量或入库量计算的，未扣除库存变化。", PARTIAL_YEAR: "有产品的产量未覆盖全年。",
  FUEL_BY_OUTPUT: "设施的燃料排放按产量分摊到该设施的各产品。" };
const { ISSUE_LABELS } = require("./estimate-labels.js");
const FACTOR_NAMES = { NATURAL_GAS_NM3: "天然气（Nm³）", OUTSOURCED_GAS_NM3: "外协工序用气（Nm³）", ANTHRACITE_T: "无烟煤（t）", BITUMINOUS_T: "烟煤（t）", COAL_T: "煤（t）", COKE_T: "焦炭（t）", DIESEL_L: "柴油（L）", LPG_T: "液化石油气（t）" };

// Dates and times as the enterprise reads them: Beijing time, as on the pages.
const beijing = (value) => new Date(new Date(value).getTime() + 8 * 3600 * 1000).toISOString();
const day = (value) => (value ? beijing(value).slice(0, 10) : "");
const time = (value) => (value ? `${beijing(value).replace("T", " ").slice(0, 16)}（北京时间）` : "");
const num = (value) => (value === null || value === undefined || value === "" ? "" : Number(value));

function deliverableSheets({ tenantName, year, content, cbam }) {
  const snapshot = cbam.snapshots[0];
  const estimate = cbam.estimate;
  const review = cbam.review;
  const facilities = new Map(content.facilities.map((item) => [item.id, item.name]));
  const products = new Map(content.products.map((item) => [item.id, item]));
  const productName = (id) => { const item = products.get(id); return item ? `${item.name}${item.variant ? ` · ${item.variant}` : ""}` : ""; };

  const cover = [["项目", "内容"],
    ["企业", tenantName], ["年度", year],
    ["文件性质", estimate.products.every((item) => item.method === "EU_DEFAULT")
      ? "欧盟默认值测算与申报资料底稿：产品采用欧盟默认值，不包含企业实际排放报告；基于具名确认的年度范围与锁定快照，经 Lumino 专家复核；不是第三方核查结果。"
      : "排放数据通报草稿与计算底稿：按欧盟通报模板的字段整理，基于企业锁定的输入快照与内部测算，经 Lumino 专家复核签字；不是第三方核查结果。"],
    ["输入快照", `第 ${snapshot.revision} 版 · ${snapshot.createdBy} · ${day(snapshot.createdAt)}`], ["快照校验码", snapshot.sha256],
    ["内部测算", `${estimate.createdBy} · ${day(estimate.createdAt)}`], ["测算校验码", estimate.sha256], ["数据包", estimate.dataPack || ""],
    ["专家复核", `${review.reviewer} · ${review.independentReview === false ? "未独立复核" : review.independentReview === true ? "独立复核" : "历史版本未记录独立性"} · 复核通过并签字 · ${time(review.createdAt)}`],
    ...(review.samePersonReason ? [["同人复核原因", review.samePersonReason]] : []),
    // Whether the enterprise released this version: a file downloaded before is marked so.
    ["企业批准", cbam.approval?.current ? `${cbam.approval.approvedBy} · 批准发给进口商 · ${time(cbam.approval.createdAt)}${cbam.approval.note ? ` · ${cbam.approval.note}` : ""}` : cbam.approvalReturn?.current
      ? `${cbam.approvalReturn.returnedBy} · ${time(cbam.approvalReturn.createdAt)} 退回：${cbam.approvalReturn.reason}；仅供内部整改，请勿发给进口商`
      : "尚未经企业批准，仅供审阅，请勿发给进口商"],
    ...(estimate.notes || []).map((code, index) => [index ? "" : "说明", NOTES[code] || code]),
    // Production and precursors over different quarters, locked with a stated reason.
    ...(snapshot.periodException ? [["期间不一致", snapshot.periodException.mismatches.map((item) => `${facilities.get(item.facilityRecordId) || ""} · ${productName(item.productRecordId)}：产量 ${item.production.join("、") || "无"}，前体 ${item.precursor.join("、") || "无"}`).join("；")],
      ["原因", `${snapshot.periodException.reason}（${snapshot.periodException.acceptedBy} 说明）`]] : []),
    // The factors the estimate used, as the expert set them.
    ...Object.entries(estimate.fuelFactors || {}).map(([code, factor], index) => [index ? "" : "排放因子", `${FACTOR_NAMES[code] || code}：低位发热量 ${factor.ncv} GJ/单位 × 排放因子 ${factor.ef} t CO₂/GJ；出处：${factor.source}（${factor.approvedBy} 确定）`])];

  const summary = [["设施", "产品", "CN 编码", "核算方法", "原产国", "数量口径", "数量（吨）", "单位直接排放（tCO₂e/t）", "前体嵌入排放（tCO₂e/t）", "单位隐含排放 SEE（tCO₂e/t）", "单位免费配额 SEFA（tCO₂e/t）", "每吨产品证书数", "未给出数值的原因"],
    ...estimate.products.map((item) => [facilities.get(item.facilityRecordId) || "", `${item.name}${item.variant ? ` · ${item.variant}` : ""}`, item.cnCode,
      METHODS[item.method] || "实际数据路径", item.country || "", item.method === "EU_DEFAULT" ? "企业声明申报数量" : "合格品产量", num(item.output),
      num(item.ownDirect), item.method === "EU_DEFAULT" || item.see === null ? "" : Number((item.see - (item.ownDirect || 0)).toFixed(6)), num(item.see), num(item.allocation?.sefa), num(item.certificates),
      (item.issues || []).map((issue) => ISSUE_LABELS[issue.code] || issue.code).join("；")])];

  const precursors = [["产品", "前体 CN 编码", "来源", "供应商", "实际生产厂", "原产国", "用量（吨）", "用量口径", "单位嵌入排放（tCO₂e/t）", "数值来源"],
    ...estimate.products.flatMap((item) => (item.precursors || []).map((line) => [`${item.name}${item.variant ? ` · ${item.variant}` : ""}`, line.cnCode, line.sourcing === "OWN" ? "自产" : "外购",
      line.supplier || "", line.producer || "", line.country || "", num(line.quantity), BASIS[line.basis] || "", num(line.value), SOURCE[line.source] || line.source || ""]))];

  const outsourced = [["产品", "工序", "外协厂", "主要用能", "处理"],
    ...estimate.products.flatMap((item) => (item.outsourced || []).map((row) => [`${item.name}${item.variant ? ` · ${item.variant}` : ""}`, STEPS[row.step] || row.step, row.contractor, ENERGY[row.energy] || row.energy, STEP_STATUS[row.status] || row.status]))];

  const inputs = [["数据项", "设施", "产品", "原始数值", "原始单位", "换算后数值", "单位", "期间起", "期间止", "口径", "单据号", "数据版本"],
    ...(cbam.bindings || []).map((item) => [DATA_ITEMS[item.dataItemCode]?.title || item.dataItemCode, facilities.get(item.facilityRecordId) || "", productName(item.productRecordId),
      String(item.rawValue), item.rawUnit, num(item.value), item.unit, item.periodStart, item.periodEnd, BASIS[item.outputBasis] || "", item.documentRef || "", `第 ${item.revision} 版`])];

  const scope = [["类别", "名称", "CN 编码 / 地点", "说明"],
    ...content.products.map((item) => ["产品", `${item.name}${item.variant ? ` · ${item.variant}` : ""}`, item.cnCode, item.origin === "RESALE" ? "外购转售" : `${METHODS[item.cbamMethod] || "实际数据路径"}；原产国 ${item.country || "未登记"}；申报数量 ${item.quantityTonnes || "未登记"} 吨；前体 ${item.precursors.length} 项`]),
    ...content.facilities.map((item) => ["设施", item.name, item.location, ""]),
    ...content.links.map((item) => ["生产关系", productName(item.productId), facilities.get(item.facilityId) || "", Array.isArray(item.outsourced) ? `外协 ${item.outsourced.length} 项` : "外协未说明"])];

  return [
    { name: "说明", rows: cover, widths: [16, 90] },
    { name: "产品汇总", rows: summary, widths: [14, 28, 12, 12, 18, 18, 20, 20, 14, 30] },
    { name: "前体", rows: precursors, widths: [28, 14, 8, 20, 20, 10, 12, 12, 18, 20] },
    { name: "外协工序", rows: outsourced, widths: [28, 12, 20, 12, 22] },
    { name: "计算底稿-输入", rows: inputs, widths: [20, 12, 24, 12, 10, 12, 8, 12, 12, 12, 16, 10] },
    { name: "年度范围", rows: scope, widths: [10, 30, 18, 20] },
  ];
}

const buildDeliverable = (input) => writeXlsx(deliverableSheets(input));

module.exports = { buildDeliverable, deliverableSheets };
