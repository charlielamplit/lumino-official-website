"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const start = source.indexOf("function customerProductScope(data, project, products)");
const end = source.indexOf("// 08: a named approver", start);
const render = vm.runInNewContext(`${source.slice(start, end)}\n({ customerProductScope, customerProductScopeEditor })`, {
  safe: (value) => String(value ?? "").replaceAll("<", "&lt;"),
});

const project = { id: "year-2026", status: "ACTIVE", sealedAt: null };
const products = [{ id: "product-1", name: "冷轧钢板", cnCode: "72091690" }];
const data = { user: { roles: ["customer_admin"] }, productScope: [
  { id: "included-1", projectId: project.id, productId: "product-1", decision: "INCLUDED", name: "冷轧钢板", cnCode: "72091690", reason: "本年度出口欧盟", recordedBy: "沈悦" },
  { id: "excluded-1", projectId: project.id, decision: "EXCLUDED", name: "钢结构件 B 型", cnCode: "73089098", reason: "本年度未出口欧盟", recordedBy: "沈悦" },
] };

test("product list shows excluded records without duplicating included product rows", () => {
  const html = render.customerProductScope(data, project, products);
  assert.match(html, /未纳入的产品记录/);
  assert.match(html, /钢结构件 B 型/);
  assert.match(html, /本年度未出口欧盟/);
  assert.doesNotMatch(html, /本年度出口欧盟/);
  assert.match(html, /data-product-scope-open/);
  assert.doesNotMatch(html, /data-product-scope-save|data-product-scope-void/);
});

test("scope changes stay in a dedicated drawer and respect read-only roles", () => {
  const editor = render.customerProductScopeEditor(data, project, products);
  assert.match(editor, /data-product-scope-save="INCLUDED"/);
  assert.match(editor, /data-product-scope-save="EXCLUDED"/);
  assert.match(editor, /data-product-scope-void="included-1" hidden/);
  const contributor = { ...data, user: { roles: ["customer_contrib"] } };
  assert.doesNotMatch(render.customerProductScope(contributor, project, products), /data-product-scope-open/);
  assert.equal(render.customerProductScopeEditor(contributor, project, products), "");
});
