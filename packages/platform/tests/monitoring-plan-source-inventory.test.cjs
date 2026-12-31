"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { sourceStatus, sourceInventory, sourceManifest, sourceManifestMatches } = require("../monitoring-plan-source-inventory.js");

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
    materialCode: null, uploadedByExpert: null, sha256: "a".repeat(64), status: "PARSED_CURRENT", parseStatus: null, derivativeId: "derivative" });
  assert.equal(sourceInventory([{ ...base, expert_uploaded_by_name: "王晨" }])[0].uploadedByExpert, "王晨");
});

test("source manifest is stable, includes only current matching derivatives, and records unreadable originals", () => {
  const input = { tenantId: "tenant", projectId: "project", planId: "plan", revision: 2,
    scopeSha256: "s".repeat(64), planContentSha256: "p".repeat(64) };
  const readable = { ...base, derivative_sha256: "d".repeat(64) };
  const unreadable = { ...base, id: "not-ready", scan_status: "QUEUED" };
  const historical = { ...base, id: "replaced", replaced: true };
  const first = sourceManifest({ ...input, rows: [historical, unreadable, readable] });
  const second = sourceManifest({ ...input, rows: [readable, unreadable, historical] });
  assert.equal(first.sha256, second.sha256);
  assert.deepEqual(first.manifest.evidence.map((row) => row.evidenceId), ["evidence"]);
  assert.equal(first.manifest.evidence[0].derivativeSha256, "d".repeat(64));
  assert.deepEqual(first.manifest.unreadable, [{ evidenceId: "not-ready", status: "UNSAFE_OR_PENDING" }]);
  assert.notEqual(sourceManifest({ ...input, planContentSha256: "q".repeat(64), rows: [readable] }).sha256, first.sha256);
  const saved = { manifest_sha256: first.sha256, manifest: first.manifest };
  assert.equal(sourceManifestMatches(saved, { ...input, rows: [readable, unreadable] }), true,
    "editing plan text leaves fixed evidence and confirmed scope current");
  assert.equal(sourceManifestMatches(saved, { ...input, scopeSha256: "q".repeat(64), rows: [readable, unreadable] }), false);
  assert.equal(sourceManifestMatches(saved, { ...input, rows: [{ ...readable, sha256: "q".repeat(64) }, unreadable] }), false);
  assert.equal(sourceManifestMatches({ ...saved, manifest_sha256: "0".repeat(64) }, { ...input, rows: [readable, unreadable] }), false);
});
