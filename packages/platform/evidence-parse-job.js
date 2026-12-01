"use strict";

const crypto = require("node:crypto");
const { PARSER_NAME, PARSER_VERSION, parseIsolated } = require("./evidence-parse.js");

const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

async function processParseJob(db, store, parser = { name: PARSER_NAME, version: PARSER_VERSION, parse: parseIsolated }) {
  await db.enqueueEvidenceParseJobs({ parserName: parser.name, parserVersion: parser.version });
  const job = await db.claimEvidenceParseJob({ parserName: parser.name, parserVersion: parser.version });
  if (!job) return null;
  let outcome;
  try {
    const bytes = await store.get(job.objectKey);
    if (!Buffer.isBuffer(bytes) || bytes.length !== job.byteLength || digest(bytes) !== job.sha256) {
      outcome = { status: "FAILED", errorCode: "OBJECT_INTEGRITY_MISMATCH" };
    } else {
      let parsed = null;
      try {
        parsed = await parser.parse({ bytes, mediaType: job.mediaType, sha256: job.sha256 });
      } catch (error) {
        outcome = error.manualReview
          ? { status: "NEEDS_MANUAL_REVIEW", errorCode: error.code }
          : error.code === "PDF_READER_UNAVAILABLE" ? { status: "FAILED", errorCode: error.code, retryable: true }
            : { status: "FAILED", errorCode: "PARSER_ERROR" };
      }
      if (parsed) {
        const body = Buffer.from(JSON.stringify(parsed));
        const sha256 = digest(body);
        // Content-addressed, so a worker that lost its lease can only rewrite identical bytes.
        const objectKey = `${job.objectKey}/derived/${parser.name}-${parser.version}/${sha256}.json`;
        await store.put(objectKey, body, "application/json; charset=utf-8");
        outcome = { status: "SUCCEEDED", derivative: { objectKey, sha256, byteLength: body.length, stats: parsed.stats } };
      }
    }
  } catch {
    outcome = { status: "FAILED", errorCode: "STORAGE_UNAVAILABLE", retryable: true };
  }
  const accepted = await db.finishEvidenceParseJob({ jobId: job.id, attempt: job.attempt, ...outcome });
  return { evidenceId: job.evidenceId, status: outcome.status, errorCode: outcome.errorCode || null, accepted };
}

module.exports = { processParseJob };
