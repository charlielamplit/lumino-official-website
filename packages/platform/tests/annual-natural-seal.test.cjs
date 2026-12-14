const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Client } = require("pg");

// The planner looks at every year in the database, so this file owns a database of its own.
const suffix = crypto.randomBytes(4).toString("hex");
const dbName = `lumino_natural_seal_${suffix}`;
const baseUrl = process.env.DATABASE_URL;
const db = require("../db/index.js");
const password = `Natural-${suffix}-2026!`;

async function admin(sql) {
  const client = new Client({ connectionString: baseUrl });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}
const query = async (sql, values) => (await db.withClient((client) => client.query(sql, values))).rows;
const login = async (email) => db.resolvePortalSession((await db.authenticatePortal({ email, password })).token);

async function enterprise(slug) {
  const account = await db.provisionPortalAccount({ email: `${slug}-${suffix}@example.com`, password, name: "负责人",
    tenantSlug: `${slug}-${suffix}`, tenantName: `${slug} 企业` });
  const session = await login(account.user.email);
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: { name: "钢结构件", cnCode: "73089098" } });
  const facility = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "facility", record: { name: "一厂", location: "上海" } });
  await db.createPortalProjectRecord(session, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id } });
  return { session, project, product };
}

test.before(async () => {
  await admin(`CREATE DATABASE "${dbName}"`);
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  process.env.DATABASE_URL = url.toString();
  process.env.LEADS_STORE = "postgres";
  await db.migrate();
});

test.after(async () => {
  await db.closePool();
  await admin(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
});

test("the seal date follows the production year and can be configured", () => {
  assert.equal(db.naturalSealOn(2025), "2027-01-01");
  assert.equal(db.naturalSealOn(2026), "2028-01-01");
  assert.equal(db.naturalSealOn(2026, { months: 18 }), "2028-07-01");
  assert.deepEqual(db.naturalSealConfig({}), { months: 12, noticeDays: 30 });
  assert.deepEqual(db.naturalSealConfig({ ANNUAL_NATURAL_SEAL_MONTHS: "0", ANNUAL_NATURAL_SEAL_NOTICE_DAYS: "abc" }), { months: 12, noticeDays: 30 });
});

test("a year never sealed by a person is reminded, then sealed as it stands", async () => {
  const who = await enterprise("natural");
  const other = await enterprise("bystander");
  const projectId = who.project.id;
  const importer = await db.addImporter(who.session, { projectId, name: "Natural Importer GmbH" });
  await db.addExportShipment(who.session, { projectId, importerId: importer.id, productId: who.product.id,
    shippedOn: "2026-03-02", quantityT: "2.500", sourceRef: `NAT-${suffix}` });
  const gate = async (session = who.session) => (await db.portalAnnualArchive(session)).projects.find((item) => item.projectId === projectId);
  assert.equal((await gate()).naturalSealOn, "2028-01-01");
  assert.deepEqual((await gate()).pendingPacks.map((item) => item.reason), ["NOT_CREATED"]);
  await db.createQuarterExportPack(who.session, { projectId, importerId: importer.id, quarter: 1 });
  assert.deepEqual((await gate()).pendingPacks.map((item) => item.reason), ["NOT_READY"], "an unreviewed packet is not a sent packet");
  assert.equal(await gate(other.session), undefined, "another enterprise does not see this year");

  // 31 days before: nothing yet. 30 days before: one reminder per coordinator, once.
  assert.deepEqual(await db.planNaturalSeals({ today: "2027-12-01" }), { sealed: 0, reminded: 0, failed: [], today: "2027-12-01" });
  const first = await db.planNaturalSeals({ today: "2027-12-02" });
  assert.equal(first.reminded, 2, "both enterprises' coordinators hear about their own year");
  assert.equal((await db.planNaturalSeals({ today: "2027-12-03" })).reminded, 0, "a daily retry does not repeat the reminder");
  const notices = await db.portalDeadlineNotifications(who.session);
  assert.deepEqual(notices.map((item) => [item.kind, item.dueDate, item.title]), [["natural_seal", "2028-01-01", "2026 年度将于 2028-01-01 自然封存"]]);
  assert.ok((await db.portalDeadlineNotifications(other.session)).every((item) => item.projectId !== projectId));

  // On the day: sealed once, by the system, with what was and was not done.
  const day = await db.planNaturalSeals({ today: "2028-01-01" });
  assert.deepEqual([day.sealed, day.failed], [2, []]);
  assert.equal((await db.planNaturalSeals({ today: "2028-01-02" })).sealed, 0, "a retry finds the year sealed");
  const archive = await db.portalAnnualArchive(who.session);
  assert.deepEqual(archive.seals.map((item) => [item.projectId, item.kind, item.sealedBy, item.revision]), [[projectId, "NATURAL", "系统自然封存", 1]]);
  assert.equal((await gate()).naturalSealOn, null);
  assert.deepEqual(await db.portalDeadlineNotifications(who.session), [], "the reminder goes once the year is sealed");
  await assert.rejects(db.createPortalProjectRecord(who.session, { projectId, kind: "facility", record: { name: "新厂", location: "上海" } }), { code: "P2370" });
  const { parseXlsx } = require("../evidence-xlsx.js");
  const book = parseXlsx((await db.annualSealedPackage(who.session, { sealId: archive.seals[0].id })).bytes);
  const sheet = (name) => book.sheets.find((item) => item.name === name).rows.map((row) => row.cells.map((cell) => cell.text));
  const seal = Object.fromEntries(sheet("年度封存"));
  assert.equal(seal["封存方式"], "系统自然封存");
  assert.match(seal["依据"], /2026 生产年度结束已满 12 个月.*2028-01-01/);
  assert.deepEqual([seal["输入快照"], seal["内部测算"], seal["第三方核查"]], ["未锁定", "未测算", "未开启"], "unfinished steps are not shown as done");
  assert.equal(seal["季度资料包"], "有发运的 1 个进口商季度中，0 个的最新版本已记录发出");
  assert.deepEqual(sheet("封存时范围").slice(1).map((row) => row[1]).sort(), ["一厂", "钢结构件"]);
  const audit = await query("SELECT actor_user_id, payload->>'due' AS due FROM audit_events WHERE action = 'portal.annual.seal.natural' AND payload->>'projectId' = $1", [projectId]);
  assert.deepEqual(audit, [{ actor_user_id: null, due: "2028-01-01" }]);

  // A correction is deliberate work: it ends with a person sealing again, never the system.
  await db.beginAnnualCorrection(who.session, { projectId, reason: "进口商反馈需补登一笔三月发运" });
  assert.equal((await db.planNaturalSeals({ today: "2029-01-01" })).sealed, 0);
  assert.equal((await db.portalWorkspace(who.session)).projects.find((item) => item.id === projectId).sealedAt, null);
});

test("only a natural seal may lack the steps a person's seal requires", async () => {
  const who = await enterprise("constraint");
  const seal = (kind, sealedBy) => query(
    `INSERT INTO annual_project_seals (tenant_id, project_id, revision, package_sheets, package_sha256, source_manifest, sealed_by, sealed_by_name, seal_kind)
     VALUES ($1, $2, 1, '[]', repeat('0', 64), '[]', $3, '测试', $4)`, [who.session.tenantId, who.project.id, sealedBy, kind]);
  await assert.rejects(seal("MANUAL", who.session.userId), /annual_project_seals_manual_complete/);
  await assert.rejects(seal("NATURAL", who.session.userId), /annual_project_seals_natural_by_system/);
});
