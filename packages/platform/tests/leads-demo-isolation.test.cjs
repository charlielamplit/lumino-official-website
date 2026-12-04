const test = require("node:test");
// Tests never post to the real WeCom group, whatever .env holds.
delete process.env.WECOM_WEBHOOK_URL;
delete process.env.LEAD_WEBHOOK_URL;
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const db = require("../db/index.js");
const suffix = crypto.randomBytes(4).toString("hex");
const password = "DemoIso-123456";
const email = `demo-iso-${suffix}@example.com`;
const ENV = ["LEADS_DEMO_MODE", "VERCEL_ENV", "LEADS_STORE", "STAFF_USERS"];
const saved = Object.fromEntries(ENV.map((key) => [key, process.env[key]]));
let handler;
let token;

function setEnv(values) {
  for (const key of ["LEADS_DEMO_MODE", "VERCEL_ENV"]) {
    if (values[key] === undefined) delete process.env[key]; else process.env[key] = values[key];
  }
}

async function call(method, { body, query = {}, auth } = {}) {
  const result = {
    statusCode: 200, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    json(value) { this.body = JSON.stringify(value); return this; },
    end(value) { this.body = value; return this; },
  };
  await handler({ method, headers: auth ? { authorization: `Bearer ${auth}` } : {}, query, body }, result);
  return { status: result.statusCode, data: JSON.parse(result.body).data };
}

async function submit(label, extra = {}) {
  const result = await call("POST", { body: { company: `${label}-${suffix}`, name: "测试", email: `${label}-${suffix}@example.com`,
    note: "demo isolation", consent: true, source: "demo-isolation-test", ...extra } });
  assert.equal(result.status, 200);
  return result.data.lead;
}

async function inbox(query) {
  const result = await call("GET", { auth: token, query });
  assert.equal(result.status, 200);
  return new Set(result.data.leads.map((lead) => lead.id));
}

test.before(async () => {
  process.env.LEADS_STORE = "postgres";
  process.env.STAFF_USERS = `${email}:${password}:ops:隔离测试`;
  await db.migrate();
  await db.bootstrapStaffFromEnv();
  token = (await db.authenticateStaff({ email, password })).token;
  handler = (await import(pathToFileURL(path.resolve(__dirname, "../../../api/leads.js")).href)).default;
});

test.after(async () => {
  for (const key of ENV) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  await db.closePool();
});

test("public request body cannot mark a lead as demo", async () => {
  setEnv({ VERCEL_ENV: "production" });
  const lead = await submit("forged", { isDemo: true });
  assert.equal(lead.isDemo, false);
  assert.ok((await inbox()).has(lead.id));
});

test("missing environment variables keep leads real", async () => {
  setEnv({});
  assert.equal((await submit("unset")).isDemo, false);
});

test("demo leads stay out of the default production inbox", async () => {
  setEnv({ LEADS_DEMO_MODE: "1" });
  const flagged = await submit("flagged", { isDemo: false });
  assert.equal(flagged.isDemo, true);
  assert.ok((await inbox()).has(flagged.id), "a demo deployment shows its own leads");
  setEnv({ VERCEL_ENV: "preview" });
  const preview = await submit("preview");
  assert.equal(preview.isDemo, true);
  setEnv({ VERCEL_ENV: "production" });
  const visible = await inbox();
  assert.ok(!visible.has(flagged.id) && !visible.has(preview.id));
  const all = await inbox({ includeDemo: "1" });
  assert.ok(all.has(flagged.id) && all.has(preview.id));
});

test("includeDemo does not bypass staff authentication", async () => {
  setEnv({ VERCEL_ENV: "production" });
  assert.equal((await call("GET", { query: { includeDemo: "1" } })).status, 401);
});

test("a lead keeps only the known, checked trial fields", async () => {
  setEnv({ VERCEL_ENV: "production" });
  const lead = await submit("trial", { context: { cnCode: "72104900", quantity: 1200, year: 2026, sector: "Iron <b>and</b> Steel", evil: "x".repeat(5000), nested: { a: 1 } } });
  const [row] = (await db.withClient((client) => client.query("SELECT context FROM leads WHERE public_id = $1", [lead.id]))).rows;
  assert.deepEqual(row.context, { cnCode: "72104900", quantity: 1200, year: 2026, sector: "Iron band/b Steel" });
  const bad = await submit("bad-trial", { context: { cnCode: "7210", quantity: -5 } });
  assert.equal((await db.withClient((client) => client.query("SELECT context FROM leads WHERE public_id = $1", [bad.id]))).rows[0].context, null);
});
