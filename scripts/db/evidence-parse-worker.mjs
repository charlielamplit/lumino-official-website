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
const { loadPdfjs } = require(path.join(root, "packages/platform/evidence-pdf.js"));
const { processParseJob } = require(path.join(root, "packages/platform/evidence-parse-job.js"));
const { PARSER_NAME, PARSER_VERSION, parseIsolated } = require(path.join(root, "packages/platform/evidence-parse.js"));
const { ocrEngine } = require(path.join(root, "packages/platform/evidence-ocr.js"));
// Scans are read only where the enterprise turned its Agent on (or is on the server's list).
const ocrTenants = String(process.env.PORTAL_EXTRACTION_TENANTS || "").split(",").map((item) => item.trim()).filter(Boolean);
const ocr = { engine: ocrEngine(), allowed: (job) => job.agentEnabled || ocrTenants.includes(job.tenantSlug) };
const once = process.argv.includes("--once");

async function main() {
  db.assertPostgresMode();
  if (!evidenceConfigured()) throw Object.assign(new Error("Evidence storage and scanning are disabled"), { code: "PARSE_DISABLED" });
  await loadPdfjs(); // refuse to start rather than fail every PDF
  if (ocr.engine) console.log(JSON.stringify({ ocr: ocr.engine.name, version: await ocr.engine.version() }));
  const store = await createCosEvidenceStore();
  do {
    const result = await processParseJob(db, store, { name: PARSER_NAME, version: PARSER_VERSION, parse: parseIsolated }, ocr);
    if (result) console.log(JSON.stringify(result));
    if (once) break;
    if (!result) await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
  } while (true);
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.code || "PARSE_WORKER_ERROR" }));
  process.exitCode = 1;
}).finally(() => db.closePool());
