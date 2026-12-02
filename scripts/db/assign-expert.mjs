#!/usr/bin/env node
/**
 * Gives a Lumino expert one customer project to review. Operator use only.
 *
 * Usage:
 *   DATABASE_URL=... node scripts/db/assign-expert.mjs --expert e@lumino.tech --tenant slug --year 2026 --by "operator name"
 */
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const platformDb = require(path.join(root, "packages/platform/db/index.js"));
const arg = (name) => { const index = process.argv.indexOf(`--${name}`); return index > 0 ? process.argv[index + 1] : ""; };

platformDb.assertPostgresMode();
const result = await platformDb.assignExpert({ staffEmail: arg("expert"), tenantSlug: arg("tenant"), year: arg("year"), assignedBy: arg("by") || "operator" });
console.log(JSON.stringify({ ok: true, ...result }));
await platformDb.closePool();
