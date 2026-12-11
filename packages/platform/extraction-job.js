"use strict";

const crypto = require("node:crypto");
const { toSegments, validateItems, review, buildPrompt } = require("./energy-extraction.js");
const { fuelPlan } = require("./fuel-extraction.js");
const { buildPrecursorPrompt, validatePrecursorItems, segmentsForBasis } = require("./precursor-extraction.js");
const { buildSupplierPrompt, validateSupplierItems } = require("./supplier-emissions.js");
const { allowedBases } = require("./data-items.js");
const { buildScopePrompt, validateScopeItems } = require("./scope-extraction.js");
const { buildFilingPrompt, validateFilingItems } = require("./filing-extraction.js");
const { buildProductionPrompt, validateProductionItems } = require("./production-extraction.js");
const catalog = require("../../apps/site/calculator/data/cn-codes.json");

// What to ask and how to check it. Documents that cannot prove the item are not sent.
function plan(job) {
  if (job.dataItemCode === "UNFILED_DOCUMENTS") {
    const facilities = job.projectFacilities || [];
    return { prompt: (segments) => buildFilingPrompt(segments, { facilities }),
      validate: (payload, context) => validateFilingItems(payload, { segments: context.segments, facilities, year: String(job.requestedPeriod).slice(0, 4) }) };
  }
  if (job.dataItemCode === "SCOPE_DOCUMENTS") {
    if (!allowedBases(job.dataItemCode, job.documentType).length) throw review("DOCUMENT_TYPE_UNSUPPORTED");
    return { prompt: buildScopePrompt, validate: (payload, context) => validateScopeItems(payload, { segments: context.segments, catalog, products: job.projectProducts || [] }) };
  }
  if (job.dataItemCode === "NATURAL_GAS_NM3") return { prompt: buildPrompt, validate: validateItems };
  if (job.dataItemCode === "PRODUCTION_T") {
    if (!allowedBases(job.dataItemCode, job.documentType).length) throw review("DOCUMENT_TYPE_UNSUPPORTED");
    return { prompt: buildProductionPrompt, validate: validateProductionItems };
  }
  const fuel = fuelPlan(job.dataItemCode);
  if (fuel) return fuel;
  const [basis] = allowedBases(job.dataItemCode, job.documentType);
  if (!basis) throw review("DOCUMENT_TYPE_UNSUPPORTED");
  const [prompt, validate] = job.dataItemCode === "PRECURSOR_SEE" ? [buildSupplierPrompt, validateSupplierItems] : [buildPrecursorPrompt, validatePrecursorItems];
  return { prompt, ...(job.dataItemCode === "PRECURSOR_T" ? { select: (segments) => segmentsForBasis(segments, basis) } : {}), validate: (payload, context) => validate(payload, { ...context, basis }) };
}

// A document for the year and several facilities is checked one sheet at a time: each
// sheet's facility comes from its name or heading (a document that is not a workbook is one
// part), and its values are checked as if that facility's document. A sheet that cannot be
// placed or checked is named and left out; the rest still counts.
function bySheet(validate, payload, job, segments) {
  const facilities = job.facilityScopes || [];
  const parts = new Map();
  for (const segment of segments) parts.set(segment.scope || 0, [...(parts.get(segment.scope || 0) || []), segment]);
  const candidates = [];
  const skipped = [];
  for (const [scope, part] of parts) {
    const refs = new Set(part.map((segment) => segment.ref));
    const items = (payload?.items || []).filter((item) => refs.has(String(item?.quantityRef ?? "").replace(/^\[|\]$/g, "")));
    if (!items.length) continue;
    const sheet = part[0].locator?.sheet || "";
    const heading = scope ? `${sheet} ${part.slice(0, 4).map((segment) => segment.text).join(" ")}` : part.map((segment) => segment.text).join(" ");
    const bySheetName = facilities.filter((facility) => sheet.includes(facility.name));
    const named = bySheetName.length ? bySheetName : facilities.filter((facility) => heading.includes(facility.name));
    const facility = job.facilityId
      ? (named.some((item) => item.id !== job.facilityId) ? null : facilities.find((item) => item.id === job.facilityId))
      : named.length === 1 ? named[0] : null;
    const label = sheet || "全文";
    if (!facility) { skipped.push({ label, code: job.facilityId ? "FACILITY_CONFLICT" : "FACILITY_UNRESOLVED" }); continue; }
    try {
      const found = validate({ items }, { ...job, segments: part, facilityName: facility.name, otherFacilityNames: facilities.filter((item) => item.id !== facility.id).map((item) => item.name),
        products: facility.products, declared: facility.declared, requestedPeriod: String(job.requestedPeriod).slice(0, 4) });
      candidates.push(...found.map((item) => ({ ...item, facilityRecordId: facility.id })));
    } catch (error) {
      if (!error.manualReview) throw error;
      skipped.push({ label, code: error.code });
    }
  }
  if (!candidates.length) throw review(skipped[0]?.code || "NO_USAGE_FOUND");
  return { status: "SUCCEEDED", candidates, ...(skipped.length ? { errorCode: `PARTIAL_${skipped[0].code}` } : {}) };
}

async function processExtractionJob(db, store, extractor) {
  const identity = { extractorVersion: extractor.version, provider: extractor.provider, model: extractor.model, tenantSlugs: extractor.tenants };
  await db.enqueueExtractionJobs(identity);
  const job = await db.claimExtractionJob(identity);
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
      const { prompt, validate, select = (all) => all } = plan(job);
      const derivative = JSON.parse(bytes.toString("utf8"));
      const segments = select(toSegments(derivative));
      const located = await extractor.locate(segments, prompt);
      usage = located.usage || null;
      outcome = job.span === "YEAR" ? bySheet(validate, located.payload, job, segments) : { status: "SUCCEEDED", candidates: validate(located.payload, { ...job, segments }) };
      // Read from a scan: every value is to be checked against the original, one by one.
      if (derivative.format === "OCR") for (const item of outcome.candidates || []) item.flags = [...new Set([...(item.flags || []), "OCR_TEXT"])];
    }
  } catch (error) {
    if (error.manualReview) outcome = { status: "NEEDS_MANUAL_REVIEW", errorCode: error.code };
    else if (stage === "STORAGE_UNAVAILABLE") outcome = { status: "FAILED", errorCode: stage, retryable: true };
    else outcome = { status: "FAILED", errorCode: /^PROVIDER_[A-Z]+$/.test(error.code) ? error.code : stage, retryable: error.retryable === true };
  }
  const accepted = await db.finishExtractionJob({ jobId: job.id, attempt: job.attempt, usage, ...outcome });
  return { evidenceId: job.evidenceId, status: outcome.status, errorCode: outcome.errorCode || null,
    candidates: outcome.candidates?.length || 0, accepted };
}

module.exports = { processExtractionJob };
