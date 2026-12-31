"use strict";

const crypto = require("node:crypto");
const { sourceLines, prompt, validate, reviewDraft } = require("./monitoring-plan-agent.js");
const { planTemplateSuggestions } = require("./monitoring-plan-template.js");

const digest = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

async function processMonitoringPlanAgentJob(db, store, extractor, options = {}) {
  const job = await db.claimMonitoringPlanAgentJob(extractor, { jobId: options.jobId || null });
  if (!job) return null;
  if (job.status === "STALE") return { jobId: job.id, status: "STALE" };
  let outcome;
  try {
    const files = [];
    for (const source of job.sources) {
      const bytes = await store.get(source.objectKey);
      if (!Buffer.isBuffer(bytes) || digest(bytes) !== source.derivativeSha256)
        throw Object.assign(new Error("Derivative checksum mismatch"), { code: "DERIVATIVE_INTEGRITY_MISMATCH" });
      const derivative = JSON.parse(bytes.toString("utf8"));
      if (derivative.sourceSha256 !== source.evidenceSha256)
        throw Object.assign(new Error("Original checksum mismatch"), { code: "DERIVATIVE_INTEGRITY_MISMATCH" });
      files.push({ ...source, derivative });
    }
    const lines = sourceLines(files);
    if (!lines.length) throw Object.assign(new Error("No text to review"), { code: "NO_SOURCE_TEXT" });
    if (!(await db.monitoringPlanAgentJobCurrent(job.id, job.attempt)))
      throw Object.assign(new Error("Sources changed"), { code: "SOURCE_CHANGED" });
    const answer = await extractor.locate(lines, () => prompt(job.topicNumber, lines));
    const checked = validate(job.topicNumber, answer.payload, lines);
    const template = job.scopeContent && job.planContent
      ? planTemplateSuggestions(job.scopeContent, job.planContent).find((item) => item.number === job.topicNumber) : null;
    outcome = { status: checked.items.length ? "SUCCEEDED" : "NEEDS_SOURCE_REVIEW", items: checked.items,
      questions: checked.questions, draftSuggestion: reviewDraft(job.topicNumber, checked, template),
      sourceLineCount: lines.length, usage: answer.usage || null };
  } catch (error) {
    outcome = { status: error.code === "NO_SOURCE_TEXT" ? "NEEDS_SOURCE_REVIEW" : "FAILED",
      errorCode: /^[A-Z0-9_]{1,64}$/.test(error.code || "") ? error.code : "PLAN_AGENT_ERROR" };
  }
  const accepted = await db.finishMonitoringPlanAgentJob({ jobId: job.id, attempt: job.attempt, ...outcome });
  return { jobId: job.id, status: outcome.status, errorCode: outcome.errorCode || null,
    candidates: outcome.items?.length || 0, accepted };
}

module.exports = { processMonitoringPlanAgentJob };
