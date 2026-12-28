#!/usr/bin/env node
// Import a locally authored review package into the expert's candidate area.
// This reads only the frozen local COS derivatives; it never calls a model.
// Usage: node scripts/db/import-assisted-plan-review.mjs FILE PROJECT_ID MANIFEST_SHA --check|--apply
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Client } = require("pg");
const { scopeContent } = require("../../packages/platform/db/scope-repository.js");
const { monitoringPlanSourceRows } = require("../../packages/platform/db/monitoring-plan-repository.js");
const { sourceManifest } = require("../../packages/platform/monitoring-plan-source-inventory.js");
const { compileAssistedReview } = require("../../packages/platform/monitoring-plan-assisted-review.js");

const digest = (kind, value) => crypto.createHash(kind).update(value).digest("hex");
const fail = (code) => Object.assign(new Error(code), { code });
const PROMPT_VERSION = "codex-assisted-review-3-zh";
const [filePath, projectId, expectedManifestSha, mode] = process.argv.slice(2);
if (!filePath || !/^[0-9a-f-]{36}$/i.test(projectId || "") || !/^[0-9a-f]{64}$/i.test(expectedManifestSha || "")
  || !["--check", "--apply"].includes(mode)) throw fail("ASSISTED_IMPORT_ARGUMENTS_INVALID");
if (!process.env.FAKE_COS) throw fail("LOCAL_COS_REQUIRED");
if (mode === "--apply" && process.env.PORTAL_ASSISTED_IMPORT_ENABLED !== "1") throw fail("ASSISTED_IMPORT_DISABLED");

const inputBytes = await fs.readFile(filePath);
const input = JSON.parse(inputBytes.toString("utf8"));
const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  const project = (await client.query(
    `SELECT p.id, p.tenant_id, p.sealed_at, t.agent_enabled FROM portal_annual_projects p
     JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo AND t.archived_at IS NULL
     WHERE p.id = $1 FOR UPDATE OF p`, [projectId],
  )).rows[0];
  if (!project || project.sealed_at || !project.agent_enabled) throw fail("PROJECT_NOT_ELIGIBLE");
  const plan = (await client.query(
    `SELECT * FROM monitoring_plans WHERE tenant_id = $1 AND project_id = $2 AND status = 'DRAFT' FOR UPDATE`,
    [project.tenant_id, projectId],
  )).rows[0];
  if (!plan) throw fail("PLAN_DRAFT_REQUIRED");
  const saved = (await client.query(
    `SELECT id, manifest, manifest_sha256 FROM monitoring_plan_source_manifests
     WHERE tenant_id = $1 AND project_id = $2 AND plan_id = $3 AND manifest_sha256 = $4`,
    [project.tenant_id, projectId, plan.id, expectedManifestSha],
  )).rows[0];
  if (!saved) throw fail("SOURCE_MANIFEST_MISMATCH");
  const scope = await scopeContent(client, project.tenant_id, projectId);
  const rows = await monitoringPlanSourceRows(client, project.tenant_id, projectId);
  const current = sourceManifest({ tenantId: project.tenant_id, projectId, planId: plan.id,
    revision: plan.revision, scopeSha256: scope.sha256,
    planContentSha256: digest("sha256", JSON.stringify(plan.content)), rows });
  if (scope.sha256 !== plan.scope_sha256 || current.sha256 !== saved.manifest_sha256)
    throw fail("SOURCE_MANIFEST_STALE");

  const files = [];
  for (const ref of saved.manifest.evidence) {
    const source = (await client.query(
      `SELECT d.object_key, d.sha256, e.filename FROM evidence_derivatives d
       JOIN portal_evidence e ON e.id = d.evidence_id AND e.tenant_id = d.tenant_id
       WHERE d.id = $1 AND d.tenant_id = $2 AND e.id = $3 AND e.project_id = $4
         AND d.sha256 = $5 AND d.source_sha256 = e.sha256 AND e.sha256 = $6
         AND e.status = 'STORED'`,
      [ref.derivativeId, project.tenant_id, ref.evidenceId, projectId, ref.derivativeSha256, ref.evidenceSha256],
    )).rows[0];
    if (!source) throw fail("SOURCE_MANIFEST_STALE");
    const bytes = await fs.readFile(path.join(process.env.FAKE_COS, digest("sha1", source.object_key)));
    if (digest("sha256", bytes) !== source.sha256) throw fail("DERIVATIVE_INTEGRITY_MISMATCH");
    const derivative = JSON.parse(bytes.toString("utf8"));
    if (derivative.sourceSha256 !== ref.evidenceSha256) throw fail("DERIVATIVE_INTEGRITY_MISMATCH");
    files.push({ evidenceId: ref.evidenceId, derivativeId: ref.derivativeId,
      filename: source.filename, derivative });
  }
  const compiled = compileAssistedReview(input, files);
  if (mode === "--check") {
    await client.query("ROLLBACK");
    console.log(JSON.stringify({ mode: "check", manifest: saved.manifest_sha256.slice(0, 12),
      files: files.length, sourceLines: compiled.sourceLineCount, topics: compiled.topics.length,
      facts: compiled.topics.reduce((total, topic) => total + topic.items.length, 0) }));
  } else {
    const imported = [];
    for (const topic of compiled.topics) {
      const existing = (await client.query(
        `SELECT id FROM monitoring_plan_agent_jobs WHERE source_manifest_id = $1 AND topic_number = $2
         AND prompt_version = $3 AND provider = 'codex-session'`,
        [saved.id, topic.number, PROMPT_VERSION],
      )).rows[0];
      if (existing) throw fail("ASSISTED_REVIEW_ALREADY_IMPORTED");
      const job = (await client.query(
        `INSERT INTO monitoring_plan_agent_jobs
         (tenant_id, project_id, plan_id, source_manifest_id, topic_number, prompt_version, provider, model,
          status, attempts, questions, source_line_count, usage, draft_suggestion, created_by, finished_at)
         VALUES ($1,$2,$3,$4,$5,$11,'codex-session','chatgpt-session',
          $6,1,$7::jsonb,$8,$9::jsonb,$10::jsonb,NULL,now()) RETURNING id`,
        [project.tenant_id, projectId, plan.id, saved.id, topic.number, topic.status,
          JSON.stringify(topic.questions), compiled.sourceLineCount,
          JSON.stringify({ externalAibermTokens: 0, packageSha256: digest("sha256", inputBytes) }),
          JSON.stringify(topic.draftSuggestion), PROMPT_VERSION],
      )).rows[0];
      for (const item of topic.items) await client.query(
        `INSERT INTO monitoring_plan_agent_candidates
         (tenant_id, project_id, plan_id, job_id, topic_number, fact, quote, evidence_id, derivative_id, source_ref, locator)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
        [project.tenant_id, projectId, plan.id, job.id, topic.number, item.fact, item.quote,
          item.evidenceId, item.derivativeId, item.sourceRef, JSON.stringify(item.locator)],
      );
      imported.push({ topic: topic.number, status: topic.status, facts: topic.items.length });
    }
    await client.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
       VALUES ($1,NULL,NULL,'portal.monitoring_plan.assisted_import','monitoring_plan',$2,$3::jsonb)`,
      [project.tenant_id, plan.id, JSON.stringify({ projectId, revision: plan.revision,
        origin: "Codex 本地辅助起草", manifestSha256: saved.manifest_sha256,
        packageSha256: digest("sha256", inputBytes), promptVersion: PROMPT_VERSION, imported })],
    );
    await client.query("COMMIT");
    console.log(JSON.stringify({ mode: "applied", manifest: saved.manifest_sha256.slice(0, 12), imported }));
  }
} catch (error) {
  await client.query("ROLLBACK");
  console.error(JSON.stringify({ error: error.code || "ASSISTED_IMPORT_FAILED" }));
  process.exitCode = 1;
} finally {
  await client.end();
}
