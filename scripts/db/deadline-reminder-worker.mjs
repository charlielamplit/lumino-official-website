#!/usr/bin/env node
// Delivers due-date reminders to the responsible user's in-app inbox, and seals
// years long past their end (natural seal, #308).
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
      // Years long past their end seal themselves; coordinators are told 30 days before (#308).
      const seals = await db.planNaturalSeals();
      console.log(JSON.stringify({ at: new Date().toISOString(), naturalSealed: seals.sealed, sealReminders: seals.reminded,
        sealFailed: seals.failed.length || undefined, reason: seals.reason || undefined }));
      if (seals.failed.length && once) process.exitCode = 1;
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
