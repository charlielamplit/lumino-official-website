#!/usr/bin/env node
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createCosEvidenceStore, evidenceConfigured } from "../../api/_lib/portal-evidence-cos.js";

// How long an idle worker waits before looking for work again (default 5 s).
const IDLE_MS = Math.min(Math.max(Number(process.env.WORKER_IDLE_MS) || 5000, 500), 60000);

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const db = require(path.join(root, "packages/platform/db/index.js"));
const { processExtractionJob } = require(path.join(root, "packages/platform/extraction-job.js"));
const { processShipmentSourceJob } = require(path.join(root, "packages/platform/shipment-source-job.js"));
const { createModelExtractor, modelConfig } = require(path.join(root, "packages/platform/energy-extraction.js"));
const once = process.argv.includes("--once");

async function main() {
  db.assertPostgresMode();
  if (!evidenceConfigured()) throw Object.assign(new Error("Evidence storage and scanning are disabled"), { code: "EXTRACTION_DISABLED" });
  const extractor = createModelExtractor(modelConfig());
  const store = await createCosEvidenceStore();
  do {
    const result = await processExtractionJob(db, store, extractor);
    if (result) console.log(JSON.stringify(result));
    const shipment = await processShipmentSourceJob(db, store, extractor);
    if (shipment) console.log(JSON.stringify(shipment));
    if (once) break;
    if (!result && !shipment) await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
  } while (true);
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.code || "EXTRACTION_WORKER_ERROR" }));
  process.exitCode = 1;
}).finally(() => db.closePool());
