"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const cards = vm.runInNewContext(`${source}\ncustomerUsageFileCards`, { safe, statusChip: (value) => `<chip>${value}</chip>` });

const P = { id: "p1", year: "2026" };
const base = (extra = {}) => ({
  user: { name: "陈静", roles: ["customer_admin"] },
  records: [
    { id: "f1", projectId: "p1", kind: "facility", name: "一厂" },
    { id: "a", projectId: "p1", kind: "product", name: "钢管", cnCode: "73063077" },
    { id: "b", projectId: "p1", kind: "product", name: "螺栓", cnCode: "73181595" },
    { id: "la", projectId: "p1", kind: "production_link", facilityId: "f1", productId: "a" },
    { id: "lb", projectId: "p1", kind: "production_link", facilityId: "f1", productId: "b" },
    { id: "g2", projectId: "p1", kind: "material_request", facilityId: "f1", dataItemCode: "NATURAL_GAS_NM3", period: "2026-Q2", title: "一厂 · 2026-Q2 天然气用量资料" },
    { id: "o2", projectId: "p1", kind: "material_request", facilityId: "f1", dataItemCode: "PRODUCTION_T", period: "2026-Q2", title: "一厂 · 2026-Q2 产量资料" }],
  evidence: [{ id: "eg", materialRequestId: "g2", scanStatus: "CLEAN", filename: "燃气.png", mediaType: "image/png" },
    { id: "eo", materialRequestId: "o2", scanStatus: "CLEAN", filename: "产量.pdf", mediaType: "application/pdf" }],
  usage: { candidates: [], facts: [] }, cbam: [{ projectId: "p1", bindings: [] }], ...extra,
});

test("a file's months are listed with what was read filled in and the rest left to enter", () => {
  const read = { id: "c4", revision: 1, evidenceId: "eg", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1", origin: "MODEL", rawValue: "20,100", rawUnit: "Nm?",
    periodStart: "2026-04-01", periodEnd: "2026-04-30", flags: ["UNIT_UNCONFIRMED", "OCR_TEXT"], sourceLocators: { quantity: { page: 1, line: 5, quote: "20,100" } } };
  const { html, evidenceIds } = cards(base({ usage: { candidates: [read], facts: [] } }), P);
  assert.ok(evidenceIds.has("eg") && evidenceIds.has("eo"));
  const gas = html.slice(html.indexOf('data-evidence-id="eg"'), html.indexOf('data-evidence-id="eo"') > html.indexOf('data-evidence-id="eg"') ? html.indexOf('data-evidence-id="eo"') : undefined);
  assert.match(gas, /value="20,100"/, "the read value is filled in");
  assert.match(gas, /第 1 页第 5 行「20,100」/, "with where it was read");
  assert.match(gas, /原文单位「Nm\?」/);
  assert.equal((gas.match(/placeholder="对照原件填写"/g) || []).length, 3, "every month has an input; two are empty");
  assert.match(gas, /计量温度（整张单一次/, "the gas temperature is asked once per file");
  assert.equal((gas.match(/data-uf-submit="confirm"/g) || []).length, 1, "one named action for the file");
  assert.match(gas, /以 陈静 的名义确认并用于 2026 年度/);
});

test("a quarter total can be entered as one row per product", () => {
  const { html } = cards(base(), P);
  const output = html.slice(html.indexOf('data-evidence-id="eo"'));
  assert.equal((output.match(/data-uf-quarter-row hidden/g) || []).length, 2, "one hidden quarter row per product");
  assert.equal((output.match(/data-uf-month-row/g) || []).length, 6);
  assert.match(output, /原件按整季合计（每个产品一行）/);
  assert.match(output, /data-start="2026-04-01" data-end="2026-06-30"/);
});

test("a confirmed file says where its values went; a contributor submits instead of confirming", () => {
  const fact = { id: "x", evidenceId: "eg", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1", rawValue: "60,000", rawUnit: "Nm3", periodStart: "2026-04-01", periodEnd: "2026-06-30", confirmedBy: "陈静", sourceLocators: {} };
  const done = cards(base({ usage: { candidates: [], facts: [fact] }, cbam: [{ projectId: "p1", bindings: [{ factId: "x" }] }] }), P).html;
  assert.match(done, /已用于 2026 年度/);
  assert.match(done, /查看核算用的数据/);
  const contributor = cards(base({ user: { name: "周婷", roles: ["customer_contrib"] } }), P).html;
  assert.ok(!contributor.includes('data-uf-submit="confirm"') && contributor.includes('data-uf-submit="enter"'));
});

test("an administrator can return a manually entered value with a reason, while a contributor cannot", () => {
  const manual = { id: "m1", revision: 1, evidenceId: "eg", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1", origin: "MANUAL", enteredBy: "苏禾",
    rawValue: "1207", rawUnit: "Nm3", periodStart: "2026-04-01", periodEnd: "2026-06-30", flags: [] };
  const usage = { candidates: [manual], facts: [] };
  const admin = cards(base({ usage }), P, { only: "eg" }).html;
  assert.match(admin, /data-uf-reject>退回给录入人/);
  assert.match(admin, /退回原因（会显示给录入人和上传的人）/);
  assert.match(admin, /退回这份的 1 条待确认值/);
  assert.match(admin, /uf-manual-warning/);
  const contributor = cards(base({ user: { name: "苏禾", roles: ["customer_contrib"] }, usage }), P, { only: "eg" }).html;
  assert.doesNotMatch(contributor, /data-uf-reject/);
  assert.doesNotMatch(contributor, /改过的数值会标出原读数/);
});

test("a returned manual value shows its reason in the entrant's file drawer", () => {
  const data = base({ user: { name: "苏禾", roles: ["customer_contrib"] }, usage: { candidates: [], facts: [], returned: [
    { evidenceId: "eg", periodStart: "2026-04-01", periodEnd: "2026-06-30", rawValue: "1207", rawUnit: "Nm3",
      decidedBy: "林岚", note: "原件是会议纪要，需补<账单>。", enteredBySelf: true },
  ] } });
  const gas = cards(data, P, { only: "eg" }).html;
  assert.match(gas, /退回意见 · 请对照原件重新录入/);
  assert.match(gas, /原件是会议纪要，需补&lt;账单&gt;。/);
  assert.doesNotMatch(cards(data, P, { only: "eo" }).html, /原件是会议纪要/);
});

test("only an unsealed administrator sees a confirmed fact's correction and void controls", () => {
  const fact = { id: "f1", versionId: "v1", revision: 1, evidenceId: "eg", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1",
    rawValue: "1207", rawUnit: "Nm3", periodStart: "2026-04-01", periodEnd: "2026-04-30", confirmedBy: "陈静", sourceLocators: {} };
  const usage = { candidates: [], facts: [fact] };
  const admin = cards(base({ usage }), P, { only: "eg" }).html;
  assert.match(admin, /data-fact-correction/);
  assert.match(admin, /data-fact-void/);
  assert.match(admin, /<strong>1,207<\/strong>/);
  const revised = cards(base({ usage: { ...usage, facts: [{ ...fact, revision: 2, origin: "MANUAL", enteredBy: "陈静" }], factVersions: [
    { factId: "f1", versionId: "old", revision: 1, rawValue: "999", rawUnit: "Nm3", periodStart: "2026-04-01", periodEnd: "2026-04-30", origin: "MANUAL", enteredBy: "苏禾", confirmedBy: "陈静", filename: "燃气.png" },
    { factId: "f1", versionId: "v1", revision: 2, rawValue: "1207", rawUnit: "Nm3", periodStart: "2026-04-01", periodEnd: "2026-04-30", origin: "MANUAL", enteredBy: "陈静", confirmedBy: "陈静", filename: "燃气.png", note: "复核更正" },
  ] } }), P, { only: "eg" }).html;
  assert.match(revised, /查看 2 个历史版本/);
  assert.match(revised, /第 1 版 · 999 Nm3[^<]*苏禾 录入 · 陈静 确认/);
  assert.match(revised, /第 2 版 · 1207 Nm3[^<]*陈静 更正 · 陈静 确认/);
  assert.match(revised, /陈静 更正 · ✓ 陈静 已确认/);
  assert.doesNotMatch(revised, /陈静 录入 · ✓/);
  const contributor = cards(base({ user: { name: "苏禾", roles: ["customer_contrib"] }, usage }), P, { only: "eg" }).html;
  assert.doesNotMatch(contributor, /data-fact-correction|data-fact-void/);
  const sealed = cards(base({ usage }), { ...P, sealedAt: "2026-12-31" }, { only: "eg" }).html;
  assert.doesNotMatch(sealed, /data-fact-correction|data-fact-void/);
  assert.match(sealed, /需先开启更正版本/);
});

test("a file card shows only values confirmed from the original beside it", () => {
  const data = base();
  data.evidence.push({ id: "eg2", materialRequestId: "g2", scanStatus: "CLEAN", filename: "第二份燃气.png", mediaType: "image/png" });
  data.usage.facts.push({ id: "x2", evidenceId: "eg2", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1",
    rawValue: "999", rawUnit: "Nm3", periodStart: "2026-04-01", periodEnd: "2026-04-30", confirmedBy: "另一位同事", sourceLocators: {} });
  const first = cards(data, P, { only: "eg" }).html;
  const second = cards(data, P, { only: "eg2" }).html;
  assert.doesNotMatch(first, /999|另一位同事|已完成/);
  assert.match(first, /4 月数值/);
  assert.match(second, /999/);
  assert.match(second, /另一位同事/);
});

const ledger = vm.runInNewContext(`${source}\ncustomerLedger`, { safe, statusChip: (value) => `<chip>${value}</chip>` });
test("the ledger shows each needed item by month and says what is still missing", () => {
  const fact = (id, product, start, end, value) => ({ id, evidenceId: "eo", dataItemCode: "PRODUCTION_T", facilityRecordId: "f1", productRecordId: product, periodStart: start, periodEnd: end, value, unit: "t", rawValue: value, rawUnit: "t" });
  const data = base({ usage: { facts: [fact("x1", "a", "2026-01-01", "2026-03-31", "540"), fact("x2", "b", "2026-01-01", "2026-03-31", "310"), fact("x3", "a", "2026-06-19", "2026-06-19", "9")],
    candidates: [{ id: "c4", evidenceId: "eg", projectId: "p1", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1", periodStart: "2026-04-01", periodEnd: "2026-04-30", rawValue: "20,100", rawUnit: "Nm3" }] },
    cbam: [{ projectId: "p1", bindings: [{ factId: "x1" }, { factId: "x2" }] }] });
  const html = ledger(data, P, data.records, data.cbam[0], true);
  // Production per product, gas per facility; a month cell per month.
  assert.equal((html.match(/data-ledger-group=/g) || []).length, 3);
  assert.equal((html.match(/<button type="button" class="ledger-cell is-used"/g) || []).length, 6, "Q1 for two products");
  assert.match(html, /ledger-cell is-pending[^>]*data-month="4"/, "April gas waits for confirmation");
  assert.match(html, /ledger-cell is-free[^>]*data-month="6"/, "a confirmed value not used for the year");
  // One line says what is left, products missing the same months said once.
  assert.match(html, /还差：一厂 · 产量 · 钢管 · CN 73063077 缺 4–5 月、7–12 月；一厂 · 产量 · 螺栓 · CN 73181595 缺 4–12 月/, "a product alone is named");
  const both = base({ usage: { facts: [fact("x1", "a", "2026-01-01", "2026-03-31", "540"), fact("x2", "b", "2026-01-01", "2026-03-31", "310")], candidates: [] },
    cbam: [{ projectId: "p1", bindings: [{ factId: "x1" }, { factId: "x2" }] }] });
  assert.match(ledger(both, P, both.records, both.cbam[0], true), /一厂 · 产量（2 个产品）缺 4–12 月/, "products missing the same months are said once");
  assert.match(html, /1 条待你确认/);
  assert.match(html, /2026-06-19 只有 1 天[^<]*请核对/);
  assert.match(html, /data-ledger-mode="upload">上传资料/);
});

test("a scoped contributor sees only assigned data items and quarters, without false annual gaps", () => {
  const data = base({ user: { name: "苏禾", roles: ["customer_contrib"] } });
  data.records.find((record) => record.id === "a").precursors = [{ cnCode: "72085120", sourcing: "PURCHASED", supplier: "甲钢厂", country: "CN" }];
  data.usage.facts = [
    { id: "a-q2", evidenceId: "eo", dataItemCode: "PRODUCTION_T", facilityRecordId: "f1", productRecordId: "a", periodStart: "2026-04-01", periodEnd: "2026-06-30", value: 100, unit: "t" },
    { id: "b-q2", evidenceId: "eo", dataItemCode: "PRODUCTION_T", facilityRecordId: "f1", productRecordId: "b", periodStart: "2026-04-01", periodEnd: "2026-06-30", value: 200, unit: "t" },
    { id: "gas-q2", evidenceId: "eg", dataItemCode: "NATURAL_GAS_NM3", facilityRecordId: "f1", periodStart: "2026-04-01", periodEnd: "2026-06-30", value: 300, unit: "Nm3" },
  ];
  const groups = vm.runInNewContext(`${source}\ncustomerLedgerGroups`, { safe, statusChip: (value) => `<chip>${value}</chip>` })(data, P, data.records, data.cbam[0]);
  assert.deepEqual([...new Set(groups.map((group) => group.item))].sort(), ["NATURAL_GAS_NM3", "PRODUCTION_T"], "unassigned precursors do not appear");
  assert.deepEqual([...groups.find((group) => group.productId === "a").missing], [], "unassigned months are not gaps");
  const html = ledger(data, P, data.records, data.cbam[0], false);
  assert.match(html, /我负责的材料已确认 100 吨/);
  assert.match(html, /分配给你的材料都已齐/);
  assert.match(html, /class="ledger-cell is-unassigned"[^>]*aria-label="1 月未分配给我"/);
  assert.doesNotMatch(html, /缺 6 个月|供应商排放声明/);
});

test("closing the ledger panel hides it and restores page scrolling", () => {
  const events = fs.readFileSync(path.join(__dirname, "../apps/portal/runtime/portal-events.js"), "utf8");
  const block = events.slice(events.indexOf("const ledgerState ="), events.indexOf("window.renderLedgerPanel ="));
  const panel = { hidden: false, closest: () => ({ hidden: false }) };
  let unlocked = false;
  const document = { querySelectorAll: () => [panel], body: { classList: { remove: () => { unlocked = true; } } } };
  vm.runInNewContext(`${block}\nrenderLedgerPanel()`, { document, customerProject: () => P, customerPortalData: base() });
  assert.equal(panel.hidden, true);
  assert.equal(unlocked, true);
});

test("outsourced gas steps are separate ledger rows and missing supplier statements remain optional", () => {
  const data = base();
  data.records.find((record) => record.id === "la").outsourced = [
    { step: "COATING", contractor: "甲厂", energy: "NATURAL_GAS" },
    { step: "HEAT_TREATMENT", contractor: "乙厂", energy: "NATURAL_GAS" },
  ];
  data.records.find((record) => record.id === "a").precursors = [{ cnCode: "72085120", sourcing: "PURCHASED", supplier: "甲钢厂", country: "CN" }];
  data.records.push({ id: "s1", projectId: "p1", kind: "material_request", facilityId: "f1", dataItemCode: "PRECURSOR_SEE", period: "2026", title: "供应商声明" });
  const html = ledger(data, P, data.records, data.cbam[0], true);
  assert.match(html, /外协工序用气 · 钢管 · CN 73063077 · 喷涂 · 甲厂/);
  assert.match(html, /外协工序用气 · 钢管 · CN 73063077 · 热处理 · 乙厂/);
  assert.match(html, /可补充核查声明/);
  assert.doesNotMatch(html.slice(html.indexOf("ledger__headline"), html.indexOf("ledger__legend")), /供应商排放声明/);
});

test("annual declaration and outsourced gas can start a material plan inside the panel", () => {
  const data = base();
  data.records.find((record) => record.id === "a").precursors = [{ cnCode: "72085120", sourcing: "PURCHASED", supplier: "甲钢厂", country: "CN" }];
  data.records.find((record) => record.id === "la").outsourced = [{ step: "COATING", contractor: "甲厂", energy: "NATURAL_GAS" }];
  const groups = vm.runInNewContext(`${source}\ncustomerLedgerGroups`, { safe, statusChip: (value) => `<chip>${value}</chip>` })(data, P, data.records, data.cbam[0]);
  const panel = vm.runInNewContext(`${source}\ncustomerLedgerPanel`, { safe, statusChip: (value) => `<chip>${value}</chip>` });
  for (const item of ["PRECURSOR_SEE", "OUTSOURCED_GAS_NM3"]) {
    const html = panel(data, P, groups.find((group) => group.item === item).key);
    assert.match(html, /建立本年度材料计划/);
    assert.match(html, /data-ledger-close aria-label="关闭"/);
  }
  data.records.push({ id: "s1", projectId: "p1", kind: "material_request", facilityId: "f1", dataItemCode: "PRECURSOR_SEE", period: "2026", title: "供应商声明" });
  const withPlan = panel(data, P, groups.find((group) => group.item === "PRECURSOR_SEE").key, { mode: "upload" });
  assert.match(withPlan, /data-kinds="SUPPLIER_DECLARATION,VERIFICATION_REPORT"/);
});

test("product output is listed before a material plan and confirmed precursor data is not called missing", () => {
  const data = base();
  data.records = data.records.filter((record) => record.kind !== "material_request");
  const precursor = { cnCode: "72085120", sourcing: "PURCHASED", supplier: "甲钢厂", country: "CN" };
  data.records.find((record) => record.id === "a").precursors = [precursor];
  data.usage.facts.push({ id: "f-precursor", evidenceId: "e", dataItemCode: "PRECURSOR_T", facilityRecordId: "f1",
    precursor, periodStart: "2026-04-01", periodEnd: "2026-04-30", value: "10", unit: "t" });
  const html = ledger(data, P, data.records, data.cbam[0], true);
  const groups = vm.runInNewContext(`${source}\ncustomerLedgerGroups`, { safe, statusChip: (value) => `<chip>${value}</chip>` })(data, P, data.records, data.cbam[0]);
  assert.equal(groups.filter((group) => group.item === "PRODUCTION_T").length, 2, "both products need output even before a plan exists");
  assert.match(html, /前体 CN 72085120 · 甲钢厂 · CN 已确认，待选用于本年度/);
  assert.doesNotMatch(html, /前体 CN 72085120 · 甲钢厂 · CN 待提供/);
  assert.doesNotMatch(html.slice(html.indexOf("ledger__headline"), html.indexOf("ledger__legend")), /待选用于本年度 等/);
});
