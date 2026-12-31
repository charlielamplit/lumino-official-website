#!/usr/bin/env node
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createCosEvidenceStore, evidenceConfigured } from "../../api/_lib/portal-evidence-cos.js";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const db = require(path.join(root, "packages/platform/db/index.js"));
const { config } = require(path.join(root, "packages/platform/monitoring-plan-agent.js"));
const { createModelExtractor } = require(path.join(root, "packages/platform/energy-extraction.js"));
const { processMonitoringPlanAgentJob } = require(path.join(root, "packages/platform/monitoring-plan-agent-job.js"));
const once = process.argv.includes("--once");
const idleMs = Math.min(Math.max(Number(process.env.WORKER_IDLE_MS) || 5000, 500), 60000);

async function main() {
  db.assertPostgresMode();
  if (!evidenceConfigured()) throw Object.assign(new Error("Private evidence storage is not configured"), { code: "DEPENDENCY_UNAVAILABLE" });
  const extractor = createModelExtractor(config());
  const store = await createCosEvidenceStore();
  do {
    const result = await processMonitoringPlanAgentJob(db, store, extractor);
    if (result) console.log(JSON.stringify(result));
    if (once) break;
    if (!result) await new Promise((resolve) => setTimeout(resolve, idleMs));
  } while (true);
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.code || "PLAN_AGENT_WORKER_ERROR" }));
  process.exitCode = 1;
}).finally(() => db.closePool());
