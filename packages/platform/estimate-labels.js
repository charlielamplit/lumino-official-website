"use strict";

// Why a product has no number, in the words the customer and the verifier read.
// The portal pages keep the same wording (customer-pages.js).
const ISSUE_LABELS = Object.freeze({ RESALE_PRODUCT: "外购转售品", SECTOR_NOT_SUPPORTED: "目前只支持钢铁和铝", OUTPUT_MISSING: "缺少产量", OUTPUT_NOT_QUALIFIED: "产量不是合格品产量", FUEL_STATUS_UNKNOWN: "未说明厂内是否有燃料燃烧",
    FUEL_CONTRADICTION: "已声明无燃料，但有燃料数据", FUEL_FACTOR_NOT_APPROVED: "有燃料数据，但排放因子尚未由 Lumino 专家确定", PRECURSORS_NOT_LISTED: "未列出前体", OWN_PRECURSOR_NOT_SUPPORTED: "自产前体暂不支持",
    PRECURSOR_QUANTITY_MISSING: "缺少前体数量", PRECURSOR_ISSUE_MISSING: "该产品缺少领用量", ALLOCATION_NOT_POSSIBLE: "前体用于多个产品，缺少产量或单耗，无法分摊", PRECURSOR_OUTSIDE_OUTPUT_PERIOD: "前体单据日期不在产量期间内",
    SEVERAL_DECLARATIONS: "有多份供应商声明", DECLARATION_PERIOD: "供应商声明没有覆盖产量期间", ORIGIN_UNKNOWN: "前体或产品原产国未填写或无法识别", DEFAULT_NOT_AVAILABLE: "默认值表没有该原产国与编码", OUTSOURCED_STATUS_UNKNOWN: "未说明是否有外协工序",
    QUANTITY_MISSING: "缺少申报数量", SUPPLIER_DECLARATION_MISSING: "全实际值要求本年度经核查的供应商声明", DEFAULT_ROUTE_UNKNOWN: "默认值生产路线无法匹配免费配额基准",
    OUTSOURCED_REVIEW: "其他外协工序是否计入须由专业人员判断", OUTSOURCED_FUEL_NOT_SUPPORTED: "外协工序使用天然气以外的燃料，暂不支持", OUTSOURCED_ENERGY_UNKNOWN: "外协工序用能方式不清楚", OUTSOURCED_GAP: "外协工序缺少用气数据，登记为缺口（不按零处理）",
    OUTSOURCED_MIXED_BASIS: "同一外协工序混用了批次计量与比例分摊", OUTSOURCED_FACTOR_NOT_APPROVED: "已有外协用气数据，但排放因子尚未由 Lumino 专家确定",
    OUTSOURCED_TOTALS_DIFFER: "同一外协账单的期间、总量或分摊依据不一致", OUTSOURCED_OVER_ALLOCATED: "各产品分摊量合计超过外协厂总量", OUTSOURCED_OUTSIDE_OUTPUT_PERIOD: "外协用气期间不在产量期间内", OUTSOURCED_PERIOD_GAP: "外协用气没有覆盖全部产量期间",
    COST_YEAR_NOT_SUPPORTED: "目前只提供 2026 年的免费配额与证书成本", BENCHMARK_MISSING: "法规基准表没有该编码", PRODUCTION_ROUTE_NEEDED: "该编码的基准取决于本厂工艺路线，暂不支持", SUPPLIER_ALLOCATION_MISSING: "供应商声明没有经核查的免费配额数值", SUPPLIER_ALLOCATION_MISMATCH: "供应商的排放与免费配额不是同一声明、核查报告或期间", PRECURSOR_ROUTE_UNKNOWN: "无法确定前体的默认工艺路线", FUEL_ALLOCATION_OUTPUT_MISSING: "同一设施有产品缺少产量，燃料排放无法按产量分摊", FUEL_NOT_SELECTED: "有燃料数据但没有选用于本年度", });

module.exports = { ISSUE_LABELS };
