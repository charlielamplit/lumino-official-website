"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { controlEvidenceSheets } = require("../packages/platform/db/verification-repository.js");

test("control package lists only current files in completeness hints and retains historical links", () => {
  const plan = { revision: 2, content_sha256: "a".repeat(64), content: { sections: [{ id: "controls", items: [
    { key: "f|MEASUREMENT", facilityName: "一厂", title: "计量设备质量保证", applicability: "APPLICABLE",
      procedure: "按仪表规程校准", frequency: "到期时", ownerRole: "设备管理员", record: "校准证书" },
    { key: "f|OUTSOURCED", facilityName: "一厂", title: "外包过程控制", applicability: "NOT_APPLICABLE", reason: "无外包过程" },
  ] }] } };
  const links = [
    { control_key: "f|MEASUREMENT", period_start: "2026-01-01", period_end: "2026-12-31", subject: "流量计 A",
      owner_role: "设备管理员", asset_version_id: "v1", registered_at: "2026-05-01T00:00:00Z", filename: "旧证书.pdf",
      sha256: "b".repeat(64), registered_by_name: "张主管", file_state: "已替代", record_type: "CALIBRATION_CERTIFICATE" },
    { control_key: "f|MEASUREMENT", period_start: "2026-06-01", period_end: "2026-12-31", subject: "流量计 A",
      owner_role: "设备管理员", asset_version_id: "v2", registered_at: "2026-06-01T00:00:00Z", filename: "新证书.pdf",
      sha256: "c".repeat(64), registered_by_name: "张主管", file_state: "当前", record_type: "CALIBRATION_CERTIFICATE" },
  ];
  const [controls, evidence] = controlEvidenceSheets(plan, links);
  assert.equal(controls.rows[1][10], 1);
  assert.equal(controls.rows[1][11], "已关联原件，内容待核查");
  assert.equal(controls.rows[2][11], "不适用理由待核查");
  assert.deepEqual(evidence.rows.slice(1).map((row) => [row[7], row[12], row[13]]), [
    ["旧证书.pdf", "已替代", "已归档，内容待核查"], ["新证书.pdf", "当前", "已归档，内容待核查"],
  ]);
  assert.equal(evidence.rows[2][8], "c".repeat(64));
  assert.equal(evidence.rows[2][14], "仪表校准证书");
});

test("older signed plans without structured controls remain exportable", () => {
  const [controls, evidence] = controlEvidenceSheets({ revision: 1, content_sha256: "a".repeat(64), content: {} }, []);
  assert.equal(controls.rows[1][3], "历史计划无结构化控制项");
  assert.equal(evidence.rows.length, 1);
});
