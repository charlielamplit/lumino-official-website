"use strict";

const { writeXlsx } = require("./xlsx-writer");

const text = (value) => value == null ? "" : String(value);
const date = (value) => value ? new Date(value).toISOString().slice(0, 16).replace("T", " ") : "";
const frequency = { PER_BATCH: "每批", DAILY: "每日", MONTHLY: "每月", QUARTERLY: "每季度", ANNUAL: "每年", ON_CHANGE: "变更时" };
const applicability = { APPLICABLE: "适用", NOT_APPLICABLE: "不适用", UNDECIDED: "待判断" };

// The workbook represents one immutable published revision, never the current draft.
function monitoringPlanWorkbook(plan, year) {
  if (!plan || !["PUBLISHED", "CHANGES_REQUESTED", "SIGNED"].includes(plan.status) || !plan.contentSha256)
    throw new Error("只有已发布的监测计划版本可以导出");
  const sections = plan.content.sections || [];
  const data = sections.find((section) => section.id === "data")?.items || [];
  const controls = sections.find((section) => section.id === "controls")?.items || [];
  const lines = sections.filter((section) => Array.isArray(section.lines));
  const sheets = [
    { name: "版本与责任", widths: [24, 90], rows: [
      ["项目", "内容"], ["年度", text(year)], ["版本", plan.revision], ["状态", plan.status],
      ["文件性质", "监测计划摘要与数据收集清单；不等于完整的正式英文监测计划书"],
      ["编制专家", text(plan.preparedBy)], ["编制时间", date(plan.preparedAt)],
      ["复核人", text(plan.reviewedBy)], ["发布人", text(plan.publishedBy)], ["发布时间", date(plan.publishedAt)],
      ["企业签收或要求修改人", text(plan.decidedBy)], ["决定时间", date(plan.decidedAt)],
      ["决定说明", text(plan.decisionNote)], ["计划内容 SHA-256", plan.contentSha256],
      ["范围是否仍与当前一致", plan.current ? "是" : "否，当前范围已变化；本文件保留历史版本"],
      ["资料来源", "客户确认的年度产品、CN 编码、设施、前体及生产关系；系统模板生成初稿"],
      ["人工维护", "Lumino 编制专家修改方法、频次、责任岗位、备注及质量控制项；复核人审核，企业签收"],
    ] },
    { name: "范围与路线", widths: [26, 110], rows: [["章节", "内容"], ...lines.flatMap((section) => (section.lines || []).map((line) => [section.title, line]))] },
    { name: "数据收集计划", widths: [28, 43, 70, 65, 16, 24, 60, 60, 65], rows: [["设施", "数据项", "建议材料与单据", "收集方法", "频次", "责任岗位", "实际数据来源", "交叉核对与差异处理", "备注"],
      ...data.map((item) => [text(item.facilityName), text(item.title), (item.documents || []).join("、"), text(item.method), frequency[item.frequency] || text(item.frequency), text(item.owner), text(item.source), text(item.check), text(item.note)])] },
    { name: "质量控制", widths: [28, 34, 18, 80, 28, 28, 48, 55], rows: [["设施", "控制项", "适用性", "实际执行程序", "频次或触发条件", "责任岗位", "形成的记录", "不适用原因"],
      ...controls.map((item) => [text(item.facilityName), text(item.title), applicability[item.applicability] || "待判断", text(item.procedure), text(item.frequency), text(item.ownerRole), text(item.record), text(item.reason)])] },
  ];
  return { bytes: writeXlsx(sheets), filename: `CBAM-监测计划摘要-${year}-第${plan.revision}版.xlsx`, asciiName: `cbam-monitoring-plan-summary-${year}-v${plan.revision}.xlsx` };
}

module.exports = { monitoringPlanWorkbook };
