const test = require("node:test");
const assert = require("node:assert/strict");
const catalog = require("../catalog.js");
const schema = require("../schema.js");
const advisor = require("../router.js");
const AS_OF = "2026-11-02";

test("catalog publishes initial topics and reviewed deterministic content", () => {
  assert.ok(catalog.topics.length >= 6);
  for (const record of [...catalog.fixedAnswers, ...catalog.toolRoutes]) {
    assert.equal(record.status, "published");
    assert.match(record.reviewedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(record.reviewer);
    assert.match(record.version, /^\d+\.\d+\.\d+$/);
  }
});

test("each initial topic returns a valid fixed response without a model", () => {
  for (const topic of advisor.getTopics("zh")) {
    const response = advisor.route({ topicId: topic.id, lang: "zh", asOf: AS_OF });
    assert.equal(response.answer_mode, "fixed");
    assert.equal(response.outcome_type, "answer");
    assert.equal(response.confidence, "high");
    assert.equal(schema.validateResponse(response).ok, true);
    assert.ok(response.answer.length > 20);
  }
});

test("English topic responses use English content", () => {
  const response = advisor.route({ topicId: "cbam_vs_pcf", lang: "en", asOf: AS_OF });
  assert.equal(response.answer_mode, "fixed");
  assert.match(response.answer, /CBAM supports EU import compliance/);
  assert.doesNotMatch(response.answer, /[一-鿿]/);
  assert.equal(response.suggested_replies.length, 4);
});

test("CN Code questions route to tools and never claim formal classification", () => {
  for (const input of ["我想查 CN Code", "HS code lookup", "TARIC 怎么查"]) {
    const response = advisor.route({ text: input, lang: "zh", asOf: AS_OF });
    assert.equal(response.answer_mode, "tool_route");
    assert.equal(response.outcome_type, "tool");
    assert.equal(response.intent, "cn_code_lookup");
    assert.equal(response.handoff, "expert_required");
    assert.deepEqual(response.links.map((item) => item.url), [
      "/calculator",
      "/knowledge/article?id=cbam-hs-cn-codes",
      "/apps/site/contact.html?serviceId=cbam&source=homepage-advisor&topic=cn-code"
    ]);
    assert.doesNotMatch(response.answer, /已确定|正式认定|你的编码是/);
  }
});

test("free text maps common questions to reviewed fixed answers", () => {
  assert.equal(advisor.route({ text: "CBAM 和 PCF 有什么区别", asOf: AS_OF }).intent, "cbam_vs_pcf");
  assert.equal(advisor.route({ text: "进口商让我准备碳数据", asOf: AS_OF }).intent, "cbam_data_start");
  const customerReply = advisor.route({ text: "现在用户让我提交CBAM相关的报告，我应该怎么回复客户", asOf: AS_OF });
  assert.equal(customerReply.intent, "cbam_data_start");
  assert.equal(customerReply.answer_mode, "fixed");
  assert.match(customerReply.answer, /请确认所需文件或模板/);
  assert.equal(advisor.route({ text: "客户要 Scope 1 2 3 数据", asOf: AS_OF }).intent, "esg_ghg_triage");
  assert.equal(advisor.route({ text: "想做绿电和绿证规划", asOf: AS_OF }).intent, "renewable_power");
  assert.equal(advisor.route({ text: "产品碳足迹活动数据怎么采", asOf: AS_OF }).intent, "pcf_data_start");
  assert.equal(advisor.route({ text: "组织碳盘查第一年怎么做", asOf: AS_OF }).intent, "inventory_first_year");
  assert.equal(advisor.route({ text: "EUDR 和 CSDDD 出口要准备什么", asOf: AS_OF }).intent, "eudr_csddd");
});

test("a suggested reply advances the deterministic flow instead of falling back", () => {
  const response = advisor.route({ topicId: "cbam_scope", replyId: "steel", text: "钢铁", lang: "zh", asOf: AS_OF });
  assert.equal(response.answer_mode, "fixed");
  assert.equal(response.topic_id, "cbam_scope");
  assert.equal(response.answer, catalog.replyOutcomes.cbam_scope.steel.zh);
  assert.match(response.answer, /8 位 CN Code/);
  assert.equal(response.next_question, null);
  assert.equal(response.suggested_replies.length, 0);
});

test("every visible preset reply has a bilingual deterministic terminal answer", () => {
  let checked = 0;
  for (const record of catalog.fixedAnswers) {
    for (const option of record.suggestedReplies || []) {
      const outcome = catalog.replyOutcomes?.[record.topicId]?.[option.id];
      assert.ok(outcome, `missing outcome for ${record.topicId}.${option.id}`);
      assert.ok(outcome.zh.length >= 24, `short zh outcome for ${record.topicId}.${option.id}`);
      assert.ok(outcome.en.length >= 24, `short en outcome for ${record.topicId}.${option.id}`);
      for (const lang of ["zh", "en"]) {
        const response = advisor.route({ topicId: record.topicId, replyId: option.id, lang, asOf: AS_OF });
        assert.equal(response.answer_mode, "fixed");
        assert.equal(response.confidence, "high");
        assert.equal(response.answer, outcome[lang]);
        assert.equal(response.next_question, null);
        assert.deepEqual(response.suggested_replies, []);
        assert.ok(response.cta, `missing terminal CTA for ${record.topicId}.${option.id}`);
        assert.ok(response.sources.length > 0, `missing source for ${record.topicId}.${option.id}`);
        assert.equal(schema.validateResponse(response).ok, true);
      }
      checked += 1;
    }
  }
  assert.equal(checked, 37);
});

test("unknown questions provide a safe action framework instead of inventing facts", () => {
  const response = advisor.route({ text: "我有一个完全未发布的特殊问题", lang: "zh", asOf: AS_OF });
  assert.equal(response.answer_mode, "fallback");
  assert.equal(response.outcome_type, "clarify");
  assert.equal(response.confidence, "low");
  assert.equal(response.handoff, "contact");
  assert.equal(response.sources.length, 0);
  assert.match(response.answer, /三个动作|截止时间/);
  assert.equal(schema.validateResponse(response).ok, true);
});

test("expired fixed content is not routed as a published answer", () => {
  const response = advisor.route({ topicId: "cbam_scope", lang: "zh", asOf: "2027-06-01" });
  assert.equal(response.answer_mode, "fallback");
  assert.equal(response.confidence, "low");
});

test("public deterministic content does not expose internal maturity labels", () => {
  const blob = JSON.stringify(catalog);
  assert.doesNotMatch(blob, /PILOT|PLANNED|UNVERIFIED|claimState/);
});

test("user-facing answers do not expose review or fixed-answer process wording", () => {
  const forbidden = /已审核|固定答案|已发布资料|published fixed|Reviewed fixed|fixed guidance|reviewer|PILOT|PLANNED/;
  for (const topic of catalog.topics) {
    const response = advisor.route({ topicId: topic.id, lang: "zh", asOf: AS_OF });
    assert.doesNotMatch(response.answer, forbidden);
    assert.doesNotMatch(response.next_question || "", forbidden);
    for (const link of response.links || []) assert.doesNotMatch(link.label, forbidden);
    for (const source of response.sources || []) assert.doesNotMatch(source.title, forbidden);
  }
  const reply = advisor.route({ topicId: "cbam_scope", replyId: "steel", text: "钢铁", lang: "zh", asOf: AS_OF });
  assert.doesNotMatch(reply.answer, forbidden);
  const fallback = advisor.route({ text: "一个完全未覆盖的奇怪问题", lang: "zh", asOf: AS_OF });
  assert.doesNotMatch(fallback.answer, forbidden);
  const enFallback = advisor.route({ text: "a completely uncovered odd question", lang: "en", asOf: AS_OF });
  assert.doesNotMatch(enFallback.answer, forbidden);
});

test("a CN code written in a question opens the calculator on that code", () => {
  const advisor = require("../router.js");
  for (const text of ["帮我判断一下 73089000 是不是在 CBAM 范围内", "7308 9000 要交 CBAM 吗"]) {
    const result = advisor.route({ text, lang: "zh" });
    assert.equal(result.answer_mode, "tool_route");
    assert.equal(result.links[0].url, "/calculator?cnCode=73089000");
    assert.match(result.answer, /已识别编码 73089000/);
  }
  // A phone number is not a code.
  assert.notEqual(advisor.route({ text: "电话 13800001111", lang: "zh" }).answer_mode, "tool_route");
});
