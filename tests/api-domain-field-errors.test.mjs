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

test("a monitoring plan submission gate exposes its explicit Chinese correction", () => {
  const error = Object.assign(new Error("internal context"), {
    code: "VALIDATION_FAILED", httpStatus: 400,
    publicDetail: "正式计划尚有 20 项待编制：装置与生产工艺",
  });
  const res = capture();
  sendDomainError(res, error, { requestId: "REQ-PLAN" });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.detail, error.publicDetail);
  assert.doesNotMatch(JSON.stringify(res.body), /internal context/);
});
