"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { agentReadingStatus } = require("../energy-extraction.js");

const env = { PORTAL_EXTRACTION_ENABLED: "1", ADVISOR_OPENAI_API_KEY: "test", ADVISOR_OPENAI_BASE_URL: "https://api.aiberm.com/v1",
  PORTAL_INTAKE_MODEL: "test-model", PORTAL_EXTRACTION_TENANTS: "huadong-steel, jiangnan-steel" };

test("an allowlisted enterprise reads documents even with the page switch off", () => {
  assert.deepEqual(agentReadingStatus({ slug: "huadong-steel", enabled: false }, env), { effective: true, serverOff: false, allowlisted: true });
  assert.deepEqual(agentReadingStatus({ slug: "other", enabled: true }, env), { effective: true, serverOff: false, allowlisted: false });
  assert.deepEqual(agentReadingStatus({ slug: "other", enabled: false }, env), { effective: false, serverOff: false, allowlisted: false });
});

test("with reading disabled on the server no enterprise is read, whatever the switch says", () => {
  const off = { ...env, PORTAL_EXTRACTION_ENABLED: "0" };
  assert.deepEqual(agentReadingStatus({ slug: "huadong-steel", enabled: true }, off), { effective: false, serverOff: true, allowlisted: false });
});
