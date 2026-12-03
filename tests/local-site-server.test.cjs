const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const source = fs.readFileSync(path.join(root, "scripts/local-site-server.mjs"), "utf8");

test("local preview serves the Advisor APIs on loopback only", () => {
  assert.match(source, /server\.listen\(port, "127\.0\.0\.1"/);
  assert.match(source, /"\/api\/advisor": "api\/advisor\.js"/);
  assert.match(source, /"\/api\/advisor-config": "api\/advisor-config\.js"/);
  assert.match(source, /"\/api\/knowledge": "api\/knowledge\.js"/);
  assert.match(source, /vercel\.json/);
  assert.match(source, /function applyRewrite/);
});

test("local preview rejects traversal and hidden files", () => {
  assert.match(source, /decodeURIComponent/);
  assert.match(source, /segment\.startsWith\("\."\)/);
  assert.match(source, /filePath\.startsWith\(`\$\{root\}\$\{path\.sep\}`\)/);
  assert.doesNotMatch(source, /Lumino%20\?\?/);
});

test("local preview sends text files gzipped only to clients that accept it", async () => {
  const { spawn } = require("node:child_process");
  const zlib = require("node:zlib");
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [path.join(root, "scripts/local-site-server.mjs"), String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (chunk) => { if (String(chunk).includes("Lumino local preview")) resolve(); });
      child.on("exit", (code) => reject(new Error(`server exited ${code}`)));
    });
    const get = (file, encoding) => new Promise((resolve, reject) => {
      require("node:http").get({ host: "127.0.0.1", port, path: file, headers: encoding ? { "Accept-Encoding": encoding } : {} }, (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => resolve({ headers: response.headers, body: Buffer.concat(chunks) }));
      }).on("error", reject);
    });
    const file = "/calculator/data/default-values.json";
    const original = fs.readFileSync(path.join(root, "apps/site", file));
    const zipped = await get(file, "gzip, deflate, br");
    assert.equal(zipped.headers["content-encoding"], "gzip");
    assert.equal(zipped.headers.vary, "Accept-Encoding");
    assert.ok(zipped.body.length < original.length / 10);
    assert.deepEqual(zlib.gunzipSync(zipped.body), original);
    for (const encoding of [undefined, "br", "gzip;q=0"]) {
      const plain = await get(file, encoding);
      assert.equal(plain.headers["content-encoding"], undefined);
      assert.deepEqual(plain.body, original);
    }
    const image = await get("/apps/site/site/assets/brand/favicon-32.png", "gzip");
    assert.equal(image.headers["content-encoding"], undefined);
  } finally {
    child.kill();
  }
});
