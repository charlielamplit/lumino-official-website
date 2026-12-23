const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const db = require("../db/index.js");
const suffix = crypto.randomBytes(4).toString("hex");
const password = `Customer-${suffix}-2026!`;
let customer;
let other;
let demo;

test.before(async () => {
  await db.migrate();
  customer = await db.provisionPortalAccount({
    email: `owner-${suffix}@example.com`, password, name: "客户负责人",
    tenantSlug: `customer-${suffix}`, tenantName: "测试钢铁企业",
  });
  other = await db.provisionPortalAccount({
    email: `other-${suffix}@example.com`, password, name: "另一负责人",
    tenantSlug: `other-${suffix}`, tenantName: "另一钢铁企业",
  });
  demo = await db.provisionPortalAccount({
    email: `demo-${suffix}@example.com`, password, name: "演示负责人",
    tenantSlug: `demo-${suffix}`, tenantName: "演示钢铁企业", isDemo: true,
  });
});

test.after(async () => { await db.closePool(); });

test("customer session is tenant scoped and does not pass staff authentication", async () => {
  const session = await db.authenticatePortal({ email: customer.user.email, password });
  const resolved = await db.resolvePortalSession(session.token);
  assert.equal(resolved.tenantId, customer.tenant.id);
  assert.deepEqual(resolved.roles, ["customer_admin"]);
  assert.deepEqual((await db.portalWorkspace(resolved)).projects, []);
  await assert.rejects(() => db.authenticateStaff({ email: customer.user.email, password }), { code: "TENANT_FORBIDDEN" });

  const project = await db.createPortalAnnualProject(resolved, { serviceYear: 2026, confirmedTenantName: "测试钢铁企业（修正）" });
  assert.equal(project.created, true);
  assert.equal(project.status, "SETUP_DRAFT");
  const refreshed = await db.resolvePortalSession(session.token);
  assert.equal(refreshed.tenantName, "测试钢铁企业（修正）");
  const retried = await db.createPortalAnnualProject(refreshed, { serviceYear: 2026, confirmedTenantName: "测试钢铁企业（修正）" });
  assert.equal(retried.id, project.id);
  assert.equal(retried.created, false);

  const otherSession = await db.authenticatePortal({ email: other.user.email, password });
  const otherResolved = await db.resolvePortalSession(otherSession.token);
  assert.deepEqual((await db.portalWorkspace(otherResolved)).projects, []);
  assert.equal((await db.portalWorkspace(resolved)).projects[0].id, project.id);
  const product = await db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120" } });
  const batch = await db.createPortalProductBatch(refreshed, { projectId: project.id, cnCodes: ["72085120", "72189980", "2507008080"] });
  assert.deepEqual(batch.created.map((row) => row.cnCode), ["72189980", "2507008080"]);
  assert.deepEqual(batch.skippedCodes, ["72085120"]);
  assert.equal((await db.createPortalProductBatch(refreshed, { projectId: project.id, cnCodes: ["2507008080"] })).created.length, 0);
  const facility = await db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "facility", record: { name: "上海一厂", location: "中国上海" } });
  const link = await db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id, processSummary: "本厂轧制" } });
  assert.equal(link.processSummary, "本厂轧制");
  await assert.rejects(() => db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(() => db.createPortalProjectRecord(otherResolved, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id } }), { code: "FORBIDDEN_ROLE" });
  const updatedLink = await db.updatePortalProjectRecord(refreshed, { recordId: link.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id, processSummary: "工艺路线待核对" } });
  assert.equal(updatedLink.processSummary, "工艺路线待核对");
  await assert.rejects(() => db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "material_request", record: { title: "天然气账单", assigneeEmail: "data@example.com" } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(() => db.createPortalMaterialRequest(refreshed, { projectId: project.id, facilityId: other.tenant.id, quarter: 1 }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(() => db.createPortalMaterialRequest(refreshed, { projectId: project.id, facilityId: facility.id, quarter: 5 }), { code: "VALIDATION_FAILED" });
  const material = await db.createPortalMaterialRequest(refreshed, { projectId: project.id, facilityId: facility.id, quarter: 1 });
  assert.equal(material.created, true);
  assert.equal(material.record.period, "2026-Q1");
  assert.equal(material.record.status, "DRAFT");
  assert.equal((await db.createPortalMaterialRequest(refreshed, { projectId: project.id, facilityId: facility.id, quarter: 1 })).record.id, material.record.id);
  await assert.rejects(() => db.createPortalMaterialRequest(otherResolved, { projectId: project.id, facilityId: facility.id, quarter: 1 }), { code: "RESOURCE_NOT_FOUND" });
  assert.deepEqual(new Set((await db.portalWorkspace(refreshed)).records.map((row) => row.id)), new Set([product.id, ...batch.created.map((row) => row.id), facility.id, link.id, material.record.id]));
  const unlinked = await db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "facility", record: { name: "未关联设施", location: "中国江苏" } });
  await assert.rejects(() => db.createPortalMaterialRequest(refreshed, { projectId: project.id, facilityId: unlinked.id, quarter: 1 }), { code: "VALIDATION_FAILED" });
  const changed = await db.updatePortalProjectRecord(refreshed, { recordId: product.id, kind: "product", record: { name: "热轧卷板", cnCode: "72085120" } });
  assert.equal(changed.name, "热轧卷板");
  await db.renamePortalTenant(refreshed, { tenantName: "测试钢铁企业（最终）" });
  assert.equal((await db.portalWorkspace(await db.resolvePortalSession(session.token))).tenant.name, "测试钢铁企业（最终）");
  assert.deepEqual((await db.portalWorkspace(otherResolved)).records, []);
  await assert.rejects(() => db.createPortalProjectRecord(otherResolved, { projectId: project.id, kind: "product", record: { name: "跨租户", cnCode: "72085120" } }), { code: "FORBIDDEN_ROLE" });
  await assert.rejects(() => db.createPortalProductBatch(otherResolved, { projectId: project.id, cnCodes: ["72085120"] }), { code: "FORBIDDEN_ROLE" });
  await assert.rejects(() => db.updatePortalProjectRecord(otherResolved, { recordId: product.id, kind: "product", record: { name: "跨租户", cnCode: "72085120" } }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(() => db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "product", record: { name: "错误编码", cnCode: "123" } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(() => db.createPortalProjectRecord(refreshed, { projectId: project.id, kind: "product", record: { name: "目录外编码", cnCode: "99999999" } }), { code: "VALIDATION_FAILED" });
  await assert.rejects(() => db.createPortalProductBatch(refreshed, { projectId: project.id, cnCodes: ["72085120", "99999999"] }), { code: "VALIDATION_FAILED" });

  await db.revokePortalSession(session.token);
  assert.equal(await db.resolvePortalSession(session.token), null);
});

test("demo tenant cannot create a real annual project", async () => {
  const session = await db.authenticatePortal({ email: demo.user.email, password });
  const resolved = await db.resolvePortalSession(session.token);
  assert.equal(resolved.isDemo, true);
  await assert.rejects(() => db.createPortalAnnualProject(resolved, { serviceYear: 2026, confirmedTenantName: "演示钢铁企业" }), { code: "FORBIDDEN_ROLE" });
});

test("draft product can leave the year while linked products and other tenants stay protected", async () => {
  const account = await db.provisionPortalAccount({ email: `remove-${suffix}@example.com`, password,
    name: "产品范围负责人", tenantSlug: `remove-${suffix}`, tenantName: "产品移出测试企业" });
  const owner = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password })).token);
  const outsider = await db.resolvePortalSession((await db.authenticatePortal({ email: other.user.email, password })).token);
  const project = await db.createPortalAnnualProject(owner, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const removable = await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "product",
    record: { name: "可移出钢板", cnCode: "72085120" } });
  const linked = await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "product",
    record: { name: "已关联钢板", cnCode: "72085299" } });
  const facility = await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "facility",
    record: { name: "一厂", location: "上海" } });
  await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "production_link",
    record: { productId: linked.id, facilityId: facility.id } });
  await assert.rejects(() => db.removePortalProductRecord(outsider, { recordId: removable.id }), { code: "RESOURCE_NOT_FOUND" });
  assert.equal((await db.removePortalProductRecord(owner, { recordId: linked.id })).removed, false);
  assert.equal((await db.removePortalProductRecord(owner, { recordId: removable.id })).removed, true);
  const workspace = await db.portalWorkspace(owner);
  assert.equal(workspace.records.some((item) => item.id === removable.id), false);
  assert.equal(workspace.records.some((item) => item.id === linked.id), true);
  assert.equal((await db.portalMasters(owner)).some((item) => item.kind === "product" && item.name === "可移出钢板"), false);
  const history = await db.withClient(async (client) => ({
    masters: (await client.query(`SELECT count(*)::int AS count FROM enterprise_masters m
      JOIN enterprise_master_versions v ON v.master_id = m.id
      WHERE m.tenant_id = $1 AND v.payload->>'name' = '可移出钢板'`, [owner.tenantId])).rows[0].count,
    events: (await client.query(`SELECT count(*)::int AS count FROM audit_events
      WHERE tenant_id = $1 AND entity_id = $2 AND action = 'portal.project.record.remove'`,
    [owner.tenantId, removable.id])).rows[0].count,
  }));
  assert.equal(history.masters, 1);
  assert.equal(history.events, 1);
});

test("contributor sees and handles only assigned facility material, including after reassignment", async () => {
  const account = await db.provisionPortalAccount({ email: `scope-owner-${suffix}@example.com`, password,
    name: "范围负责人", tenantSlug: `scope-${suffix}`, tenantName: "权限范围企业" });
  const ownerToken = (await db.authenticatePortal({ email: account.user.email, password })).token;
  const owner = await db.resolvePortalSession(ownerToken);
  const project = await db.createPortalAnnualProject(owner, { serviceYear: 2026, confirmedTenantName: account.tenant.name });
  const product = await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "product", record: { name: "钢板", cnCode: "72085120" } });
  const one = await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "facility", record: { name: "一厂", location: "上海" } });
  const two = await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "facility", record: { name: "二厂", location: "江苏" } });
  await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: one.id } });
  await db.createPortalProjectRecord(owner, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: two.id } });
  const first = (await db.createPortalMaterialRequest(owner, { projectId: project.id, facilityId: one.id, quarter: 1 })).record;
  const second = (await db.createPortalMaterialRequest(owner, { projectId: project.id, facilityId: two.id, quarter: 1 })).record;
  const contributor = async (label) => {
    const user = await db.provisionPortalAccount({ email: `scope-${label}-${suffix}@example.com`, password,
      name: label, tenantSlug: `scope-${label.toLowerCase()}-${suffix}`, tenantName: "单独企业" });
    await db.withClient((client) => client.query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1,$2,$3)",
      [owner.tenantId, user.user.id, ["customer_contrib"]]));
    const token = (await db.authenticatePortal({ email: user.user.email, password, tenantId: owner.tenantId })).token;
    return { token, session: await db.resolvePortalSession(token) };
  };
  const alice = await contributor("Alice");
  const bob = await contributor("Bob");
  assert.deepEqual((await db.portalWorkspace(alice.session)).records, []);
  const bytes = Buffer.from("2026-01,100\n");
  const upload = { materialRequestId: first.id, filename: "一厂账单.txt", mediaType: "text/plain; charset=utf-8",
    byteLength: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
  await assert.rejects(db.reservePortalEvidence(alice.session, upload), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.assignPortalMaterialRequest(alice.session, { materialRequestId: first.id, assigneeUserId: alice.session.userId }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.assignPortalMaterialRequest(owner, { materialRequestId: first.id, assigneeUserId: other.user.id }), { code: "RESOURCE_NOT_FOUND" });
  await db.assignPortalMaterialRequest(owner, { materialRequestId: first.id, assigneeUserId: alice.session.userId });
  const view = await db.portalWorkspace(alice.session);
  assert.deepEqual(view.records.filter((row) => row.kind === "material_request").map((row) => row.id), [first.id]);
  assert.deepEqual(view.records.filter((row) => row.kind === "facility").map((row) => row.id), [one.id]);
  assert.equal(view.records.some((row) => row.id === second.id || row.id === two.id), false);
  assert.deepEqual(view.deliveryPlans, []);
  process.env.PORTAL_AUTH_ENABLED = "1";
  const workspaceHandler = (await import(pathToFileURL(path.resolve(__dirname, "../../../api/portal-workspace.js")).href)).default;
  const reply = () => ({ statusCode: 200, body: "", status(code) { this.statusCode = code; return this; },
    setHeader() { return this; }, end(body) { this.body = body; return this; } });
  const apiView = reply();
  await workspaceHandler({ method: "GET", headers: { authorization: `Bearer ${alice.token}` }, query: {} }, apiView);
  assert.equal(apiView.statusCode, 200);
  const data = JSON.parse(apiView.body).data;
  assert.deepEqual(data.records.filter((row) => row.kind === "facility").map((row) => row.id), [one.id]);
  assert.deepEqual([data.cbam, data.quarterExportPacks, data.monitoringPlan, data.agentLog], [[], [], [], []]);
  assert.equal(data.capabilities.agentAsk, false);
  const ask = reply();
  await workspaceHandler({ method: "POST", headers: { authorization: `Bearer ${alice.token}` }, body: { operation: "ask_agent", question: "二厂数据是多少" } }, ask);
  assert.equal(ask.statusCode, 403);
  await assert.rejects(db.reservePortalEvidence(alice.session, { ...upload, materialRequestId: second.id }), { code: "RESOURCE_NOT_FOUND" });
  const file = await db.reservePortalEvidence(alice.session, upload);
  const pendingBytes = Buffer.from("2026-02,110\n");
  const pending = await db.reservePortalEvidence(alice.session, { ...upload, filename: "待完成账单.txt",
    byteLength: pendingBytes.length, sha256: crypto.createHash("sha256").update(pendingBytes).digest("hex") });
  await db.setPortalEvidenceStatus(alice.session, file.id, "STORED");
  await db.withClient((client) => client.query("UPDATE evidence_processing_jobs SET status = 'CLEAN' WHERE evidence_id = $1 AND stage = 'SCAN'", [file.id]));
  assert.equal((await db.getPortalEvidence(alice.session, file.id)).id, file.id);
  await assert.rejects(db.getPortalEvidence(bob.session, file.id), { code: "RESOURCE_NOT_FOUND" });
  await db.assignPortalMaterialRequest(owner, { materialRequestId: first.id, assigneeUserId: bob.session.userId });
  await assert.rejects(db.setPortalEvidenceStatus(alice.session, pending.id, "STORED"), { code: "RESOURCE_NOT_FOUND" });
  assert.deepEqual((await db.portalWorkspace(alice.session)).evidence, []);
  await assert.rejects(db.getPortalEvidence(alice.session, file.id), { code: "RESOURCE_NOT_FOUND" });
  assert.equal((await db.getPortalEvidence(bob.session, file.id)).id, file.id);
  assert.equal((await db.portalWorkspace(bob.session)).evidence[0].id, file.id);
  await db.assignPortalMaterialRequest(owner, { materialRequestId: first.id, assigneeUserId: null });
  await assert.rejects(db.getPortalEvidence(bob.session, file.id), { code: "RESOURCE_NOT_FOUND" });
  const ownerResponse = reply();
  await workspaceHandler({ method: "GET", headers: { authorization: `Bearer ${ownerToken}` }, query: {} }, ownerResponse);
  assert.equal(ownerResponse.statusCode, 200);
  const ownerData = JSON.parse(ownerResponse.body).data;
  const { cbamProgress } = require("../../agent/domain/cbam-progress.js");
  const ownerProgress = cbamProgress(ownerData, project.id);
  const bobResponse = reply();
  await workspaceHandler({ method: "GET", headers: { authorization: `Bearer ${bob.token}` }, query: {} }, bobResponse);
  assert.equal(bobResponse.statusCode, 200);
  const bobData = JSON.parse(bobResponse.body).data;
  const summary = bobData.enterpriseProgress.find((item) => item.projectId === project.id);
  assert.deepEqual([summary.phaseTitle, summary.nextTitle, summary.nextWho, summary.phasesDone, summary.phasesTotal],
    [ownerProgress.next.phaseTitle, ownerProgress.next.title, ownerProgress.next.who,
      ownerProgress.phases.done, ownerProgress.phases.list.length]);
  assert.deepEqual([bobData.records, bobData.evidence, bobData.cbam, bobData.scope.states, bobData.monitoringPlan],
    [[], [], [], [], []], "an unassigned contributor receives only the progress summary, not tenant project data");
});

test("Portal API rejects missing sessions and ignores forged tenant fields", async () => {
  const load = async (name) => (await import(pathToFileURL(path.resolve(__dirname, `../../../api/${name}.js`)).href)).default;
  const loginHandler = await load("portal-login");
  const workspaceHandler = await load("portal-workspace");
  const response = () => ({ statusCode: 200, body: "", status(code) { this.statusCode = code; return this; }, setHeader() { return this; }, end(body) { this.body = body; return this; } });

  delete process.env.PORTAL_AUTH_ENABLED;
  const disabled = response();
  await loginHandler({ method: "POST", headers: {}, body: { email: other.user.email, password } }, disabled);
  assert.equal(disabled.statusCode, 503);
  process.env.PORTAL_AUTH_ENABLED = "1";

  const missing = response();
  await workspaceHandler({ method: "GET", headers: {} }, missing);
  assert.equal(missing.statusCode, 401);

  const loggedIn = response();
  await loginHandler({ method: "POST", headers: {}, body: { email: other.user.email, password } }, loggedIn);
  assert.equal(loggedIn.statusCode, 200);
  const token = JSON.parse(loggedIn.body).data.token;

  const created = response();
  await workspaceHandler({ method: "POST", headers: { authorization: `Bearer ${token}` }, body: {
    serviceYear: 2027, confirmedTenantName: "另一钢铁企业", tenantId: customer.tenant.id,
  } }, created);
  assert.equal(created.statusCode, 201);
  const own = await db.portalWorkspace(await db.resolvePortalSession(token));
  assert.equal(own.tenant.id, other.tenant.id);
  assert.equal(own.projects[0].id, JSON.parse(created.body).data.project.id);
  const customerToken = (await db.authenticatePortal({ email: customer.user.email, password })).token;
  const customerProjects = (await db.portalWorkspace(await db.resolvePortalSession(customerToken))).projects;
  assert.equal(customerProjects.some((project) => project.id === own.projects[0].id), false);

  const recordCreated = response();
  await workspaceHandler({ method: "PUT", headers: { authorization: `Bearer ${token}` }, body: {
    projectId: own.projects[0].id, kind: "facility", record: { name: "江苏二厂", location: "中国江苏" }, tenantId: customer.tenant.id,
  } }, recordCreated);
  assert.equal(recordCreated.statusCode, 201);
  assert.equal((await db.portalWorkspace(await db.resolvePortalSession(token))).records[0].name, "江苏二厂");
  const forgedRead = response();
  await workspaceHandler({ method: "GET", headers: { authorization: `Bearer ${token}` }, query: { tenantId: customer.tenant.id } }, forgedRead);
  assert.equal(forgedRead.statusCode, 200);
  assert.equal(JSON.parse(forgedRead.body).data.tenant.id, other.tenant.id);
  assert.equal(JSON.parse(forgedRead.body).data.projects.some((project) => customerProjects.some((item) => item.id === project.id)), false);
  const crossTenantCreate = response();
  await workspaceHandler({ method: "PUT", headers: { authorization: `Bearer ${token}` }, body: {
    projectId: customerProjects[0].id, kind: "facility", record: { name: "越权设施", location: "中国上海" },
  } }, crossTenantCreate);
  assert.equal(crossTenantCreate.statusCode, 403);
  const crossTenantUpdate = response();
  await workspaceHandler({ method: "PATCH", headers: { authorization: `Bearer ${customerToken}` }, body: {
    operation: "update_record", recordId: JSON.parse(recordCreated.body).data.record.id,
    kind: "facility", record: { name: "越权修改", location: "中国上海" },
  } }, crossTenantUpdate);
  assert.equal(crossTenantUpdate.statusCode, 404);
  assert.equal((await db.portalWorkspace(await db.resolvePortalSession(token))).records[0].name, "江苏二厂");
  const renamed = response();
  await workspaceHandler({ method: "PATCH", headers: { authorization: `Bearer ${token}` }, body: { operation: "rename_tenant", tenantName: "另一钢铁企业（修正）" } }, renamed);
  assert.equal(renamed.statusCode, 200);
  assert.equal((await db.portalWorkspace(await db.resolvePortalSession(token))).tenant.name, "另一钢铁企业（修正）");

  const ownSession = await db.resolvePortalSession(token);
  const ownProduct = await db.createPortalProjectRecord(ownSession, { projectId: own.projects[0].id, kind: "product", record: { name: "热轧钢板", cnCode: "72085120" } });
  const ownFacilityId = JSON.parse(recordCreated.body).data.record.id;
  await db.createPortalProjectRecord(ownSession, { projectId: own.projects[0].id, kind: "production_link", record: { productId: ownProduct.id, facilityId: ownFacilityId } });
  const materialCreated = response();
  await workspaceHandler({ method: "PUT", headers: { authorization: `Bearer ${token}` }, body: {
    operation: "create_material_request", projectId: own.projects[0].id,
    facilityId: ownFacilityId, quarter: 2, tenantId: customer.tenant.id,
  } }, materialCreated);
  assert.equal(materialCreated.statusCode, 201);
  assert.equal(JSON.parse(materialCreated.body).data.record.period, "2027-Q2");
  const materialRetried = response();
  await workspaceHandler({ method: "PUT", headers: { authorization: `Bearer ${token}` }, body: {
    operation: "create_material_request", projectId: own.projects[0].id, facilityId: ownFacilityId, quarter: 2,
  } }, materialRetried);
  assert.equal(materialRetried.statusCode, 200);
  assert.equal(JSON.parse(materialRetried.body).data.record.id, JSON.parse(materialCreated.body).data.record.id);
  const deadline = response();
  await workspaceHandler({ method: "PATCH", headers: { authorization: `Bearer ${token}` }, body: {
    operation: "set_deadline", projectId: own.projects[0].id, kind: "material",
    targetId: JSON.parse(materialCreated.body).data.record.id, dueDate: "2027-10-31",
  } }, deadline);
  assert.equal(deadline.statusCode, 200);
  assert.equal((await db.portalWorkspace(ownSession)).records.find((row) => row.id === JSON.parse(materialCreated.body).data.record.id).dueDate, "2027-10-31");
  assert.equal((await db.portalWorkspace(await db.resolvePortalSession(customerToken))).records.some((row) => row.id === JSON.parse(materialCreated.body).data.record.id), false);

  const revoked = response();
  await workspaceHandler({ method: "DELETE", headers: { authorization: `Bearer ${token}` } }, revoked);
  assert.equal(revoked.statusCode, 200);
  const after = response();
  await workspaceHandler({ method: "GET", headers: { authorization: `Bearer ${token}` } }, after);
  assert.equal(after.statusCode, 401);
});

test("customer authentication is rate limited and archived membership invalidates sessions", async () => {
  const email = other.user.email;
  // Each wrong try says how many are left; the fifth locks for 15 minutes and says so.
  for (let index = 0; index < 4; index += 1) {
    await assert.rejects(() => db.authenticatePortal({ email, password: "wrong-password" }),
      (error) => error.code === "AUTH_INVALID" && error.fieldErrors[0].code === `ATTEMPTS_LEFT_${4 - index}`);
  }
  await assert.rejects(() => db.authenticatePortal({ email, password: "wrong-password" }), { code: "RATE_LIMITED" });
  await assert.rejects(() => db.authenticatePortal({ email, password }), { code: "RATE_LIMITED" });
  // The same count for an address with no account: nothing tells whether it exists.
  const nobody = `nobody-${Date.now()}@example.com`;
  await assert.rejects(() => db.authenticatePortal({ email: nobody, password: "x-123456789" }), (error) => error.fieldErrors[0].code === "ATTEMPTS_LEFT_4");
  const session = await db.authenticatePortal({ email: customer.user.email, password });
  await db.withClient((client) => client.query(
    `UPDATE tenant_memberships SET is_active = false WHERE tenant_id = $1 AND user_id = $2`,
    [customer.tenant.id, customer.user.id],
  ));
  assert.equal(await db.resolvePortalSession(session.token), null);
});

test("an account in several enterprises chooses one after its password is checked", async () => {
  const member = await db.provisionPortalAccount({ email: `multi-${suffix}@example.com`, password, name: "两家顾问", tenantSlug: `multi-${suffix}`, tenantName: "第一家企业" });
  await db.withClient((client) => client.query("INSERT INTO tenant_memberships (tenant_id, user_id, roles) VALUES ($1, $2, $3)", [other.tenant.id, member.user.id, ["customer_contrib"]]));
  // A wrong password says nothing about the enterprises.
  await assert.rejects(db.authenticatePortal({ email: member.user.email, password: "wrong-password-1" }), { code: "AUTH_INVALID" });
  const choice = await db.authenticatePortal({ email: member.user.email, password });
  assert.equal(choice.token, undefined);
  assert.deepEqual(choice.tenants.map((item) => item.id).sort(), [member.tenant.id, other.tenant.id].sort());
  const session = await db.resolvePortalSession((await db.authenticatePortal({ email: member.user.email, password, tenantId: other.tenant.id })).token);
  assert.deepEqual([session.tenantId, session.roles], [other.tenant.id, ["customer_contrib"]]);
  // An enterprise the account is not in is refused like a wrong password.
  await assert.rejects(db.authenticatePortal({ email: member.user.email, password, tenantId: demo.tenant.id }), { code: "AUTH_INVALID" });
  // Choosing does not count as a failed attempt.
  for (let i = 0; i < 5; i++) await db.authenticatePortal({ email: member.user.email, password });
  assert.ok((await db.authenticatePortal({ email: member.user.email, password, tenantId: member.tenant.id })).token);
});

test("a session in use moves on, but not past seven days from signing in", async () => {
  const account = await db.provisionPortalAccount({ email: `slide-${suffix}@example.com`, password, name: "顺延", tenantSlug: `slide-${suffix}`, tenantName: "顺延测试企业" });
  const { token } = await db.authenticatePortal({ email: account.user.email, password });
  const hash = require("node:crypto").createHash("sha256").update(token).digest("hex");
  const at = async () => (await db.withClient((client) => client.query("SELECT expires_at, created_at FROM portal_sessions WHERE token_hash = $1", [hash]))).rows[0];
  // Two hours left: using it moves the end to 12 hours from now.
  await db.withClient((client) => client.query("UPDATE portal_sessions SET expires_at = now() + interval '2 hours' WHERE token_hash = $1", [hash]));
  assert.ok(await db.resolvePortalSession(token));
  assert.ok(new Date((await at()).expires_at).getTime() - Date.now() > 11.9 * 3600 * 1000);
  // Signed in almost 7 days ago: it ends at 7 days, however much it is used.
  await db.withClient((client) => client.query("UPDATE portal_sessions SET created_at = now() - interval '6 days 23 hours', expires_at = now() + interval '1 hour' WHERE token_hash = $1", [hash]));
  assert.ok(await db.resolvePortalSession(token));
  const row = await at();
  assert.ok(Math.abs(new Date(row.expires_at).getTime() - (new Date(row.created_at).getTime() + 7 * 86400 * 1000)) < 1000);
  await db.withClient((client) => client.query("UPDATE portal_sessions SET created_at = now() - interval '8 days', expires_at = now() - interval '1 minute' WHERE token_hash = $1", [hash]));
  assert.equal(await db.resolvePortalSession(token), null);
});
