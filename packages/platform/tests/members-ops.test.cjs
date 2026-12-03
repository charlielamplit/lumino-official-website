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
    `exa-${suffix}@lumino.tech:${staffPassword}:expert:王晨`, `exb-${suffix}@lumino.tech:${staffPassword}:expert:李诺`, `sales-${suffix}@lumino.tech:${staffPassword}:sales:赵敏`].join(",");
  await db.provisionStaffFromEnv();
  process.env.STAFF_USERS = saved;
});
test.after(async () => { await db.closePool(); });

const staff = async (email) => (await db.authenticateStaff({ email, password: staffPassword })).token;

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
