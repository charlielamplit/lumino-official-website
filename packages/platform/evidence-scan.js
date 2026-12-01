"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

function assertScannerAvailable(binary = process.env.EVIDENCE_CLAMSCAN_BIN || "clamscan") {
  const result = spawnSync(binary, ["--version"], { stdio: "ignore", timeout: 5000 });
  if (result.error || result.status !== 0) throw Object.assign(new Error("ClamAV scanner unavailable"), { code: "SCANNER_UNAVAILABLE" });
}

async function scanBytes(bytes, binary = process.env.EVIDENCE_CLAMSCAN_BIN || "clamscan") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lumino-scan-"));
  const file = path.join(dir, crypto.randomUUID());
  try {
    await fs.writeFile(file, bytes, { mode: 0o600 });
    const code = await new Promise((resolve, reject) => {
      const child = spawn(binary, ["--no-summary", "--quiet", "--", file], { stdio: "ignore", timeout: 300_000 });
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code === 0) return "CLEAN";
    if (code === 1) return "REJECTED";
    throw Object.assign(new Error("ClamAV scan failed"), { code: "SCAN_FAILED" });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { assertScannerAvailable, scanBytes };
