"use strict";

const crypto = require("node:crypto");

// This is an inventory, not the model input. A worker must recheck every file
// and its derivative under the project assignment before reading private bytes.
function sourceStatus(row) {
  if (row.replaced || row.voided) return "HISTORICAL";
  if (row.scan_status !== "CLEAN" || row.scan_sha256 !== row.sha256) return "UNSAFE_OR_PENDING";
  if (!row.derivative_id || row.derivative_source_sha256 !== row.sha256) return "ORIGINAL_ONLY";
  return "PARSED_CURRENT";
}

function sourceInventory(rows) {
  return rows.map((row) => ({ id: row.id, filename: row.filename, documentType: row.declared_document_type,
    materialCode: row.data_item_code || null, uploadedByExpert: row.expert_uploaded_by_name || null,
    sha256: row.sha256, status: sourceStatus(row),
    parseStatus: row.parse_status || null, derivativeId: sourceStatus(row) === "PARSED_CURRENT" ? row.derivative_id : null }));
}

// Only current, scanned derivatives are referenced; this manifest never grants object access.
function sourceManifest({ tenantId, projectId, planId, revision, scopeSha256, planContentSha256, rows }) {
  const current = rows.filter((row) => sourceStatus(row) !== "HISTORICAL");
  const readable = current.filter((row) => sourceStatus(row) === "PARSED_CURRENT" && row.derivative_sha256);
  const manifest = { tenantId, projectId, planId, revision, scopeSha256, planContentSha256,
    evidence: readable.map((row) => ({ evidenceId: row.id, evidenceSha256: row.sha256,
      derivativeId: row.derivative_id, derivativeSha256: row.derivative_sha256,
      documentType: row.declared_document_type, materialCode: row.data_item_code || null }))
      .sort((a, b) => a.evidenceId.localeCompare(b.evidenceId)),
    unreadable: current.filter((row) => !readable.includes(row)).map((row) => ({ evidenceId: row.id, status: sourceStatus(row) }))
      .sort((a, b) => a.evidenceId.localeCompare(b.evidenceId)) };
  return { manifest, sha256: crypto.createHash("sha256").update(JSON.stringify(manifest)).digest("hex") };
}

// The content hash records the plan at preparation time, but these Agent jobs
// read the fixed evidence derivatives. Editing another plan chapter does not
// change their input. Recompute against the recorded hash so old manifests
// keep their original audit digest while source and scope changes still expire.
function sourceManifestMatches(saved, { tenantId, projectId, planId, revision, scopeSha256, rows }) {
  const recordedContentHash = saved?.manifest?.planContentSha256;
  if (typeof recordedContentHash !== "string" || !recordedContentHash || !saved?.manifest_sha256) return false;
  return sourceManifest({ tenantId, projectId, planId, revision, scopeSha256,
    planContentSha256: recordedContentHash, rows }).sha256 === saved.manifest_sha256;
}

module.exports = { sourceStatus, sourceInventory, sourceManifest, sourceManifestMatches };
