// What a lead's source code means, in words people read: where the visitor came from
// and, for the advisor, which topic. Used by the leads inbox and the WeCom message.
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LuminoLeadSource = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const TOPICS = {
    cbam_scope: "产品是否涉及 CBAM", cbam_data_start: "进口商要碳数据", cbam_vs_pcf: "CBAM 与产品碳足迹",
    pcf_data_start: "产品碳足迹采数", esg_ghg: "ESG 与碳盘查", inventory_first_year: "组织碳盘查起步",
    eudr_csddd: "EUDR 或 CSDDD", renewable_power: "绿电与绿证", service_triage: "不确定需要哪项服务",
    "cn-code": "CN 编码核对", cn_code_lookup: "CN 编码核对", service_quote: "询价与周期", unresolved: "未归入话题", unavailable: "顾问暂不可用",
  };
  function describe(source, context) {
    const raw = String(source || "");
    const [kind, topic] = raw.split(":");
    let text;
    if (kind === "advisor" || kind === "homepage-advisor") text = `问答顾问${topic ? ` · 话题：${TOPICS[topic] || topic}` : ""}`;
    else if (kind === "advisor-foot") text = "问答顾问（底部联系入口）";
    else if (raw === "calculator-portal") text = "CBAM 试算 → 申请开通";
    else if (raw === "lumino-cbam-calculator") text = "CBAM 试算器";
    else if (raw === "public-contact" || raw === "lumino-website" || /^https?:\/\//.test(raw)) text = "官网联系页";
    else text = raw || "—";
    const trial = context && /^\d{8}$/.test(String(context.cnCode || ""))
      ? ` · 试算 CN ${context.cnCode}${Number(context.quantity) > 0 ? ` · ${Number(context.quantity).toLocaleString("zh-CN")} 吨` : ""}` : "";
    return `${text}${trial}`;
  }
  return { describe, TOPICS };
});
