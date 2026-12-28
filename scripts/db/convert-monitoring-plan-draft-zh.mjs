#!/usr/bin/env node
// Convert one untouched version-3 draft to Chinese first. Signed revisions and
// authored English chapters are never rewritten. Re-freeze its source manifest.
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Client } = require("pg");
const { scopeContent } = require("../../packages/platform/db/scope-repository.js");
const { monitoringPlanSourceRows } = require("../../packages/platform/db/monitoring-plan-repository.js");
const { sourceManifest } = require("../../packages/platform/monitoring-plan-source-inventory.js");

const [projectId, mode] = process.argv.slice(2);
if (!/^[0-9a-f-]{36}$/i.test(projectId || "") || !["--check", "--apply", "--repair-manifest"].includes(mode))
  throw new Error("Usage: convert-monitoring-plan-draft-zh.mjs PROJECT_ID --check|--apply|--repair-manifest");
const sha = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");
  const row = (await client.query(
    "SELECT id, tenant_id, revision, status, content, scope_sha256, prepared_by FROM monitoring_plans WHERE project_id = $1 ORDER BY revision DESC LIMIT 1 FOR UPDATE",
    [projectId],
  )).rows[0];
  const repair = mode === "--repair-manifest";
  if (!row || row.status !== "DRAFT" || row.content.version !== 3 ||
    (repair ? row.content.languageWorkflow !== "ZH_FIRST" : Boolean(row.content.languageWorkflow)))
    throw new Error("Only an eligible version-3 draft is eligible");
  const annex = row.content.sections.find((section) => section.id === "annex");
  if (!annex || annex.items.length !== 22 || annex.items.some((item) => item.englishText || item.chineseText ||
    (item.number !== 1 && item.applicability !== "UNDECIDED")))
    throw new Error("Draft has authored chapter content; manual review is required");
  const scope = await scopeContent(client, row.tenant_id, projectId);
  if (scope.sha256 !== row.scope_sha256) throw new Error("Scope changed; redraft before conversion");
  const content = structuredClone(row.content);
  if (!repair) {
    content.languageWorkflow = "ZH_FIRST";
    const convertedAnnex = content.sections.find((section) => section.id === "annex");
    convertedAnnex.items.forEach((item) => { item.chineseText = ""; item.englishText = ""; });
    convertedAnnex.title = "附件 II A.5 · 中文确认稿章节";
  }
  const canonical = (await client.query("SELECT $1::jsonb AS content", [JSON.stringify(content)])).rows[0].content;
  const rows = await monitoringPlanSourceRows(client, row.tenant_id, projectId);
  const frozen = sourceManifest({ tenantId: row.tenant_id, projectId, planId: row.id,
    revision: row.revision, scopeSha256: row.scope_sha256, planContentSha256: sha(canonical), rows });
  if (!frozen.manifest.evidence.length) throw new Error("No current readable evidence for source manifest");
  if (mode === "--check") {
    await client.query("ROLLBACK");
    console.log(JSON.stringify({ mode: "check", revision: row.revision, readable: frozen.manifest.evidence.length,
      manifestSha256: frozen.sha256 }));
  } else {
    if (!repair) await client.query("UPDATE monitoring_plans SET content = $2::jsonb WHERE id = $1 AND status = 'DRAFT'",
      [row.id, JSON.stringify(content)]);
    await client.query(`INSERT INTO monitoring_plan_source_manifests
      (tenant_id, project_id, plan_id, manifest_sha256, manifest, prepared_by)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT (plan_id, manifest_sha256) DO NOTHING`,
    [row.tenant_id, projectId, row.id, frozen.sha256, JSON.stringify(frozen.manifest), row.prepared_by]);
    await client.query(`INSERT INTO audit_events
      (tenant_id, actor_user_id, actor_email_snapshot, action, entity_type, entity_id, payload)
      VALUES ($1,NULL,NULL,$4,'monitoring_plan',$2,$3::jsonb)`,
    [row.tenant_id, row.id, JSON.stringify({ projectId, revision: row.revision,
      ...(repair ? { action: "recompute canonical content hash" } : { from: "EN_FIRST", to: "ZH_FIRST" }),
      condition: "unmodified draft", manifestSha256: frozen.sha256 }),
    repair ? "portal.monitoring_plan.sources.manifest_repaired" : "portal.monitoring_plan.language_workflow.convert"]);
    await client.query("COMMIT");
    console.log(JSON.stringify({ mode: "applied", revision: row.revision,
      readable: frozen.manifest.evidence.length, manifestSha256: frozen.sha256 }));
  }
} catch (error) {
  await client.query("ROLLBACK");
  console.error(error.message);
  process.exitCode = 1;
} finally { await client.end(); }
