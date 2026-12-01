const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { Client, Pool } = require("pg");

const db = require("../db/index.js");
const suffix = crypto.randomBytes(4).toString("hex");
const password = `Master-${suffix}-2026!`;
const query = async (sql, values) => (await db.withClient((client) => client.query(sql, values))).rows;

async function tenant(slug) {
  const account = await db.provisionPortalAccount({ email: `${slug}-${suffix}@example.com`, password, name: "负责人", tenantSlug: `${slug}-${suffix}`, tenantName: slug });
  const token = (await db.authenticatePortal({ email: account.user.email, password })).token;
  const session = await db.resolvePortalSession(token);
  const year = (serviceYear) => db.createPortalAnnualProject(session, { serviceYear, confirmedTenantName: account.tenant.name });
  return { session, token, y2026: await year(2026), y2027: await year(2027) };
}
const add = (who, project, kind, record) => db.createPortalProjectRecord(who.session, { projectId: project.id, kind, record });
const facility = { name: "一厂", location: "上海" };
const product = { name: "热轧钢板", cnCode: "72085120" };
const masters = (who) => db.portalMasters(who.session);
const reuse = (who, project, ids) => db.reusePortalMasters(who.session, { projectId: project.id, masterIds: ids });
const record = async (who, id) => (await db.portalWorkspace(who.session)).records.find((item) => item.id === id);

test.before(async () => { process.env.LEADS_STORE = "postgres"; await db.migrate(); });
test.after(async () => { await db.closePool(); });

test("a new year reuses masters without copying anything else", async () => {
  const who = await tenant("reuse");
  const site = await add(who, who.y2026, "facility", facility);
  const goods = await add(who, who.y2026, "product", product);
  await add(who, who.y2026, "production_link", { productId: goods.id, facilityId: site.id });
  await db.createPortalMaterialRequest(who.session, { projectId: who.y2026.id, facilityId: site.id, quarter: 1 });
  const before = await masters(who);
  assert.equal(before.length, 2);
  const result = await reuse(who, who.y2027, before.map((item) => item.id));
  assert.equal(result.created.length, 2);
  const after = await masters(who);
  assert.equal(after.length, 2, "no duplicate masters");
  assert.deepEqual(after.map((item) => item.uses.map((use) => use.year)), [[2026, 2027], [2026, 2027]]);
  const records = (await db.portalWorkspace(who.session)).records.filter((item) => item.projectId === who.y2027.id);
  assert.deepEqual(records.map((item) => item.kind).sort(), ["facility", "product"]);
  assert.deepEqual(await reuse(who, who.y2027, before.map((item) => item.id)).then((again) => [again.created.length, again.skipped.length]), [0, 2]);
});

test("same names and CN codes are never merged", async () => {
  const who = await tenant("names");
  await add(who, who.y2026, "facility", facility);
  await add(who, who.y2027, "facility", facility);
  await add(who, who.y2026, "product", product);
  await db.createPortalProductBatch(who.session, { projectId: who.y2027.id, cnCodes: [product.cnCode] });
  assert.equal((await masters(who)).length, 4);
});

test("editing one year adds a version and leaves the other year pinned", async () => {
  const who = await tenant("edit");
  const site = await add(who, who.y2026, "facility", facility);
  const [master] = await masters(who);
  const { created: [copy] } = await reuse(who, who.y2027, [master.id]);
  const edit = (id, name) => db.updatePortalProjectRecord(who.session, { recordId: id, kind: "facility", record: { ...facility, name } });
  await edit(copy.recordId, "一厂");
  assert.equal((await masters(who))[0].revision, 1, "an unchanged save adds no version");
  await edit(copy.recordId, "一厂（新）");
  const [changed] = await masters(who);
  assert.equal(changed.revision, 2);
  assert.deepEqual(changed.uses.map((use) => [use.year, use.revision]), [[2026, 1], [2027, 2]]);
  assert.equal((await record(who, site.id)).name, "一厂");
  await assert.rejects(query("UPDATE enterprise_master_versions SET payload = '{}' WHERE id = $1", [changed.versionId]), /immutable/);
  await assert.rejects(query("DELETE FROM enterprise_master_versions WHERE id = $1", [changed.versionId]), /immutable/);
  await assert.rejects(db.adoptPortalMasterVersion(who.session, { recordId: site.id, versionId: master.versionId }), { code: "REVISION_CONFLICT" });
  await db.adoptPortalMasterVersion(who.session, { recordId: site.id, versionId: changed.versionId });
  assert.equal((await record(who, site.id)).name, "一厂（新）");
  assert.deepEqual((await masters(who))[0].uses.map((use) => use.revision), [2, 2]);
});

test("masters stay inside the tenant and need an editing role", async () => {
  const who = await tenant("own");
  const other = await tenant("other");
  const site = await add(who, who.y2026, "facility", facility);
  const [master] = await masters(who);
  assert.deepEqual(await masters(other), []);
  await assert.rejects(reuse(other, other.y2026, [master.id]), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(reuse(other, who.y2027, [master.id]), { code: "FORBIDDEN_ROLE" });
  await assert.rejects(db.adoptPortalMasterVersion(other.session, { recordId: site.id, versionId: master.versionId }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(reuse(who, who.y2027, [master.id, crypto.randomUUID()]), { code: "RESOURCE_NOT_FOUND" });
  assert.deepEqual((await masters(who))[0].uses.map((use) => use.year), [2026], "a failed request adds nothing");
  await query("UPDATE tenant_memberships SET roles = ARRAY['customer_contrib'] WHERE tenant_id = $1 AND user_id = $2", [who.session.tenantId, who.session.userId]);
  await assert.rejects(reuse(who, who.y2027, [master.id]), { code: "FORBIDDEN_ROLE" });
  for (const bad of [[], null, ["x"], Array.from({ length: 51 }, () => crypto.randomUUID())]) await assert.rejects(reuse(who, who.y2027, bad), { code: "VALIDATION_FAILED" });
});

test("parallel reuse links a master once and parallel edits keep revisions unique", async () => {
  const who = await tenant("parallel");
  const site = await add(who, who.y2026, "facility", facility);
  const [master] = await masters(who);
  const results = await Promise.all(Array.from({ length: 4 }, () => reuse(who, who.y2027, [master.id])));
  assert.equal(results.flatMap((item) => item.created).length, 1);
  const copy = results.flatMap((item) => item.created)[0];
  await Promise.all([site.id, copy.recordId].flatMap((id, index) => ["甲", "乙"].map((name) =>
    db.updatePortalProjectRecord(who.session, { recordId: id, kind: "facility", record: { ...facility, name: `${name}${index}` } }))));
  const revisions = (await query("SELECT revision FROM enterprise_master_versions WHERE master_id = $1 ORDER BY revision", [master.id])).map((row) => row.revision);
  assert.deepEqual(revisions, [1, 2, 3, 4, 5]);
  for (let round = 0; round < 10; round += 1) {
    const { versionId } = (await masters(who))[0];
    const outcomes = await Promise.allSettled([
      db.adoptPortalMasterVersion(who.session, { recordId: site.id, versionId }),
      db.updatePortalProjectRecord(who.session, { recordId: site.id, kind: "facility", record: { ...facility, name: `轮${round}` } }),
    ]);
    assert.ok(outcomes.every((item) => item.status === "fulfilled" || item.reason.code === "REVISION_CONFLICT"), "no deadlock");
  }
  for (const use of (await masters(who))[0].uses) {
    const [pinned] = await query("SELECT payload->>'name' AS name FROM enterprise_master_versions WHERE id = $1", [use.versionId]);
    assert.equal((await record(who, use.recordId)).name, pinned.name, "record and pinned version agree");
  }
});

test("the workspace API lists, reuses and adopts masters", async () => {
  const who = await tenant("api");
  const site = await add(who, who.y2026, "facility", facility);
  process.env.PORTAL_AUTH_ENABLED = "1";
  const handler = (await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-workspace.js")).href)).default;
  const call = async (method, body) => {
    const result = { statusCode: 200, status(code) { this.statusCode = code; return this; }, setHeader() { return this; }, end(value) { this.body = value; return this; } };
    await handler({ method, headers: { authorization: `Bearer ${who.token}` }, body }, result);
    return { status: result.statusCode, data: JSON.parse(result.body).data };
  };
  const [master] = (await call("GET")).data.masters;
  const body = { operation: "reuse_masters", projectId: who.y2027.id, masterIds: [master.id] };
  assert.deepEqual([(await call("PUT", body)).status, (await call("PUT", body)).status], [201, 200]);
  assert.equal((await call("PUT", { ...body, masterIds: [] })).status, 400);
  assert.equal((await call("PATCH", { operation: "adopt_master", recordId: site.id, versionId: crypto.randomUUID() })).status, 409);
  assert.equal((await call("PATCH", { operation: "adopt_master", recordId: site.id, versionId: master.versionId })).status, 200);
});

test("migration 013 gives existing records their own master and skips demo tenants", async () => {
  const dir = path.resolve(__dirname, "../../../db/migrations");
  const name = `lumino_master_${suffix}`;
  const admin = async (sql) => { const client = new Client({ connectionString: process.env.DATABASE_URL }); await client.connect(); try { await client.query(sql); } finally { await client.end(); } };
  await admin(`CREATE DATABASE "${name}"`);
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = `/${name}`;
  const pool = new Pool({ connectionString: url.toString() });
  try {
    const files = fs.readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
    for (const file of files.filter((item) => item < "013")) await pool.query(fs.readFileSync(path.join(dir, file), "utf8"));
    for (const [slug, demo] of [["real", false], ["demo", true]]) {
      await pool.query(`WITH t AS (INSERT INTO tenants (slug, name, is_demo) VALUES ($1, $1, $2) RETURNING id),
        u AS (INSERT INTO users (email, name, password_hash) VALUES ($1 || '@example.com', 'x', 'x') RETURNING id),
        m AS (INSERT INTO tenant_memberships (tenant_id, user_id, roles) SELECT t.id, u.id, ARRAY['customer_admin'] FROM t, u RETURNING tenant_id, user_id)
        SELECT 1 FROM m`, [slug, demo]);
      for (const year of [2026, 2027]) await pool.query(`WITH p AS (INSERT INTO portal_annual_projects (tenant_id, service_year, created_by)
        SELECT m.tenant_id, $2, m.user_id FROM tenant_memberships m JOIN tenants t ON t.id = m.tenant_id WHERE t.slug = $1 RETURNING id, tenant_id, created_by)
        INSERT INTO portal_project_records (tenant_id, project_id, kind, payload, created_by)
        SELECT tenant_id, id, 'facility', '{"name":"一厂","location":"上海"}'::jsonb, created_by FROM p`, [slug, year]);
    }
    await pool.query(fs.readFileSync(path.join(dir, files.find((file) => file.startsWith("013"))), "utf8"));
    const rows = (await pool.query(`SELECT t.slug, count(*)::int AS masters, count(DISTINCT l.project_id)::int AS projects
      FROM enterprise_masters m JOIN tenants t ON t.id = m.tenant_id JOIN project_master_links l ON l.master_id = m.id GROUP BY t.slug`)).rows;
    assert.deepEqual(rows, [{ slug: "real", masters: 2, projects: 2 }]);
  } finally {
    await pool.end();
    await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  }
});
