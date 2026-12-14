import test from "node:test";
import assert from "node:assert/strict";
import { sendDomainError } from "../api/_lib/platform-api-response.js";

function capture() {
  const res = { headers: {}, status(code) { this.statusCode = code; return this; }, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = JSON.parse(body); } };
  return res;
}

test("a repository field error reaches the API response by code, without its internal text", () => {
  const error = Object.assign(new Error("中国商品编码 7308909000 与欧盟 CN 73089098 的第 7–8 位不同"), {
    code: "CN_MAPPING_CONFIRMATION_REQUIRED", httpStatus: 400,
    fieldErrors: [{ field: "confirmCnMapping", code: "CN_MAPPING_CONFIRMATION_REQUIRED", messageKey: "portal.shipment.cnMappingConfirmationRequired" }],
  });
  const res = capture();
  sendDomainError(res, error, { requestId: "REQ-285" });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, "VALIDATION_FAILED");
  assert.deepEqual(res.body.error.fieldErrors, [{ field: "confirmCnMapping", code: "CN_MAPPING_CONFIRMATION_REQUIRED", messageKey: "portal.shipment.cnMappingConfirmationRequired" }]);
  assert.doesNotMatch(JSON.stringify(res.body), /7308909000/);
});

test("a refusal written for the user (publicDetail) reaches the page as detail; others stay generic (#311)", () => {
  const written = Object.assign(new Error("企业尚未签收当前年度范围的监测计划，不能发起核查"), { code: "VALIDATION_FAILED", httpStatus: 400, publicDetail: true });
  const res = capture();
  sendDomainError(res, written, { requestId: "REQ-311" });
  assert.equal(res.body.error.code, "VALIDATION_FAILED");
  assert.equal(res.body.error.detail, "企业尚未签收当前年度范围的监测计划，不能发起核查");

  const conflict = Object.assign(new Error("这一版已有结论"), { code: "CONFLICT", httpStatus: 409, publicDetail: true });
  const res409 = capture();
  sendDomainError(res409, conflict, { requestId: "REQ-311b" });
  assert.equal(res409.body.error.code, "REVISION_CONFLICT");
  assert.equal(res409.body.error.detail, "这一版已有结论");

  const internal = Object.assign(new Error("中国商品编码 7308909000 与欧盟 CN 不同"), { code: "VALIDATION_FAILED", httpStatus: 400 });
  const res2 = capture();
  sendDomainError(res2, internal, { requestId: "REQ-311c" });
  assert.equal(res2.body.error.detail, undefined);

  const crash = Object.assign(new Error("relation does not exist"), { publicDetail: true });
  const res3 = capture();
  sendDomainError(res3, crash, { requestId: "REQ-311d" });
  assert.equal(res3.body.error.code, "INTERNAL_ERROR");
  assert.equal(res3.body.error.detail, undefined);
});
