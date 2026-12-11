"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { toOcrDerivative, linesFromTsv, correctUnits, tencentEngine, ocrEngine, recognizeDocument } = require("../evidence-ocr.js");
const { processParseJob } = require("../evidence-parse-job.js");
const { toSegments } = require("../energy-extraction.js");

test("tesseract lines keep table rows together and Chinese without spaces", () => {
  const head = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";
  const word = (line, n, conf, text) => `5\t1\t1\t1\t${line}\t${n}\t0\t0\t1\t1\t${conf}\t${text}`;
  const tsv = [head, word(1, 1, 95, "佛山城市燃气"), word(1, 2, 93, "结算单"), word(2, 1, 96, "2026-07"), word(2, 2, 91, "13,100"), word(2, 3, 42, "Nm?"), "4\t1\t1\t1\t3\t0\t0\t0\t1\t1\t-1\t"].join("\n");
  assert.deepEqual(linesFromTsv(tsv), [{ text: "佛山城市燃气结算单", confidence: 93 },
    { text: "2026-07 13,100 Nm³", confidence: 42, corrections: [{ from: "Nm?", to: "Nm³" }] }], "the misread superscript is corrected and the change kept");
});

test("an OCR derivative has pages of numbered lines, counts doubtful lines and refuses an empty scan", () => {
  const out = toOcrDerivative([{ lines: [{ text: " 合计 39,800 ", confidence: 97 }, { text: "", confidence: 10 }, { text: "Nms", confidence: 40 }] }], { name: "t", version: "1" });
  assert.deepEqual(out.pages[0].lines, [{ line: 1, text: "合计 39,800", confidence: 97 }, { line: 2, text: "Nms", confidence: 40 }]);
  assert.deepEqual(out.stats, { format: "OCR", pages: 1, lines: 2, lowConfidenceLines: 1, correctedLines: 0, warnings: ["OCR_TEXT", "OCR_LOW_CONFIDENCE"] });
  assert.throws(() => toOcrDerivative([{ lines: [{ text: "  " }] }], { name: "t" }), { code: "OCR_NO_TEXT", manualReview: true });
});

test("a scan's lines become segments like a text PDF, marked as read by OCR", () => {
  const segments = toSegments({ format: "OCR", pages: [{ page: 1, lines: [{ line: 4, text: "2026-07 13,100 Nm³", confidence: 90 }] }] });
  assert.deepEqual(segments, [{ ref: "P1L4", locator: { page: 1, line: 4, ocr: true }, text: "2026-07 13,100 Nm³" }]);
});

test("Tencent OCR is signed, asked once per PDF page, and a page with no text is not a failure", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const page = JSON.parse(init.body).PdfPageNumber;
    return { ok: true, json: async () => (page === 2 ? { Response: { Error: { Code: "FailedOperation.ImageNoText" } } }
      : { Response: { TextDetections: [{ DetectedText: "合计 39,800 Nm³", Confidence: 99 }] } }) };
  };
  const engine = tencentEngine({ secretId: "AKIDtest", secretKey: "secret", fetchImpl, now: () => new Date("2026-12-11T00:00:00Z") });
  const pages = await engine.recognize({ bytes: Buffer.from("%PDF-1.4"), mediaType: "application/pdf", pageCount: 2 });
  assert.deepEqual(pages, [{ lines: [{ text: "合计 39,800 Nm³", confidence: 99 }] }, { lines: [] }]);
  assert.equal(calls.length, 2);
  assert.match(calls[0].headers.Authorization, /^TC3-HMAC-SHA256 Credential=AKIDtest\/2026-12-11\/ocr\/tc3_request, SignedHeaders=content-type;host, Signature=[0-9a-f]{64}$/);
  assert.equal(calls[0].headers["X-TC-Action"], "GeneralAccurateOCR");
  assert.deepEqual([calls[0].body.IsPdf, calls[1].body.PdfPageNumber], [true, 2]);
  const down = tencentEngine({ secretId: "a", secretKey: "b", fetchImpl: async () => { throw new TypeError("fetch failed"); } });
  await assert.rejects(down.recognize({ bytes: Buffer.from("x"), mediaType: "image/png" }), { code: "OCR_UNAVAILABLE", retryable: true });
});

test("OCR is off unless configured; Tencent needs its own keys", () => {
  assert.equal(ocrEngine({}), null);
  assert.equal(ocrEngine({ EVIDENCE_OCR_PROVIDER: "off" }), null);
  assert.equal(ocrEngine({ EVIDENCE_OCR_PROVIDER: "tesseract" }).name, "tesseract");
  assert.throws(() => ocrEngine({ EVIDENCE_OCR_PROVIDER: "tencent" }), { code: "OCR_MISCONFIGURED" });
  assert.throws(() => ocrEngine({ EVIDENCE_OCR_PROVIDER: "somebody-else" }), { code: "OCR_MISCONFIGURED" });
});

// The parse job with a picture: OCR only where allowed, otherwise a person reads it as before.
function harness(job) {
  const bytes = Buffer.from("png-bytes");
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  const finished = [];
  const db = { enqueueEvidenceParseJobs: async () => 0, claimEvidenceParseJob: async () => ({ id: "j1", attempt: 1, objectKey: "k", byteLength: bytes.length, sha256: sha, mediaType: "image/png", ...job }),
    finishEvidenceParseJob: async (outcome) => { finished.push(outcome); return true; } };
  const stored = new Map();
  const store = { get: async () => bytes, put: async (key, body) => { stored.set(key, body); } };
  const parser = { name: "p", version: "1", parse: async () => { throw Object.assign(new Error("IMAGE_NO_TEXT"), { code: "IMAGE_NO_TEXT", manualReview: true }); } };
  return { db, store, parser, finished, stored };
}
const engine = (pages) => ({ name: "fake", version: async () => "1", recognize: async () => pages });

test("a picture is read by OCR only where the enterprise turned its Agent on", async () => {
  const on = harness({ agentEnabled: true });
  const ocr = { engine: engine([{ lines: [{ text: "2026-07 13,100 Nm³", confidence: 92 }] }]), allowed: (job) => job.agentEnabled };
  assert.equal((await processParseJob(on.db, on.store, on.parser, ocr)).status, "SUCCEEDED");
  const saved = JSON.parse([...on.stored.values()][0].toString());
  assert.deepEqual([saved.format, saved.engine.name, saved.pages[0].lines[0].text], ["OCR", "fake", "2026-07 13,100 Nm³"]);
  assert.equal(on.finished[0].derivative.stats.format, "OCR");

  const off = harness({ agentEnabled: false });
  assert.deepEqual(await processParseJob(off.db, off.store, off.parser, ocr).then((r) => [r.status, r.errorCode]), ["NEEDS_MANUAL_REVIEW", "IMAGE_NO_TEXT"]);
  const none = harness({ agentEnabled: true });
  assert.deepEqual(await processParseJob(none.db, none.store, none.parser).then((r) => [r.status, r.errorCode]), ["NEEDS_MANUAL_REVIEW", "IMAGE_NO_TEXT"], "without OCR configured nothing changes");
});

test("an OCR outage is retried; a scan with no text goes to a person", async () => {
  const down = harness({ agentEnabled: true });
  const failing = { name: "fake", version: async () => "1", recognize: async () => { throw Object.assign(new Error("x"), { code: "OCR_UNAVAILABLE", retryable: true }); } };
  await processParseJob(down.db, down.store, down.parser, { engine: failing, allowed: () => true });
  assert.deepEqual([down.finished[0].status, down.finished[0].errorCode, down.finished[0].retryable], ["FAILED", "OCR_UNAVAILABLE", true]);
  const blank = harness({ agentEnabled: true });
  await processParseJob(blank.db, blank.store, blank.parser, { engine: engine([{ lines: [] }]), allowed: () => true });
  assert.deepEqual([blank.finished[0].status, blank.finished[0].errorCode], ["NEEDS_MANUAL_REVIEW", "OCR_NO_TEXT"]);
});

test("a PDF that cannot be opened is not sent to OCR", async () => {
  await assert.rejects(recognizeDocument(engine([]), { bytes: Buffer.from("not a pdf"), mediaType: "application/pdf" }));
});

test("only a whole Nm token with a stray mark is corrected", () => {
  for (const [input, output] of [["22,400 Nm;", "22,400 Nm³"], ["合计 39,800 Nms", "合计 39,800 Nm³"], ["| Nm} |", "| Nm³ |"]]) assert.equal(correctUnits(input).text, output);
  for (const input of ["NmX value", "SNm? x", "Nm³ ok", "Nm3"]) assert.deepEqual(correctUnits(input), { text: input, corrections: [] });
  const out = toOcrDerivative([{ lines: [{ text: "22,400 Nm³", confidence: 60, corrections: [{ from: "Nm;", to: "Nm³" }] }] }], { name: "t" });
  assert.deepEqual([out.pages[0].lines[0].corrections, out.stats.correctedLines, out.stats.warnings.includes("OCR_UNIT_CORRECTED")], [[{ from: "Nm;", to: "Nm³" }], 1, true]);
});
