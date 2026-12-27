"use strict";

const { TOPICS } = require("./monitoring-plan-annex.js");

// A drafting aid for the assigned expert. These suggestions are computed from the
// confirmed scope and the current plan; they are never written to approved text.
const short = (value) => String(value ?? "").trim().slice(0, 160);
const list = (values) => values.filter(Boolean).slice(0, 12);
const joined = (values) => list(values).join(", ") || "none recorded";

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
  const templates = {
    2: [`The confirmed ${year} scope records ${facilities.length} production installation(s). The installation register and production activities shall be described per site. [[Confirm each address, equipment, process stage, energy input and measurement point against site records.]]`, facilityFacts],
    3: [`The confirmed ${year} product register contains ${products.length} product route(s) with CN code(s) ${joined(cnCodes)}. Products sharing a CN code shall remain distinguishable by their actual production and precursor routes. [[Confirm the functional unit, product specification and eligible production quantity for each route.]]`, productFacts],
    4: [`The confirmed scope records ${links.length} installation-to-product relationship(s). The process boundary shall follow each actual production route, including any outsourced step and return flow. [[Verify process sequence, equipment, allocation and included or excluded steps for each relationship.]]`, routeFacts],
    5: ["Non-CBAM goods, resale goods and goods made outside this installation shall be identified separately from goods produced within the installation boundary. [[Confirm whether such goods exist, their CN codes, quantities and the records supporting their exclusion.]]", scope.productStatements?.map((item) => `${short(item.name)} · CN ${short(item.cnCode)} · ${short(item.decision)}`) || []],
    6: ["For each relevant good and precursor, the applicable CBAM benchmark shall be identified by product category and reporting year. [[Confirm benchmark type, value, legal source and version; do not infer a benchmark from the CN code alone.]]", productFacts],
    7: [`The operator's monitoring system shall link each production and energy flow to its meter, source record, collection frequency and responsible role. The current plan lists ${data.length} data collection item(s). [[Verify instrument locations, calibration status and actual data flow at each installation.]]`, dataFacts],
    8: ["Calculation factors shall be selected for each applicable source stream using a documented source hierarchy, sampling plan and validity period. [[Identify the factor, unit, sample method, laboratory or published source, and applicable year for every source stream.]]", dataFacts],
    9: ["Direct-emission source streams and emission points shall be listed per installation and process. [[Confirm fuels, process inputs, outsourced steps, emission points and meters; explain any excluded stream.]]", facilityFacts],
    10: ["For each applicable source stream, the calculation method shall specify activity data, emission factors, oxidation or conversion factors where relevant, units and equations. [[Confirm each parameter, source record and approved fallback for missing data.]]", dataFacts],
    11: ["Where measurement-based monitoring is used, each emission source shall be linked to the measuring system, method, quality assurance and data capture procedure. [[Determine whether measurement-based monitoring is used and document the site-specific basis.]]", facilityFacts],
    12: ["Where primary aluminium production is within the confirmed scope, the monitoring method shall address PFC emissions and the relevant process parameters. [[Determine applicability from the actual goods and processes; if not applicable, document why.]]", productFacts],
    13: ["The controlled system boundary diagram shall show installations, production processes, goods, precursor inputs, energy flows, emission points, outsourced steps and relevant measuring points. [[Select the current approved diagram and reconcile every diagram element with the written route.]]", routeFacts],
    14: [`The product register records ${precursors.length} precursor entry or entries. Each precursor shall be linked to the consuming product route, supplier and actual producing installation, where known. [[Confirm batch, production year, quantity, consumption coefficient and verified actual or permitted default emissions route.]]`, precursorFacts],
    15: ["Any fuel treated as zero-rated shall be identified by source stream, legal basis and supporting evidence. [[Confirm whether such fuels are used; otherwise document the verified reason for non-applicability.]]", dataFacts],
    16: ["Measurable heat imported, exported or transferred across a relevant boundary shall be identified with metering and allocation methods. [[Confirm whether heat flows exist and document each direction, quantity and source record.]]", facilityFacts],
    17: ["Electricity generated within the installation shall be distinguished from electricity purchased, self-consumed and exported. [[Confirm generation equipment, meter readings and the reporting treatment of each flow.]]", dataFacts.filter((item) => item.dataItemCode === "ELECTRICITY_FLOW").map((item) => `${short(item.facilityName)} · ${short(item.title)}`)],
    18: ["If actual indirect emissions are claimed, the evidence route shall identify electricity quantity, applicable emission factor and proof of eligibility. [[Determine whether this route is used and identify its controlled evidence.]]", facilityFacts],
    19: ["If actual emissions of imported electricity are relevant, the monitoring plan shall identify the electricity source, quantity, factor and eligibility evidence. [[Determine applicability and document the source-specific evidence.]]", facilityFacts],
    20: ["Waste-gas generation, use, transfer and export shall be tracked by process and measurement point where relevant. [[Confirm whether waste-gas flows exist; document quantities, energy content and allocation or non-applicability.]]", facilityFacts],
    21: ["Carbon capture, storage or use shall be described only where the installation has an applicable and evidenced process. [[Confirm whether such equipment and transfers exist and document the legal and measurement basis.]]", facilityFacts],
    22: [`The quality-control system shall cover measurement assurance, data flow, IT controls, segregation of duties, internal review, corrections, outsourced activities and record retention. The current plan lists ${controls.length} facility-level control item(s). [[Confirm the actual procedure, owner, frequency, record and independent review for each applicable control.]]`, controlFacts],
  };
  return TOPICS.filter(([number]) => number !== 1).map(([number]) => ({ number,
    englishText: templates[number][0], facts: list(templates[number][1]) }));
}

module.exports = { planTemplateSuggestions };
