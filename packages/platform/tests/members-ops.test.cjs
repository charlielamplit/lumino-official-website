const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const db = require("../db/index.js");
const suffix = crypto.randomBytes(4).toString("hex");
const password = `Members-${suffix}-2026!`;
const staffPassword = `Staff-${suffix}-2026!`;
let admin;
let session;
const login = async (email, pass = password, tenantId = null) => db.resolvePortalSession((await db.authenticatePortal({ email, password: pass, tenantId })).token);

test.before(async () => {
  await db.migrate();
  admin = await db.provisionPortalAccount({ email: `admin-${suffix}@example.com`, password, name: "管理员", tenantSlug: `members-${suffix}`, tenantName: `成员测试企业${suffix}` });
  session = await login(admin.user.email);
  const saved = process.env.STAFF_USERS;
  process.env.STAFF_USERS = [`ops-${suffix}@lumino.tech:${staffPassword}:ops:林晓`, `boss-${suffix}@lumino.tech:${staffPassword}:admin:周总`,
    `exa-${suffix}@lumino.tech:${staffPassword}:expert:王晨`, `exb-${suffix}@lumino.tech:${staffPassword}:expert:李诺`,
    `reviewer-${suffix}@lumino.tech:${staffPassword}:reviewer:复核员`, `sales-${suffix}@lumino.tech:${staffPassword}:sales:赵敏`].join(",");
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
});
test.after(async () => { await db.closePool(); });

const staff = async (email) => (await db.authenticateStaff({ email, password: staffPassword })).token;

test("customer deadlines are tenant-scoped, audited, and shown in operations SLA", async () => {
  const today = (await db.withClient((client) => client.query("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS day"))).rows[0].day;
  const year = Number(today.slice(0, 4));
  const account = await db.provisionPortalAccount({ email: `deadline-${suffix}@example.com`, password,
    name: "期限负责人", tenantSlug: `deadline-${suffix}`, tenantName: `期限测试企业${suffix}` });
  const actor = await login(account.user.email);
  const project = await db.createPortalAnnualProject(actor, { serviceYear: year, confirmedTenantName: account.tenant.name });
  const product = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "product", record: { name: "钢板", cnCode: "72085120" } });
  const facility = await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "facility", record: { name: "上海工厂", location: "上海" } });
  await db.createPortalProjectRecord(actor, { projectId: project.id, kind: "production_link", record: { productId: product.id, facilityId: facility.id } });
  const request = (await db.createPortalMaterialRequest(actor, { projectId: project.id, facilityId: facility.id, quarter: 1 })).record;
  const importer = await db.addImporter(actor, { projectId: project.id, name: "Example Importer GmbH" });
  const slot = (await db.portalWorkspace(actor)).deliveryPlans.find((item) => item.importerId === importer.id && item.quarter === 1);
  await assert.rejects(db.setPortalDeadline(session, { projectId: project.id, kind: "material", targetId: request.id, dueDate: today }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.setPortalDeadline(actor, { projectId: project.id, kind: "material", targetId: request.id, dueDate: `${year}-02-30` }), { code: "VALIDATION_FAILED" });
  await db.setPortalDeadline(actor, { projectId: project.id, kind: "material", targetId: request.id, dueDate: today });
  await db.setPortalDeadline(actor, { projectId: project.id, kind: "quarter_pack", targetId: slot.packageId, dueDate: today });
  const workspace = await db.portalWorkspace(actor);
  assert.equal(workspace.records.find((item) => item.id === request.id).dueDate, today);
  assert.equal(workspace.deliveryPlans.find((item) => item.packageId === slot.packageId).dueDate, today);
  const ops = await db.resolveOpsSession(await staff(`ops-${suffix}@lumino.tech`));
  const status = (await db.listCustomers(ops)).customers.find((item) => item.tenantId === actor.tenantId).projects[0].deadlines;
  assert.deepEqual(status, { overdueMaterials: 0, soonMaterials: 1, overduePacks: 0, soonPacks: 1 });
  const blockers = (await db.listCustomers(ops)).customers.find((item) => item.tenantId === actor.tenantId).projects[0].blockers;
  assert.deepEqual(blockers.map((item) => [item.kind, item.dueDate, item.ownerName]).sort(),
    [["material", today, "期限负责人"], ["quarter_pack", today, "期限负责人"]]);
  assert.ok(blockers.every((item) => item.blocks && item.nextAction));
  assert.equal(db.stageFor(today, today), "DUE");
  assert.equal(db.stageFor("2026-01-08", "2026-01-01"), "SOON");
  assert.equal(db.stageFor("2026-01-01", "2026-01-09"), "OVERDUE_1");
  assert.equal((await db.planDeadlineNotifications({ today })).created, 2);
  assert.equal((await db.planDeadlineNotifications({ today })).created, 0, "an hourly worker retry cannot duplicate reminders");
  const notices = await db.portalDeadlineNotifications(actor);
  assert.deepEqual(notices.map((item) => item.kind).sort(), ["material", "quarter_pack"]);
  assert.deepEqual(await db.portalDeadlineNotifications(session), [], "another tenant cannot read the reminders");
  await assert.rejects(db.readPortalDeadlineNotification(session, { id: notices[0].id }), { code: "RESOURCE_NOT_FOUND" });
  await db.readPortalDeadlineNotification(actor, { id: notices[0].id });
  assert.equal((await db.portalDeadlineNotifications(actor)).length, 1);
  const contributorEmail = `deadline-contrib-${suffix}@example.com`;
  const invited = await db.inviteMember(actor, { email: contributorEmail, name: "资料责任人", role: "customer_contrib" });
  await db.completeAccountSetup({ token: invited.link.token, password: "DeadlineContrib-2026!" });
  const contributor = await login(contributorEmail, "DeadlineContrib-2026!");
  await db.assignPortalMaterialRequest(actor, { materialRequestId: request.id, assigneeUserId: invited.userId });
  assert.equal((await db.planDeadlineNotifications({ today })).created, 1, "new assignee receives this deadline");
  assert.deepEqual((await db.portalDeadlineNotifications(contributor)).map((item) => item.kind), ["material"]);
  assert.ok((await db.portalDeadlineNotifications(actor)).every((item) => item.kind !== "material"), "the prior owner no longer sees the reassigned task");
  assert.equal((await db.setPortalDeadline(actor, { projectId: project.id, kind: "material", targetId: request.id, dueDate: today })).changed, false);
  const yesterday = (await db.withClient((client) => client.query("SELECT ((now() AT TIME ZONE 'Asia/Shanghai')::date - 1)::text AS day"))).rows[0].day;
  if (yesterday.startsWith(`${year}-`)) {
    await db.setPortalDeadline(actor, { projectId: project.id, kind: "material", targetId: request.id, dueDate: yesterday });
    await db.setPortalDeadline(actor, { projectId: project.id, kind: "quarter_pack", targetId: slot.packageId, dueDate: yesterday });
    const late = (await db.listCustomers(ops)).customers.find((item) => item.tenantId === actor.tenantId).projects[0].deadlines;
    assert.deepEqual(late, { overdueMaterials: 1, soonMaterials: 0, overduePacks: 1, soonPacks: 0 });
    assert.deepEqual(await db.portalDeadlineNotifications(actor), [], "deadline changes hide reminders for the old date");
    assert.equal((await db.planDeadlineNotifications({ today })).created, 2, "a new due-date version receives fresh reminders");
  }
  const bytes = Buffer.from("deadline fixture");
  const evidence = await db.reservePortalEvidence(actor, { materialRequestId: request.id, filename: "deadline.txt",
    mediaType: "text/plain; charset=utf-8", byteLength: bytes.length,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"), declaredDocumentType: "ENERGY_INVOICE" });
  await db.setPortalEvidenceStatus(actor, evidence.id, "STORED");
  const scan = (await db.withClient((client) => client.query(
    `UPDATE evidence_processing_jobs SET status = 'RUNNING', attempts = attempts + 1,
       lease_until = now() + interval '10 minutes' WHERE evidence_id = $1 AND stage = 'SCAN'
       RETURNING id, attempts`, [evidence.id],
  ))).rows[0];
  await db.finishEvidenceScanJob({ jobId: scan.id, attempt: scan.attempts, status: "CLEAN" });
  await db.addExportShipment(actor, { projectId: project.id, importerId: importer.id, productId: product.id,
    shippedOn: `${year}-01-01`, quantityT: "1.000", sourceRef: `DEADLINE-${suffix}` });
  await db.createQuarterExportPack(actor, { projectId: project.id, importerId: importer.id, quarter: 1 });
  const finished = (await db.listCustomers(ops)).customers.find((item) => item.tenantId === actor.tenantId).projects[0].deadlines;
  assert.deepEqual(finished, { overdueMaterials: 0, soonMaterials: 0, overduePacks: 0, soonPacks: 0 });
  assert.deepEqual((await db.listCustomers(ops)).customers.find((item) => item.tenantId === actor.tenantId).projects[0].blockers, []);
  assert.deepEqual(await db.portalDeadlineNotifications(actor), [], "completed work hides pending reminders");
  assert.deepEqual(await db.portalDeadlineNotifications(contributor), [], "completed work disappears for the assignee");
  await db.setPortalDeadline(actor, { projectId: project.id, kind: "material", targetId: request.id, dueDate: null });
  await db.setPortalDeadline(actor, { projectId: project.id, kind: "quarter_pack", targetId: slot.packageId, dueDate: null });
  assert.equal((await db.listCustomers(ops)).customers.find((item) => item.tenantId === actor.tenantId).projects[0].deadlines.soonPacks, 0);
  assert.equal((await db.portalWorkspace(actor)).records.find((item) => item.id === request.id).dueDate, undefined);
});

test("one importer creates four tenant-scoped quarterly plans exactly once", async () => {
  const project = await db.createPortalAnnualProject(session, { serviceYear: 2026, confirmedTenantName: admin.tenant.name });
  const first = await db.addImporter(session, { projectId: project.id, name: " NordWerk  GmbH " });
  assert.equal(first.created, true);
  assert.deepEqual(await db.addImporter(session, { projectId: project.id, name: "nordwerk gmbh" }), { id: first.id, created: false });
  const plans = (await db.portalWorkspace(session)).deliveryPlans;
  assert.deepEqual(plans.map((item) => item.quarter), [1, 2, 3, 4]);
  assert.ok(plans.every((item) => item.projectId === project.id && item.importerId === first.id && item.importer === "NordWerk GmbH"));
  const other = await db.provisionPortalAccount({ email: `other-${suffix}@example.com`, password, name: "另一企业", tenantSlug: `other-${suffix}`, tenantName: "另一企业" });
  const otherSession = await login(other.user.email);
  assert.deepEqual((await db.portalWorkspace(otherSession)).deliveryPlans, []);
  await assert.rejects(db.addImporter(otherSession, { projectId: project.id, name: "Other Importer BV" }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.addImporter(session, { projectId: project.id, name: "x" }), { code: "VALIDATION_FAILED" });

  const product = await db.createPortalProjectRecord(session, { projectId: project.id, kind: "product", record: { name: "钢结构件", cnCode: "73089098" } });
  const shipment = { projectId: project.id, productId: product.id, importerId: first.id,
    shippedOn: "2026-06-12", quantityT: "12.500", sourceRef: "EXP-2026-004" };
  const added = await db.addExportShipment(session, shipment);
  let ledger = (await db.portalWorkspace(session)).exportShipments;
  assert.deepEqual(ledger.filter((row) => row.id === added.id).map((row) => [row.quarter, row.quantityT, row.importer, row.cnCode, row.voidedAt]),
    [[2, "12.500", "NordWerk GmbH", "73089098", null]]);
  assert.deepEqual((await db.portalWorkspace(session)).deliveryPlans.filter((row) => row.importerId === first.id).map((row) => row.declaredQuantityT),
    ["0", "12.500", "0", "0"]);
  assert.deepEqual((await db.portalWorkspace(otherSession)).exportShipments, []);
  await assert.rejects(db.addExportShipment(session, shipment), { code: "CONFLICT" });
  await assert.rejects(db.addExportShipment(otherSession, shipment), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.addExportShipment(session, { ...shipment, shippedOn: "2025-06-12" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.addExportShipment(session, { ...shipment, quantityT: "0" }), { code: "VALIDATION_FAILED" });
  const viewerEmail = `ship-viewer-${suffix}@example.com`;
  const invited = await db.inviteMember(session, { email: viewerEmail, name: "发运查看者", role: "customer_approver" });
  await db.completeAccountSetup({ token: invited.link.token, password: "ShipmentViewer-2026!" });
  const viewer = await login(viewerEmail, "ShipmentViewer-2026!");
  assert.equal((await db.portalWorkspace(viewer)).exportShipments.length, 1);
  await assert.rejects(db.addExportShipment(viewer, { ...shipment, sourceRef: "EXP-2026-005" }), { code: "RESOURCE_NOT_FOUND" });
  await assert.rejects(db.voidExportShipment(viewer, { shipmentId: added.id, reason: "无权作废" }), { code: "RESOURCE_NOT_FOUND" });
  await db.voidExportShipment(session, { shipmentId: added.id, reason: "单据编号填错" });
  ledger = (await db.portalWorkspace(session)).exportShipments;
  assert.ok(ledger.find((row) => row.id === added.id).voidedAt);
  assert.deepEqual([ledger.find((row) => row.id === added.id).voidReason, ledger.find((row) => row.id === added.id).voidedBy], ["单据编号填错", "管理员"]);
  assert.equal((await db.portalWorkspace(session)).deliveryPlans.find((row) => row.importerId === first.id && row.quarter === 2).declaredQuantityT, "0");
  assert.ok((await db.addExportShipment(session, shipment)).id !== added.id, "作废后可重新登记，同时保留旧记录");
});

test("an administrator invites a member who sets a password through a one-time link", async () => {
  const email = `contrib-${suffix}@example.com`;
  const invited = await db.inviteMember(session, { email, name: "资料员小王", role: "customer_contrib" });
  assert.ok(invited.link.token);
  await assert.rejects(db.inviteMember(session, { email, name: "资料员小王", role: "customer_contrib" }), { code: "CONFLICT" });
  await assert.rejects(db.inviteMember(session, { email: "x@example.com", name: "x", role: "expert" }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.inviteMember(session, { email: `exa-${suffix}@lumino.tech`, name: "x", role: "customer_contrib" }), { code: "VALIDATION_FAILED" });
  // Not yet able to sign in; the list says the invitation is pending.
  await assert.rejects(db.authenticatePortal({ email, password: "anything-123" }), { code: "AUTH_INVALID" });
  const listed = (await db.listMembers(session)).find((row) => row.email === email);
  assert.equal(listed.pending, true);
  assert.ok(listed.linkExpiresAt);

  assert.deepEqual(await db.peekSetupLink({ token: invited.link.token }), { email, tenantName: `成员测试企业${suffix}`, purpose: "INVITE" });
  await assert.rejects(db.completeAccountSetup({ token: invited.link.token, password: "short1" }), { code: "VALIDATION_FAILED" });
  await db.completeAccountSetup({ token: invited.link.token, password: "NewPassword-2026" });
  await assert.rejects(db.completeAccountSetup({ token: invited.link.token, password: "NewPassword-2027" }), { code: "RESOURCE_NOT_FOUND" }, "a link works once");
  const member = await login(email, "NewPassword-2026");
  assert.deepEqual(member.roles, ["customer_contrib"]);
  // Members do not manage members.
  await assert.rejects(db.listMembers(member), { code: "CAPABILITY_FORBIDDEN" });
  await assert.rejects(db.inviteMember(member, { email: `x-${suffix}@example.com`, name: "x", role: "customer_contrib" }), { code: "CAPABILITY_FORBIDDEN" });
});

test("a forgotten password is reset through a new link, which ends old sessions; disabling locks the member out", async () => {
  const email = `approver-${suffix}@example.com`;
  const first = await db.inviteMember(session, { email, name: "审批人", role: "customer_approver" });
  const second = await db.reissueMemberLink(session, { userId: first.userId });
  await assert.rejects(db.peekSetupLink({ token: first.link.token }), { code: "RESOURCE_NOT_FOUND" }, "a newer link replaces the old");
  await db.completeAccountSetup({ token: second.link.token, password: "Approver-2026" });
  const raw = (await db.authenticatePortal({ email, password: "Approver-2026" })).token;
  const reset = await db.reissueMemberLink(session, { userId: first.userId });
  assert.equal((await db.peekSetupLink({ token: reset.link.token })).purpose, "RESET");
  await db.completeAccountSetup({ token: reset.link.token, password: "Approver-2027" });
  assert.equal(await db.resolvePortalSession(raw), null, "the old session ended");
  await assert.rejects(db.authenticatePortal({ email, password: "Approver-2026" }), { code: "AUTH_INVALID" });
  const raw2 = (await db.authenticatePortal({ email, password: "Approver-2027" })).token;

  await assert.rejects(db.setMemberActive(session, { userId: session.userId, active: false }), { code: "VALIDATION_FAILED" });
  await db.setMemberActive(session, { userId: first.userId, active: false });
  assert.equal(await db.resolvePortalSession(raw2), null);
  await assert.rejects(db.authenticatePortal({ email, password: "Approver-2027" }), { code: "AUTH_INVALID" });
  await assert.rejects(db.reissueMemberLink(session, { userId: first.userId }), { code: "VALIDATION_FAILED" });
  await db.setMemberActive(session, { userId: first.userId, active: true });
  assert.ok(await login(email, "Approver-2027"));
});

test("operations open a customer, see where each project stands, and assign, change or revoke the expert", async () => {
  assert.equal(await db.resolveOpsSession(await staff(`exa-${suffix}@lumino.tech`)), null, "experts are not operations");
  assert.equal(await db.resolveOpsSession(await staff(`sales-${suffix}@lumino.tech`)), null);
  const ops = await db.resolveOpsSession(await staff(`ops-${suffix}@lumino.tech`));
  const created = await db.createCustomer(ops, { tenantName: `新客户${suffix}`, adminEmail: `new-${suffix}@example.com`, adminName: "新管理员" });
  await assert.rejects(db.createCustomer(ops, { tenantName: `新客户${suffix}`, adminEmail: `n2-${suffix}@example.com`, adminName: "x" }), { code: "CONFLICT" });
  assert.equal((await db.peekSetupLink({ token: created.link.token })).purpose, "ONBOARD");
  await db.completeAccountSetup({ token: created.link.token, password: "Onboard-2026x" });
  const customer = await login(`new-${suffix}@example.com`, "Onboard-2026x");
  assert.deepEqual(customer.roles, ["customer_admin"]);
  const project = await db.createPortalAnnualProject(customer, { serviceYear: 2026, confirmedTenantName: `新客户${suffix}` });

  let view = await db.listCustomers(ops);
  const row = () => view.customers.find((item) => item.tenantId === created.tenantId);
  assert.equal(row().projects[0].stage, "SCOPE");
  assert.equal(row().projects[0].stageId, "03");
  assert.ok(!view.customers.some((item) => /Lumino/.test(item.name)), "the staff tenant is not a customer");
  const [a, b] = ["exa", "exb"].map((who) => view.experts.find((item) => item.email === `${who}-${suffix}@lumino.tech`).userId);

  await db.setProjectExpert(ops, { projectId: project.id, expertUserId: a });
  view = await db.listCustomers(ops);
  assert.deepEqual(row().projects[0].experts.map((item) => item.userId), [a]);
  const reviewerId = view.reviewers.find((item) => item.email === `reviewer-${suffix}@lumino.tech`).userId;
  await db.setProjectReviewer(ops, { projectId: project.id, reviewerUserId: reviewerId });
  view = await db.listCustomers(ops);
  assert.deepEqual(row().projects[0].reviewers.map((item) => item.userId), [reviewerId]);
  const reviewer = await db.resolveExpertSession(await staff(`reviewer-${suffix}@lumino.tech`));
  assert.deepEqual((await db.listExpertProjects(reviewer)).map((item) => item.assignmentRole), ["REVIEWER"]);
  await assert.rejects(db.setProjectReviewer(ops, { projectId: project.id, reviewerUserId: a }), { code: "VALIDATION_FAILED" });
  const expertA = await db.resolveExpertSession(await staff(`exa-${suffix}@lumino.tech`));
  assert.equal((await db.listExpertProjects(expertA)).length, 1);
  await db.setProjectExpert(ops, { projectId: project.id, expertUserId: b });
  view = await db.listCustomers(ops);
  assert.deepEqual(row().projects[0].experts.map((item) => item.userId), [b], "changing the expert replaces the old one");
  assert.equal((await db.listExpertProjects(expertA)).length, 0);
  await db.setProjectExpert(ops, { projectId: project.id, expertUserId: null });
  view = await db.listCustomers(ops);
  assert.deepEqual(row().projects[0].experts, []);

  // Only an administrator disables a staff account; the expert is then signed out.
  await assert.rejects(db.setExpertActive(ops, { userId: a, active: false }), { code: "CAPABILITY_FORBIDDEN" });
  const boss = await db.resolveOpsSession(await staff(`boss-${suffix}@lumino.tech`));
  const expertToken = await staff(`exa-${suffix}@lumino.tech`);
  await db.setExpertActive(boss, { userId: a, active: false });
  assert.equal(await db.resolveExpertSession(expertToken), null);
  await assert.rejects(db.setProjectExpert(ops, { projectId: project.id, expertUserId: a }), { code: "VALIDATION_FAILED" });
  await db.setExpertActive(boss, { userId: a, active: true });

  // A lost first link is reissued.
  const again = await db.reissueAdminLink(ops, { tenantId: created.tenantId, userId: created.userId });
  assert.equal((await db.peekSetupLink({ token: again.link.token })).purpose, "RESET");
});

test("a customer opened from a lead marks the lead converted and starts from its trial", async () => {
  const ops = await db.resolveOpsSession(await staff(`ops-${suffix}@lumino.tech`));
  const lead = (await db.createLead({ company: `线索企业${suffix}`, name: "吕经理", email: `lead-${suffix}@example.com`, phone: "13800001111", note: "申请开通 CBAM",
    consent: true, source: "calculator-portal", services: ["cbam"], context: { cnCode: "72104900", quantity: 1200, year: 2026 }, isDemo: false }, { tenantId: ops.tenantId || ops.activeTenantId })).lead;
  await assert.rejects(db.createCustomer(ops, { tenantName: `线索企业${suffix}`, adminEmail: `lead-${suffix}@example.com`, adminName: "吕经理", leadId: "LM-00000000-9999" }), { code: "RESOURCE_NOT_FOUND" });
  const created = await db.createCustomer(ops, { tenantName: `线索企业${suffix}`, adminEmail: `lead-${suffix}@example.com`, adminName: "吕经理", leadId: lead.id });
  const [row] = (await db.withClient((client) => client.query("SELECT status, converted_tenant_id, notes FROM leads WHERE public_id = $1", [lead.id]))).rows;
  assert.deepEqual([row.status, row.converted_tenant_id], ["converted", created.tenantId]);
  assert.match(row.notes.at(-1).text, /已开通为客户/);
  // Not twice; and the customer list says where it came from.
  await assert.rejects(db.createCustomer(ops, { tenantName: `另一家${suffix}`, adminEmail: `x-${suffix}@example.com`, adminName: "x", leadId: lead.id }), { code: "CONFLICT" });
  assert.equal((await db.listCustomers(ops)).customers.find((item) => item.tenantId === created.tenantId).leadId, lead.id);
  // The administrator's workspace carries the trial's CN code to preselect.
  await db.completeAccountSetup({ token: created.link.token, password: "LeadAdmin-2026" });
  const admin = await login(`lead-${suffix}@example.com`, "LeadAdmin-2026");
  assert.deepEqual((await db.portalWorkspace(admin)).origin, { leadId: lead.id, cnCode: "72104900", quantity: 1200, year: 2026 });
});

test("operations see what the advisor brought in, as counts", async () => {
  const ops = await db.resolveOpsSession(await staff(`ops-${suffix}@lumino.tech`));
  const before = await db.advisorSummary(ops);
  await db.withClient((client) => client.query(
    `INSERT INTO advisor_events (kind, topic_id, cta_type, ok, model_failed) VALUES ('request', NULL, NULL, true, false), ('request', NULL, NULL, false, true),
       ('client', 'cbam_scope', NULL, true, false), ('cta', NULL, 'contact', true, false)`,
  ));
  const lead = (await db.createLead({ company: `顾问企业${suffix}`, name: "韩", email: `adv-${suffix}@example.com`, note: "问答顾问来的", consent: true,
    source: `advisor:cbam_scope:abc${suffix}`, isDemo: false }, { tenantId: ops.tenantId || ops.activeTenantId })).lead;
  await db.createCustomer(ops, { tenantName: `顾问企业${suffix}`, adminEmail: `adv-${suffix}@example.com`, adminName: "韩", leadId: lead.id });
  const after = await db.advisorSummary(ops);
  // Other test files run at the same time and may record advisor events too: at least ours.
  assert.ok(after.last7.questions - before.last7.questions >= 2);
  assert.ok(after.last7.contact_clicks - before.last7.contact_clicks >= 1);
  assert.ok(after.last7.failures - before.last7.failures >= 1);
  assert.deepEqual([after.last30.leads - before.last30.leads, after.last30.converted - before.last30.converted], [1, 1]);
  assert.ok(after.topics.some((item) => item.topicId === "cbam_scope"));
  assert.equal(after.recording, true);
});

test("the Lumino administrator manages staff accounts: create, roles, disable, links", async () => {
  const boss = await db.resolveOpsSession(await staff(`boss-${suffix}@lumino.tech`));
  const ops = await db.resolveOpsSession(await staff(`ops-${suffix}@lumino.tech`));
  await assert.rejects(db.listStaff(ops), { code: "CAPABILITY_FORBIDDEN" }, "operations staff do not manage accounts");
  await assert.rejects(db.createStaff(ops, { email: `x-${suffix}@lumino.tech`, name: "x", roles: ["ops"] }), { code: "CAPABILITY_FORBIDDEN" });
  assert.ok((await db.listStaff(boss)).some((row) => row.email === `exa-${suffix}@lumino.tech` && row.roles.includes("expert")));

  // A new colleague with two roles sets a password through the link, then signs in as staff.
  const email = `new-${suffix}@lumino.tech`;
  const made = await db.createStaff(boss, { email, name: "新同事", roles: ["expert", "ops"] });
  await assert.rejects(db.createStaff(boss, { email, name: "新同事", roles: ["ops"] }), { code: "CONFLICT" });
  await assert.rejects(db.createStaff(boss, { email: admin.user.email, name: "x", roles: ["ops"] }), { code: "VALIDATION_FAILED" }, "a customer email is not a staff account");
  await assert.rejects(db.createStaff(boss, { email: `y-${suffix}@lumino.tech`, name: "y", roles: ["customer_admin"] }), { code: "VALIDATION_FAILED" });
  const done = await db.completeAccountSetup({ token: made.link.token, password: "Colleague-2026" });
  assert.equal(done.staff, true);
  const signed = await db.authenticateStaff({ email, password: "Colleague-2026" });
  assert.deepEqual(signed.user.roles, ["ops", "expert"]);
  assert.ok(await db.resolveExpertSession(signed.token), "the expert role works");
  assert.ok(await db.resolveOpsSession(signed.token), "and so does the ops role");

  // Taking a role away ends the open session; nobody removes their own admin role or disables themselves.
  await db.setStaffRoles(boss, { userId: made.userId, roles: ["ops"] });
  assert.equal(await db.resolveExpertSession(signed.token), null);
  await assert.rejects(db.setStaffRoles(boss, { userId: boss.userId, roles: ["ops"] }), { code: "VALIDATION_FAILED" });
  await assert.rejects(db.setStaffActive(boss, { userId: boss.userId, active: false }), { code: "VALIDATION_FAILED" });

  // Disabled: cannot sign in and gets no link; restored: a reset link replaces the password.
  await db.setStaffActive(boss, { userId: made.userId, active: false });
  await assert.rejects(db.authenticateStaff({ email, password: "Colleague-2026" }));
  await assert.rejects(db.reissueStaffLink(boss, { userId: made.userId }), { code: "VALIDATION_FAILED" });
  await db.setStaffActive(boss, { userId: made.userId, active: true });
  const reset = await db.reissueStaffLink(boss, { userId: made.userId });
  await db.completeAccountSetup({ token: reset.link.token, password: "Colleague-2027" });
  assert.ok((await db.authenticateStaff({ email, password: "Colleague-2027" })).token);
  // A reviewer-only colleague is staff too: the link answers as staff, not as a customer sign-in.
  const reviewer = await db.createStaff(boss, { email: `rev-${suffix}@lumino.tech`, name: "复核同事", roles: ["reviewer"] });
  assert.equal((await db.completeAccountSetup({ token: reviewer.link.token, password: "Reviewer-2026" })).staff, true);
  assert.ok((await db.authenticateStaff({ email: `rev-${suffix}@lumino.tech`, password: "Reviewer-2026" })).token);
  const actions = (await db.withClient((client) => client.query("SELECT action FROM audit_events WHERE entity_id = $1 ORDER BY created_at", [made.userId]))).rows.map((row) => row.action);
  for (const action of ["admin.staff.create", "admin.staff.roles", "admin.staff.disable", "admin.staff.enable", "admin.staff.link"]) assert.ok(actions.includes(action), action);
});

test("the administrator suspends an enterprise, switches its Agent, and replaces its administrator", async () => {
  const boss = await db.resolveOpsSession(await staff(`boss-${suffix}@lumino.tech`));
  const ops = await db.resolveOpsSession(await staff(`ops-${suffix}@lumino.tech`));
  const owner = await db.provisionPortalAccount({ email: `ten-${suffix}@example.com`, password, name: "原管理员", tenantSlug: `ten-${suffix}`, tenantName: `企业管理测试${suffix}` });
  const tenantId = owner.tenant.id;
  await assert.rejects(db.listTenants(ops), { code: "CAPABILITY_FORBIDDEN" });
  const listed = (await db.listTenants(boss)).find((row) => row.tenantId === tenantId);
  assert.deepEqual([listed.suspended, listed.agentEnabled, listed.admins.map((item) => item.email)], [false, false, [owner.user.email]]);

  // Agent per enterprise: the customer's session sees the switch.
  await db.setTenantAgent(boss, { tenantId, enabled: true });
  assert.equal((await login(owner.user.email)).agentEnabled, true);
  await db.setTenantAgent(boss, { tenantId, enabled: false });

  // Suspended: open sessions end and nobody signs in; restored: back as before.
  const open = await db.authenticatePortal({ email: owner.user.email, password });
  await db.setTenantActive(boss, { tenantId, active: false });
  assert.equal(await db.resolvePortalSession(open.token), null);
  await assert.rejects(db.authenticatePortal({ email: owner.user.email, password }));
  assert.equal((await db.listTenants(boss)).find((row) => row.tenantId === tenantId).suspended, true);
  await db.setTenantActive(boss, { tenantId, active: true });
  assert.ok(await login(owner.user.email));

  // A new administrator gets a link; the old one is disabled in the same step.
  await assert.rejects(db.replaceTenantAdmin(boss, { tenantId, email: `exa-${suffix}@lumino.tech`, name: "x" }), { code: "VALIDATION_FAILED" });
  const replaced = await db.replaceTenantAdmin(boss, { tenantId, email: `newadmin-${suffix}@example.com`, name: "新管理员", disableUserId: owner.user.id });
  assert.ok(replaced.link.token);
  await assert.rejects(db.authenticatePortal({ email: owner.user.email, password }));
  await db.completeAccountSetup({ token: replaced.link.token, password: "NewAdmin-2026" });
  assert.deepEqual((await login(`newadmin-${suffix}@example.com`, "NewAdmin-2026")).roles, ["customer_admin"]);
  const actions = (await db.withClient((client) => client.query("SELECT action FROM audit_events WHERE tenant_id = $1", [tenantId]))).rows.map((row) => row.action);
  for (const action of ["admin.tenant.agent_on", "admin.tenant.agent_off", "admin.tenant.suspend", "admin.tenant.restore", "admin.tenant.admin_replace"]) assert.ok(actions.includes(action), action);
});

test("operations look at an enterprise read-only, the look is recorded, and the log is searchable", async () => {
  const boss = await db.resolveOpsSession(await staff(`boss-${suffix}@lumino.tech`));
  const ops = await db.resolveOpsSession(await staff(`ops-${suffix}@lumino.tech`));
  const tenantId = session.tenantId;
  const target = await db.supportSession(ops, { tenantId, requestId: "req-support" });
  assert.equal(target.readOnly, true);
  assert.equal(target.viewedBy, ops.userId);
  // Reads through the customer's own read paths work for the look.
  assert.ok(Array.isArray((await db.portalWorkspace(target)).projects));
  assert.ok(Array.isArray(await db.portalMonitoringPlan(target)));
  assert.ok((await db.supportMembers(ops, { tenantId })).some((row) => row.email === admin.user.email));
  // Operations see one enterprise's log; the whole log is the administrator's.
  const mine = await db.auditLog(ops, { tenantId });
  assert.ok(mine.some((item) => item.action === "ops.tenant.view" && item.actorEmail === `ops-${suffix}@lumino.tech`));
  await assert.rejects(db.auditLog(ops, {}), { code: "CAPABILITY_FORBIDDEN" });
  const filtered = await db.auditLog(boss, { action: "ops.tenant", actor: `ops-${suffix}` });
  assert.ok(filtered.length >= 1 && filtered.every((item) => item.action.startsWith("ops.tenant")));
  assert.ok(filtered.every((item) => !("requestId" in item.detail)));
  await assert.rejects(db.auditLog(boss, { from: "2026/12/01" }), { code: "VALIDATION_FAILED" });
  const sales = await db.authenticateStaff({ email: `sales-${suffix}@lumino.tech`, password: staffPassword });
  assert.equal(await db.resolveOpsSession(sales.token), null, "sales do not reach the support view");
});
