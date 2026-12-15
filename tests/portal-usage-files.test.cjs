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
