const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const db = require("../db/index.js");
const suffix = crypto.randomBytes(4).toString("hex");
const password = `Guides-${suffix}-2026!`;
const login = async (email) => db.resolvePortalSession((await db.authenticatePortal({ email, password })).token);

test.before(async () => { await db.migrate(); });
test.after(async () => { await db.closePool(); });

test("closed guides belong to one person in one enterprise and can be shown again (#322)", async () => {
  const a = await db.provisionPortalAccount({ email: `guide-a-${suffix}@example.com`, password, name: "甲", tenantSlug: `guide-a-${suffix}`, tenantName: `指引企业甲${suffix}` });
  const b = await db.provisionPortalAccount({ email: `guide-b-${suffix}@example.com`, password, name: "乙", tenantSlug: `guide-b-${suffix}`, tenantName: `指引企业乙${suffix}` });
  const first = await login(a.user.email);
  const other = await login(b.user.email);
  assert.deepEqual(await db.portalGuides(first), { dismissed: [] });
  await db.setPortalGuide(first, { key: "welcome" });
  await db.setPortalGuide(first, { key: "welcome" });
  const state = await db.setPortalGuide(first, { key: "tip:data-calculation" });
  assert.deepEqual(state.dismissed, ["tip:data-calculation", "welcome"]);
  assert.deepEqual((await db.portalGuides(other)).dismissed, [], "another person keeps their own guides");
  assert.deepEqual((await db.setPortalGuide(first, { key: "welcome", dismissed: false })).dismissed, ["tip:data-calculation"]);
  assert.deepEqual((await db.setPortalGuide(first, { reset: true })).dismissed, []);
  await assert.rejects(db.setPortalGuide(first, { key: "Bad Key" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.setPortalGuide({ ...first, readOnly: true }, { key: "welcome" }), { code: "CAPABILITY_FORBIDDEN" });
  assert.deepEqual(await db.portalGuides({ ...first, isDemo: true }), { dismissed: [] });
});
