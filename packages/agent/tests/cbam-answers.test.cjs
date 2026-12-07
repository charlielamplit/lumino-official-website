const test = require("node:test");
const assert = require("node:assert/strict");
const { answer, SUGGESTED } = require("../domain/cbam-answers.js");

const P = "p1";
const records = [{ id: "f1", projectId: P, kind: "facility", name: "一厂" }];
const estimate = { dataPack: "默认值数据包 v2", products: [
  { name: "热镀锌钢板", facilityRecordId: "f1", output: 4350, see: 3.8031, ownDirect: 0.157147, certificates: 2.3,
    precursors: [{ cnCode: "72083900", supplier: "甲钢厂", quantity: 4524, value: 3.5057, source: "EU_DEFAULT" }], issues: [] },
  { name: "冷轧钢板", facilityRecordId: "f1", output: 3280, see: null, precursors: [], issues: [{ code: "FUEL_FACTOR_NOT_APPROVED" }] },
] };
const data = { records, cbam: [{ projectId: P, estimate, coverage: [{ facilityRecordId: "f1", dataItemCode: "NATURAL_GAS_NM3", coveredDays: 181, daysInYear: 365 }], missingFactors: ["NATURAL_GAS_NM3"] }] };
const progress = { next: { stageId: "06", stageTitle: "季度数据采集", phaseTitle: "季度数据循环", title: "确认 6 条待确认数据", detail: "读出或补录的数值要由具名人员核对后才算数。", view: "assets", canAct: true, owner: "协调人" },
  stages: [{ id: "03", title: "确认年度范围", state: "DONE", summary: "已确认", tasks: [] }, { id: "06", title: "季度数据采集", state: "OPEN", summary: "确认 6 条待确认数据", tasks: [{ title: "确认 6 条待确认数据" }] }] };
const ask = (q) => answer(data, P, q, { progress, issueLabel: (code) => ({ FUEL_FACTOR_NOT_APPROVED: "排放因子尚未由 Lumino 专家确定" })[code] || code, itemLabel: (code) => ({ NATURAL_GAS_NM3: "天然气" })[code] || code });

test("the next step and what is missing come from the enterprise's own progress", () => {
  const next = ask("下一步做什么？");
  assert.equal(next.lines[0], "下一步：季度数据循环 · 确认 6 条待确认数据");
  assert.deepEqual(next.actions, [{ label: "去处理", view: "assets" }]);
  const missing = ask("还缺什么？");
  assert.ok(missing.lines.includes("06 · 确认 6 条待确认数据"));
  assert.ok(missing.lines.includes("一厂 · 天然气：已覆盖 181 / 365 天"));
  assert.ok(missing.lines.includes("天然气：排放因子待 Lumino 专家确定"));
  assert.match(ask("进度到哪了？").lines[0], /已完成 1 个/);
});

test("a product's result is explained from the estimate, and a missing one says why", () => {
  const none = ask("哪个产品还没有结果？为什么？");
  assert.deepEqual(none.lines, ["冷轧钢板（一厂） 没有结果，原因：排放因子尚未由 Lumino 专家确定。"]);
  const how = ask("热镀锌钢板的排放是怎么算出来的？");
  assert.match(how.lines[0], /热镀锌钢板（一厂）：3\.8031 吨/);
  assert.ok(how.lines.some((line) => /4,524 吨 × 3\.5057（欧盟默认值，含加价）÷ 产量 = 3\.6459/.test(line)));
  assert.ok(how.lines.some((line) => /直接排放.*0\.1571/.test(line)));
  assert.match(how.source, /内部测算不是经核查的结果/);
  // Two products and none named: ask which one.
  const which = ask("排放是怎么算出来的？");
  assert.match(which.lines[0], /请说明是哪个产品/);
  assert.equal(which.suggestions.length, 2);
});

test("anything else is said to be out of reach, and nothing is invented", () => {
  const other = ask("帮我写一封给进口商的邮件");
  assert.match(other.lines[0], /还不能回答/);
  assert.deepEqual(other.actions, []);
  assert.match(answer({ cbam: [] }, P, "排放是怎么算出来的？", { progress }).lines[0], /还没有内部测算/);
  assert.equal(SUGGESTED.length, 5);
});

test("someone who cannot do the enterprise's next step hears their own first", () => {
  const theirs = { ...progress, next: { ...progress.next, canAct: false, who: "吴管理（企业管理员）" },
    mine: [{ stageId: "06", stageTitle: "季度数据采集", phaseTitle: "季度数据循环", title: "上传 2 项材料计划的文件", detail: "每项材料计划至少要有一份原始单据。", view: "tasks" }] };
  const reply = answer(data, P, "下一步做什么？", { progress: theirs });
  assert.equal(reply.lines[0], "你的下一步：季度数据循环 · 上传 2 项材料计划的文件");
  assert.equal(reply.lines[2], "企业整体的下一步：季度数据循环 · 确认 6 条待确认数据，由吴管理（企业管理员）处理。");
  assert.deepEqual(reply.actions, [{ label: "去处理", view: "tasks" }]);
});
