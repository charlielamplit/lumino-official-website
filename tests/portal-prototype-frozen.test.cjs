"use strict";

// The prototype is a frozen design reference (docs/pitfalls.md #1). Product changes go to
// apps/portal; this directory must not change. Only README.md may be edited.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "apps", "portal-prototype");
const FROZEN = "ee389a7be1491aaed32b9c699bb9c6d53e23fecfa72ce463c012b803ab71bcf3";

function digest() {
  const files = [];
  const walk = (dir) => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) walk(full); else files.push(full); } };
  walk(ROOT);
  const hash = crypto.createHash("sha256");
  for (const file of files.map((full) => path.relative(ROOT, full)).filter((rel) => rel !== "README.md").sort()) {
    hash.update(`${file}\0${crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, file))).digest("hex")}\n`);
  }
  return hash.digest("hex");
}

test("the frozen prototype is unchanged", () => {
  assert.equal(digest(), FROZEN, "apps/portal-prototype 是冻结的设计参考，不要修改；请改 apps/portal");
});

test("the prototype says it is not the product and loads nothing from the product", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.match(html, /原型 · 设计参考，不是产品/);
  assert.doesNotMatch(html, /src="\/apps\/portal\/|\.\.\/\.\.\/packages\//);
});
