const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const script = path.join(__dirname, "..", "scripts", "tencent-activate-release.sh");

// Runs the release script with stand-ins for sudo and systemctl that log what they are asked.
function run(action, { enabled = "", failWorker = "", failSite = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "activate-"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const log = path.join(root, "log");
  fs.writeFileSync(path.join(bin, "sudo"), '#!/usr/bin/env bash\n"$@"\n', { mode: 0o755 });
  // The server is Linux; on macOS, give mv the GNU "-T" behaviour the script relies on.
  fs.writeFileSync(path.join(bin, "mv"), '#!/usr/bin/env bash\nif [[ "$1" == "-Tf" ]]; then /bin/rm -f "$3"; exec /bin/mv -f "$2" "$3"; fi\nexec /bin/mv "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "systemctl"), `#!/usr/bin/env bash
echo "$*" >> "${log}"
case "$1" in
  list-unit-files) printf '%b' "${enabled}" ;;
  restart) [[ "$2" == "${failWorker}" ]] && exit 1; [[ "$2" == "lumino-site" && "${failSite ? "1" : ""}" == "1" ]] && exit 1; exit 0 ;;
  is-active) exit 0 ;;
esac
`, { mode: 0o755 });
  const deploy = path.join(root, "www", "lumino");
  const releases = `${deploy}.releases`;
  const shared = `${deploy}.shared`;
  for (const dir of [path.join(releases, "a"), path.join(releases, "b"), shared]) fs.mkdirSync(dir, { recursive: true });
  const exec = (step, release) => spawnSync("bash", [script, step, deploy, path.join(releases, release), shared, "lumino-site"], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" });
  const first = exec("activate", "a");
  const result = action === "rollback" ? (exec("activate", "b"), exec("rollback", "b")) : exec("activate", "b");
  return { first, result, log: fs.readFileSync(log, "utf8").trim().split("\n") };
}

test("a release restarts the site and every enabled worker", () => {
  const { result, log } = run("activate", { enabled: "lumino-worker@evidence-parse.service enabled enabled\\nlumino-worker@extraction.service enabled enabled\\n" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(log.includes("restart lumino-site"));
  assert.ok(log.includes("restart lumino-worker@evidence-parse.service"));
  assert.ok(log.includes("restart lumino-worker@extraction.service"));
});

test("no enabled workers means nothing else is touched", () => {
  const { result, log } = run("activate");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(log.filter((line) => line.startsWith("restart")), ["restart lumino-site", "restart lumino-site"]);
});

test("a failing worker is reported but does not undo the release", () => {
  const { result } = run("activate", { enabled: "lumino-worker@extraction.service enabled enabled\\n", failWorker: "lumino-worker@extraction.service" });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /Worker restart failed: lumino-worker@extraction.service/);
});

test("a rollback brings the workers back with the site", () => {
  const { result, log } = run("rollback", { enabled: "lumino-worker@outbox.service enabled enabled\\n" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(log.filter((line) => line === "restart lumino-worker@outbox.service").length, 3);
});
