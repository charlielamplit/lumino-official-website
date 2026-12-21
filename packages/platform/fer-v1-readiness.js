"use strict";

const inventory = require("./fer-v1-inventory.json");
const { assessFerPrecursorPath, assessFerPrecursorBalance } = require("./fer-v1-precursor-path.js");
const { assessFerPrecursorAveraging } = require("./fer-v1-precursor-averaging.js");
const { lookupFerDefaultValue } = require("./fer-v1-default-values.js");

// These are operator-entered text fields, not Excel-generated identifiers. The
// published workbook permits only English letters, digits and . \\ - ' " &.
// Confirmed names become part of the report version: later drop-downs depend on them.
const TEXT_INPUTS = Object.freeze([
  ["operator_identity", "运营方英文名称", "客户提供；企业负责人具名确认"],
  ["operator_identity", "运营方英文地址及注册信息", "客户提供；企业负责人具名确认"],
  ["installation_identity", "设施英文名称、地址及地点描述", "客户提供；设施负责人具名确认"],
  ["verifier_identity", "核查机构英文名称及认可信息", "核查机构提供；企业负责人具名确认"],
  ["monitoring_summary", "监测方法与质量控制英文摘要", "专家起草；运营方具名确认"],
  ["process_groups", "工序英文名称及分组说明", "工艺负责人提供或专家起草；运营方具名确认"],
  ["production_routes", "生产路线英文自由文本", "工艺负责人提供或专家起草；运营方具名确认"],
  ["connected_installations", "相连设施及供应商设施英文名称、地址", "供应商或采购负责人提供；运营方具名确认"],
  ["unknown_origin_placeholders", "未知来源设施英文占位名称", "采购负责人提供来源国；专家起草名称并由运营方具名确认"],
  ["product_identity", "产品英文名称", "客户提供或专家起草；运营方具名确认"],
  ["precursor_identity", "前体英文产品名及来源设施名称", "供应商或采购负责人提供；运营方具名确认"],
].map(([fieldKey, label, responsibility]) => Object.freeze({
  fieldKey, label, responsibility, language: "en", characterSet: "A-Z a-z 0-9 . \\ - ' \" &", versioned: true,
})));

// A logical field can occupy many cells in the EU template. The inventory proves that
// no A–K sheet is silently omitted; future work may only promote gaps with evidence.
const FIELDS = Object.freeze([
  ["A_InstData", "report_year", "报告年度", "year", "年度", "企业负责人", "portal_annual_projects.service_year"],
  ["A_InstData", "operator_identity", "运营方识别、地址与 Registry ID", "text", "年度", "企业负责人", "企业主数据/Registry"],
  ["A_InstData", "installation_identity", "生产设施识别、地址和坐标", "text", "年度", "企业负责人", "设施主数据/Registry"],
  ["A_InstData", "verifier_identity", "核查机构及认可信息", "text", "年度", "核查机构", "核查记录/认可信息"],
  ["A_InstData", "installation_indicators", "热、电、零排放燃料及 CO₂ 捕集等设施适用性指标", "boolean/text", "年度", "设施数据负责人", "设施能源与排放源台账"],
  ["A_InstData", "monitoring_plan_ref", "监测计划版本及设施适用性声明", "version", "年度", "企业负责人", "monitoring_plans"],
  ["B_EmInst", "source_streams", "设施源流的活动数据与计算因子", "source-specific", "年度", "设施数据负责人", "activity_fact_versions/源流台账"],
  ["B_EmInst", "measurement_sources", "测量法排放源及监测结果", "tCO2e", "年度", "设施数据负责人", "排放源与监测记录"],
  ["B_EmInst", "pfc_emissions", "PFC 排放源及结果（适用时）", "tCO2e", "年度", "设施数据负责人", "PFC 监测记录"],
  ["B_EmInst", "co2_transfer", "CCU/CCS 的 CO₂ 转出及流量（适用时）", "tCO2e", "年度", "设施数据负责人", "CO₂ 转出计量"],
  ["B_EmInst", "non_cbam_emissions", "非 CBAM 产品源流排放", "tCO2e", "年度", "设施数据负责人", "非 CBAM 源流台账"],
  ["C_Emissions&Energy", "installation_balance", "设施排放及能源平衡，含非 CBAM 活动", "tCO2e/TJ/MWh", "年度", "设施数据负责人", "设施能源与工序台账"],
  ["C_Emissions&Energy", "non_cbam_processes", "非 CBAM 生产过程排放与能源用量", "tCO2e/TJ/MWh", "年度", "工艺负责人", "非 CBAM 工序台账"],
  ["C_Emissions&Energy", "monitoring_summary", "监测计划方法与质量控制摘要", "text", "年度", "CBAM 专家", "monitoring_plans/控制证据"],
  ["D_CN_selector", "cn_roles", "本厂生产、内部使用和外购前体 CN 角色", "CN/TARIC", "年度", "企业负责人", "portal_project_records.product/precursors"],
  ["D_CN_selector", "cn_functional_unit", "CN/TARIC 对应功能单位及间接排放、N₂O、PFC 适用性", "unit/boolean", "年度", "CBAM 专家", "官方目录版本/产品工艺"],
  ["E_ProcessConstruction", "process_groups", "工序组、生产路线及 CN/产品归属", "process", "年度", "工艺负责人", "生产工序主数据"],
  ["E_ProcessConstruction", "process_grouping_choice", "默认分组或自定义/bubble 选择及依据", "choice", "年度", "工艺负责人", "工艺说明/方法学决定"],
  ["E_ProcessConstruction", "production_routes", "各生产过程的路线与技术", "route", "年度", "工艺负责人", "工艺说明/生产记录"],
  ["F_ConnectInst", "connected_installations", "前体、热、电、废气及 CO₂ 相连设施", "installation", "年度", "采购/设施负责人", "供应商与相连设施主数据"],
  ["F_ConnectInst", "unknown_origin_placeholders", "未知来源设施及来源国占位", "installation/country", "年度", "采购负责人", "来源追溯及默认值依据"],
  ["G_HeatEF", "heat_balance", "热源、进出热量和各工序用热", "TJ", "年度", "设施能源负责人", "热量计量与因子证据"],
  ["G_HeatEF", "heat_emission_factors", "热源排放因子及加权依据", "tCO2e/TJ", "年度", "设施能源负责人", "热源排放证据"],
  ["H_ElectrEF", "electricity_balance", "电源、进出电量和各工序用电", "MWh", "年度", "设施能源负责人", "电量计量与因子证据"],
  ["H_ElectrEF", "electricity_emission_factors", "电源排放因子及加权依据", "tCO2e/MWh", "年度", "设施能源负责人", "电力合同/电网因子证据"],
  ["I_Processes&Products", "attributed_emissions", "工序直接/间接归因及适用修正", "tCO2e", "年度", "CBAM 专家", "工序归因计算"],
  ["I_Processes&Products", "waste_gas_adjustments", "废气进出与发电扣除（适用时）", "tCO2e", "年度", "设施能源负责人", "废气/发电计量"],
  ["I_Processes&Products", "product_identity", "逐工序产品 CN、名称、基准类别及 bubble 留用", "CN/choice", "年度", "工艺负责人", "产品与工序主数据"],
  ["I_Processes&Products", "product_quantity", "产品产量与功能单位", "t/FU", "年度", "设施数据负责人", "activity_fact_versions.PRODUCTION_T"],
  ["I_Processes&Products", "product_parameters", "基准路线与适用行业补充参数", "sector-specific", "年度", "工艺负责人", "产品/工艺证据"],
  ["I_Processes&Products", "complete_see_sefa", "含前体的逐产品 SEEdir、SEEindir、SEFA", "tCO2e/t", "年度", "CBAM 专家", "正式归因与前体计算"],
  ["J_Precursors", "precursor_identity", "自产及外购前体、来源设施和生产年份", "CN/year", "年度", "采购/生产负责人", "前体与供应商主数据"],
  ["J_Precursors", "precursor_inventory", "前体消耗、出口和期初/期末库存", "t", "年度", "仓储/生产负责人", "前体采购/领用/库存事实"],
  ["J_Precursors", "precursor_values", "前体实际/默认 SEEdir、SEEindir 与 SEFA", "tCO2e/t", "来源年度", "CBAM 专家", "经核查供应商报告/默认值版本"],
  ["J_Precursors", "precursor_stock_treatment", "上年库存来源与 2026 特例判断", "choice/year", "来源年度", "CBAM 专家", "上年已核查报告/库存台账"],
  ["K_PrecursorAveraging", "precursor_averaging", "同 CN 加权或经证明的工序专用分配", "t/tCO2e/t", "年度", "CBAM 专家", "前体批次与工序消耗"],
  ["K_PrecursorAveraging", "precursor_process_consumption", "同 CN 及逐来源前体的各工序实际消耗", "t", "年度", "仓储/生产负责人", "领用单/工序消耗台账"],
].map(([sheet, key, title, unit, period, owner, expectedSource]) => Object.freeze({ sheet, key, title, unit, period, owner, expectedSource })));

const CONDITIONAL_FIELDS = new Set([
  "measurement_sources", "pfc_emissions", "co2_transfer", "non_cbam_emissions", "non_cbam_processes",
  "unknown_origin_placeholders", "waste_gas_adjustments", "precursor_stock_treatment",
]);
const statuses = Object.freeze({ SOURCE_PRESENT: "SOURCE_PRESENT", REVIEW_REQUIRED: "REVIEW_REQUIRED", MISSING: "MISSING", NOT_APPLICABLE: "NOT_APPLICABLE" });
const isPresent = (value) => value !== null && value !== undefined && String(value).trim() !== "";
const isSha256 = (value) => /^[a-f0-9]{64}$/i.test(value || "");
const source = (status, reason, refs = []) => ({ status, reason, refs });
const validNonApplicability = (decision, year) => decision && String(decision.serviceYear) === year
  && isPresent(decision.reviewerId) && isPresent(decision.decisionVersion)
  && isPresent(decision.reason) && isSha256(decision.evidenceSha256);

function assessFerV1Readiness({ tenantName = "", snapshot = null, monitoringPlan = null, facilityId = null, productId = null, applicabilityDecisions = {} } = {}) {
  const content = snapshot?.content || snapshot || {};
  const facility = (content.scope?.facilities || []).find((row) => row.recordId === facilityId) || null;
  const product = (content.scope?.products || []).find((row) => row.recordId === productId) || null;
  const selectedLots = (Array.isArray(content.precursorLots) ? content.precursorLots : [])
    .filter((lot) => facility && product && lot?.facilityRecordId === facilityId && lot.productRecordId === productId
      && product.precursors?.some((precursor) => precursor.cnCode === lot.cnCode));
  const precursorPathDecisions = selectedLots.map((lot) => {
      try {
        if (Number(lot.reportingYear) !== Number(content.serviceYear)) throw new TypeError("Lot belongs to a different reporting year");
        return { lotId: lot.id || null, ...assessFerPrecursorPath(lot) };
      } catch { return { lotId: lot?.id || null, mode: "BLOCKED", reason: "INVALID_PRECURSOR_SOURCE" }; }
    });
  const precursorBalanceDecisions = selectedLots.map((lot) => ({ lotId: lot.id || null, ...assessFerPrecursorBalance(lot) }));
  const precursorDefaultDecisions = selectedLots.flatMap((lot, index) => {
    const path = precursorPathDecisions[index];
    return path.mode === "DEFAULT" ? [{ lotId: lot.id || null,
      ...lookupFerDefaultValue({ countryCode: path.countryCode, cnCode: lot.cnCode, year: path.defaultYear, originKind: path.originKind }) }] : [];
  });
  const selectedProcessConsumptions = (Array.isArray(content.precursorProcessConsumptions) ? content.precursorProcessConsumptions : [])
    .filter((row) => row?.facilityRecordId === facilityId && row.productRecordId === productId);
  const strategies = (Array.isArray(content.precursorAveragingStrategies) ? content.precursorAveragingStrategies : [])
    .filter((row) => row?.facilityRecordId === facilityId && row.productRecordId === productId);
  const precursorAveraging = assessFerPrecursorAveraging({ reportingYear: content.serviceYear, lots: selectedLots, processConsumptions: selectedProcessConsumptions,
    strategyByCn: Object.fromEntries(strategies.map((row) => [row.cnCode, row.strategy])) });
  const inputs = content.inputs || [];
  const fullYear = String(content.serviceYear || "");
  const output = inputs.filter((row) => facilityId && productId && row.dataItemCode === "PRODUCTION_T" && row.facilityRecordId === facilityId
    && row.productRecordId === productId && row.outputBasis === "QUALIFIED_OUTPUT" && Number(row.value) > 0
    && row.factVersionId && isSha256(row.evidenceSha256));
  const known = {
    report_year: isPresent(content.serviceYear) && isSha256(snapshot?.sha256)
      ? source(statuses.SOURCE_PRESENT, "年度来自锁定快照", [{ version: snapshot.sha256, value: fullYear }])
      : source(statuses.MISSING, "需要锁定含年度的输入快照"),
    operator_identity: source(statuses.REVIEW_REQUIRED, isPresent(tenantName) ? "已有企业名称；注册标识及地址仍待确认" : "企业名称、注册标识及地址待确认"),
    installation_identity: source(statuses.REVIEW_REQUIRED, facility?.masterVersionId ? "已有设施版本；Registry ID、完整地址与坐标待确认" : "设施及 Registry 身份待确认",
      facility?.masterVersionId ? [{ version: facility.masterVersionId, value: facility.name }] : []),
    monitoring_plan_ref: monitoringPlan?.signed?.current && monitoringPlan.signed.revision
      ? source(statuses.REVIEW_REQUIRED, "已签收计划；仍需与正式报告的设施方法及控制摘要逐项对照", [{ version: monitoringPlan.signed.revision }])
      : source(statuses.MISSING, "需要当前已签收监测计划及其设施适用性说明"),
    cn_roles: product?.masterVersionId && isPresent(product.cnCode)
      ? source(statuses.REVIEW_REQUIRED, "已有产品 CN；内部使用与外购前体角色仍须逐码确认", [{ version: product.masterVersionId, value: product.cnCode }])
      : source(statuses.MISSING, "需要有版本的产品 CN 与前体角色"),
    product_quantity: output.length
      ? source(statuses.REVIEW_REQUIRED, "已有具原件哈希的合格品产量；全年覆盖、功能单位和工序归属仍待核对",
        output.map((row) => ({ version: row.factVersionId, evidenceSha256: row.evidenceSha256, periodStart: row.periodStart, periodEnd: row.periodEnd, value: row.value, unit: row.unit })))
      : source(statuses.MISSING, "需要具原件与版本的合格品产量及功能单位"),
    precursor_identity: product?.precursors?.length
      ? source(statuses.REVIEW_REQUIRED, "已有前体清单；来源设施、生产年份和库存批次仍待确认",
        product.masterVersionId ? [{ version: product.masterVersionId }] : [])
      : source(statuses.REVIEW_REQUIRED, "前体为空仍须具名确认该产品为简单品，不能据空数组推定不适用"),
    precursor_values: precursorPathDecisions.length && precursorPathDecisions.every((item) => item.mode !== "BLOCKED")
      && precursorDefaultDecisions.every((item) => item.status === "FOUND" && item.sefa !== null && item.seeIndir !== null)
      ? source(statuses.REVIEW_REQUIRED, "前体取值路径已有初步证据判断；仍须核对原件有效性、J/K 批次消耗与加权")
      : source(statuses.MISSING, precursorDefaultDecisions.length
        ? precursorDefaultDecisions.some((item) => item.status !== "FOUND")
          ? "前体默认值未能从已核对的 2026 年 Annex I 逐码匹配，须核实年份与 CN/TARIC"
          : precursorDefaultDecisions.some((item) => item.sefa === null)
            ? "默认排放值已匹配，但 SEFA 基准路线仍须核对"
            : precursorDefaultDecisions.some((item) => item.indirectApplicability === "UNKNOWN_ORIGIN_TEMPLATE_BLANK")
              ? "来源国未知的前体已按 Annex IV 最高值匹配；J 表间接排放留空，K 表加权口径仍须核对"
              : "默认排放值和 SEFA 基准已匹配；间接排放 N/A 仍须判断适用性"
        : precursorPathDecisions.length ? "前体来源、生产年份或实际值证据不符合 V1.0 路径" : "需要逐批次前体取值与证据"),
    precursor_inventory: precursorBalanceDecisions.length && precursorBalanceDecisions.every((item) => item.balanced)
      ? source(statuses.REVIEW_REQUIRED, "逐来源可用量、转出量、消耗量与结存量算术守恒；仍须核对原件、期间和 K 表工序分配")
      : source(statuses.MISSING, "需要逐来源前体可用、转出、消耗与结存量守恒及原件"),
    precursor_averaging: precursorAveraging.status === "REVIEW_REQUIRED"
      ? source(statuses.REVIEW_REQUIRED, "同 CN 消耗加权已初算；仍须核对工序分配证据、默认值原件及欧盟工作簿")
      : source(statuses.MISSING, `K 表同 CN 加权待补齐：${precursorAveraging.reason}`),
    precursor_process_consumption: precursorAveraging.status === "REVIEW_REQUIRED"
      ? source(statuses.REVIEW_REQUIRED, "各工序消耗与来源批次算术一致；仍须核对领用原件及具名决定")
      : source(statuses.MISSING, `K 表工序消耗待补齐：${precursorAveraging.reason}`),
  };
  const fields = FIELDS.map((field) => {
    const decision = applicabilityDecisions[field.key];
    const resolved = CONDITIONAL_FIELDS.has(field.key) && validNonApplicability(decision, fullYear)
      ? source(statuses.NOT_APPLICABLE, decision.reason, [{ version: decision.decisionVersion,
        reviewerId: decision.reviewerId, evidenceSha256: decision.evidenceSha256 }])
      : known[field.key] || source(statuses.MISSING, "当前数据模型尚未提供该模板字段或适用性证明");
    return { ...field, conditional: CONDITIONAL_FIELDS.has(field.key), ...resolved };
  });
  const bySheet = Object.fromEntries(Object.entries(inventory.inputs).map(([sheet, row]) => [sheet, {
    editableGridCells: row.editableCellCount,
    editableRanges: row.ranges.length,
    rangeMappingReview: "PENDING",
    fields: fields.filter((item) => item.sheet === sheet),
  }]));
  const gaps = fields.filter((field) => field.status !== statuses.SOURCE_PRESENT && field.status !== statuses.NOT_APPLICABLE);
  // shortcut: cell-level applicability is unreviewed; remove this block only after every applicable range is mapped and business-approved.
  const mappingComplete = false;
  return {
    reportKind: "OPERATOR_FER_DRAFT_READINESS",
    templateVersion: inventory.templateVersion,
    templateSha256: inventory.templateSha256,
    projectId: content.projectId || null,
    facilityId, productId,
    ready: mappingComplete && gaps.length === 0,
    mappingComplete,
    sourcePresent: fields.filter((field) => field.status === statuses.SOURCE_PRESENT).length,
    precursorPathDecisions,
    precursorBalanceDecisions,
    precursorDefaultDecisions,
    precursorAveraging,
    notApplicable: fields.filter((field) => field.status === statuses.NOT_APPLICABLE).length,
    gapCount: gaps.length,
    unreviewedEditableRanges: Object.values(bySheet).reduce((total, row) => total + row.editableRanges, 0),
    bySheet,
    outputs: Object.fromEntries(Object.keys(inventory.outputs).map((sheet) => [sheet, "WAITING_FOR_VERIFIED_INPUTS"])),
    scopeNote: "本清单是 V1.0 字段组门禁；模板可编辑网格包含重复容量，不等于全部必填。正式 FER 仍须逐项适用性判断、Excel 重算与核查。",
  };
}

module.exports = { FIELDS, TEXT_INPUTS, inventory, assessFerV1Readiness };
