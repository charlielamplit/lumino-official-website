#!/usr/bin/env node
// Agent reading stability (#218): the same files read N times through the real extraction job
// (same prompts, context and checks as production), each result compared with what a person
// already confirmed from that file.
//
//   DATABASE_URL=postgres://…/lumino_stab_xxx node --import <cos hook> scripts/ops/agent-stability.mjs --runs 5 [--model m] [--out dir] [--concurrency 3]
//
// Synthetic data only: the database name must start with "lumino_stab" (a copy made for this),
// so it can never run against a live database or a customer's files.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createCosEvidenceStore } from "../../api/_lib/portal-evidence-cos.js";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const db = require(path.join(root, "packages/platform/db/index.js"));
const { processExtractionJob } = require(path.join(root, "packages/platform/extraction-job.js"));
const { EXTRACTOR_VERSION, modelConfig, createModelExtractor } = require(path.join(root, "packages/platform/energy-extraction.js"));

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const runs = Math.max(1, Math.min(20, Number(arg("runs", 5))));
const concurrency = Math.max(1, Math.min(6, Number(arg("concurrency", 3))));
const dbName = new URL(process.env.DATABASE_URL).pathname.slice(1);
if (!dbName.startsWith("lumino_stab")) {
  console.error(`Refusing to run: database "${dbName}" is not a stability copy (lumino_stab*).`);
  process.exit(2);
}
const config = { ...modelConfig(), ...(arg("model") ? { model: arg("model") } : {}) };
// Job versions are at most 40 characters: a short time tag; the model is named in the report.
const tag = Date.now().toString(36);
const out = arg("out", path.join(root, "..", "verify", "out", "stability"));
const q = async (sql, values) => (await db.withClient((client) => client.query(sql, values))).rows;

// The files to read: those whose values or scope a person already confirmed from a model reading.
const targets = await q(`
  SELECT e.id AS evidence_id, e.tenant_id, e.filename, r.payload->>'dataItemCode' AS item, d.id AS derivative_id, t.name AS tenant
  FROM portal_evidence e
  JOIN tenants t ON t.id = e.tenant_id
  JOIN portal_project_records r ON r.id = e.material_request_id
  JOIN LATERAL (SELECT id FROM evidence_derivatives d WHERE d.evidence_id = e.id ORDER BY created_at DESC, id DESC LIMIT 1) d ON true
  WHERE e.status = 'STORED'
    AND (EXISTS (SELECT 1 FROM extraction_candidates c WHERE c.evidence_id = e.id AND c.status = 'APPLIED' AND c.origin = 'MODEL')
      OR EXISTS (SELECT 1 FROM scope_candidates c WHERE c.evidence_id = e.id AND c.status = 'ACCEPTED'))
  ORDER BY t.name, e.filename`);
const usageKey = (row) => [row.data_item_code, Number(row.value), String(row.period_start).slice(0, 10), String(row.period_end).slice(0, 10), row.product_record_id || "", row.precursor_key || ""].join("|");
const scopeKey = (row) => [row.kind, row.proposal?.name || "", row.proposal?.productName || ""].join("|");
for (const target of targets) {
  target.truth = target.item === "SCOPE_DOCUMENTS"
    ? (await q("SELECT kind, proposal FROM scope_candidates WHERE evidence_id = $1 AND status = 'ACCEPTED'", [target.evidence_id])).map(scopeKey).sort()
    : (await q(`SELECT data_item_code, value, period_start, period_end, product_record_id, precursor_key FROM extraction_candidates
                WHERE evidence_id = $1 AND status = 'APPLIED' AND origin = 'MODEL'`, [target.evidence_id])).map(usageKey).sort();
}
console.log(`${targets.length} files × ${runs} runs · model ${config.model} · tag ${tag}`);

const store = await createCosEvidenceStore();
const results = [];
for (let run = 1; run <= runs; run += 1) {
  const version = `${EXTRACTOR_VERSION}-stab-${tag}-${run}`;
  // One job per file for this run, tagged so only these are taken.
  for (const target of targets) {
    await q(`INSERT INTO extraction_jobs (tenant_id, evidence_id, derivative_id, extractor_version, provider, model)
             VALUES ($1, $2, $3, $4, $5, $6)`, [target.tenant_id, target.evidence_id, target.derivative_id, version, config.provider, config.model]);
  }
  const extractor = { ...createModelExtractor(config), version, tenants: [] };
  // Only the tagged jobs: the stability copy's tenants are read here regardless of their switch.
  await q("UPDATE tenants SET agent_enabled = true WHERE id = ANY($1::uuid[])", [[...new Set(targets.map((t) => t.tenant_id))]]);
  const worker = async () => {
    for (;;) {
      const left = (await q("SELECT count(*)::int AS n FROM extraction_jobs WHERE extractor_version = $1 AND status IN ('QUEUED','RUNNING') AND evidence_id = ANY($2::uuid[])",
        [version, targets.map((t) => t.evidence_id)]))[0].n;
      if (!left) return;
      const done = await processExtractionJob(db, store, extractor);
      if (!done) await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  for (const target of targets) {
    const [job] = await q(`SELECT j.id, j.status, j.error_code, (SELECT extract(epoch FROM max(x.finished_at) - min(x.started_at)) FROM extraction_executions x WHERE x.job_id = j.id) AS seconds
                           FROM extraction_jobs j WHERE j.evidence_id = $1 AND j.extractor_version = $2`, [target.evidence_id, version]);
    const got = target.item === "SCOPE_DOCUMENTS"
      ? (await q("SELECT kind, proposal FROM scope_candidates WHERE job_id = $1", [job.id])).map(scopeKey).sort()
      : (await q("SELECT data_item_code, value, period_start, period_end, product_record_id, precursor_key FROM extraction_candidates WHERE job_id = $1", [job.id])).map(usageKey).sort();
    const missing = target.truth.filter((key) => !got.includes(key));
    const extra = got.filter((key) => !target.truth.includes(key));
    results.push({ run, tenant: target.tenant, filename: target.filename, item: target.item, status: job.status, errorCode: job.error_code,
      // Scope: what a person adopted must all come back; more rows (one the model missed then) are listed, not failed.
      exact: job.status === "SUCCEEDED" && !missing.length && (target.item === "SCOPE_DOCUMENTS" || !extra.length), missing: missing.length, extra: extra.length, seconds: Number(job.seconds || 0) });
  }
  console.log(`run ${run}/${runs}: ${results.filter((r) => r.run === run && r.exact).length}/${targets.length} exact`);
}

// Per file: how often exact, what went wrong, how long.
const byFile = new Map();
for (const r of results) byFile.set(`${r.tenant}|${r.filename}`, [...(byFile.get(`${r.tenant}|${r.filename}`) || []), r]);
const lines = [`# Agent 读取稳定性 · ${config.model}`, "", `- 时间：${new Date().toISOString()}`, `- 库：${dbName}（合成数据）`, `- 每份文件读取 ${runs} 次，与人工已确认的结果逐项比对`, "",
  "| 企业 | 文件 | 数据项 | 完全一致 | 未通过的情况 | 平均秒数 |", "|---|---|---|---|---|---|"];
for (const [key, rows] of byFile) {
  const [tenant, filename] = key.split("|");
  const exact = rows.filter((r) => r.exact).length;
  const issues = rows.filter((r) => !r.exact || r.extra).map((r) => r.status !== "SUCCEEDED" ? `${r.status}:${r.errorCode}` : `少 ${r.missing} 多 ${r.extra}`);
  const avg = rows.reduce((s, r) => s + r.seconds, 0) / rows.length;
  lines.push(`| ${tenant} | ${filename} | ${rows[0].item} | ${exact}/${rows.length} | ${[...new Set(issues)].join("；") || "—"} | ${avg.toFixed(1)} |`);
}
const total = results.filter((r) => r.exact).length;
lines.push("", `**合计：${total}/${results.length} 次完全一致（${(total / results.length * 100).toFixed(1)}%）；` +
  `平均 ${(results.reduce((s, r) => s + r.seconds, 0) / results.length).toFixed(1)} 秒。**`);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, `${config.model}-${tag}.json`), JSON.stringify({ model: config.model, runs, results }, null, 2));
fs.writeFileSync(path.join(out, `${config.model}-${tag}.md`), lines.join("\n"));
console.log(lines.join("\n"));
await db.closePool();
