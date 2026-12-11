"use strict";

// The frozen prototype (made-up data) is not served by either production host.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");

test("the frozen prototype is left out of the Vercel and Tencent deployments", () => {
  const ignore = fs.readFileSync(path.join(root, ".vercelignore"), "utf8").split("\n").map((line) => line.trim());
  assert.ok(ignore.includes("/apps/portal-prototype"), ".vercelignore must exclude /apps/portal-prototype");
  const deploy = fs.readFileSync(path.join(root, "scripts", "deploy-tencent.sh"), "utf8");
  const copied = [...deploy.matchAll(/^copy_runtime_dir (\S+)/gm)].map((match) => match[1]);
  assert.ok(copied.includes("apps/portal"), "the product portal is deployed");
  assert.ok(!copied.some((dir) => dir.includes("portal-prototype") || dir === "apps"), "the prototype is not copied to Tencent");
});
