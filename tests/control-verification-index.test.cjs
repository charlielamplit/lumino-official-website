"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { controlEvidenceSheets, controlFindingSheet } = require("../packages/platform/db/verification-repository.js");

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

test("finding index retains the source value and marks a later confirmed version as needing review", () => {
  const plan = { revision: 2, content_sha256: "a".repeat(64), content: { sections: [{ id: "controls", items: [
    { key: "f|REVIEW", facilityName: "一厂", title: "内部复核与数据验证" },
  ] }] } };
  const sheet = controlFindingSheet(plan, [{ control_key: "f|REVIEW", data_item_code: "PRODUCTION_T",
    period_start: "2026-06-01", period_end: "2026-06-30", source_kind: "FACT_VERSION", fact_version_id: "v1",
    filename: "产量.xlsx", sha256: "b".repeat(64), description: "六月产量与生产记录不一致，需复核",
    registered_by_name: "陈静", original_value: "10", original_unit: "t", original_confirmed_by: "陈静",
    latest_version_id: "v2", latest_value: "12", latest_unit: "t", latest_confirmed_by: "王主管" }]);
  assert.equal(sheet.name, "异常与纠正登记");
  assert.equal(sheet.rows[1][9], "v1");
  assert.equal(sheet.rows[1][14], "10 t · 陈静");
  assert.equal(sheet.rows[1][15], "12 t · 王主管");
  assert.equal(sheet.rows[1][16], "已有更正版本，待复核");
  assert.equal(sheet.rows[1][17], "待企业具名处理，非核查结论");
  const pending = controlFindingSheet(plan, [{ control_key: "f|REVIEW", data_item_code: "PRODUCTION_T",
    period_start: "2026-07-01", period_end: "2026-07-31", source_kind: "CANDIDATE", fact_version_id: null,
    filename: "七月.xlsx", sha256: "c".repeat(64), description: "读数异常需核对原件与台账",
    registered_by_name: "陈静", original_value: "100", original_unit: "t", latest_version_id: null }]);
  assert.equal(pending.rows[1][14], "100 t · 待确认");
  assert.equal(pending.rows[1][16], "数值待确认或退回");
  const resolved = controlFindingSheet(plan, [{ control_key: "f|REVIEW", data_item_code: "PRODUCTION_T",
    period_start: "2026-06-01", period_end: "2026-06-30", source_kind: "FACT_VERSION", fact_version_id: "v1",
    filename: "产量.xlsx", sha256: "b".repeat(64), description: "已核对原值并更正",
    registered_by_name: "陈静", original_value: "10", original_unit: "t", original_confirmed_by: "陈静",
    latest_version_id: "v2", latest_value: "12", latest_unit: "t", latest_confirmed_by: "王主管",
    resolution_id: "resolution-1", resolution_current: true, outcome: "CORRECTED", action_taken: "重新核对产量台账", verification_note: "与原件逐项复核一致",
    verified_by_name: "李主管", resolved_fact_version_id: "v2" }]);
  assert.equal(resolved.rows[1][17], "企业已具名处理，仍待第三方核查");
  assert.equal(resolved.rows[1][22], "v2");
  const precursor = controlFindingSheet(plan, [{ control_key: "f|REVIEW", data_item_code: "PRECURSOR_T",
    precursor_key: JSON.stringify(["72085120", "PURCHASED", "贸易商甲", "中国", ""]),
    period_start: "2026-06-01", period_end: "2026-06-30", source_kind: "GAP", description: "前体记录缺失",
    registered_by_name: "陈静" }]);
  assert.match(precursor.rows[1][5], /72085120 · 贸易商甲/);
});

test("older signed plans without structured controls remain exportable", () => {
  const [controls, evidence] = controlEvidenceSheets({ revision: 1, content_sha256: "a".repeat(64), content: {} }, []);
  assert.equal(controls.rows[1][3], "历史计划无结构化控制项");
  assert.equal(evidence.rows.length, 1);
});
