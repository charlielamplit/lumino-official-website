"use strict";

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
    materialCode: row.data_item_code || null, sha256: row.sha256, status: sourceStatus(row),
    parseStatus: row.parse_status || null, derivativeId: sourceStatus(row) === "PARSED_CURRENT" ? row.derivative_id : null }));
}

module.exports = { sourceStatus, sourceInventory };
