const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const db = require("../db/index.js");

const suffix = crypto.randomBytes(4).toString("hex");
let session;
let tenantName;

test.before(async () => {
  await db.migrate();
  tenantName = `范围测试企业${suffix}`;
  const account = await db.provisionPortalAccount({ email: `scope-${suffix}@example.com`, password: "ProductScope-2026!",
    name: "项目负责人", tenantSlug: `scope-${suffix}`, tenantName });
  session = await db.resolvePortalSession((await db.authenticatePortal({ email: account.user.email, password: "ProductScope-2026!" })).token);
});
test.after(async () => db.closePool());

test("annual reasons enter the scope hash while 12-month exports follow a reused product master", async () => {
  const shippedOn = new Date().toISOString().slice(0, 10);
  const year = Number(shippedOn.slice(0, 4));
  const first = await db.createPortalAnnualProject(session, { serviceYear: year, confirmedTenantName: tenantName });
  const product = await db.createPortalProjectRecord(session, { projectId: first.id, kind: "product", record: { name: "钢结构件", cnCode: "73089098" } });
  const importer = await db.addImporter(session, { projectId: first.id, name: "NordWerk GmbH" });
  await db.addExportShipment(session, { projectId: first.id, productId: product.id, importerId: importer.id,
    shippedOn, quantityT: "12.500", sourceRef: "EXP-SCOPE-001" });
  const before = (await db.portalScope(session)).find((row) => row.projectId === first.id).sha256;
  const included = await db.saveProductScopeStatement(session, { projectId: first.id, decision: "INCLUDED", productId: product.id,
    reason: "报关单显示本年度出口欧盟" });
  const excluded = await db.saveProductScopeStatement(session, { projectId: first.id, decision: "EXCLUDED",
    name: "钢结构件 B 型", cnCode: "73089098", reason: "本年度全部发往东南亚，没有出口欧盟" });
  let workspace = await db.portalWorkspace(session);
  assert.equal(workspace.productScope.filter((row) => row.projectId === first.id).length, 2);
  const after = (await db.portalScope(session)).find((row) => row.projectId === first.id);
  assert.notEqual(after.sha256, before);
  assert.equal(after.counts.products, 1, "排除项不进入产品核算范围");
  assert.equal(workspace.export12m.find((row) => row.productId === product.id).quantityT, "12.500");
  assert.deepEqual(await db.saveProductScopeStatement(session, { projectId: first.id, decision: "INCLUDED", productId: product.id,
    reason: "报关单显示本年度出口欧盟" }), { id: included.id, unchanged: true });
  assert.equal((await db.portalScope(session)).find((row) => row.projectId === first.id).sha256, after.sha256);

  const other = await db.provisionPortalAccount({ email: `other-${suffix}@example.com`, password: "ProductScope-2026!",
    name: "其他企业", tenantSlug: `other-scope-${suffix}`, tenantName: "其他企业" });
  const otherSession = await db.resolvePortalSession((await db.authenticatePortal({ email: other.user.email, password: "ProductScope-2026!" })).token);
  assert.deepEqual((await db.portalWorkspace(otherSession)).productScope, []);
  await assert.rejects(db.saveProductScopeStatement(otherSession, { projectId: first.id, decision: "INCLUDED", productId: product.id,
    reason: "不应跨租户修改" }), { code: "RESOURCE_NOT_FOUND" });
  const viewerEmail = `viewer-${suffix}@example.com`;
  const invitation = await db.inviteMember(session, { email: viewerEmail, name: "范围查看人", role: "customer_approver" });
  await db.completeAccountSetup({ token: invitation.link.token, password: "ProductScopeViewer-2026!" });
  const viewer = await db.resolvePortalSession((await db.authenticatePortal({ email: viewerEmail, password: "ProductScopeViewer-2026!" })).token);
  assert.equal((await db.portalWorkspace(viewer)).productScope.length, 2);
  await assert.rejects(db.saveProductScopeStatement(viewer, { projectId: first.id, decision: "INCLUDED", productId: product.id,
    reason: "不应由审批人修改范围" }), { code: "RESOURCE_NOT_FOUND" });

  await db.saveProductScopeStatement(session, { projectId: first.id, decision: "INCLUDED", productId: product.id,
    reason: "报关单和出口台账均显示发往欧盟" });
  workspace = await db.portalWorkspace(session);
  assert.equal(workspace.productScope.filter((row) => row.productId === product.id).length, 1, "新理由取代旧理由");
  const beforeExcludedEdit = (await db.portalScope(session)).find((row) => row.projectId === first.id).sha256;
  await assert.rejects(db.saveProductScopeStatement(session, { projectId: first.id, decision: "INCLUDED", productId: excluded.id,
    reason: "不应引用范围说明对象" }), { code: "RESOURCE_NOT_FOUND" });
  const corrected = await db.saveProductScopeStatement(session, { projectId: first.id, decision: "EXCLUDED", statementId: excluded.id,
    name: "钢结构件 B 型（更正）", cnCode: "73089098", reason: "本年度仅发往东南亚，也未用于欧盟进口产品" });
  workspace = await db.portalWorkspace(session);
  assert.equal(workspace.productScope.find((row) => row.id === corrected.id)?.name, "钢结构件 B 型（更正）");
  assert.equal(workspace.productScope.some((row) => row.id === excluded.id), false, "旧筛查记录保留历史但不再显示为当前项");
  assert.notEqual((await db.portalScope(session)).find((row) => row.projectId === first.id).sha256, beforeExcludedEdit,
    "未列入记录更正后年度范围须重新确认");
  await db.voidProductScopeStatement(session, { statementId: corrected.id, reason: "出口目的地更正" });
  assert.equal((await db.portalWorkspace(session)).productScope.filter((row) => row.projectId === first.id).length, 1);
  await assert.rejects(db.voidProductScopeStatement(session, { statementId: included.id, reason: "旧版" }), { code: "RESOURCE_NOT_FOUND" });

  const next = await db.createPortalAnnualProject(session, { serviceYear: year + 1, confirmedTenantName: tenantName });
  const master = (await db.portalMasters(session)).find((row) => row.uses.some((use) => use.recordId === product.id));
  const reused = await db.reusePortalMasters(session, { projectId: next.id, masterIds: [master.id] });
  assert.equal(reused.created.length, 1);
  workspace = await db.portalWorkspace(session);
  const nextProductId = reused.created[0].recordId;
  assert.equal(workspace.export12m.find((row) => row.productId === nextProductId).quantityT, "12.500");
  assert.deepEqual(workspace.productScope.filter((row) => row.projectId === next.id), [], "理由不沿用到下一年度");
});
