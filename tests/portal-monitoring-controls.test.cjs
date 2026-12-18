"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { draftPlan, editControl, controlComplete } = require("../packages/platform/monitoring-plan.js");

const scope = { products: [{ id: "product-1", name: "钢板", cnCode: "72085120" }],
  facilities: [{ id: "facility-1", name: "一厂", location: "上海" }],
  links: [{ productId: "product-1", facilityId: "facility-1" }] };
const safe = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const source = fs.readFileSync(path.join(__dirname, "../apps/portal/pages/customer-pages.js"), "utf8");
const render = vm.runInNewContext(`${source}\nmonitoringPlanHtml`, { safe, statusChip: (value) => `<chip>${value}</chip>` });

test("facility controls start undecided, are explicit, and require fresh review on revision", () => {
  const first = draftPlan(scope, { year: 2026 });
  const controls = first.sections.find((section) => section.id === "controls").items;
  assert.equal(controls.length, 8);
  assert.ok(controls.every((item) => item.applicability === "UNDECIDED" && !item.reviewed && !controlComplete(item)));
  const measurement = controls[0];
  editControl(first, measurement.key, { applicability: "APPLICABLE", procedure: "按仪表台账核对并校准", frequency: "按设备规程及使用前",
    ownerRole: "设备管理员", record: "校准证书与设备台账" });
  assert.equal(measurement.reviewed, true);
  const notApplicable = controls[6];
  editControl(first, notApplicable.key, { applicability: "NOT_APPLICABLE", reason: "本厂没有外包生产过程" });
  assert.equal(notApplicable.reviewed, true);
  const second = draftPlan(scope, { year: 2026, previous: first });
  const copied = second.sections.find((section) => section.id === "controls").items;
  assert.equal(copied[0].procedure, "按仪表台账核对并校准");
  assert.equal(copied[6].reason, "本厂没有外包生产过程");
  assert.ok(copied.every((item) => !item.reviewed), "old control content is not a new review");
});

test("expert and customer see the same control plan with distinct edit permissions", () => {
  const content = draftPlan(scope, { year: 2026 });
  const plan = { revision: 1, status: "DRAFT", content, preparedBy: "林专家" };
  const expert = render(plan, { editable: true, projectId: "project-1" });
  const customer = render({ ...plan, status: "PUBLISHED" });
  assert.equal((expert.match(/data-plan-control-save=/g) || []).length, 8);
  assert.match(expert, /计量设备质量保证/);
  assert.match(expert, /责任岗位/);
  assert.match(customer, /尚未判断适用性/);
  assert.doesNotMatch(customer, /data-plan-control-save=/);
});

test("signed control shows the exact linked asset version and allows an editor to add an execution record", () => {
  const content = draftPlan(scope, { year: 2026 });
  const control = content.sections.find((section) => section.id === "controls").items[0];
  editControl(content, control.key, { applicability: "APPLICABLE", procedure: "按设备台账核对并校准", frequency: "每次校准后",
    ownerRole: "设备管理员", record: "校准证书和设备台账" });
  const plan = { id: "plan-1", revision: 1, status: "SIGNED", content, preparedBy: "林专家" };
  const html = render(plan, { projectId: "project-1", canLink: true,
    assets: [{ id: "asset-1", projectId: "project-1", evidenceId: "file-1", versionId: "version-1",
      filename: "校准证书.pdf", requestedPeriod: "2026", classLabel: "原件", scanStatus: "CLEAN" }],
    evidenceLinks: [{ planId: "plan-1", controlKey: control.key, filename: "校准证书.pdf", assetVersionId: "version-1", recordType: "CALIBRATION_CERTIFICATE",
      periodStart: "2026-01-01", periodEnd: "2026-12-31", subject: "流量计 A", ownerRole: "设备管理员", registeredBy: "张主管" }] });
  assert.match(html, /data-control-evidence="project-1"/);
  assert.match(html, /data-version="version-1"/);
  assert.match(html, /name="recordType"/);
  assert.match(html, /仪表校准证书/);
  assert.match(html, /流量计 A/);
  assert.match(html, /归档，文件内容仍须由具名人员复核/);
  assert.doesNotMatch(render(plan), /data-control-evidence=/);
});
