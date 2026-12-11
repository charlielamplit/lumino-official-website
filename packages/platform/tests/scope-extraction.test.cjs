const test = require("node:test");
const assert = require("node:assert/strict");
const { buildScopePrompt, validateScopeItems, classifyStep, cnOptions, isEu } = require("../scope-extraction.js");

const catalog = [{ cnCode: "72104900" }, { cnCode: "73089051" }, { cnCode: "73089098" }];
const segments = [{ ref: "L1", locator: { line: 1 }, text: "商品名称 紧固件 商品编号 7318159000 目的国 Netherlands 外协 镀锌 委托 戊厂" }];

test("outsourced steps follow 2025/2547 Annex I 3.16.2", () => {
  assert.equal(classifyStep("热浸镀锌").step, "GALVANIZING");
  assert.equal(classifyStep("Hot-dip galvanizing").step, "GALVANIZING");
  assert.equal(classifyStep("电镀锌").step, "PLATING");
  assert.deepEqual(classifyStep("镀锌"), { step: null, flag: "ZINC_METHOD_UNCLEAR" });
  assert.equal(classifyStep("静电喷粉").step, "COATING");
  assert.equal(classifyStep("调质处理").step, "HEAT_TREATMENT");
  assert.equal(classifyStep("抛丸").step, "BLASTING");
  assert.equal(classifyStep("包装").step, "OTHER");
});

test("only the 27 member states count as the EU", () => {
  for (const text of ["德国", "Netherlands", "DE", "欧盟"]) assert.ok(isEu(text), text);
  for (const text of ["越南", "Norway", "瑞士", "United Kingdom", "DEN"]) assert.ok(!isEu(text), text);
});

test("codes are matched to the catalogue, never invented", () => {
  assert.deepEqual(cnOptions("7210490000", catalog), { options: ["72104900"], suggested: "72104900" });
  assert.deepEqual(cnOptions("730890", catalog), { options: ["73089051", "73089098"], suggested: null });
  assert.deepEqual(cnOptions("7318", catalog), { options: [], suggested: null });
});

test("a code outside CBAM and an unclear zinc step are flagged, not dropped", () => {
  const items = validateScopeItems({ items: [
    { kind: "PRODUCT", name: "紧固件", nameRef: "L1", nameQuote: "商品名称 紧固件", code: "7318159000", codeRef: "L1", codeQuote: "商品编号 7318159000", destinationRef: "L1", destinationQuote: "目的国 Netherlands" },
    { kind: "OUTSOURCED", name: "镀锌", nameRef: "L1", nameQuote: "外协 镀锌", contractorRef: "L1", contractorQuote: "戊厂" },
  ] }, { segments, catalog });
  assert.deepEqual(items[0].flags, ["NOT_IN_CBAM"]);
  assert.deepEqual([items[1].proposal.step, items[1].flags], [null, ["ZINC_METHOD_UNCLEAR", "PRODUCT_UNRESOLVED"]]);
});

test("anything not quoted from the document is refused", () => {
  const base = { kind: "PRODUCT", name: "紧固件", nameRef: "L1", nameQuote: "商品名称 紧固件" };
  assert.throws(() => validateScopeItems({ items: [{ ...base, nameQuote: "商品名称 螺栓" }] }, { segments, catalog }), { code: "SOURCE_MISMATCH" });
  assert.throws(() => validateScopeItems({ items: [{ ...base, code: "7318150000", codeRef: "L1", codeQuote: "商品编号 7318159000" }] }, { segments, catalog }), { code: "SOURCE_MISMATCH" });
  assert.throws(() => validateScopeItems({ items: [{ ...base, kind: "SERVICE" }] }, { segments, catalog }), { code: "MODEL_OUTPUT_INVALID" });
  assert.throws(() => validateScopeItems({ items: [] }, { segments, catalog }), { code: "NO_SCOPE_FOUND" });
});

test("the prompt treats the document as data and asks for verbatim quotes", () => {
  const prompt = buildScopePrompt(segments);
  assert.match(prompt, /不可信数据/);
  assert.match(prompt, /逐字复制/);
  assert.match(prompt, /\[L1\] 商品名称 紧固件/);
});

test("the energy of an outsourced step is proposed only from the document's own words", () => {
  const lines = [{ ref: "L1", locator: { line: 1 }, text: "工序 热浸镀锌 外协厂 丁镀锌厂 用能 天然气" }, { ref: "L2", locator: { line: 2 }, text: "工序 喷涂 外协厂 己厂" }];
  const step = (ref, extra) => ({ kind: "OUTSOURCED", name: ref === "L1" ? "热浸镀锌" : "喷涂", nameRef: ref, nameQuote: ref === "L1" ? "工序 热浸镀锌" : "工序 喷涂", contractorRef: ref, contractorQuote: ref === "L1" ? "丁镀锌厂" : "己厂", ...extra });
  const [gas, none] = validateScopeItems({ items: [step("L1", { energyRef: "L1", energyQuote: "用能 天然气" }), step("L2")] }, { segments: lines, catalog });
  assert.deepEqual([gas.proposal.energy, gas.sourceLocators.energy.quote], ["NATURAL_GAS", "用能 天然气"]);
  assert.equal(none.proposal.energy, null);
  assert.throws(() => validateScopeItems({ items: [step("L2", { energyRef: "L2", energyQuote: "天然气" })] }, { segments: lines, catalog }), { code: "SOURCE_MISMATCH" });
  assert.match(buildScopePrompt(lines), /energy/);
});

test("a BOM naming a product already in scope does not propose it again", () => {
  const lines = [{ ref: "L1", text: "产品 焊接钢管 原材料 热轧带钢 7211190000 供应商 某钢厂" }, { ref: "L2", text: "产品 新型钢管" }];
  const products = [{ id: "p1", name: "焊接钢管", cnCode: "73063077" }];
  const items = validateScopeItems({ items: [
    { kind: "PRODUCT", name: "焊接钢管", nameRef: "L1", nameQuote: "焊接钢管" },
    { kind: "PRODUCT", name: "新型钢管", nameRef: "L2", nameQuote: "新型钢管" },
    { kind: "PRECURSOR", name: "热轧带钢", nameRef: "L1", nameQuote: "热轧带钢", code: "7211190000", codeRef: "L1", codeQuote: "7211190000", productRef: "L1", productQuote: "焊接钢管" },
  ] }, { segments: lines, catalog, products });
  assert.deepEqual(items.map((item) => [item.kind, item.proposal.name]), [["PRODUCT", "新型钢管"], ["PRECURSOR", "热轧带钢"]]);
  assert.equal(items[1].proposal.productRecordId, "p1");
});

test("one material for two products gives one precursor candidate per product", () => {
  const lines = [
    { ref: "S1R3", text: "冷轧钢板 | 一厂 | 热轧卷板 | 7208390000 | 甲钢厂" },
    { ref: "S1R4", text: "热镀锌钢板 | 一厂 | 热轧卷板 | 7208390000 | 甲钢厂" },
  ];
  const products = [{ id: "cold", name: "冷轧钢板", cnCode: "72091690" }, { id: "galv", name: "热镀锌钢板", cnCode: "72104900" }];
  const row = (ref, product) => ({ kind: "PRECURSOR", name: "热轧卷板", nameRef: ref, nameQuote: "热轧卷板", code: "7208390000", codeRef: ref, codeQuote: "7208390000",
    supplierRef: ref, supplierQuote: "甲钢厂", productRef: ref, productQuote: product });
  const items = validateScopeItems({ items: [row("S1R3", "冷轧钢板"), row("S1R4", "热镀锌钢板")] }, { segments: lines, catalog: [{ cnCode: "72083900" }], products });
  assert.deepEqual(items.map((item) => item.proposal.productRecordId), ["cold", "galv"]);
  // The prompt no longer tells the model to merge the same material across products.
  const prompt = buildScopePrompt(lines);
  assert.match(prompt, /PRODUCT 同一品名、同一编码只返回一次/);
  assert.match(prompt, /同一材料或工序用于几个成品就返回几条/);
});
