"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { sourceStatus, sourceInventory } = require("../monitoring-plan-source-inventory.js");

const base = { id: "evidence", filename: "ledger.pdf", declared_document_type: "USAGE_LEDGER", sha256: "a".repeat(64),
  scan_status: "CLEAN", scan_sha256: "a".repeat(64), derivative_id: "derivative", derivative_source_sha256: "a".repeat(64) };

test("only a current clean and matching derivative is ready for plan drafting", () => {
  assert.equal(sourceStatus(base), "PARSED_CURRENT");
  assert.equal(sourceStatus({ ...base, scan_status: "QUEUED" }), "UNSAFE_OR_PENDING");
  assert.equal(sourceStatus({ ...base, scan_sha256: "b".repeat(64) }), "UNSAFE_OR_PENDING");
  assert.equal(sourceStatus({ ...base, derivative_source_sha256: "b".repeat(64) }), "ORIGINAL_ONLY");
  assert.equal(sourceStatus({ ...base, derivative_id: null }), "ORIGINAL_ONLY");
  assert.equal(sourceStatus({ ...base, replaced: true }), "HISTORICAL");
  assert.equal(sourceStatus({ ...base, voided: true }), "HISTORICAL");
  assert.deepEqual(sourceInventory([base])[0], { id: "evidence", filename: "ledger.pdf", documentType: "USAGE_LEDGER",
    materialCode: null, sha256: "a".repeat(64), status: "PARSED_CURRENT", parseStatus: null, derivativeId: "derivative" });
});
