"use strict";

const { TOPICS } = require("./monitoring-plan-annex.js");

// A drafting aid for the assigned expert. These suggestions are computed from the
// confirmed scope and the current plan; they are never written to approved text.
const short = (value) => String(value ?? "").trim().slice(0, 160);
const list = (values) => values.filter(Boolean).slice(0, 12);
const joined = (values) => list(values).join("、") || "尚未登记";

function qualityControlDraft(facilities, data, controls) {
  const sites = joined(facilities.map((facility) => short(facility.name)));
  const streams = joined([...new Set(data.map((item) => short(item.title)).filter(Boolean))]);
  return `本计划的质量控制按设施分别执行，覆盖 ${sites}。纳入核对的数据链包括 ${streams}。各项原始记录按设施、产品、批次或期间标识，与计划中的数据来源、计量位置及责任岗位保持对应。
一、计量设备质量保证。逐设施建立计量器具清单，记录设备编号、位置、所测参数、量程、读数规则、检定或校准状态及有效期。原料和成品重量须核对实际称量方式；如使用地磅，应记录地磅编号、称重单、校验或检定文件，并核对皮重、净重与台账数量。燃气、电力及其他能源须核对表计编号、安装位置、起止读数、倍率、温压基准与账单。[[请企业逐设施确认实际使用的表计、地磅和其他监测设备；未使用的设备不得写成既有事实。]]
二、数据流与风险。原件形成后，按录入、汇总、计算和审批顺序保留版本与责任岗位。采购、入库、领用、退料、期末库存分别记账；合格品产量、入库、出库和出口分别记录。按月或批次交叉核对物料、能源、产量及外协往返，差异须查明原因并保留处理记录。[[请核定各设施实际对账周期、差异触发条件和处理人。]]
三、信息系统与职责。记录原始系统、导出文件、权限、备份及修订轨迹；数据录入、复核和批准由具名岗位承担，变更保留修改前后数值、原因和批准记录。[[请确认使用的系统、岗位分工及备份和权限控制。]]
四、内部复核与纠错。复核人员抽查原始凭证、表计或称重记录、计算公式、单位换算和跨表一致性。发现缺月、重复、错分设施、异常读数或版本冲突时，登记问题、追溯原件、修正数据并复核修正结果；不能直接以零或估计值替代。[[请确认复核频次、抽查样本、纠错流程和保留的记录。]]
五、外协与记录保存。外协的发出、回厂、损耗和用能按产品批次与承包方记录，核对双方单据及分摊依据。原件、校准文件、台账、复核和纠错记录按受控版本归档，能追溯到最终报告数值。[[请确认外协适用性、证据获取方式、保存位置及版本责任岗位。]]
本章按 ${controls.length} 项逐设施控制逐一审查。上述未核实项须由专家对照企业实际程序、设备清单和原件修订后，才可写入中文确认稿。`;
}

function planTemplateSuggestions(scope, plan) {
  if (!scope || !plan) return [];
  const year = short(plan.year);
  const products = scope.products || [];
  const facilities = scope.facilities || [];
  const links = scope.links || [];
  const precursors = products.flatMap((product) => product.precursors || []);
  const data = plan.sections?.find((section) => section.id === "data")?.items || [];
  const controls = plan.sections?.find((section) => section.id === "controls")?.items || [];
  const cnCodes = [...new Set(products.map((product) => short(product.cnCode)))];
  const productFacts = products.map((product) => `${short(product.name)} · CN ${short(product.cnCode)}${product.variant ? ` · ${short(product.variant)}` : ""}`);
  const facilityFacts = facilities.map((facility) => `${short(facility.name)} · ${short(facility.location) || "位置待核"}`);
  const routeFacts = links.map((link) => {
    const facility = facilities.find((row) => row.id === link.facilityId);
    const product = products.find((row) => row.id === link.productId);
    return `${short(facility?.name) || "设施待核"} → ${short(product?.name) || "产品待核"}${link.processSummary ? ` · 工序：${short(link.processSummary)}` : " · 工序待补"}`;
  });
  const precursorFacts = precursors.map((item) => `CN ${short(item.cnCode)} · ${short(item.supplier) || "供应商待补"}${item.producer ? ` · 生产厂 ${short(item.producer)}` : ""}`);
  const dataFacts = data.map((item) => `${short(item.facilityName)} · ${short(item.title)} · ${short(item.frequency)}`);
  const controlFacts = controls.map((item) => `${short(item.facilityName)} · ${short(item.title)}`);
  const projectContext = `本版已确认的 ${year} 年范围涉及设施 ${joined(facilities.map((item) => short(item.name)))}，产品 ${joined(products.map((item) => short(item.name)))}。以下适用性、参数与实际做法仍须依据本企业原件核对。`;
  const templates = {
    2: [`已确认的 ${year} 年度范围包含 ${facilities.length} 座生产设施，应逐设施说明装置与生产活动。[[请对照现场记录核对地址、设备、工序、能源投入和计量点。]]`, facilityFacts],
    3: [`已确认的 ${year} 年度产品清单包含 ${products.length} 条产品路线，涉及 CN 编码 ${joined(cnCodes)}。同一 CN 编码下的不同生产和前体路线应分别追踪。[[请核对各路线的功能单位、产品规格和合格产量。]]`, productFacts],
    4: [`已确认范围记录 ${links.length} 条设施与产品关系。应按实际生产路线界定工序边界，分别说明外协、回厂与损耗。[[请逐关系核对工序顺序、设备、分摊依据和计入或排除的环节。]]`, routeFacts],
    5: ["应将非 CBAM 商品、转售商品及非本装置生产的商品与本装置产出分开识别。[[请确认是否存在这些商品，并核对 CN 编码、数量和排除依据。]]", scope.productStatements?.map((item) => `${short(item.name)} · CN ${short(item.cnCode)} · ${short(item.decision)}`) || []],
    6: ["各相关商品及前体所适用的 CBAM 基准应按商品类别和报告年度识别。[[请核对基准类型、数值、法规出处和版本；不可仅由 CN 编码推定。]]", productFacts],
    7: [`监测体系应把各生产与能源流连接到计量器具、原始记录、收集频次和责任岗位。当前计划列有 ${data.length} 项数据收集内容。[[请逐设施核对仪表位置、校准状态和实际数据流转。]]`, dataFacts],
    8: ["应按有记录的来源层级、取样方案和有效期为适用源流选择计算因子。[[请核对每项因子的数值、单位、取样方法、实验室或公布来源及适用年份。]]", dataFacts],
    9: ["应逐设施、逐工序列示直接排放源流和排放点。[[请核对燃料、过程投入、外协工序、排放点和计量器具，并解释排除的源流。]]", facilityFacts],
    10: ["各适用源流的计算方法应列明活动数据、排放因子、适用的氧化或转化因子、单位及公式。[[请核对参数、原始记录以及缺失数据时获批准的替代方法。]]", dataFacts],
    11: ["如采用测量法，应把每个排放源与测量系统、方法、质量保证和数据记录程序关联。[[请先判断是否使用测量法，再记载装置层面的依据。]]", facilityFacts],
    12: ["如已确认范围包含原铝生产，应说明 PFC 排放的监测方法及相关过程参数。[[请根据实际商品和工艺判断适用性；不适用时写明原因。]]", productFacts],
    13: ["受控系统边界图应显示设施、生产工序、商品、前体投入、能源流、排放点、外协环节和相关计量点。[[请选择当前获批准的图件，并逐一核对图文一致性。]]", routeFacts],
    14: [`产品清单记录 ${precursors.length} 条前体信息。应将各前体关联到消耗该前体的产品路线、供应商及已知的实际生产厂。[[请核对批次、生产年份、消耗量、单耗以及经核查实际值或允许的默认值路径。]]`, precursorFacts],
    15: ["如使用按零税率处理的燃料，应逐源流列明法规依据和证明文件。[[请核对是否实际使用；否则说明经核实的不适用原因。]]", dataFacts],
    16: ["如存在跨相关边界输入、输出或转移的可测量热，应说明计量和分配方法。[[请确认热流是否存在，并核对方向、数量及原始记录。]]", facilityFacts],
    17: ["应区分装置内发电、外购电、自发自用电和外送电。[[请核对发电设备、电表读数及各类电力流的报告口径。]]", dataFacts.filter((item) => item.dataItemCode === "ELECTRICITY_FLOW").map((item) => `${short(item.facilityName)} · ${short(item.title)}`)],
    18: ["如申报间接排放实际值，应说明电量、适用因子和满足条件的证据路径。[[请判断是否采用实际值，并列明受控证据。]]", facilityFacts],
    19: ["如涉及进口电力实际排放，应说明电力来源、数量、因子及适用条件的证据。[[请判断适用性并核对来源专属证据。]]", facilityFacts],
    20: ["如涉及废气的产生、使用、转移或外送，应按工序和计量点追踪。[[请核对废气流是否存在，记录数量、能量含量和分配方法，或说明不适用。]]", facilityFacts],
    21: ["只有装置实际存在且有证据支持时，才说明碳捕集、封存或利用过程。[[请核对设备与转移是否存在，记录法规和计量依据。]]", facilityFacts],
    22: [qualityControlDraft(facilities, data, controls), controlFacts],
  };
  return TOPICS.filter(([number]) => number !== 1).map(([number]) => ({ number,
    chineseText: [2, 3, 4, 7, 14, 22].includes(number) ? templates[number][0] : `${projectContext}\n${templates[number][0]}`,
    facts: list(templates[number][1]) }));
}

module.exports = { planTemplateSuggestions };
