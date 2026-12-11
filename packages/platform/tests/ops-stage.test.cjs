"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { opsStageOf, OPS_STAGES } = require("../db/ops-repository.js");

// A project signed by the expert and approved by the enterprise; each case changes one thing.
const approved = { scope_confirmed: true, plan_status: "SIGNED", snapshot_id: "s2", review_snapshot: "s2", review_decision: "APPROVED",
  deliverable_returned: false, deliverable_approved: true, dispatched: false, verification_status: null, verification_snapshot: null,
  verification_open_findings: 0, verification_conclusion: null, sealed_at: null };
const stage = (patch) => opsStageOf({ ...approved, ...patch });

test("after approval operations wait on the customer to send it, as the customer's own page says", () => {
  assert.equal(stage({}), "DISPATCH");
  assert.deepEqual(OPS_STAGES.DISPATCH, ["08", "发给进口商并记录", "客户"]);
});

test("verification follows sending: Lumino opens it, the customer answers, the verifier closes", () => {
  assert.equal(stage({ dispatched: true }), "VERIFY");
  assert.equal(OPS_STAGES.VERIFY[2], "Lumino 专家");
  assert.equal(stage({ dispatched: true, verification_status: "OPEN", verification_snapshot: "s2", verification_open_findings: 2 }), "VERIFY_ANSWER");
  assert.equal(stage({ dispatched: true, verification_status: "OPEN", verification_snapshot: "s2" }), "VERIFYING");
  assert.equal(OPS_STAGES.VERIFYING[2], "核查机构");
  assert.equal(stage({ dispatched: true, verification_status: "CLOSED", verification_snapshot: "s2", verification_conclusion: "NOT_VERIFIED" }), "VERIFY_FAILED");
  assert.equal(stage({ dispatched: true, verification_status: "CLOSED", verification_snapshot: "s2", verification_conclusion: "VERIFIED" }), "SEAL");
  assert.equal(stage({ dispatched: true, verification_status: "CLOSED", verification_snapshot: "s2", verification_conclusion: "VERIFIED", sealed_at: new Date() }), "DONE");
});

test("a verification of an earlier snapshot does not count for the corrected one", () => {
  assert.equal(stage({ dispatched: true, verification_status: "CLOSED", verification_snapshot: "s1", verification_conclusion: "VERIFIED" }), "VERIFY");
});

test("earlier stages are unchanged", () => {
  assert.equal(stage({ scope_confirmed: false }), "SCOPE");
  assert.equal(stage({ plan_status: "PUBLISHED" }), "PLAN_SIGN");
  assert.equal(stage({ review_snapshot: "s1" }), "REVIEW");
  assert.equal(stage({ deliverable_approved: false }), "APPROVAL");
  assert.equal(stage({ deliverable_returned: true }), "APPROVER_RETURN");
});
