#!/usr/bin/env node
// Attach a cited, review-only process route to an existing frozen Agent job.
// Usage: node scripts/db/import-assisted-flow-proposal.mjs FILE --check|--apply
import fs from "node:fs/promises";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Client } = require("pg");
const { scopeContent } = require("../../packages/platform/db/scope-repository.js");
const { monitoringPlanSourceRows } = require("../../packages/platform/db/monitoring-plan-repository.js");
const { sourceManifest } = require("../../packages/platform/monitoring-plan-source-inventory.js");
const [file, mode] = process.argv.slice(2);
if (!file || !["--check", "--apply"].includes(mode)) throw new Error("FLOW_IMPORT_ARGUMENTS_INVALID");
const proposal = JSON.parse(await fs.readFile(file, "utf8"));
if (!/^[0-9a-f-]{36}$/i.test(proposal.projectId || "") || !/^[0-9a-f-]{36}$/i.test(proposal.jobId || "")
  || !/^[0-9a-f]{64}$/i.test(proposal.manifestSha256 || "") || !Array.isArray(proposal.routes))
  throw new Error("FLOW_IMPORT_PACKAGE_INVALID");
if (mode === "--apply" && process.env.PORTAL_ASSISTED_IMPORT_ENABLED !== "1") throw new Error("ASSISTED_IMPORT_DISABLED");
const url = new URL(process.env.DATABASE_URL);
if (process.env.PORTAL_LOCAL_DB_NAME) url.pathname = `/${process.env.PORTAL_LOCAL_DB_NAME}`;
const client = new Client({ connectionString: url.toString() });
await client.connect();
try {
  await client.query("BEGIN");
  const job = (await client.query(`SELECT j.*, m.manifest_sha256 FROM monitoring_plan_agent_jobs j
    JOIN monitoring_plan_source_manifests m ON m.id = j.source_manifest_id
    WHERE j.id = $1 AND j.project_id = $2 AND j.topic_number = 4 AND j.status = 'SUCCEEDED'
      AND j.provider = 'codex-session' FOR UPDATE OF j`, [proposal.jobId, proposal.projectId])).rows[0];
  if (!job || job.manifest_sha256 !== proposal.manifestSha256) throw new Error("FLOW_IMPORT_JOB_MISMATCH");
  const plan = (await client.query(`SELECT * FROM monitoring_plans WHERE id = $1 AND tenant_id = $2
    AND project_id = $3 AND status = 'DRAFT'`, [job.plan_id, job.tenant_id, job.project_id])).rows[0];
  if (!plan) throw new Error("FLOW_IMPORT_DRAFT_REQUIRED");
  const scope = await scopeContent(client, job.tenant_id, job.project_id);
  const rows = await monitoringPlanSourceRows(client, job.tenant_id, job.project_id);
  const manifest = sourceManifest({ tenantId: job.tenant_id, projectId: job.project_id, planId: plan.id,
    revision: plan.revision, scopeSha256: scope.sha256,
    planContentSha256: crypto.createHash("sha256").update(JSON.stringify(plan.content)).digest("hex"), rows });
  if (scope.sha256 !== plan.scope_sha256 || manifest.sha256 !== proposal.manifestSha256)
    throw new Error("FLOW_IMPORT_SOURCE_STALE");
  const links = new Set((scope.content.links || []).map((link) => link.id));
  const candidateRows = (await client.query(`SELECT c.id, c.source_ref, e.filename FROM monitoring_plan_agent_candidates c
    JOIN portal_evidence e ON e.id = c.evidence_id WHERE c.job_id = $1`, [job.id])).rows;
  const candidates = new Map(candidateRows.map((row) => [`${row.filename}\u0000${row.source_ref}`, row.id]));
  const seen = new Set();
  const flowRoutes = proposal.routes.map((route) => {
    if (!links.has(route.linkId) || seen.has(route.linkId) || !Array.isArray(route.steps)
      || route.steps.length < 2 || route.steps.length > 8) throw new Error("FLOW_IMPORT_ROUTE_INVALID");
    seen.add(route.linkId);
    return { linkId: route.linkId, steps: route.steps.map((step) => {
      if (!String(step.label || "").trim() || !["INSIDE", "OUTSIDE"].includes(step.location)
        || !Array.isArray(step.citations) || !step.citations.length) throw new Error("FLOW_IMPORT_STEP_INVALID");
      const candidateIds = step.citations.map((ref) => candidates.get(`${ref.filename}\u0000${ref.sourceRef}`));
      if (candidateIds.some((id) => !id)) throw new Error("FLOW_IMPORT_CITATION_MISSING");
      return { label: String(step.label).trim().slice(0, 160), location: step.location, candidateIds };
    }), openQuestions: (route.openQuestions || []).map((value) => String(value).trim()).filter(Boolean).slice(0, 6) };
  });
  if (mode === "--apply") {
    await client.query(`UPDATE monitoring_plan_agent_jobs SET draft_suggestion = jsonb_set(draft_suggestion,
      '{flowRoutes}', $2::jsonb, true) WHERE id = $1`, [job.id, JSON.stringify(flowRoutes)]);
    await client.query(`INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action,
      entity_type, entity_id, payload) VALUES ($1,NULL,NULL,'portal.monitoring_plan.flow_proposal.import',
      'monitoring_plan_agent_job',$2,$3::jsonb)`, [job.tenant_id, job.id,
      JSON.stringify({ projectId: job.project_id, planId: plan.id, revision: plan.revision,
        manifestSha256: proposal.manifestSha256, routeCount: flowRoutes.length })]);
    await client.query("COMMIT");
  } else await client.query("ROLLBACK");
  console.log(JSON.stringify({ mode, planRevision: plan.revision, routeCount: flowRoutes.length,
    steps: flowRoutes.map((route) => route.steps.map((step) => step.label)) }));
} catch (error) {
  await client.query("ROLLBACK");
  console.error(error.message);
  process.exitCode = 1;
} finally { await client.end(); }
