"use strict";

// Field schemas are review aids. They contain no project measurements and do not
// turn a suggested source or a blank meter register into a confirmed control.
const FORMS = [
  { code: "M1", title: "原料与前体入库台账", dataCodes: ["RAW_RECEIPT"], fields: ["设施", "入库日期", "批次/单据号", "原料或前体", "CN 编码", "供应商及实际生产厂", "数量与单位", "称重/验收凭证", "录入人", "复核人"] },
  { code: "M2", title: "原料领用与消耗台账", dataCodes: ["PRECURSOR_T"], fields: ["设施", "领用日期", "生产批次", "产品及 CN 编码", "前体及 CN 编码", "领用数量与单位", "退料数量", "领料单号", "录入人", "复核人"] },
  { code: "M3", title: "原料库存与边角料对账表", dataCodes: ["RAW_BALANCE"], fields: ["设施", "期间", "前体及 CN 编码", "期初库存", "本期入库", "本期领用", "退料", "边角料/损耗", "期末库存", "差异及处理记录", "复核人"] },
  { code: "M4", title: "合格品产量与收发存台账", dataCodes: ["PRODUCTION_T", "FINISHED_MOVEMENT"], fields: ["设施", "产品及 CN 编码", "生产批次/期间", "合格品产量", "成品入库", "出库/出口", "期初及期末库存", "数量与单位", "生产/入库/发运凭证", "录入人", "复核人"] },
  { code: "M5", title: "外协往返与用能台账", dataCodes: ["OUTSOURCED_MOVEMENT", "OUTSOURCED_GAS_NM3"], fields: ["设施及产品", "外协方和工序", "发出日期及批次", "发出数量", "回厂日期及数量", "损耗/差异", "外协用能及分摊依据", "双方单据", "验收人", "复核人"] },
  { code: "M6", title: "能源购入与表计读数台账", dataCodes: ["ELECTRICITY_FLOW", "FUEL"], fields: ["设施", "能源种类", "期间", "表计编号与计量点", "期初/期末读数", "倍率与单位", "购入/自发/外送量", "账单编号", "差异及处理", "录入人", "复核人"] },
  { code: "M7", title: "计量器具与检定校准台账", dataCodes: ["ELECTRICITY_FLOW", "FUEL", "RAW_RECEIPT", "PRODUCTION_T"], fields: ["设施", "仪表/地磅编号", "计量位置与参数", "量程和读数规则", "检定/校准日期", "有效期", "证书编号", "异常及替代措施", "责任岗位", "复核人"] },
  { code: "M8", title: "月度四向对账与差异处理表", dataCodes: ["RAW_BALANCE", "PRECURSOR_T", "PRODUCTION_T", "FINISHED_MOVEMENT", "ELECTRICITY_FLOW"], fields: ["设施与期间", "前体入库/领用/库存", "合格产量/成品收发存", "外协发出/回厂", "能源表计/账单", "差异及原因", "纠正记录编号", "编制人", "独立复核人"] },
  { code: "M9", title: "非本装置商品及转售品登记表", dataCodes: ["SCOPE_DOCUMENTS"], fields: ["商品及 CN 编码", "来源或实际生产厂", "采购/入库批次", "数量与单位", "销售或出口单据", "与本装置产出的区分依据", "复核人"] },
];

function ledgerFormDrafts(content) {
  const items = content?.sections?.find((section) => section.id === "data")?.items || [];
  const facilities = [...new Map(items.filter((item) => item.facilityId).map((item) => [item.facilityId, item.facilityName || "设施待核"]))];
  return facilities.flatMap(([facilityId, facilityName]) => FORMS.flatMap((form) => {
    const matching = items.filter((item) => item.facilityId === facilityId && form.dataCodes.includes(item.dataItemCode));
    if (!matching.length) return [];
    const key = `${facilityId}|${form.code}`;
    const review = content.ledgerFormReviews?.[key] || {};
    return [{ key, code: form.code, title: form.title, facilityId, facilityName, dataCodes: form.dataCodes,
      fields: review.fields || form.fields, confirmed: review.confirmed === true, dataItems: matching.map((item) => item.title),
      sources: [...new Set(matching.map((item) => item.source?.trim()).filter(Boolean))],
      checks: [...new Set(matching.map((item) => item.check?.trim()).filter(Boolean))],
      ownerRoles: [...new Set(matching.map((item) => item.owner?.trim()).filter(Boolean))],
    }];
  }));
}

module.exports = { ledgerFormDrafts };
