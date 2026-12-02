#!/usr/bin/env node
/**
 * Read-only smoke test of the Portal against any environment. Logs in with a test
 * account, reads the workspace and the 00-09 progress, and logs out. Writes nothing.
 *
 *   SMOKE_BASE_URL=https://… SMOKE_EMAIL=… SMOKE_PASSWORD=… node scripts/ops/portal-smoke.mjs
 *   Optional expert check: SMOKE_EXPERT_EMAIL=… SMOKE_EXPERT_PASSWORD=…
 *
 * Tokens are never printed. Exit code 1 on any failed check.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { cbamProgress } = require("../../packages/agent/domain/cbam-progress.js");
const base = String(process.env.SMOKE_BASE_URL || "").replace(/\/+$/, "");
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: Boolean(ok), detail }); };

async function call(path, { method = "GET", token = null, body = null } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const json = await response.json().catch(() => ({}));
  return { status: response.status, data: json.data, error: json.error, raw: json };
}

if (!/^https?:\/\//.test(base) || !process.env.SMOKE_EMAIL || !process.env.SMOKE_PASSWORD) {
  console.error("Set SMOKE_BASE_URL, SMOKE_EMAIL and SMOKE_PASSWORD.");
  process.exit(2);
}

const release = await call("/api/release");
// Needs RELEASE_SHA on the server; a local preview without it answers 503.
check("release", release.status === 200, String(release.raw?.sha || release.raw?.releaseSha || release.raw?.error || "").slice(0, 40));
const login = await call("/api/portal-login", { method: "POST", body: { email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD } });
check("customer login", login.status === 200 && login.data?.token, login.error?.code || "");
if (login.data?.token) {
  const workspace = await call("/api/portal-workspace", { token: login.data.token });
  const data = workspace.data || {};
  check("workspace", workspace.status === 200, workspace.error?.code || "");
  for (const key of ["projects", "records", "usage", "cbam", "scope", "filing", "agentLog", "verification", "monitoringPlan", "capabilities"]) check(`workspace.${key}`, key in data);
  const project = data.projects?.[0];
  if (project) {
    const progress = cbamProgress(data, project.id);
    check("progress 00-09", progress.stages.length === 10, `${progress.stages.filter((stage) => stage.state === "DONE").length}/10 done; next ${progress.next ? `${progress.next.stageId} ${progress.next.title}` : "none"}`);
  }
  check("capabilities", true, JSON.stringify(data.capabilities || {}));
  const logout = await call("/api/portal-workspace", { method: "DELETE", token: login.data.token });
  check("customer logout", logout.status === 200);
}
if (process.env.SMOKE_EXPERT_EMAIL) {
  const staff = await call("/api/staff-login", { method: "POST", body: { email: process.env.SMOKE_EXPERT_EMAIL, password: process.env.SMOKE_EXPERT_PASSWORD } });
  check("expert login", staff.status === 200 && staff.data?.role === "expert", staff.error?.code || "");
  if (staff.data?.staffKey) {
    const list = await call("/api/portal-workspace?as=expert", { token: staff.data.staffKey });
    check("expert projects", list.status === 200 && Array.isArray(list.data?.projects), `${list.data?.projects?.length ?? 0} assigned`);
  }
}

for (const item of results) console.log(`${item.ok ? "ok  " : "FAIL"} ${item.name}${item.detail ? ` · ${item.detail}` : ""}`);
process.exit(results.every((item) => item.ok) ? 0 : 1);
