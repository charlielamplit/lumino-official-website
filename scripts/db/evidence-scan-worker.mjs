#!/usr/bin/env node
import crypto from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createCosEvidenceStore, evidenceConfigured } from "../../api/_lib/portal-evidence-cos.js";

// How long an idle worker waits before looking for work again (default 5 s).
const IDLE_MS = Math.min(Math.max(Number(process.env.WORKER_IDLE_MS) || 5000, 500), 60000);

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const db = require(path.join(root, "packages/platform/db/index.js"));
const { assertScannerAvailable, scanBytes } = require(path.join(root, "packages/platform/evidence-scan.js"));
const once = process.argv.includes("--once");

async function processOne(store) {
  const job = await db.claimEvidenceScanJob();
  if (!job) return false;
  let status = "FAILED";
  let errorCode = null;
  try {
    const bytes = await store.get(job.objectKey);
    if (!Buffer.isBuffer(bytes) || bytes.length !== job.byteLength
      || crypto.createHash("sha256").update(bytes).digest("hex") !== job.sha256) {
      errorCode = "OBJECT_INTEGRITY_MISMATCH";
    } else {
      status = await scanBytes(bytes);
    }
  } catch (error) {
    errorCode = error.code === "SCAN_FAILED" ? "SCAN_FAILED" : "STORAGE_UNAVAILABLE";
  }
  await db.finishEvidenceScanJob({ jobId: job.id, attempt: job.attempt, status, errorCode });
  console.log(JSON.stringify({ evidenceId: job.evidenceId, status, errorCode }));
  return true;
}

async function main() {
  db.assertPostgresMode();
  if (!evidenceConfigured()) throw Object.assign(new Error("Evidence storage and scanning are disabled"), { code: "SCAN_DISABLED" });
  assertScannerAvailable();
  const store = await createCosEvidenceStore();
  do {
    const processed = await processOne(store);
    if (once) break;
    if (!processed) await new Promise((resolve) => setTimeout(resolve, IDLE_MS));
  } while (true);
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.code || "SCAN_WORKER_ERROR" }));
  process.exitCode = 1;
}).finally(() => db.closePool());
