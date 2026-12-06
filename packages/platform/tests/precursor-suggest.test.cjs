const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const suffix = crypto.randomBytes(4).toString("hex");
const password = `Suggest-${suffix}-2026!`;
const realFetch = globalThis.fetch;
const KEYS = ["PORTAL_AUTH_ENABLED", "LEADS_STORE", "PORTAL_PRECURSOR_SUGGEST_ENABLED", "PORTAL_PRECURSOR_SUGGEST_TENANTS", "ADVISOR_OPENAI_API_KEY", "ADVISOR_OPENAI_BASE_URL", "ADVISOR_OPENAI_API_MODE", "PRECURSOR_MODEL", "PRECURSOR_MODEL_FALLBACK"];
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
Object.assign(process.env, { PORTAL_AUTH_ENABLED: "1", LEADS_STORE: "postgres", PORTAL_PRECURSOR_SUGGEST_ENABLED: "1", PORTAL_PRECURSOR_SUGGEST_TENANTS: `sug-a-${suffix}`,
  ADVISOR_OPENAI_API_KEY: "test-key", ADVISOR_OPENAI_BASE_URL: "https://aiberm.com/v1", ADVISOR_OPENAI_API_MODE: "chat", PRECURSOR_MODEL: "stub", PRECURSOR_MODEL_FALLBACK: "stub" });
const db = require("../db/index.js");
const load = (file) => import(pathToFileURL(path.resolve(__dirname, "../../../api", file)).href);
const sent = [];
let reply;
let a;
let b;
let handler;
let lib;

async function tenant(slug) {
  const account = await db.provisionPortalAccount({ email: `${slug}-${suffix}@example.com`, password, name: "张三负责人", tenantSlug: `${slug}-${suffix}`, tenantName: "机密钢铁公司" });
  const token = (await db.authenticatePortal({ email: account.user.email, password })).token;
  const session = await db.resolvePortalSession(token);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: { name: "机密牌号盘条", cnCode: "72142000", variant: "机密供应商线",
    precursors: [{ cnCode: "72071210", sourcing: "PURCHASED", supplier: "机密供应商" }] } });
  return { token, session, project, product };
}

async function call(who, method, body) {
  const result = { statusCode: 200, status(code) { this.statusCode = code; return this; }, setHeader() { return this; }, end(value) { this.body = value; return this; } };
  await handler({ method, headers: { authorization: `Bearer ${who.token}` }, body }, result);
  return { status: result.statusCode, data: JSON.parse(result.body).data };
}
const suggest = (who, extra = {}) => call(who, "PUT", { operation: "suggest_precursors", recordId: who.product.id, productionRoute: "外购方坯后热轧", ...extra });
const content = (items) => ({ ok: true, status: 200, text: async () => "", json: async () => ({ choices: [{ message: { content: JSON.stringify({ precursors: items }) }, finish_reason: "stop" }] }) });
const billet = { name: "方坯", cnCode: "72071210", consumption: 1.05, reason: "热轧直接投入" };

test.before(async () => {
  await db.migrate();
  a = await tenant("sug-a");
  b = await tenant("sug-b");
  lib = await load("_lib/precursor-suggestions.js");
  handler = (await load("portal-workspace.js")).default;
  globalThis.fetch = async (url, options) => { sent.push({ url: String(url), body: String(options?.body || "") }); return reply(); };
});
test.after(async () => {
  globalThis.fetch = realFetch;
  for (const key of KEYS) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  await db.closePool();
});

test("a suggestion is checked, saved nowhere and contains no customer identity", async () => {
  reply = () => content([billet]);
  sent.length = 0;
  const before = (await db.portalWorkspace(a.session)).records;
  const { status, data } = await suggest(a);
  assert.equal(status, 200);
  assert.deepEqual([data.proposalOnly, data.precursors.map((item) => [item.cnCode, item.consumption])], [true, [["72071210", 1.05]]]);
  assert.deepEqual((await db.portalWorkspace(a.session)).records, before);
  assert.ok(sent.length > 0 && sent.every((item) => item.url.startsWith("https://aiberm.com/")));
  for (const secret of ["机密", "张三", "example.com", a.session.tenantId, a.product.id, suffix]) assert.ok(sent.every((item) => !item.body.includes(secret)), secret);
  assert.ok(sent[0].body.includes("外购方坯后热轧") && sent[0].body.includes("72142000"));
  const [audit] = (await db.withClient((client) => client.query("SELECT payload::text AS text FROM audit_events WHERE tenant_id = $1 AND action = 'portal.precursor.suggest'", [a.session.tenantId]))).rows;
  assert.equal(audit.text.includes("方坯"), false, "route text is not stored");
});

test("unverifiable proposals are dropped instead of shown", async () => {
  reply = () => content([{ ...billet, cnCode: "99999999" }, { ...billet, cnCode: "72142000" }, { ...billet, consumption: 99 }]);
  assert.deepEqual((await suggest(a)).data, { model: "stub", rejected: 3, reason: "NOT_VERIFIABLE", precursors: [], proposalOnly: true });
  reply = () => content([billet, { ...billet, cnCode: "99999999" }]);
  assert.deepEqual((await suggest(a)).data.precursors.map((item) => item.cnCode), ["72071210"]);
});

test("provider failure is a plain unavailable error", async () => {
  reply = () => { throw new Error("secret detail"); };
  assert.equal((await suggest(a)).status, 503);
});

test("only listed tenants, their own products and editing roles may ask", async () => {
  reply = () => content([billet]);
  sent.length = 0;
  assert.equal((await suggest(b)).status, 503);
  assert.equal((await suggest(a, { recordId: b.product.id })).status, 404);
  assert.equal((await suggest(a, { recordId: "x" })).status, 400);
  assert.deepEqual([(await call(a, "GET")).data.capabilities.precursorSuggest, (await call(b, "GET")).data.capabilities.precursorSuggest], [true, false]);
  await db.withClient((client) => client.query("UPDATE tenant_memberships SET roles = ARRAY['customer_contrib'] WHERE tenant_id = $1", [a.session.tenantId]));
  assert.equal((await suggest(a)).status, 403);
  await db.withClient((client) => client.query("UPDATE tenant_memberships SET roles = ARRAY['customer_admin'] WHERE tenant_id = $1", [a.session.tenantId]));
  assert.equal(sent.length, 0, "nothing was sent for refused requests");
});

test("the hourly limit holds under parallel requests", async () => {
  reply = () => content([billet]);
  const { rows: [{ used }] } = await db.withClient((client) => client.query("SELECT count(*)::int AS used FROM audit_events WHERE tenant_id = $1 AND action = 'portal.precursor.suggest'", [a.session.tenantId]));
  const results = await Promise.all(Array.from({ length: 24 }, () => suggest(a)));
  assert.equal(results.filter((item) => item.status === 200).length, 20 - used);
  assert.ok(results.every((item) => [200, 429].includes(item.status)));
});

test("the feature is off without every setting and refuses other providers", () => {
  const env = { PORTAL_PRECURSOR_SUGGEST_ENABLED: "1", PORTAL_PRECURSOR_SUGGEST_TENANTS: "a", ADVISOR_OPENAI_API_KEY: "k", ADVISOR_OPENAI_BASE_URL: "https://aiberm.com/v1" };
  assert.equal(lib.precursorSuggestConfig(env).enabled, true);
  // No server list: still configured; enterprises are switched on one by one by the administrator.
  assert.equal(lib.precursorSuggestConfig({ ...env, PORTAL_PRECURSOR_SUGGEST_TENANTS: "" }).enabled, true);
  for (const key of Object.keys(env).filter((name) => name !== "PORTAL_PRECURSOR_SUGGEST_TENANTS")) assert.equal(lib.precursorSuggestConfig({ ...env, [key]: "" }).enabled, false, key);
  for (const url of ["http://aiberm.com/v1", "https://api.openai.com/v1", "https://aiberm.com.evil.test", "https://notaiberm.com"]) assert.equal(lib.precursorSuggestConfig({ ...env, ADVISOR_OPENAI_BASE_URL: url }).enabled, false, url);
});
