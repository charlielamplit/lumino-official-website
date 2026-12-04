import { createCalculator } from "./engine.mjs";
import { precursorContribution } from "./precursor.mjs";
import { publishedQuarterMean, resolveCertificatePrice, CERTIFICATE_PRICE_SOURCE } from "./certificate-prices.mjs";
import {
  computeRealtimeCost,
  computeCarbonSensitivity,
  computeUnitCostTrend,
  computeAllowanceCostTrend,
} from "./realtime-cost.mjs";

const DATA_ROOT = "/calculator/data";

// UI language comes from the shared site i18n (?lang= / localStorage / <html lang>).
// Switching language reloads the page, so a module-level constant is enough.
const LANG = window.LuminoI18n?.detectLang?.() === "en" ? "en" : "zh";
const EN = LANG === "en";
const LOCALE = EN ? "en-US" : "zh-CN";
const tr = (zh, en) => (EN ? en : zh);
const CJK = /[\u3400-\u9fff\uff00-\uffef]/;
// Error whose message is already in the active UI language.
const localError = (zh, en) => new Error(tr(zh, en));
// Text for an error: honour `.en` (engine errors), and never leak Chinese into the English UI.
function errText(error, fallbackZh, fallbackEn) {
  const message = typeof error === "string" ? error : error?.message;
  if (!EN) return message || fallbackZh;
  if (error?.en) return error.en;
  return message && !CJK.test(message) ? message : fallbackEn;
}
// API failure text: v1 contract errors carry a code; legacy endpoints return a string.
function apiErrorText(payload, fallbackZh, fallbackEn) {
  const code = payload?.error?.code;
  const byCode = {
    VALIDATION_FAILED: tr("提交信息有误，请检查姓名、手机号与邮箱后重试。", "Some details are invalid. Please check your name, phone and email and try again."),
    RATE_LIMITED: tr("提交过于频繁，请稍后再试。", "Too many requests. Please try again later."),
    DEPENDENCY_UNAVAILABLE: tr("服务暂不可用，本次咨询尚未保存，请稍后重试。", "The service is temporarily unavailable. Your enquiry has not been saved; please try again later."),
    INTERNAL_ERROR: tr("请求未能完成，请稍后重试。", "The request could not be completed. Please try again later."),
  };
  if (code && byCode[code]) return byCode[code];
  const raw = typeof payload?.error === "string" ? payload.error : payload?.error?.message || payload?.message;
  return errText(raw, fallbackZh, fallbackEn);
}

const sectorLabels = {
  "Iron and Steel": tr("钢铁", "Iron and steel"),
  Aluminium: tr("铝", "Aluminium"),
  Cement: tr("水泥", "Cement"),
  Fertiliser: tr("化肥", "Fertilisers"),
  Hydrogen: tr("氢", "Hydrogen"),
};

const SCENARIOS = [
  {
    id: "pure_actual",
    label: tr("行业参考", "Industry reference"),
    desc: tr("成品工序与前体均为行业参考估算", "Final-product process and precursors both use industry-reference estimates"),
  },
  {
    id: "mixed",
    label: tr("混合", "Hybrid"),
    desc: tr("成品工序行业估算 + 前体官方默认", "Product process: industry estimate; precursors: official defaults"),
  },
  {
    id: "pure_default",
    label: tr("纯默认", "Pure default"),
    desc: tr("成品官方默认（不含前体附加）", "Final product at official default (no precursor add-on)"),
  },
];

const $ = (selector, root = document) => root.querySelector(selector);
const money = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });

let calculator;
let data;
let latest;
let resultTab = "default"; // default | scenarios
let scenarioId = "pure_actual";
let defaultBasis = null;
let actualBasis = null;
let precursors = [];
let precursorError = "";
let noPrecursorReason = "";
let aiRunning = false;
let aiReady = false;
let leadPurpose = "review";
const aiAccessByCn = new Map();
let precursorReqId = 0;
const precursorCache = new Map();
let lastPrecursorProductKey = "";

async function loadData() {
  const names = ["parameters", "cn-codes", "benchmarks-by-route", "default-values", "actual-values", "actual-full", "cn-description-zh", "data-version"];
  const values = await Promise.all(
    names.map(async (name) => {
      const response = await fetch(`${DATA_ROOT}/${name}.json`);
      if (!response.ok) throw localError(`无法加载 ${name}`, `Unable to load ${name}`);
      return response.json();
    })
  );
  data = Object.fromEntries(names.map((name, index) => [name.replaceAll("-", ""), values[index]]));
  calculator = createCalculator({
    parameters: data.parameters,
    cnCodes: data.cncodes,
    benchmarks: data.benchmarksbyroute.values,
    defaultValues: data.defaultvalues,
    actualValues: data.actualvalues,
    actualFull: data.actualfull,
  });

  const zhByCode = new Map(
    data.cndescriptionzh
      .filter((item) => item.cnCode)
      .map((item) => [String(item.cnCode), item.zh])
  );
  const zhByEnglish = new Map(
    data.cndescriptionzh.map((item) => [item.en.replace(/\s+/g, " ").trim(), item.zh])
  );
  data.cnCodesLocalized = data.cncodes.map((item) => {
    const english = item.description.replace(/\s+/g, " ");
    const zh =
      item.zh ||
      zhByCode.get(item.cnCode) ||
      zhByEnglish.get(english.trim()) ||
      english;
    // English UI shows the official English goods description.
    return { ...item, zh, label: EN ? english : zh };
  });
  renderDataVersion();
  renderCertificatePrices();
  initializeForm();
}

function renderCertificatePrices() {
  const prices = data.parameters.certificatePrices2026;
  const mean = publishedQuarterMean(data.parameters);
  const select = $("#priceQuarter");
  const priceOption = (text, value, price) => {
    const option = new Option(text, value);
    option.dataset.price = price.toFixed(2);
    return option;
  };
  select.replaceChildren(priceOption(
    tr(`已公布季度算术均价 €${mean.toFixed(2)}`, `Mean of published quarters €${mean.toFixed(2)}`),
    "average",
    mean,
  ));
  for (const entry of prices) {
    if (entry.price != null) select.add(priceOption(`2026 ${entry.quarter} €${entry.price.toFixed(2)}`, entry.quarter, entry.price));
  }
  const tba = tr("待公布", "TBA");
  $("#certificatePrices").innerHTML = `<strong>${tr("2026 欧盟证书价格", "2026 EU certificate prices")}</strong><div>${prices.map((entry) =>
    `<span>${entry.quarter} <b>${entry.price == null ? tba : `€${entry.price.toFixed(2)}`}</b></span>`
  ).join("")}</div><small>${tr(
    `已公布季度算术均价 €${mean.toFixed(2)}；仅为本站年度估算口径，不是欧盟公布的独立价格。`,
    `Mean of published quarters €${mean.toFixed(2)} — our own annual estimate basis, not a separate price published by the EU. `,
  )}<a href="${CERTIFICATE_PRICE_SOURCE}" target="_blank" rel="noopener noreferrer">${tr("欧委会来源 ↗", "European Commission source ↗")}</a></small>`;
}

// Data-version metadata in the active language (English overrides live under `en`).
function versionMeta() {
  const meta = data.dataversion;
  return meta && EN ? { ...meta, ...meta.en } : meta;
}

function renderDataVersion() {
  const meta = versionMeta();
  if (!meta) return;
  const sidebar = $("#dataVersion");
  if (sidebar) {
    sidebar.textContent = tr(
      `${meta.label} · ${meta.regulation} · Excel ${meta.excelPublished}`,
      `Defaults basis: ${meta.regulation} · Excel ${meta.excelPublished}`,
    );
  }
  const cite = $("#dataCite");
  if (cite) {
    cite.textContent = tr(
      `${meta.label} · 欧委会实施条例${meta.regulation}；信息用 Excel 发布日 ${meta.excelPublished}（文件版本 ${meta.excelVersion}）。${meta.note}`,
      `${meta.label} · ${meta.regulation}; information-only Excel published ${meta.excelPublished} (file version ${meta.excelVersion}). ${meta.note}`,
    );
  }
}

function initializeForm() {
  const sector = $("#sector");
  [...new Set(data.cnCodesLocalized.map((item) => item.sector))]
    .filter(Boolean)
    .sort((a, b) => sectorLabels[a].localeCompare(sectorLabels[b], LOCALE))
    .forEach((value) => sector.add(new Option(sectorLabels[value], value)));

  sector.value = "Iron and Steel";
  populateProducts();
  $("#cnCode").selectedIndex = 1;
  // Opened on a code (e.g. from the advisor): select it, or say plainly that it is not listed.
  const askedCn = new URLSearchParams(location.search).get("cnCode");
  if (/^\d{8}$/.test(askedCn || "")) {
    const listed = data.cnCodesLocalized.find((item) => item.cnCode === askedCn);
    if (listed) {
      sector.value = listed.sector;
      populateProducts();
      $("#cnCode").value = askedCn;
    } else {
      // Nothing preselected: a different code must not look like the answer.
      $("#cnCode").value = "";
      const note = document.createElement("p");
      note.className = "form-status cn-not-listed";
      note.setAttribute("role", "status");
      note.innerHTML = tr(`编码 ${askedCn} 不在本试算器支持的 CBAM 编码清单中（共 ${data.cnCodesLocalized.length} 条）。可能不在 CBAM 范围内，也可能需要核对编码。<a href="/knowledge/article?id=cbam-hs-cn-codes">查看编码核对指南</a> 或 <a href="/apps/site/contact.html?serviceId=cbam&source=calculator&topic=cn-code">申请归类复核</a>。`,
        `CN ${askedCn} is not on this calculator's CBAM code list (${data.cnCodesLocalized.length} codes). It may be outside CBAM, or the code may need checking. <a href="/knowledge/article?id=cbam-hs-cn-codes">Code-checking guide</a> or <a href="/apps/site/contact.html?serviceId=cbam&source=calculator&topic=cn-code">request a review</a>.`);
      $("#cnCode").closest("label, .field, div")?.after(note);
    }
  }
  $("#calculatorForm").addEventListener("submit", onCalculate);
  sector.addEventListener("change", () => {
    populateProducts();
    invalidateProduct();
  });
  $("#cnCode").addEventListener("change", invalidateProduct);
  $("#productionRoute").addEventListener("input", () => {
    ++precursorReqId;
    resetAiState();
  });
  $("#year").addEventListener("change", () => { invalidateProduct(); updatePriceChoice(); });
  $("#priceQuarter").addEventListener("change", () => {
    updateParameterSummary();
    if (!latest) return;
    const input = readInput();
    latest = calculator.compare(input);
    defaultBasis = calculator.buildCostBasis({ ...input, source: "default" });
    if (aiReady) actualBasis = calculator.buildCostBasis({ ...input, source: "actualEstimate" });
    refreshDisplay();
  });
  $("#openLead").addEventListener("click", onAiCtaClick);
  $("#contactAdvisor").addEventListener("click", () => openLeadModal("review"));
  $("#closeLead").addEventListener("click", closeLeadModal);
  $("#leadDialog").addEventListener("click", (event) => {
    if (event.target === $("#leadDialog")) closeLeadModal();
  });
  $("#leadForm").addEventListener("submit", submitLead);
  $("#retry").addEventListener("click", () => $("#calculatorForm").requestSubmit());
  $("#resultTabs")?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-tab]");
    if (!button || !aiReady) return;
    setResultTab(button.dataset.tab);
  });
  $("#scenarioGrid")?.addEventListener("click", (event) => {
    const card = event.target.closest("[data-scenario]");
    if (!card || card.disabled) return;
    scenarioId = card.dataset.scenario;
    refreshDisplay();
  });
  $("#precursorReview")?.addEventListener("change", (event) => {
    const index = Number(event.target.dataset.precursorIndex);
    if (!Number.isInteger(index) || !precursors[index]) return;
    const consumption = Number(event.target.value);
    if (!(consumption > 0 && consumption <= 10)) {
      event.target.value = String(precursors[index].consumption);
      showError(tr("前体消耗量须大于 0 且不超过 10 吨/吨。", "Precursor consumption must be greater than 0 and not more than 10 t/t."));
      return;
    }
    clearError();
    precursors[index].consumption = consumption;
    refreshDisplay();
  });
  ["#quantity", "#carbonPrice", "#freeAllocation"].forEach((selector) => {
    $(selector).addEventListener("input", () => {
      updateParameterSummary();
      if (latest) refreshDisplay();
    });
  });
  updateParameterSummary();
  $("#loadingState").hidden = true;
  $("#calculatorForm button[type=submit]").disabled = false;
}

function populateProducts() {
  const select = $("#cnCode");
  const sector = $("#sector").value;
  select.replaceChildren(new Option(tr("请选择或输入 CN Code", "Select a CN code"), ""));
  data.cnCodesLocalized
    .filter((item) => item.sector === sector)
    .sort((a, b) => a.cnCode.localeCompare(b.cnCode))
    .forEach((item) => select.add(new Option(`${item.cnCode}  ${item.label}`, item.cnCode)));
}

function readInput() {
  return {
    year: Number($("#year").value),
    country: "China",
    cnCode: $("#cnCode").value,
    quantity: Number($("#quantity").value),
    carbonPricePaid: Number($("#carbonPrice").value),
    freeAllocationEnabled: $("#freeAllocation").checked,
    exchangeRate: data.parameters.exchangeRate,
    priceQuarter: $("#year").value === "2026" ? $("#priceQuarter").value : "average",
    productionRoute: $("#productionRoute").value.trim(),
    source: "default",
  };
}

function readControls() {
  const input = readInput();
  return {
    quantity: input.quantity,
    exchangeRate: input.exchangeRate,
    carbonPricePaid: input.carbonPricePaid,
    freeAllocationEnabled: input.freeAllocationEnabled,
  };
}

function updateParameterSummary() {
  const qty = $("#quantity").value || "1";
  const option = $("#priceQuarter").selectedOptions[0];
  const euro = option?.dataset.price ? `€${option.dataset.price}` : "";
  const priceLabel = !euro
    ? tr("已公布季度均价", "Published quarterly mean")
    : option.value === "average" ? tr(`${euro} 均价`, `${euro} mean`) : euro;
  $("#summaryQty").textContent = tr(`${qty} 吨`, `${qty} t`);
  $("#summaryPrice").textContent = priceLabel;
  $("#summaryCarbon").textContent = `¥${$("#carbonPrice").value || "0"}`;
}

function productKey(input = readInput()) {
  return `${input.cnCode}|${input.country}|${input.year}|${input.productionRoute}`;
}

// Reference values of these codes may already include their precursors.
const aiUnavailable = () => (data.parameters.aiReferenceUnavailable || []).includes(readInput().cnCode);

function resetAiState() {
  resultTab = "default";
  scenarioId = "pure_actual";
  actualBasis = null;
  precursors = [];
  precursorError = "";
  noPrecursorReason = "";
  aiReady = false;
  $("#openLead").hidden = aiUnavailable();
  hideAiOverlay();
  const tabs = $("#resultTabs");
  const board = $("#scenarioBoard");
  if (tabs) tabs.hidden = true;
  if (board) board.hidden = true;
  $(".summary-total")?.classList.remove("is-actual");
}

function invalidateProduct() {
  ++precursorReqId;
  latest = null;
  defaultBasis = null;
  resetAiState();
  $("#resultState").hidden = true;
  $("#emptyState").hidden = false;
}

function updatePriceChoice() {
  const select = $("#priceQuarter");
  const future = $("#year").value !== "2026";
  if (future) select.value = "average";
  select.disabled = future;
  updateParameterSummary();
}

function onCalculate(event) {
  event.preventDefault();
  calculateAndRender();
}

function calculateAndRender() {
  clearError();
  try {
    const input = readInput();
    if (!input.cnCode) throw localError("请先选择 CN Code。", "Please select a CN code.");
    if (!(input.quantity > 0)) throw localError("请输入大于 0 的年出口量。", "Please enter an annual export volume greater than 0.");
    latest = calculator.compare(input);
    defaultBasis = calculator.buildCostBasis({ ...input, source: "default" });
    resetAiState();
    const cached = precursorCache.get(productKey(input));
    if (cached) {
      precursors = cached.precursors;
      noPrecursorReason = cached.noPrecursorReason;
      actualBasis = calculator.buildCostBasis({ ...input, source: "actualEstimate" });
      aiReady = true;
      resultTab = "scenarios";
      $("#openLead").hidden = true;
    }
    refreshDisplay();
  } catch (error) {
    showError(errText(error, "计算失败，请检查输入。", "Calculation failed. Please check your inputs."));
  }
}

function precursorAdds(source) {
  // SEE 附加：随情景口径切换（实测 estimate / 混合 default）。
  const addition = precursors.reduce(
    (sum, item) => sum + precursorContribution(item, source),
    0,
  );
  // Industry reference scenarios use the published precursor Column B proxy.
  // Final-product Column B must never be used as a floor for a complex good.
  const bmAddition = precursors.reduce(
    (sum, item) => sum + (item.benchmarkB ?? 0) * (item.consumption || 0),
    0,
  );
  return { addition, bmAddition };
}

function costForScenario(id) {
  const controls = readControls();
  if (!defaultBasis) return null;
  if (id === "pure_default") {
    return {
      cost: computeRealtimeCost(defaultBasis, controls, 0, 0),
      basis: defaultBasis,
      addition: 0,
      bmAddition: 0,
      source: "default",
    };
  }
  if (!actualBasis) return null;
  if (id === "mixed" && !precursors.length) return null;
  const source = id === "mixed" ? "default" : "estimate";
  const { addition, bmAddition } = precursorAdds(source);
  return {
    cost: computeRealtimeCost(actualBasis, controls, addition, bmAddition),
    basis: actualBasis,
    addition,
    bmAddition,
    source,
  };
}

function activeBundle() {
  if (resultTab === "scenarios" && aiReady) {
    return costForScenario(scenarioId);
  }
  if (!defaultBasis) return null;
  return {
    cost: computeRealtimeCost(defaultBasis, readControls(), 0, 0),
    basis: defaultBasis,
    addition: 0,
    bmAddition: 0,
    source: "default",
  };
}

function setResultTab(tab) {
  if (tab === "scenarios" && !aiReady) return;
  resultTab = tab;
  refreshDisplay();
}

function scenarioLabel(id) {
  return SCENARIOS.find((item) => item.id === id)?.label || id;
}

function refreshDisplay() {
  if (!latest || !defaultBasis) return;
  const bundle = activeBundle();
  if (!bundle?.cost) return;
  const { cost, basis, addition, bmAddition } = bundle;
  const compare = computeRealtimeCost(defaultBasis, readControls(), 0, 0);

  $("#emptyState").hidden = true;
  $("#resultState").hidden = false;
  $("#resultState").classList.remove("result-enter");
  requestAnimationFrame(() => $("#resultState").classList.add("result-enter"));

  const tabs = $("#resultTabs");
  const board = $("#scenarioBoard");
  if (tabs) {
    tabs.hidden = !aiReady;
    tabs.querySelectorAll("button[data-tab]").forEach((node) => {
      const on = node.dataset.tab === resultTab;
      node.classList.toggle("is-on", on);
      node.setAttribute("aria-selected", on ? "true" : "false");
    });
  }
  if (board) board.hidden = !(aiReady && resultTab === "scenarios");
  $("#openLead").hidden = aiReady || aiUnavailable();
  $("#aiUnavailable").hidden = !aiUnavailable();
  if (aiReady && resultTab === "scenarios") renderScenarioBoard();

  const summary = $(".summary-total");
  const isScenario = resultTab === "scenarios" && aiReady;
  summary.classList.toggle("is-actual", isScenario && scenarioId !== "pure_default");
  const label = summary.querySelector("p");
  if (isScenario) {
    label.innerHTML = `${tr("预计 CBAM 成本", "Estimated CBAM cost")} <span>· ${scenarioLabel(scenarioId)}</span>`;
  } else {
    label.innerHTML = `${tr("预计 CBAM 成本", "Estimated CBAM cost")} <span>· ${tr("默认值（含加价）", "Default values (incl. mark-up)")}</span>`;
  }

  $("#totalCost").textContent = `¥${money.format(cost.totalCostLocal)}`;
  let compareHtml = "";
  if (isScenario && scenarioId !== "pure_default" && compare) {
    const saving = Math.max(0, compare.totalCostLocal - cost.totalCostLocal);
    const rate = compare.totalCostLocal > 0
      ? Math.round(Math.max(0, 1 - cost.totalCostLocal / compare.totalCostLocal) * 100)
      : 0;
    compareHtml = `<span class="compare-note">${tr("相对纯默认", "vs. pure default")} ¥${money.format(compare.totalCostLocal)}${saving > 0 ? tr(` · 约低 ${rate}%`, ` · about ${rate}% lower`) : ""}</span>`;
  }
  let assumption = $("#assumption");
  if (!assumption) {
    assumption = document.createElement("small");
    assumption.id = "assumption";
    summary.appendChild(assumption);
  }
  const ver = versionMeta();
  const cite = ver ? tr(`默认值依据 ${ver.regulation}。`, `Default values per ${ver.regulation}.`) : "";
  const resultMeta = isScenario && scenarioId !== "pure_default" && actualBasis
    ? actualBasis
    : latest.defaultResult;
  const price = resolveCertificatePrice(data.parameters, readInput().year, readInput().priceQuarter);
  const quarterly = readInput().year === 2026 && readInput().priceQuarter !== "average";
  const priceBasis = quarterly
    ? `2026 ${readInput().priceQuarter}`
    : tr("2026 已公布季度均价参考", "mean of published 2026 quarters");
  assumption.innerHTML = tr(
    `按 €${price.toFixed(2)}/张（${priceBasis}）、汇率 ${data.parameters.exchangeRate}、${readInput().year} 年免费配额退坡因子试算。${cite}${compareHtml}`,
    `Based on €${price.toFixed(2)} per certificate (${priceBasis}), an exchange rate of ${data.parameters.exchangeRate} and the ${readInput().year} free-allocation phase-out factor. ${cite}${compareHtml}`,
  );

  $("#unitCost").textContent = `¥${decimal.format(cost.unitCostLocal)} / ${tr("吨", "t")}`;
  $("#certificates").textContent = decimal.format(cost.payableCertificates);
  $("#freeQuota").textContent = decimal.format(cost.sefaApplied * readControls().quantity);
  $("#see").textContent = decimal.format(cost.effectiveSee);
  $("#netEmission").textContent = decimal.format(cost.netEmissionPerTon);

  $("#savingPreview").textContent = tr("查看三种行业参考情景", "View the three industry-reference scenarios");

  const indirect = resultMeta.indirectForReport || 0;
  $("#scopeNotice").hidden = !indirect;
  if (indirect) {
    $("#scopeNotice").textContent = tr(
      `该品类约 ${decimal.format(indirect)} tCO₂e/t 间接排放未计入本次成本，但申报口径仍需关注。`,
      `About ${decimal.format(indirect)} tCO₂e/t of indirect emissions for this category are not included in this cost, but still matter for the declaration basis.`,
    );
  }

  const input = readInput();
  const projectParams = new URLSearchParams({
    source: "calculator",
    year: String(input.year),
    cnCode: input.cnCode,
    sector: latest.defaultResult.info.sector,
    quantity: String(input.quantity),
    estimatedCostCny: String(Math.round(cost.totalCostLocal)),
  });
  $("#projectCta").href = `/apps/portal?${projectParams.toString()}`;

  renderCharts(cost, basis, addition, bmAddition);
  $("#exemptNotice").hidden = !(input.quantity <= data.parameters.deMinimisThreshold);
}

// Display name of a precursor: the model's Chinese name, or the official English goods description.
function precursorName(item) {
  if (!EN) return item.name || item.cnCode;
  const info = calculator.getCnCodeInfo(item.cnCode);
  if (!info?.description) return item.cnCode;
  // Full CN descriptions run to several clauses; keep the heading plus the CBAM category.
  const head = info.description.split(" — ")[0].replace(/\s+/g, " ").trim();
  const category = info.aggregatedCategory;
  const generic = ["Iron or steel products", "Aluminium products", "Mixed Fertilisers", "Fertiliser"];
  return category && !generic.includes(category) && !head.toLowerCase().includes(category.toLowerCase())
    ? `${head} (${category})` : head;
}

function renderScenarioBoard() {
  const grid = $("#scenarioGrid");
  const note = $("#scenarioNote");
  if (!grid) return;

  if (scenarioId === "mixed" && !precursors.length) scenarioId = "pure_actual";
  grid.innerHTML = SCENARIOS.map((item) => {
    const unavailable = item.id === "mixed" && !precursors.length;
    const bundle = costForScenario(item.id);
    const cost = bundle?.cost;
    const on = scenarioId === item.id;
    return `<button type="button" class="scenario-card ${on ? "is-on" : ""}" data-scenario="${item.id}" role="option" aria-selected="${on}" ${unavailable ? "disabled" : ""}>
      <span class="sc-label">${item.label}</span>
      <span class="sc-desc">${unavailable ? (noPrecursorReason === "upstream"
        ? tr("已是当前 CBAM 链的最上游产品，无法使用混合方式测算", "Already the most upstream product in the CBAM chain; the hybrid method is unavailable")
        : tr("未识别到可用的 CBAM 前体，无法使用混合方式测算", "No usable CBAM precursor identified; the hybrid method is unavailable")) : item.desc}</span>
      <span class="sc-cost">${cost ? `¥${money.format(cost.totalCostLocal)}` : "—"}</span>
      <span class="sc-see">${cost ? tr(`净排放 ${decimal.format(cost.netEmissionPerTon)} tCO₂e/t · SEE ${decimal.format(cost.effectiveSee)}`, `Net emissions ${decimal.format(cost.netEmissionPerTon)} tCO₂e/t · SEE ${decimal.format(cost.effectiveSee)}`) : ""}</span>
    </button>`;
  }).join("");

  if (note) {
    if (precursorError) {
      note.textContent = precursorError;
    } else if (precursors.length) {
      const names = precursors
        .map((item) => tr(
          `${precursorName(item)}（${item.cnCode}，${decimal.format(item.consumption)} 吨/吨；默认 ${decimal.format(item.defaultValue)}、行业估算 ${decimal.format(item.estimateValue)} tCO₂e/吨）`,
          `${precursorName(item)} (${item.cnCode}; ${decimal.format(item.consumption)} t/t; default ${decimal.format(item.defaultValue)}, industry estimate ${decimal.format(item.estimateValue)} tCO₂e/t)`,
        ))
        .join(tr("、", "; "));
      const mappings = precursors.filter((item) => item.mappedFrom)
        .map((item) => `${item.mappedFrom} → ${item.cnCode}`).join(tr("、", ", "));
      note.textContent = tr(
        `已自动计入前体：${names}。${mappings ? `模型细码未收录，使用同类等值参数映射：${mappings}；具体商品归类仍需核实。` : ""}行业参考估算，非企业法定实测值。`,
        `Precursors included automatically: ${names}. ${mappings ? `The model’s detailed code is not in the table; an equivalent-parameter mapping within the same category was used: ${mappings}. The exact goods classification still needs to be verified. ` : ""}Industry-reference estimate, not a legally verified company measurement.`,
      );
    } else {
      note.textContent = noPrecursorReason === "upstream"
        ? tr("欧委会钢铁行业指南将烧结矿列为无相关 CBAM 前体；行业参考仅估算本品生产排放。", "The Commission’s steel guidance lists sintered ore as having no relevant CBAM precursor; the industry reference only estimates this product’s own production emissions.")
        : tr("模型未识别到受 CBAM 管控的直接前体；请核实实际生产路线。", "The model identified no directly CBAM-regulated precursor; please verify the actual production route.");
    }
  }
  const review = $("#precursorReview");
  if (review) review.innerHTML = precursors.length
    ? `<strong>${tr("前体消耗量假设（吨前体 / 吨成品，可按实际工艺调整）", "Precursor consumption assumption (t precursor / t product — adjust to your actual process)")}</strong>${precursors.map((item, index) =>
      `<label><span>${escapeHtml(precursorName(item))} · ${item.cnCode}</span><input type="number" min="0.001" max="10" step="0.001" value="${item.consumption}" data-precursor-index="${index}" aria-label="${escapeHtml(tr(`${precursorName(item)}的前体消耗量`, `Precursor consumption of ${precursorName(item)}`))}"></label>`
    ).join("")}` : "";
}

function renderCharts(cost, basis, addition, bmAddition) {
  const controls = readControls();
  const grossCost = cost.effectiveSee * controls.quantity * basis.certificatePrice * controls.exchangeRate;
  const deducted = Math.max(0, grossCost - cost.totalCostLocal);
  const costs = [grossCost, deducted, cost.totalCostLocal];
  const maxCost = Math.max(...costs, 1);
  [
    ["#costGrossBar", "#costGrossLabel", grossCost],
    ["#costDeductBar", "#costDeductLabel", deducted],
    ["#costNetBar", "#costNetLabel", cost.totalCostLocal],
  ].forEach(([bar, label, value]) => {
    $(bar).style.height = `${Math.max(3, value / maxCost * 88)}%`;
    $(label).textContent = shortMoney(value);
  });

  const totalEmissions = Math.max(cost.effectiveSee * controls.quantity, 0.01);
  const freeEmissions = Math.max(0, cost.sefaApplied * controls.quantity);
  const freeShare = Math.min(100, freeEmissions / totalEmissions * 100);
  $("#emissionDonut").style.setProperty("--free", `${freeShare}%`);
  $("#donutTotal").textContent = decimal.format(totalEmissions);
  $("#emissionStack").style.height = `${Math.max(5, cost.netEmissionPerTon / Math.max(cost.effectiveSee, 0.01) * 92)}%`;

  const allowance = computeAllowanceCostTrend(basis, controls, bmAddition);
  const maxSaving = Math.max(...allowance.map((item) => item.allowanceValue), 1);
  $("#allocationBars").innerHTML = allowance.map((item) =>
    `<div class="timeline-item" title="${item.year}: ¥${money.format(item.allowanceValue)}"><i style="height:${Math.max(1, item.allowanceValue / maxSaving * 92)}%"></i><span>${item.year}</span></div>`
  ).join("");

  const sensitivity = computeCarbonSensitivity(basis, controls, {}, addition, bmAddition);
  renderLineChart(
    "#sensitivityChart",
    sensitivity.map((item) => item.carbonPrice),
    sensitivity.map((item) => item.unitCostLocal),
    "¥",
  );
  const trend = computeUnitCostTrend(basis, controls, addition, bmAddition);
  renderLineChart(
    "#yearTrendChart",
    trend.map((item) => item.year),
    trend.map((item) => item.unitCostLocal),
    "¥",
  );
}

function renderLineChart(selector, labels, values, prefix = "") {
  const width = 440;
  const height = 210;
  const pad = { left: 42, right: 12, top: 18, bottom: 26 };
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 1);
  const range = Math.max(max - min, 1);
  const points = values.map((value, index) => {
    const x = pad.left + index / Math.max(1, values.length - 1) * (width - pad.left - pad.right);
    const y = pad.top + (max - value) / range * (height - pad.top - pad.bottom);
    return { x, y, value };
  });
  const line = points.map((point) => `${point.x},${point.y}`).join(" ");
  const area = `${pad.left},${height - pad.bottom} ${line} ${width - pad.right},${height - pad.bottom}`;
  const grid = [0, 0.33, 0.66, 1].map((ratio) => {
    const y = pad.top + ratio * (height - pad.top - pad.bottom);
    const value = max - ratio * range;
    return `<line class="grid" x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}"/><text class="axis-label" x="2" y="${y + 3}">${prefix}${compact(value)}</text>`;
  }).join("");
  const xLabels = labels.map((label, index) => {
    if (labels.length > 6 && index % 2 && index !== labels.length - 1) return "";
    return `<text class="axis-label" text-anchor="middle" x="${points[index].x}" y="${height - 7}">${label}</text>`;
  }).join("");
  const dots = points.map((point) => `<circle class="point" cx="${point.x}" cy="${point.y}" r="3"><title>${prefix}${decimal.format(point.value)}</title></circle>`).join("");
  $(selector).innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img"><defs><linearGradient id="areaGradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0e7c5a" stop-opacity=".22"/><stop offset="1" stop-color="#0e7c5a" stop-opacity="0"/></linearGradient></defs>${grid}<polygon class="area" points="${area}"/><polyline class="trend" points="${line}"/>${dots}${xLabels}</svg>`;
}

function compact(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return Math.round(value);
}

function shortMoney(value) {
  return `¥${compact(value)}`;
}

function showAiOverlay() {
  const overlay = $("#aiOverlay");
  if (!overlay) return;
  overlay.hidden = false;
  document.body.classList.add("modal-open");
}

function hideAiOverlay() {
  const overlay = $("#aiOverlay");
  if (overlay) overlay.hidden = true;
  if ($("#leadDialog")?.hidden !== false) {
    document.body.classList.remove("modal-open");
  }
}

async function onAiCtaClick() {
  if (!latest || aiRunning || aiUnavailable()) return;
  if (!aiAccessByCn.has(readInput().cnCode)) {
    openLeadModal("ai");
    return;
  }
  await runAiEstimate();
}

function openLeadModal(purpose = "review") {
  if (!latest) return;
  leadPurpose = purpose;
  $("#leadEyebrow").textContent = purpose === "ai" ? "AI PRECURSOR ESTIMATE" : "REQUEST HUMAN REVIEW";
  $("#leadTitle").textContent = purpose === "ai"
    ? tr("留下线索，获取 AI 推算", "Leave your details to get the AI estimate")
    : tr("申请人工复核", "Request a human review");
  $("#leadIntro").textContent = purpose === "ai"
    ? tr("提交并确认保存联系方式后，将为当前 CN Code 推算前体和行业参考情景。", "Once your details are submitted and confirmed saved, we will estimate the precursors and industry-reference scenarios for the current CN code.")
    : tr("留下联系方式，供我们就当前 CBAM 试算与前体假设联系您。", "Leave your contact details so we can follow up on the current CBAM estimate and precursor assumptions.");
  $("#leadSubmit").textContent = submitLabel(purpose);
  setPhoneField(purpose);
  $("#leadStatus").textContent = "";
  $("#leadStatus").className = "form-status";
  $("#leadDialog").hidden = false;
  document.body.classList.add("modal-open");
  $("#leadCompany").focus();
}

const submitLabel = (purpose, retry = false) => (purpose === "ai"
  ? (retry ? tr("重新提交并推算", "Resubmit and estimate") : tr("提交并开始推算", "Submit and start estimate"))
  : (retry ? tr("重新提交咨询", "Resubmit enquiry") : tr("提交咨询", "Submit enquiry")));

// The AI estimate gate accepts mainland China mobiles only (server rule). A plain
// consultation accepts any number, so English visitors may enter an international one.
function setPhoneField(purpose) {
  const phone = $("#leadForm [name=phone]");
  if (!phone) return;
  const international = EN && purpose !== "ai";
  if (international) {
    phone.removeAttribute("pattern");
    phone.maxLength = 24;
    phone.inputMode = "tel";
    phone.placeholder = "Phone, incl. country code";
  } else {
    phone.setAttribute("pattern", "1[3-9][0-9]{9}");
    phone.maxLength = 11;
    phone.inputMode = "numeric";
    phone.placeholder = tr("11 位手机号", "11-digit mainland China mobile");
  }
}

function closeLeadModal() {
  $("#leadDialog").hidden = true;
  if ($("#aiOverlay")?.hidden !== false) {
    document.body.classList.remove("modal-open");
  }
  $("#openLead").focus();
}

async function submitLead(event) {
  event.preventDefault();
  const formEl = event.currentTarget;
  const button = $("#leadSubmit");
  const status = $("#leadStatus");
  const form = new FormData(formEl);
  const purpose = leadPurpose;
  const submittedCn = readInput().cnCode;
  const submittedKey = productKey();
  button.disabled = true;
  button.textContent = tr("正在提交…", "Submitting…");
  status.textContent = "";
  status.className = "form-status";
  const cost = activeBundle()?.cost;
  const input = readInput();
  const defaultCost = defaultBasis ? computeRealtimeCost(defaultBasis, readControls()) : null;
  const context = latest ? {
    year: input.year,
    cnCode: input.cnCode,
    sector: latest.defaultResult.info.sector,
    quantity: input.quantity,
    uiLang: LANG,
    estimatedCostCny: defaultCost?.totalCostLocal,
    estimatedUnitCostCny: defaultCost?.unitCostLocal,
    actualEstimateCny: cost?.totalCostLocal,
  } : null;
  const noteText = context
    ? `CBAM 试算${purpose === "ai" ? "AI 推算申请" : "人工复核咨询"}${EN ? "（英文界面）" : ""}：${context.sector || ""} CN ${context.cnCode || ""} · ${context.quantity || ""} t · 估算 ¥${context.estimatedCostCny ?? "—"}`
    : `CBAM 试算人工复核咨询${EN ? "（英文界面）" : ""} · CN ${input.cnCode || "—"}`;

  const finishLead = async ({ detail = "" } = {}) => {
    button.disabled = false;
    button.textContent = submitLabel(purpose);
    try {
      formEl?.reset?.();
    } catch { /* ignore */ }
    closeLeadModal();
    $("#consultationStatus").textContent = detail || tr("咨询已记录。", "Enquiry recorded.");
  };

  try {
    const response = await fetch("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        company: form.get("company"),
        name: form.get("name"),
        phone: form.get("phone"),
        email: form.get("email"),
        consent: form.get("consent") === "on",
        source: "lumino-cbam-calculator",
        requestType: purpose === "ai" ? "calculator-ai" : "service-consultation",
        note: noteText,
        context,
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.data?.persisted === true && payload.data?.leadId) {
      if (purpose === "ai" && !payload.data.aiAccessToken) throw localError("线索已保存，但 AI 授权未返回，请联系人工处理。", "Your details were saved, but the AI authorisation was not returned. Please contact us.");
      if (payload.data.aiAccessToken) aiAccessByCn.set(submittedCn, payload.data.aiAccessToken);
      const leadHint = payload.data?.leadId
        ? tr(`编号 ${payload.data.leadId}。`, `Reference ${payload.data.leadId}.`)
        : "";
      const notifyHint = payload.data?.notified ? tr("已通知对接人。", "Our contact has been notified.") : "";
      await finishLead({
        detail: [tr("咨询已记录。", "Enquiry recorded."), leadHint, notifyHint].filter(Boolean).join(EN ? " " : ""),
      });
      if (purpose === "ai") {
        if (latest && productKey() === submittedKey) await runAiEstimate();
      }
      return;
    }
    throw new Error(apiErrorText(payload, "线索未确认写入，请稍后重试", "Your enquiry could not be confirmed as saved. Please try again later."));
  } catch (error) {
    status.innerHTML = `${escapeHtml(errText(error, "提交失败", "Submission failed."))} <a href="../contact.html${EN ? "?lang=en" : ""}">${tr("改用预约诊断 →", "Book a diagnostic instead →")}</a>`;
    status.classList.add("error");
    button.disabled = false;
    button.textContent = submitLabel(purpose, true);
  }
}

async function runAiEstimate() {
  if (!latest || aiRunning) return;
  aiRunning = true;
  clearError();
  showAiOverlay();
  $("#openLead").disabled = true;
  precursorError = "";

  const input = readInput();
  try {
    actualBasis = calculator.buildCostBasis({ ...input, source: "actualEstimate" });
  } catch (error) {
    showError(errText(error, "无法构建成品工序参考估算", "Unable to build the product-process reference estimate."));
    hideAiOverlay();
    $("#openLead").disabled = false;
    aiRunning = false;
    return;
  }

  const fetched = await fetchPrecursors(input);
  if (!fetched || productKey() !== productKey(input)) {
    if (precursorError) showError(precursorError);
    hideAiOverlay();
    $("#openLead").disabled = false;
    aiRunning = false;
    return;
  }
  aiReady = true;
  resultTab = "scenarios";
  scenarioId = "pure_actual";
  hideAiOverlay();
  $("#openLead").disabled = false;
  aiRunning = false;
  refreshDisplay();
  $("#scenarioBoard")?.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function fetchPrecursors(input) {
  const key = productKey(input);
  if (key !== lastPrecursorProductKey) {
    precursors = [];
  }
  lastPrecursorProductKey = key;

  if (precursorCache.has(key)) {
    const cached = precursorCache.get(key);
    precursors = cached.precursors;
    noPrecursorReason = cached.noPrecursorReason;
    return true;
  }

  const reqId = ++precursorReqId;
  try {
    const response = await fetch("/api/precursors", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-calculator-ai-token": aiAccessByCn.get(input.cnCode) || "" },
      body: JSON.stringify({
        cnCode: input.cnCode,
        country: input.country,
        year: input.year,
        productionRoute: input.productionRoute,
        lang: LANG,
        productDesc: latest?.defaultResult?.info?.zh || latest?.defaultResult?.info?.description,
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (reqId !== precursorReqId) return false;
    if (!response.ok) {
      precursors = [];
      if (response.status === 403) aiAccessByCn.delete(input.cnCode);
      precursorError = errText(payload.error, "前体推测失败，请重试。", "The precursor estimate failed. Please try again.");
      return false;
    }
    if (!Array.isArray(payload.precursors)) throw localError("前体服务返回格式无效", "The precursor service returned an invalid response.");
    precursors = payload.precursors;
    noPrecursorReason = payload.meta?.noPrecursorReason || "";
    precursorCache.set(key, { precursors, noPrecursorReason });
    if (!precursors.length && !precursorError) {
      precursorError = "";
    }
    return true;
  } catch {
    if (reqId !== precursorReqId) return false;
    precursors = [];
    precursorError = tr("无法连接前体推测服务，请重试。", "Unable to reach the precursor service. Please try again.");
    return false;
  }
}

function showError(message) {
  $("#formError").textContent = message;
  $("#formError").hidden = false;
}

function clearError() {
  $("#formError").hidden = true;
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

// Static bits that data-i18n attributes cannot express (input values, meta tags, default labels).
function localizeStatic() {
  $("#leadSubmit").textContent = submitLabel("review");
  setPhoneField("review");
  if (!EN) return;
  const origin = $("#originCountry");
  if (origin) origin.defaultValue = "China";
  const meta = document.querySelector('meta[name="description"]');
  if (meta) meta.content = "Enter a CN code and your annual EU export volume to estimate CBAM certificates and export cost, free of charge.";
}

localizeStatic();
loadData().catch((error) => {
  $("#loadingState").innerHTML = `<h2>${tr("规则数据加载失败", "Failed to load the rules data")}</h2><p>${escapeHtml(errText(error, "请刷新重试", "Please refresh and try again."))}</p>`;
  $("#retry").hidden = false;
});
