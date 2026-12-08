"use strict";

const crypto = require("node:crypto");
const { toSegments } = require("./energy-extraction.js");
const { buildShipmentPrompt, validateShipmentItems } = require("./shipment-extraction.js");

async function processShipmentSourceJob(db, store, extractor) {
  const identity = { extractorVersion: extractor.version, provider: extractor.provider, model: extractor.model,
    tenantSlugs: extractor.tenants };
  await db.enqueueShipmentSourceJobs(identity);
  const job = await db.claimShipmentSourceJob(identity);
  if (!job) return null;
  let outcome;
  let usage = null;
  let stage = "STORAGE_UNAVAILABLE";
  try {
    const bytes = await store.get(job.objectKey);
    if (!Buffer.isBuffer(bytes) || crypto.createHash("sha256").update(bytes).digest("hex") !== job.derivativeSha256) {
      outcome = { status: "FAILED", errorCode: "DERIVATIVE_INTEGRITY_MISMATCH" };
    } else {
      stage = "EXTRACTOR_ERROR";
      const segments = toSegments(JSON.parse(bytes.toString("utf8")));
      const located = await extractor.locate(segments, buildShipmentPrompt);
      usage = located.usage || null;
      outcome = { status: "SUCCEEDED", candidates: validateShipmentItems(located.payload, { segments, shipments: job.shipments }) };
    }
  } catch (error) {
    if (error.manualReview) outcome = { status: "NEEDS_MANUAL_REVIEW", errorCode: error.code };
    else if (stage === "STORAGE_UNAVAILABLE") outcome = { status: "FAILED", errorCode: stage, retryable: true };
    else outcome = { status: "FAILED", errorCode: /^PROVIDER_[A-Z]+$/.test(error.code) ? error.code : stage, retryable: error.retryable === true };
  }
  const accepted = await db.finishShipmentSourceJob({ jobId: job.id, attempt: job.attempt, usage, ...outcome });
  return { evidenceId: job.evidenceId, status: outcome.status, errorCode: outcome.errorCode || null,
    candidates: outcome.candidates?.length || 0, accepted, kind: "SHIPMENT_SOURCE" };
}

module.exports = { processShipmentSourceJob };
