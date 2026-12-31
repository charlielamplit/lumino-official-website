"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../apps/portal/runtime/portal-events.js"), "utf8");

test("logout returns the live upload form before role panels are cleared", () => {
  const cleanup = source.slice(source.indexOf("function clearRealCustomerViewData()"), source.indexOf("function ", source.indexOf("function clearRealCustomerViewData()") + 9));
  assert.ok(cleanup.indexOf('placeCustomerEvidence("cbam")') < cleanup.indexOf("panel.replaceChildren()"));

  const helper = source.slice(source.indexOf("function placeCustomerEvidence(view)"), source.indexOf("// Leaving it to the Agent", source.indexOf("function placeCustomerEvidence(view)")));
  const frame = { after(node) { node.parent = "cbam"; } };
  const evidence = { parent: "data-calculation", hidden: false, closest(selector) { return selector.includes('="cbam"') && this.parent === "cbam" ? {} : null; } };
  const move = vm.runInNewContext(`${helper}\nplaceCustomerEvidence`, {
    document: { querySelector(selector) { return selector === ".customer-evidence" ? evidence : null; } },
    $: () => frame,
    customerDataTab: "data",
  });
  move("cbam");
  assert.equal(evidence.parent, "cbam");
  assert.equal(evidence.hidden, true);
});
