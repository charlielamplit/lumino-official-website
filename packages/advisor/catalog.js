(function (root, factory) {
  "use strict";
  const catalog = factory();
  if (typeof module === "object" && module.exports) module.exports = catalog;
  root.LuminoAdvisorCatalog = catalog;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const L = (zh, en) => Object.freeze({ zh, en });
  const reply = (id, zh, en) => Object.freeze({ id, label: L(zh, en) });
  const source = (id, zh, en, url) => Object.freeze({ id, title: L(zh, en), url });

  const sources = Object.freeze({
    services: source("services-catalog", "Lumino 服务目录", "Lumino service catalog", "/apps/site/home.html#services"),
    cbamCodes: source("cbam-hs-cn-codes", "HS / CN / TARIC 编码核对指南", "HS / CN / TARIC code guide", "/knowledge/article?id=cbam-hs-cn-codes"),
    cbamData: source("cbam-importer-data", "CBAM 进口商数据准备", "Preparing CBAM importer data", "/knowledge/article?id=cbam-importer-data"),
    cbamPcf: source("cbam-vs-pcf", "CBAM 与产品碳足迹的区别", "CBAM vs product carbon footprint", "/knowledge/article?id=cbam-vs-pcf"),
    cbamPrecursors: source("cbam-precursors", "CBAM 前体材料准备", "CBAM precursor preparation", "/knowledge/article?id=cbam-precursors"),
    cbamDefaults: source("cbam-default-vs-actual", "CBAM 默认值与实际值", "CBAM defaults vs actuals", "/knowledge/article?id=cbam-default-vs-actual"),
    ghg: source("ghg-scope-cut", "Scope 1 / 2 / 3 初步划分", "Introducing Scope 1 / 2 / 3", "/knowledge/article?id=ghg-scope-cut"),
    ghgFirstYear: source("ghg-inventory-first-year", "组织温室气体盘查首年起步", "GHG inventory year-one start", "/knowledge/article?id=ghg-inventory-first-year"),
    pcfData: source("pcf-data-collection", "产品碳足迹活动数据采集", "PCF activity-data collection", "/knowledge/article?id=pcf-data-collection"),
    pcfHotspots: source("pcf-hotspots-reduction", "产品碳足迹热点与减排叙事", "PCF hotspots and reduction story", "/knowledge/article?id=pcf-hotspots-reduction"),
    eudrCsddd: source("eudr-csddd-exporter-prep", "EUDR 与 CSDDD 出口准备", "EUDR and CSDDD exporter prep", "/knowledge/article?id=eudr-csddd-exporter-prep")
  });

  const topics = Object.freeze([
    { id: "cbam_scope", label: L("我的产品是否可能涉及 CBAM？", "Could my product be covered by CBAM?") },
    { id: "cbam_data_start", label: L("进口商让我准备碳数据，从哪里开始？", "An importer wants carbon data. Where do I start?") },
    { id: "cbam_vs_pcf", label: L("CBAM 和产品碳足迹有什么区别？", "What is the difference between CBAM and PCF?") },
    { id: "pcf_data_start", label: L("产品碳足迹要从哪里采数据？", "Where should we start collecting PCF data?") },
    { id: "esg_ghg", label: L("客户要求 ESG、碳盘查或 Scope 1/2/3", "A customer asks for ESG, a GHG inventory or Scope 1/2/3") },
    { id: "inventory_first_year", label: L("组织碳盘查第一年怎么起步？", "How should a first-year GHG inventory start?") },
    { id: "eudr_csddd", label: L("EUDR 或 CSDDD，出口工厂先备什么？", "EUDR or CSDDD — what should exporters prepare first?") },
    { id: "renewable_power", label: L("想规划绿电、绿证或可再生能源证明", "Plan renewable power, certificates or proof") },
    { id: "service_triage", label: L("不确定需要哪项服务", "I am not sure which service I need") }
  ]);

  const fixedAnswers = Object.freeze([
    {
      id: "answer-cbam-scope",
      topicId: "cbam_scope",
      intent: "cbam_scope",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("是否涉及 CBAM 不能只看产品名称，需要核对欧盟进口端使用的 CN Code、产品类别和当期覆盖范围。我可以先帮你确定应查哪些信息，但不会直接作出正式编码认定。", "CBAM coverage cannot be decided from a product name alone. Check the CN code used by the EU importer, the product category and the rules for the relevant period. I can help identify what to verify, but not make a formal customs-classification decision."),
      nextQuestion: L("你的主要出口产品属于哪一类？", "Which category best matches your main export product?"),
      suggestedReplies: [reply("steel", "钢铁", "Iron and steel"), reply("aluminium", "铝", "Aluminium"), reply("other-cbam", "水泥、化肥、氢或其他", "Cement, fertiliser, hydrogen or other"), reply("unknown", "我不确定", "I am not sure")],
      serviceId: "cbam",
      sourceIds: ["cbam-hs-cn-codes"],
      cta: { type: "tool", label: L("查看编码核对方法", "View the code-checking guide"), url: "/knowledge/article?id=cbam-hs-cn-codes" }
    },
    {
      id: "answer-cbam-data-start",
      topicId: "cbam_data_start",
      intent: "cbam_data_start",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("先不要直接承诺提交一份笼统的“CBAM 报告”。可以先回复客户：请确认所需文件或模板、涉及的产品与 CN Code、报告期间、生产设施、截止时间，以及是否需要前体材料数据。确认边界后，再按要求准备产量、燃料、外购电热、工艺排放和供应商声明。", "Do not immediately promise a generic ‘CBAM report’. Reply by asking the customer to confirm the required file or template, products and CN codes, reporting period, producing installation, deadline, and whether precursor data is needed. Once the scope is confirmed, prepare output, fuels, purchased energy, process emissions and supplier statements."),
      nextQuestion: L("进口商是否已给你模板或提交时限？", "Has the importer provided a template or deadline?"),
      suggestedReplies: [reply("template", "有模板", "I have a template"), reply("deadline", "只有时限", "Only a deadline"), reply("request-only", "只是口头要求", "Only an informal request"), reply("unknown", "不确定", "I am not sure")],
      serviceId: "cbam",
      sourceIds: ["cbam-importer-data", "cbam-precursors", "cbam-default-vs-actual"],
      cta: { type: "knowledge", label: L("查看资料准备清单", "View the preparation checklist"), url: "/knowledge/article?id=cbam-importer-data" }
    },
    {
      id: "answer-cbam-vs-pcf",
      topicId: "cbam_vs_pcf",
      intent: "cbam_vs_pcf",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("CBAM 主要服务于欧盟进口合规，按覆盖编码、设施、工艺和前体规则整理嵌入排放。产品碳足迹则围绕功能单位和生命周期边界回答产品的碳影响。底层能源和物料台账可以复用，但不能直接共用同一结论。", "CBAM supports EU import compliance using covered codes, installations, routes and precursor rules. A PCF answers a product-impact question around a functional unit and life-cycle boundary. Underlying energy and material ledgers can be reused, but the conclusions cannot simply be copied."),
      nextQuestion: L("现在是谁要求你提供这份数据？", "Who is asking you for this information?"),
      suggestedReplies: [reply("eu-importer", "欧盟进口商", "EU importer"), reply("brand", "品牌或客户采购", "Brand or customer procurement"), reply("both", "两者都要", "Both"), reply("internal", "企业内部管理", "Internal management")],
      serviceId: "cbam",
      secondaryServiceId: "pcf",
      sourceIds: ["cbam-vs-pcf"],
      cta: { type: "knowledge", label: L("查看完整区别", "Read the full comparison"), url: "/knowledge/article?id=cbam-vs-pcf" }
    },
    {
      id: "answer-esg-ghg",
      topicId: "esg_ghg",
      intent: "esg_ghg_triage",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("这三类要求的交付物不同：ESG 通常是报告或评级问卷；碳盘查是组织层面的温室气体底账；Scope 1/2/3 是盘查中的排放边界分类。先确认对方要什么交付物，再决定服务。", "These asks lead to different deliverables: ESG usually means a report or rating questionnaire; a GHG inventory is an organisation-level emissions ledger; Scope 1/2/3 are boundary categories within that inventory. First identify the requested deliverable."),
      nextQuestion: L("对方要的是哪种交付物？", "What deliverable are they asking for?"),
      suggestedReplies: [reply("report", "ESG 报告", "ESG report"), reply("questionnaire", "客户或评级问卷", "Customer or rating questionnaire"), reply("inventory", "组织碳盘查", "GHG inventory"), reply("scope-data", "Scope 1/2/3 数据", "Scope 1/2/3 data")],
      serviceId: "inventory",
      secondaryServiceId: "esg",
      sourceIds: ["ghg-scope-cut", "ghg-inventory-first-year"],
      cta: { type: "knowledge", label: L("查看 Scope 划分", "View the Scope guide"), url: "/knowledge/article?id=ghg-scope-cut" }
    },
    {
      id: "answer-pcf-data-start",
      topicId: "pcf_data_start",
      intent: "pcf_data_start",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("先锁定代表产品和功能单位，再按材料、能源、运输（若在边界内）、废弃四类建最小采集清单，并给每个过程指定数据主人与证据位置。边界没定清楚前，不要全品类铺开采数。", "First lock representative products and the functional unit. Then build a minimum collection list across materials, energy, in-boundary transport and waste, with a data owner and evidence location for each process. Do not expand to every SKU before the boundary is clear."),
      nextQuestion: L("你现在更卡在哪一步？", "Where are you stuck right now?"),
      suggestedReplies: [reply("boundary", "系统边界还没定", "Boundary not locked"), reply("collect", "不知道采哪些数", "Unsure what to collect"), reply("hotspot", "算完了但不会讲热点", "Have a result, unclear hotspots"), reply("unknown", "不确定", "Not sure")],
      serviceId: "pcf",
      sourceIds: ["pcf-data-collection", "pcf-hotspots-reduction"],
      cta: { type: "knowledge", label: L("查看采集清单", "View the collection guide"), url: "/knowledge/article?id=pcf-data-collection" }
    },
    {
      id: "answer-inventory-first-year",
      topicId: "inventory_first_year",
      intent: "inventory_first_year",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("首年目标不是一次完美，而是组织边界写清楚、Scope 1/2 站得住，Scope 3 只先做 2–4 个高相关类别。底层能源台账可以以后复用到产品足迹，但结论页不要混用。", "Year one is not perfection: write down the organisational boundary, make Scope 1/2 reliable, and limit Scope 3 to two to four relevant categories. Energy ledgers can later support product footprints, but keep the conclusion pages separate."),
      nextQuestion: L("你现在有哪些现成资料？", "What evidence do you already have?"),
      suggestedReplies: [reply("bills", "有电费/燃料账单", "Energy bills available"), reply("sites", "有多厂清单", "Multi-site list ready"), reply("scope3", "客户点名要 Scope 3", "Customer asked for Scope 3"), reply("unknown", "还很少", "Very little so far")],
      serviceId: "inventory",
      sourceIds: ["ghg-inventory-first-year", "ghg-scope-cut"],
      cta: { type: "knowledge", label: L("查看首年起步指南", "View the year-one guide"), url: "/knowledge/article?id=ghg-inventory-first-year" }
    },
    {
      id: "answer-eudr-csddd",
      topicId: "eudr_csddd",
      intent: "eudr_csddd",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("EUDR 关注特定商品是否可追溯、是否与毁林无关；CSDDD 关注公司层面的尽职管理与价值链责任。两者都可能传到出口工厂，但证据包不同：前者常要地块与批次追溯，后者更要政策、风险评估和申诉渠道。", "EUDR focuses on commodity traceability and deforestation-free evidence; CSDDD focuses on company due diligence across the value chain. Both can cascade to exporters, with different packs: plot and lot evidence versus policies, risk assessments and grievance channels."),
      nextQuestion: L("客户主要按哪一类来催？", "Which ask is the customer pushing?"),
      suggestedReplies: [reply("eudr", "商品追溯 / EUDR", "Commodity traceability / EUDR"), reply("csddd", "尽职管理 / CSDDD", "Due diligence / CSDDD"), reply("both", "两者都提到", "Both mentioned"), reply("unknown", "说不清", "Not clear")],
      serviceId: "export",
      sourceIds: ["eudr-csddd-exporter-prep"],
      cta: { type: "knowledge", label: L("查看出口准备说明", "View the exporter briefing"), url: "/knowledge/article?id=eudr-csddd-exporter-prep" }
    },
    {
      id: "answer-renewable-power",
      topicId: "renewable_power",
      intent: "renewable_power",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("绿电、绿证和自建电源不是只比价格。需要先确认年用电、目标比例、客户接受的凭证、地域与时间匹配，再比较自建、直购和证书组合。", "Renewable power, certificates and on-site generation should not be compared on price alone. First confirm annual load, target share, accepted evidence, geography and time matching; then compare on-site, direct purchase and certificate mixes."),
      nextQuestion: L("你现在有客户指定的凭证或目标比例吗？", "Has the customer specified an accepted certificate or target share?"),
      suggestedReplies: [reply("specified", "已指定", "Yes, specified"), reply("target-only", "只有比例目标", "Only a target share"), reply("planning", "内部规划中", "Internal planning"), reply("unknown", "还不确定", "Not sure yet")],
      serviceId: "assets",
      sourceIds: ["services-catalog"],
      cta: { type: "service", label: L("查看碳资产与绿证服务", "View renewable-power services"), url: "/apps/site/services/carbon-assets/" }
    },
    {
      id: "answer-service-triage",
      topicId: "service_triage",
      intent: "service_triage",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino 服务内容负责人",
      answer: L("可以先不选服务。最有效的做法是确认「谁提出要求、要什么交付物、什么时候要」。我们会据此推荐一项主服务，必要时附一项关联服务。", "You do not need to choose a service first. The most useful approach is: who made the request, what deliverable they expect, and when it is due. We can then recommend one primary service and, only if needed, one related service."),
      nextQuestion: L("是谁向你提出了要求？", "Who made the request?"),
      suggestedReplies: [reply("eu-importer", "欧盟进口商", "EU importer"), reply("customer", "客户或品牌", "Customer or brand"), reply("regulator", "监管或市场准入", "Regulator or market access"), reply("internal", "公司内部", "Internal team"), reply("unknown", "不确定", "Not sure")],
      serviceId: null,
      sourceIds: ["services-catalog"],
      cta: { type: "contact", label: L("查看全部服务", "View all services"), url: "/apps/site/home.html#services" }
    }
  ]);

  // Every visible reply has a reviewed deterministic outcome. Keeping these
  // outcomes in the catalog makes the full flow auditable and prevents a
  // preset choice from falling through to a model-generated answer.
  const replyOutcomes = Object.freeze({
    cbam_scope: Object.freeze({
      steel: L("钢铁产品是 CBAM 的重点范围之一，但仍要按欧盟进口端使用的 8 位 CN Code 核对具体货物。先向进口商确认申报编码，再用编码指南检查对应品类和工艺范围。", "Iron and steel are core CBAM sectors, but the exact goods still need to be checked against the eight-digit CN code used by the EU importer. Confirm that declared code first, then check the covered category and production route."),
      aluminium: L("铝产品可能属于 CBAM，但不能只凭材质名称判断。请先取得进口商使用的 8 位 CN Code，并确认产品形态与生产工艺，再核对当期覆盖范围。", "Aluminium products may fall under CBAM, but material name alone is not enough. Obtain the eight-digit CN code used by the importer and confirm product form and production route before checking current coverage."),
      "other-cbam": L("水泥、化肥、氢等品类中只有特定 CN Code 被覆盖，并非同类产品全部自动纳入。先整理产品说明、现有 HS Code 和欧盟进口编码，再逐项核对。", "Only specified CN codes in sectors such as cement, fertilisers and hydrogen are covered; not every related product is automatically in scope. Gather the product description, current HS code and EU import code for a line-by-line check."),
      unknown: L("先准备产品中英文名称、用途、材质或成分、生产工艺，以及出口报关使用的 HS Code，并向欧盟进口商索取其申报的 CN Code。若无法取得或双方编码不一致，保留两套编码和产品资料，不自行下结论，转海关归类或专业复核。", "Prepare the product name, use, material or composition, production process and export HS code, and ask the EU importer for its declared CN code. If the code is unavailable or the two sides disagree, retain both codes and the product evidence and seek customs-classification or specialist review rather than deciding it yourself.")
    }),
    cbam_data_start: Object.freeze({
      template: L("先锁定模板版本、报告期间、提交口径和截止时间，再把每个字段映射到产品、产量、燃料、电热、工艺排放和前体材料的数据来源。无法填写的字段单独列为缺口，不要用估算值直接覆盖。", "Lock the template version, reporting period, submission basis and deadline. Map every field to sources for products, output, fuels, electricity or heat, process emissions and precursors, and list missing fields as gaps rather than silently estimating them."),
      deadline: L("只有时限时，应立即向进口商确认使用的模板、产品 CN Code、报告期间、生产设施以及是否需要前体材料数据。同时先建立最小资料包：产量、燃料、电热、工艺和供应商声明。", "When only a deadline is known, immediately confirm the template, product CN code, reporting period, installation and precursor requirements with the importer. In parallel, assemble a minimum pack covering output, fuels, purchased energy, processes and supplier statements."),
      "request-only": L("先把口头要求转成书面需求，至少确认产品和 CN Code、数据期间、用途、模板、截止时间及接收方。未确认这些边界前，可以盘点数据来源，但不宜直接出正式数据表。", "Turn the informal request into a written brief covering product and CN code, data period, intended use, template, deadline and recipient. You can inventory data sources meanwhile, but should not issue a formal data sheet before those boundaries are confirmed."),
      unknown: L("先向进口商发送五个确认项：要哪些产品、使用什么 CN Code、覆盖哪个期间、采用哪份模板、何时提交。内部同时确认生产厂区和前体材料，这样可以快速形成可执行的数据清单。", "Ask the importer five things first: which products, which CN codes, what period, which template and what deadline. Internally confirm the producing sites and precursors so an actionable data list can be created quickly.")
    }),
    cbam_vs_pcf: Object.freeze({
      "eu-importer": L("欧盟进口商提出要求时，应优先按 CBAM 的编码、设施、工艺和前体规则准备嵌入排放数据。若对方同时要产品碳足迹，应另行确认功能单位和生命周期边界，不能直接把 CBAM 数值当作 PCF。", "When the EU importer is asking, prioritise CBAM data by code, installation, production route and precursor rules. If a product carbon footprint is also requested, confirm its functional unit and life-cycle boundary separately rather than reusing the CBAM result as the PCF."),
      brand: L("品牌或采购方通常更关注产品碳足迹或其指定问卷。先确认方法标准、功能单位、边界和验证要求；只有涉及欧盟进口申报且产品在覆盖编码内时，才另外启动 CBAM 路径。", "A brand or procurement team usually needs a product footprint or its own questionnaire. Confirm the method, functional unit, boundary and assurance requirement; start a separate CBAM track only where EU import reporting and covered codes apply."),
      both: L("两项要求可以共用产量、物料、能源和供应商数据底账，但应建立两套计算边界、字段映射和结论页。建议先做一张共用数据清单，再分别输出 CBAM 与 PCF 交付物。", "The two requests can share ledgers for output, materials, energy and suppliers, but need separate boundaries, field mappings and conclusions. Build one shared data inventory, then produce distinct CBAM and PCF deliverables."),
      internal: L("内部管理先明确目标：组织减排通常从碳盘查开始，产品设计或客户沟通通常用 PCF。只有存在欧盟进口合规需求时，CBAM 才应作为独立的合规工作流。", "For internal management, define the objective first: organisational reduction usually starts with a GHG inventory, while product design or customer communication usually calls for a PCF. CBAM should remain a separate compliance workflow when EU import obligations apply.")
    }),
    esg_ghg: Object.freeze({
      report: L("ESG 报告应先确定报告期间、组织范围、采用框架、重大议题和披露责任人，再建立指标与证据清单。碳盘查可以作为环境数据底座，但不能代替完整的 ESG 报告。", "For an ESG report, first define the reporting period, organisational scope, framework, material topics and disclosure owners, then create an indicator and evidence list. A GHG inventory can support environmental data but does not replace the full ESG report."),
      questionnaire: L("先取得原始问卷、评分说明和截止时间，把每一题标为已有证据、需补数据或需管理确认。回答应引用可追溯的制度、记录或指标，避免只写原则性承诺。", "Obtain the original questionnaire, scoring guidance and deadline. Mark each item as evidenced, data gap or management confirmation, and support responses with traceable policies, records or metrics rather than broad commitments."),
      inventory: L("组织碳盘查应先确定组织边界、基准年、运营边界和核算方法，再收集 Scope 1/2，并按相关性筛选 Scope 3。最终交付应包含清单、因子来源、假设和数据质量说明。", "A corporate GHG inventory should first set the organisational boundary, base year, operational boundary and method, then collect Scope 1/2 and screen relevant Scope 3 categories. The deliverable should include the inventory, factor sources, assumptions and data-quality notes."),
      "scope-data": L("先确认对方要的是总量、分项台账还是特定 Scope 类别，并确认组织范围、期间、单位和方法。Scope 1/2/3 不能只按费用科目机械分类，应按排放源和价值链关系判断。", "Confirm whether the requester needs totals, a detailed ledger or selected Scope categories, together with the organisational boundary, period, unit and method. Scope 1/2/3 should be classified by emission source and value-chain relationship, not merely by expense account.")
    }),
    pcf_data_start: Object.freeze({
      boundary: L("先写一页边界说明：产品与功能单位、生命周期起止点、纳入的工厂和工艺、时间与地域代表性、分配规则及排除项。边界确认后再发采集表，可避免大量返工。", "Write a one-page boundary note covering product and functional unit, life-cycle start and end, included sites and processes, temporal and geographic representativeness, allocation rules and exclusions. Confirm it before issuing data templates to avoid rework."),
      collect: L("最小采集清单包括产品产量与合格率、BOM 和材料用量、各工序能源、边界内运输、废料与处置，以及每项数据的期间、单位、负责人和证据。先从一个代表产品跑通。", "The minimum list covers product output and yield, BOM and material quantities, process energy, in-boundary transport, scrap and treatment, plus period, unit, owner and evidence for each item. Prove the flow with one representative product first."),
      hotspot: L("先把各阶段结果统一到同一功能单位，检查高贡献项是否由真实用量、排放因子或分配方法驱动，再区分可控与不可控热点。对外说明应同时写贡献、原因、数据质量和可执行的减排动作。", "Normalise all stages to the same functional unit, check whether major contributions are driven by quantities, factors or allocation, and separate controllable from less-controllable hotspots. External communication should cover contribution, cause, data quality and actionable reduction measures."),
      unknown: L("建议先选一个产量稳定、资料相对完整的代表产品，完成边界确认和最小数据清单，再决定是否扩展到其他型号。这样可以最快发现数据口径和分配难点。", "Choose one stable, well-documented representative product, confirm its boundary and minimum data list, and only then decide whether to expand to other models. This is the fastest way to expose data-basis and allocation issues.")
    }),
    inventory_first_year: Object.freeze({
      bills: L("先把连续 12 个月的电力、燃料、制冷剂和外购热力账单按法人、厂区和月份归集，并记录计量点与费用主体不一致的情况。随后补充排放源清单和缺失月份说明。", "Consolidate twelve months of electricity, fuel, refrigerant and purchased-heat records by legal entity, site and month, noting mismatches between meters and billed entities. Then add an emission-source register and document missing periods."),
      sites: L("先确定采用运营控制、财务控制还是股权比例，并列出所有法人、厂区、仓库和租赁地点的纳入理由。多厂数据应使用统一模板、单位和截止日期，并保留合并抵销规则。", "Choose operational control, financial control or equity share, and list the inclusion rationale for every entity, plant, warehouse and leased location. Use one template, units and cut-off across sites and retain consolidation and elimination rules."),
      scope3: L("先确认客户点名的 Scope 3 类别和数据粒度，再结合采购、物流、差旅、售出产品等价值链活动做相关性筛选。首年优先 2–4 个高相关类别，并区分供应商实测数据与估算。", "Confirm the Scope 3 categories and granularity named by the customer, then screen relevance across purchasing, logistics, travel, sold products and other value-chain activities. Prioritise two to four material categories in year one and distinguish supplier data from estimates."),
      unknown: L("从两张清单开始：组织与厂区清单，以及过去 12 个月能源和制冷剂资料清单。先完成 Scope 1/2 的边界与数据缺口图，再决定 Scope 3 的优先类别。", "Start with two lists: entities and sites, and twelve months of energy and refrigerant evidence. Complete the Scope 1/2 boundary and gap map first, then select priority Scope 3 categories.")
    }),
    eudr_csddd: Object.freeze({
      eudr: L("先确认产品是否属于相关商品范围，并建立供应商—批次—原料产地—地块的追溯链。资料通常包括地理位置、合法性证明、批次关联、风险评估与减缓记录；仅有供应商承诺通常不够。", "First confirm whether the product falls within the relevant commodity scope and build a supplier-to-lot-to-origin-to-plot traceability chain. Evidence commonly includes geolocation, legality, lot linkage, risk assessment and mitigation; a supplier declaration alone is usually insufficient."),
      csddd: L("先建立适用性与客户要求清单，再准备治理职责、价值链风险识别、供应商条款、申诉渠道、纠正和跟踪记录。重点是可运行的尽职管理过程，而不是单独一份政策文件。", "Create an applicability and customer-requirement list, then prepare governance roles, value-chain risk identification, supplier clauses, grievance channels, remediation and monitoring records. The focus is an operating due-diligence process, not a standalone policy."),
      both: L("可以共用供应商主数据和风险分层，但应分别建立 EUDR 的商品与地块证据矩阵，以及 CSDDD 的治理与尽职管理证据矩阵。为两条路径指定责任人和更新时间，避免一套文件混用。", "A shared supplier master and risk tiering can support both, but maintain separate evidence matrices for EUDR commodity and plot traceability and for CSDDD governance and due diligence. Assign owners and refresh dates to each track."),
      unknown: L("先请客户书面确认适用法规、涉及产品或原料、所需交付物和截止时间。拿到要求后，再判断是地块与批次追溯、公司尽职管理，还是两者都需要。", "Ask the customer to confirm in writing the applicable regulation, products or materials, required deliverable and deadline. Then determine whether plot and lot traceability, corporate due diligence or both are needed.")
    }),
    renewable_power: Object.freeze({
      specified: L("把指定凭证的标准、签发机构、适用地域、生产年份、时间匹配、核销主体和客户接受条件写成核对表。再对现有采购合同和证书逐项查缺口，避免购买后无法被客户认可。", "Turn the specified evidence into a checklist covering standard, issuer, geography, production vintage, time matching, retirement entity and customer acceptance. Compare current contracts and certificates against it before purchasing."),
      "target-only": L("先确定基准年用电量、目标年份与比例，并按厂区和负荷特征拆分。随后比较自建、直购和证书的可获得性、成本、凭证质量和年度匹配，形成分阶段组合方案。", "Set the baseline electricity use, target year and share, split by site and load profile. Then compare on-site generation, direct purchase and certificates on availability, cost, evidence quality and annual matching to form a phased portfolio."),
      planning: L("内部规划先盘点各厂区年用电、屋顶或场地条件、合同约束、预算和减排目标，再设计自建、绿电交易与证书的组合。应同时明确凭证归属和核销规则。", "For internal planning, inventory annual demand by site, roof or land potential, contract constraints, budget and reduction targets, then design a mix of on-site generation, renewable procurement and certificates, including ownership and retirement rules."),
      unknown: L("先确认购买目的、用电地域、覆盖期间、目标比例，以及客户或披露框架接受什么凭证。没有这些条件时不宜先选证书或报价。", "Confirm the purpose, electricity location, coverage period, target share and evidence accepted by the customer or disclosure framework. Do not select certificates or quotes before those conditions are known.")
    }),
    service_triage: Object.freeze({
      "eu-importer": L("这类要求通常先进入 CBAM 路径。请准备产品名称、进口商使用的 CN Code、报告期间、模板和截止时间；若对方还要求生命周期足迹，再单独增加 PCF 工作流。", "This usually starts with the CBAM track. Prepare the product name, importer CN code, reporting period, template and deadline; add a separate PCF track only if a life-cycle footprint is also required."),
      customer: L("先让客户明确交付物：产品碳足迹、ESG 报告或问卷、组织碳盘查，还是出口合规资料。拿到样表或原始要求后，才能准确匹配主服务。", "Ask the customer to name the deliverable: product footprint, ESG report or questionnaire, corporate GHG inventory, or export-compliance evidence. Obtain the original request or template before matching the primary service."),
      regulator: L("先记录具体法规或市场、产品范围、适用主体、司法辖区、提交形式和截止时间，再进入出口合规或专项核查。法规名称不清时，不应直接承诺结论。", "Record the exact regulation or market, product scope, obligated entity, jurisdiction, submission format and deadline before starting export compliance or a scoped review. Do not promise a conclusion while the legal basis is unclear."),
      internal: L("内部目标决定服务：组织减排与披露从碳盘查开始，产品设计与客户足迹从 PCF 开始，能源转型进入绿电与绿证规划。先选一个可量化目标和时间点。", "The internal objective determines the service: organisational reduction and disclosure start with a GHG inventory, product design and customer footprints with PCF, and energy transition with renewable-power planning. Choose one measurable objective and date first."),
      unknown: L("请先补齐三项最小信息：是谁提出要求、希望收到什么文件或数据、什么时候要。如果有邮件、问卷或模板，按原样提供，比先猜服务更有效。", "Provide three minimum facts first: who is asking, what file or data they expect, and when it is due. An original email, questionnaire or template is more useful than guessing the service.")
    })
  });

  const toolRoutes = Object.freeze([
    {
      id: "tool-cn-code",
      intent: "cn_code_lookup",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-11-02",
      reviewer: "Lumino CBAM 服务负责人",
      topicIds: ["cn_code_lookup"],
      keywords: ["cn code", "cn-code", "hs code", "hs 编码", "taric", "海关编码", "商品编码", "查cn", "查 cn", "查hs", "查 hs", "正式归类", "归类决定", "customs classification", "classify my goods", "正式 cn", "编码是多少", "认定我的", "告诉我编码"],
      answer: L("可以先使用现有合规工具。CBAM 试算器可从已支持的 CN Code 列表选择产品并进行成本试算；编码指南用于理解 HS、CN 和 TARIC 的关系与核对顺序。这些入口不替代正式海关归类或专家复核。", "Start with the available compliance tools. The CBAM calculator lets you select from supported CN codes and estimate cost; the code guide explains HS, CN and TARIC and the checking order. These tools do not replace formal customs classification or expert review."),
      links: [
        { type: "tool", label: L("进入 CBAM 试算器", "Open the CBAM calculator"), url: "/calculator" },
        { type: "knowledge", label: L("查看编码核对指南", "View the code-checking guide"), url: "/knowledge/article?id=cbam-hs-cn-codes" },
        { type: "contact", label: L("需要归类复核", "Request classification review"), url: "/apps/site/contact.html?serviceId=cbam&source=homepage-advisor&topic=cn-code" }
      ],
      sourceIds: ["cbam-hs-cn-codes"]
    },
    {
      // Fees and timing: no published price; the visitor is invited to leave details (#208).
      id: "tool-quote",
      intent: "service_quote",
      status: "published",
      version: "1.0.0",
      reviewedAt: "2026-12-04",
      reviewer: "待 Lumino 负责人确认措辞",
      topicIds: ["service_quote"],
      serviceId: null,
      handoff: "contact",
      keywords: ["你们收费", "收费多少", "怎么收费", "如何收费", "服务费", "报价多少", "你们的报价", "你们的价格", "做完要多久", "多久能做完", "多长时间能做完", "多久可以完成", "how much do you charge", "your fees", "your pricing", "get a quote", "how long will it take you"],
      answer: L("Lumino 没有统一标价：报价按产品数量、生产设施数量和服务范围确定（例如只做数据核算，还是包括监测计划、专家复核和核查陪同）；完成周期也取决于资料是否齐全和进口商的截止时间。留下联系方式和基本情况（产品、出口量、进口商的要求和截止时间），我们会在 1 个工作日内给出方案和报价。",
        "Lumino has no list price: a quote depends on the number of products and production sites and on the scope (data and calculation only, or also the monitoring plan, expert review and verification support). Timing depends on how complete your records are and on your importer's deadline. Leave your contact details and the basics (products, export volume, your importer's request and deadline) and we will send a proposal and quote within one working day."),
      links: [
        { type: "contact", label: L("留下联系方式，获取方案和报价", "Leave details for a proposal and quote"), url: "/apps/site/contact.html?source=homepage-advisor&topic=service_quote" },
        { type: "tool", label: L("先用试算器估算 CBAM 成本", "Estimate CBAM cost with the calculator"), url: "/calculator" }
      ],
      sourceIds: []
    }
  ]);

  // High-frequency CBAM questions, answered from the regulation texts rather than by the
  // model (#208: the model got these wrong now and then). Each record matches only when
  // every group in `match` has a hit. Checked against (EU) 2023/956, (EU) 2025/2083 and
  // (EU) 2025/2621 on 2026-12-04; to be reviewed by a Lumino expert.
  const faqAnswers = Object.freeze([
    {
      id: "faq-who-declares", intent: "cbam_who_declares", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-importer-data"],
      match: [["谁申报", "谁来申报", "谁负责申报", "谁去申报", "谁买证书", "谁购买证书", "谁来买", "自己买证书", "自己去欧盟买", "自己购买证书", "我们要申报", "工厂要申报", "出口商要申报", "要不要申报", "需要申报吗", "who files", "who has to file", "who declares", "who buys", "do we file", "do we have to buy", "do we need to buy"]],
      answer: L("CBAM 由欧盟一侧的进口商申报：进口商须具备“经授权的 CBAM 申报人”资格，每年提交 CBAM 申报，并购买和清缴 CBAM 证书。欧盟以外的生产商、出口商没有自己的 CBAM 申报义务，也不购买证书；你要做的是向进口商提供生产设施和产品的嵌入排放数据及证明材料。使用实际排放值时，这些数据须经认可的核查机构核查。依据：(EU) 2023/956，经 (EU) 2025/2083 修订；以官方最新文本为准。",
        "CBAM is declared on the EU side by the importer, who must be an authorised CBAM declarant, files an annual CBAM declaration and buys and surrenders CBAM certificates. A producer or exporter outside the EU has no CBAM filing of its own and buys no certificates; your part is to give the importer installation and product embedded-emissions data with supporting evidence. Where actual emissions are used, they must be verified by an accredited verifier. Basis: Regulation (EU) 2023/956 as amended by (EU) 2025/2083; check the latest official text."),
    },
    {
      id: "faq-certificates", intent: "cbam_certificates", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-reporting-cadence"],
      match: [["证书", "certificate"], ["什么时候", "何时", "几时", "多少钱", "价格", "单价", "怎么买", "开始卖", "开始买", "多少张", "when", "price", "cost", "how much", "how many"]],
      answer: L("CBAM 证书由欧盟进口商（经授权的 CBAM 申报人）购买，欧盟以外的工厂不需要购买。证书自 2027 年 2 月 1 日起由成员国在欧盟统一平台出售。2026 年进口对应的证书，价格按货物进口所在季度的欧盟碳排放交易体系（EU ETS）配额拍卖收盘价季度平均计算，之后改为按周平均计算，没有固定单价；欧盟委员会公布的 2026 年第一至第三季度价格约为每吨 75.36、75.28、82.32 欧元。需要的证书数量取决于进口量和嵌入排放，并扣除免费配额调整等。2026 年的证书须在 2027 年 9 月 30 日前清缴。依据：(EU) 2023/956，经 (EU) 2025/2083 修订；以官方最新文本为准。",
        "CBAM certificates are bought by the EU importer (the authorised CBAM declarant); factories outside the EU do not buy them. Member States sell them on a common central platform from 1 February 2027. For goods imported in 2026, the price is the quarterly average of EU ETS auction closing prices for the quarter of importation; afterwards it is a weekly average, so there is no fixed price. The Commission published about EUR 75.36, 75.28 and 82.32 per tonne for Q1 to Q3 2026. How many are needed depends on import volumes and embedded emissions, after adjustments such as free allocation. Certificates for 2026 must be surrendered by 30 September 2027. Basis: Regulation (EU) 2023/956 as amended by (EU) 2025/2083; check the latest official text."),
    },
    {
      id: "faq-threshold", intent: "cbam_threshold", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-importer-data"],
      match: [["50 吨", "50吨", "豁免", "门槛", "只出口", "量很少", "量不大", "少量", "de minimis", "threshold", "exempt", "50 tonnes", "50 t"]],
      answer: L("从 2026 年起，同一进口商在一个日历年内进口的 CBAM 货物（钢铁、铝、水泥、化肥）净质量合计不超过 50 吨的，免于 CBAM 义务。这个门槛按欧盟进口商计算，把它全年从所有供应商进口的全部 CBAM 货物合并累计，不是按某个出口工厂计算；全年一旦超过 50 吨，当年进口的全部货物都要履行义务。电力和氢不适用这个门槛。所以你出口量少，是否豁免取决于欧盟买方全年的进口总量，请向买方确认。依据：(EU) 2025/2083 新增的第 2a 条和附件 VII；以官方最新文本为准。",
        "From 2026, an importer whose CBAM goods (iron and steel, aluminium, cement, fertilisers) total no more than 50 tonnes net mass in a calendar year is exempt from CBAM obligations. The threshold applies per EU importer, across all CBAM goods from all suppliers in the year, not per exporting plant; once the importer exceeds 50 tonnes, all goods imported that year are covered. Electricity and hydrogen are not covered by this threshold. So whether a small volume is exempt depends on your EU buyer's total imports for the year; check with the buyer. Basis: Article 2a and Annex VII inserted by Regulation (EU) 2025/2083; check the latest official text."),
    },
    {
      id: "faq-indirect", intent: "cbam_indirect_emissions", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-importer-data"],
      match: [["用电", "电力", "外购电", "电耗", "间接排放", "electricity", "indirect emissions", "power consumption"], ["cbam", "嵌入排放", "embedded"]],
      answer: L("钢铁、铝（以及氢和电力）的 CBAM 嵌入排放只计直接排放：厂内燃料燃烧和工艺过程的排放（含厂内自备发电烧燃料的排放），再加上所用前体材料的嵌入排放；外购电力产生的间接排放不计入。水泥和化肥则直接和间接排放都要计。所以钢厂、铝厂外购电多，不会增加 CBAM 嵌入排放，但燃料、工艺和前体数据仍要整理清楚。依据：(EU) 2023/956 附件 II，经 (EU) 2025/2083 修订；以官方最新文本为准。",
        "For iron and steel and aluminium (and hydrogen and electricity), CBAM embedded emissions count direct emissions only: on-site fuel combustion and process emissions (including fuel burned for on-site power generation), plus the embedded emissions of precursors used. Indirect emissions from purchased electricity are not included. For cement and fertilisers both direct and indirect emissions count. So heavy use of purchased electricity in a steel or aluminium plant does not add to CBAM embedded emissions, but fuel, process and precursor data still need to be in order. Basis: Annex II to Regulation (EU) 2023/956 as amended by (EU) 2025/2083; check the latest official text."),
    },
    {
      id: "faq-timeline", intent: "cbam_timeline", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-reporting-cadence"],
      match: [["正式期", "过渡期", "哪个阶段", "什么阶段", "现在到哪", "进展到哪", "what stage", "which phase", "什么时候申报", "何时申报", "申报截止", "申报时间", "申报期限", "截止日期", "季度报告", "还要季报", "definitive period", "transitional period", "declaration deadline", "when do we report", "when is the deadline", "quarterly report"]],
      answer: L("CBAM 过渡期（2023 年 10 月至 2025 年底，按季度报告）已经结束，2026 年 1 月 1 日起进入正式期：进口商须具备经授权的 CBAM 申报人资格，按年度申报。2026 年的进口在 2027 年 9 月 30 日前完成首次年度申报并清缴证书，此后每年 9 月 30 日前申报上一年。从 2027 年起，进口商每个季度末账户里持有的证书，须不少于当年年初以来进口货物嵌入排放的 50%。对出口工厂而言，买方往往仍会按季度或按批次要数据。依据：(EU) 2023/956，经 (EU) 2025/2083 修订；以官方最新文本为准。",
        "The CBAM transitional period (October 2023 to end-2025, with quarterly reports) is over; the definitive period began on 1 January 2026. Importers must be authorised CBAM declarants and declare annually: imports of 2026 are declared, and certificates surrendered, for the first time by 30 September 2027, and each year by 30 September for the previous year. From 2027, at the end of each quarter an importer must hold certificates covering at least 50% of the embedded emissions of goods imported since the start of the year. For exporting plants, buyers often still ask for data per quarter or per shipment. Basis: Regulation (EU) 2023/956 as amended by (EU) 2025/2083; check the latest official text."),
    },
    {
      id: "faq-verification", intent: "cbam_verification", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-default-vs-actual"],
      match: [["核查", "verification", "verifier", "verified"], ["cbam", "排放", "数据", "emission"]],
      answer: L("要看用的是实际值还是默认值：按实际排放值申报的嵌入排放，须由按 CBAM 规则认可的核查机构核查；使用欧盟默认值的部分不需要核查。核查的对象是生产设施的排放数据和计算，通常由工厂（运营方）配合核查机构完成，核查报告交给欧盟进口商，作为其申报的依据。核查结论由核查机构独立作出，任何服务方都不能保证核查通过；能做的是把台账、计算和证据准备完整。依据：(EU) 2023/956 第 8 条，经 (EU) 2025/2083 修订；以官方最新文本为准。",
        "It depends on whether actual or default values are used: embedded emissions declared on actual emissions must be verified by a verifier accredited under the CBAM rules; parts declared on EU default values need no verification. Verification covers the installation's emissions data and calculations, usually with the plant (the operator) working with the verifier, and the verification report goes to the EU importer to support its declaration. The verifier decides independently, so no service provider can guarantee a pass; what can be done is to have records, calculations and evidence complete. Basis: Article 8 of Regulation (EU) 2023/956 as amended by (EU) 2025/2083; check the latest official text."),
    },
    {
      id: "faq-precursors", intent: "cbam_precursors", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-precursors"],
      match: [["前体", "钢坯", "外购钢", "买的钢", "外购铝", "铝锭", "precursor", "billets", "purchased steel", "purchased aluminium"], ["cbam", "排放", "怎么算", "embedded", "emission", "calculate"]],
      answer: L("外购的前体（如钢坯、热轧卷、铝锭）要算进产品的嵌入排放。复杂产品的单位嵌入排放 =（本厂归属于该产品的直接排放 + 各前体用量 × 该前体的单位嵌入排放）÷ 产量，只计法规列为相关的前体。前体的单位嵌入排放优先用供应商按 CBAM 方法提供并经核查的实际值；拿不到时用欧盟默认值，通常偏高。所以要向前体供应商索取排放声明，并保留采购、入库、领用台账，按领用量计算。依据：(EU) 2023/956 附件 IV 及其实施细则；以官方最新文本为准。",
        "Purchased precursors (such as billets, hot-rolled coil or aluminium ingots) count in the product's embedded emissions. For complex goods, specific embedded emissions = (the plant's direct emissions attributed to the product + each precursor's quantity × that precursor's specific embedded emissions) ÷ output, counting only precursors listed as relevant. For a precursor, use the supplier's actual value calculated under the CBAM method and verified where possible; otherwise the EU default value applies, usually higher. So ask precursor suppliers for emissions declarations and keep purchase, receipt and consumption records, calculating on consumption. Basis: Annex IV to Regulation (EU) 2023/956 and its implementing rules; check the latest official text."),
    },
    {
      id: "faq-default-values", intent: "cbam_default_values", status: "published", version: "1.0.0", reviewedAt: "2026-12-04",
      reviewer: "依据法规原文整理，待 Lumino 专家复核", serviceId: "cbam", sourceIds: ["cbam-default-vs-actual"],
      match: [["默认值", "实际值", "实际排放", "default value", "actual emissions", "actual value"]],
      answer: L("暂时拿不到实际排放数据时，可以用欧盟公布的默认值。正式期的默认值含加价：钢铁、铝、水泥、氢在 2026 年加价 10%、2027 年 20%、2028 年起 30%，化肥每年 1%。用默认值通常会让嵌入排放和证书成本偏高；改用实际值须有可核对的台账，并经认可的核查机构核查。可以先用默认值交付，同时附上缺口清单和改用实际值的计划。依据：实施条例 (EU) 2025/2621，经 (EU) 2026/1740 校正；以官方最新文本为准。",
        "When actual emissions data are not yet available, the EU default values can be used. In the definitive period they include a mark-up: for iron and steel, aluminium, cement and hydrogen 10% in 2026, 20% in 2027 and 30% from 2028; for fertilisers 1% each year. Default values usually make embedded emissions and certificate costs higher; switching to actual values needs records that can be checked and verification by an accredited verifier. A practical route is to deliver on default values with a list of gaps and a plan to switch. Basis: Implementing Regulation (EU) 2025/2621 as corrected by (EU) 2026/1740; check the latest official text."),
    }
  ]);

  return Object.freeze({
    faqAnswers,
    schemaVersion: "1.0.0",
    contentVersion: "2026-11-09.1",
    reviewCycleDays: 120,
    topics,
    sources,
    fixedAnswers,
    replyOutcomes,
    toolRoutes
  });
});
