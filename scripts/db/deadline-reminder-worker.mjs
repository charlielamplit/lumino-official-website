#!/usr/bin/env node
// Delivers due-date reminders to the responsible user's in-app inbox.
// Run as lumino-worker@deadline-reminder on Tencent; --once is safe to retry.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const db = require("../../packages/platform/db/index.js");
const once = process.argv.includes("--once");
const pollMs = Math.max(60_000, Number(process.env.DEADLINE_REMINDER_POLL_MS || 3_600_000));

async function run() {
  db.assertPostgresMode();
  do {
    try {
      const result = await db.planDeadlineNotifications();
      console.log(JSON.stringify({ at: new Date().toISOString(), created: result.created, skipped: result.skipped,
        reason: result.reason || undefined }));
    } catch (error) {
      console.error(JSON.stringify({ at: new Date().toISOString(), error: error.code || "reminder_failed" }));
      if (once) process.exitCode = 1;
    }
    if (!once) await new Promise((resolve) => setTimeout(resolve, pollMs));
  } while (!once);
  await db.closePool();
}

run().catch(async (error) => {
  console.error(JSON.stringify({ error: error.code || "fatal" }));
  try { await db.closePool(); } catch { /* ignore */ }
  process.exitCode = 1;
});
