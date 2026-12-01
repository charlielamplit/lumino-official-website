const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { assertScannerAvailable, scanBytes } = require("../evidence-scan.js");

test("scanner accepts clean files, rejects infected files, and fails closed on scanner errors", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "lumino-scan-test-"));
  const binary = path.join(dir, "scanner");
  try {
    await fs.writeFile(binary, "#!/bin/sh\nif [ \"$1\" = '--version' ]; then exit 0; fi\ncase \"$(cat \"$4\")\" in clean) exit 0;; infected) exit 1;; *) exit 2;; esac\n", { mode: 0o700 });
    assert.doesNotThrow(() => assertScannerAvailable(binary));
    assert.equal(await scanBytes(Buffer.from("clean"), binary), "CLEAN");
    assert.equal(await scanBytes(Buffer.from("infected"), binary), "REJECTED");
    await assert.rejects(() => scanBytes(Buffer.from("broken"), binary), { code: "SCAN_FAILED" });
    assert.throws(() => assertScannerAvailable(path.join(dir, "missing")), { code: "SCANNER_UNAVAILABLE" });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
