"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

test("workbook preview pages parsed rows with original row and column positions", async () => {
  const { workbookPage } = await import(pathToFileURL(path.resolve(__dirname, "../api/portal-evidence.js")).href);
  const parsed = { format: "XLSX", sheets: [
    { name: "燃气", rows: Array.from({ length: 82 }, (_, i) => ({ row: i + 3, cells: [{ col: "B", text: String(i + 1) }] })) },
    { name: "产量", rows: [{ row: 7, cells: [{ col: "F", text: "30" }] }] },
  ], skipped: [] };
  const first = workbookPage(parsed, 0, 0);
  assert.equal(first.rows.length, 80);
  assert.deepEqual(first.rows[0], { row: 3, cells: [{ col: "B", text: "1" }] });
  const second = workbookPage(parsed, 0, 80);
  assert.equal(second.rows.length, 2);
  assert.equal(second.rows[0].row, 83);
  assert.deepEqual(workbookPage(parsed, 1, 0).rows, [{ row: 7, cells: [{ col: "F", text: "30" }] }]);
  assert.throws(() => workbookPage(parsed, 2, 0), { code: "VALIDATION_FAILED" });
  assert.throws(() => workbookPage(parsed, 0, -1), { code: "VALIDATION_FAILED" });
});

test("workbook preview requires the portal session and verifies derivative integrity", async () => {
  const db = require("../packages/platform/db/index.js");
  const { createPortalEvidenceHandler } = await import(pathToFileURL(path.resolve(__dirname, "../api/portal-evidence.js")).href);
  const crypto = require("node:crypto");
  const original = { assertPostgresMode: db.assertPostgresMode, resolvePortalSession: db.resolvePortalSession,
    getPortalEvidencePreview: db.getPortalEvidencePreview };
  const previousAuth = process.env.PORTAL_AUTH_ENABLED;
  const bytes = Buffer.from(JSON.stringify({ format: "XLSX", sheets: [{ name: "燃气", rows: [{ row: 5, cells: [{ col: "C", text: "100" }] }] }] }));
  let stored = bytes;
  const derivative = { object_key: "private/derived.json", byte_length: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
  const handler = createPortalEvidenceHandler(() => ({ get: async () => stored }), () => true);
  const call = async (token) => {
    const reply = { code: 200, body: "", status(code) { this.code = code; return this; }, setHeader() { return this; }, end(body) { this.body = body; return this; } };
    await handler({ method: "GET", headers: token ? { authorization: `Bearer ${token}` } : {},
      query: { view: "workbook", evidenceId: "source" } }, reply);
    return reply;
  };
  try {
    process.env.PORTAL_AUTH_ENABLED = "1";
    db.assertPostgresMode = () => {};
    db.resolvePortalSession = async (token) => token ? { tenantId: token } : null;
    db.getPortalEvidencePreview = async (session) => {
      if (session.tenantId !== "a".repeat(32)) throw Object.assign(new Error("not found"), { code: "RESOURCE_NOT_FOUND" });
      return { original: { filename: "evidence.xlsx" }, derivative };
    };
    assert.equal((await call(null)).code, 401);
    assert.equal((await call("b".repeat(32))).code, 404);
    const own = await call("a".repeat(32));
    assert.equal(own.code, 200);
    assert.equal(JSON.parse(own.body).data.rows[0].cells[0].text, "100");
    assert.equal(own.body.includes("private/derived.json"), false);
    stored = Buffer.from(bytes.toString().replace("100", "900"));
    assert.equal((await call("a".repeat(32))).code, 503);
  } finally {
    Object.assign(db, original);
    if (previousAuth === undefined) delete process.env.PORTAL_AUTH_ENABLED;
    else process.env.PORTAL_AUTH_ENABLED = previousAuth;
  }
});
