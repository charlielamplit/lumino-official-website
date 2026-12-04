const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// Known CBAM fact errors are caught clause by clause; correct and negated statements pass.
test("the fact guard catches known CBAM errors and lets correct statements through", async () => {
  const { factViolations } = await import(pathToFileURL(path.join(__dirname, "../api/_lib/advisor-fact-guard.js")).href);
  const cases = [
    ["zh", "2026 年为过渡期，需按季度报告；2027 年起进入正式期，按年度申报。", ["period-2026", "period-2027"]],
    ["zh", "CBAM 证书从2026年1月起即可购买。", ["sale-2026"]],
    ["zh", "你们需要提前购买 CBAM 证书。", ["exporter-buys"]],
    ["zh", "钢厂外购电力的排放需要计入 CBAM。", ["indirect"]],
    ["zh", "贵司作为中国出口商，不需要直接购买证书。", []],
    ["zh", "CBAM 证书由欧盟进口商购买，中国工厂无需自行购买。", []],
    ["zh", "钢铁只计直接排放，外购电力不计入。", []],
    ["zh", "水泥和化肥则直接和间接排放都要计。", []],
    ["zh", "证书自 2027 年 2 月起开始出售（对应 2026 年的进口）。", []],
    ["zh", "过渡期（2023 年 10 月至 2025 年底）已经结束，2026 年 1 月 1 日起进入正式期。", []],
    ["zh", "2027年2月前为过渡期收尾，进口商需申报但无需购买证书。", ["period-ongoing"]],
    ["en", "We are still in the transitional period until certificates go on sale.", ["period-ongoing"]],
    ["en", "Your plant must purchase CBAM certificates before shipping.", ["exporter-buys"]],
    ["en", "Steel producers must include electricity emissions.", ["indirect"]],
    ["en", "The definitive period starts in 2027.", ["period-2027"]],
    ["en", "You as the exporter do not need to buy certificates; your importer buys them.", []],
    ["en", "For steel, indirect emissions from purchased electricity are not included.", []],
    ["en", "The transitional period ended in 2025 and the definitive period began in 2026.", []],
  ];
  for (const [lang, text, expected] of cases) {
    assert.deepEqual(factViolations(text, lang).map((item) => item.id).sort(), [...expected].sort(), text);
  }
});
