"use strict";

// Scans and photos (#204). When a file has no text the parser can trust (a picture, or
// a PDF page that is a picture), an OCR engine reads it into the same page-and-line shape
// as a text PDF, so locating, quoting and named confirmation work unchanged. Every value
// read this way is flagged for checking against the original. Off unless configured.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

// A picture, a page that is a picture, or a page with no text at all (a scan without a text layer).
const OCR_CODES = new Set(["IMAGE_NO_TEXT", "SCANNED_PAGE", "PAGE_WITHOUT_TEXT"]);
const LIMITS = { pages: 10, lines: 2000, seconds: 120 };
const LOW_CONFIDENCE = 80;

function review(code) {
  return Object.assign(new Error(code), { code, manualReview: true });
}

// Pages of lines, numbered from 1, in reading order; confidence 0–100 when the engine gives one.
function toOcrDerivative(pages, engine) {
  const out = pages.slice(0, LIMITS.pages).map((page, index) => ({
    page: index + 1,
    lines: page.lines.map((line) => ({ text: String(line.text || "").replace(/\s+/g, " ").trim(), confidence: line.confidence ?? null, ...(line.corrections ? { corrections: line.corrections } : {}) }))
      .filter((line) => line.text).map((line, at) => ({ line: at + 1, ...line })),
  }));
  const lines = out.reduce((sum, page) => sum + page.lines.length, 0);
  if (!lines) throw review("OCR_NO_TEXT");
  if (lines > LIMITS.lines) throw review("TOO_LARGE");
  const low = out.reduce((sum, page) => sum + page.lines.filter((line) => line.confidence !== null && line.confidence < LOW_CONFIDENCE).length, 0);
  const corrected = out.reduce((sum, page) => sum + page.lines.filter((line) => line.corrections).length, 0);
  return { format: "OCR", engine, pages: out,
    stats: { format: "OCR", pages: out.length, lines, lowConfidenceLines: low, correctedLines: corrected,
      warnings: ["OCR_TEXT", ...(low ? ["OCR_LOW_CONFIDENCE"] : []), ...(corrected ? ["OCR_UNIT_CORRECTED"] : [])] } };
}

const run = (file, args, options = {}) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: LIMITS.seconds * 1000, maxBuffer: 32 * 1024 * 1024, ...options }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});

// Tesseract's TSV, level 4 rows are lines; words (level 5) carry text and confidence.
function linesFromTsv(tsv) {
  const lines = new Map();
  for (const row of String(tsv).split("\n").slice(1)) {
    const cells = row.split("\t");
    if (cells.length < 12 || cells[0] !== "5") continue;
    const key = cells.slice(1, 5).join(".");
    const text = cells[11];
    if (!text?.trim()) continue;
    const entry = lines.get(key) || { words: [], confidences: [] };
    entry.words.push(text);
    if (Number(cells[10]) >= 0) entry.confidences.push(Number(cells[10]));
    lines.set(key, entry);
  }
  return [...lines.values()].map((entry) => {
    // Chinese has no spaces between words; Latin words keep theirs.
    const raw = entry.words.reduce((all, word) => (all && /[一-鿿]$/.test(all) && /^[一-鿿]/.test(word) ? all + word : all ? `${all} ${word}` : word), "");
    const { text, corrections } = correctUnits(raw);
    return { text, confidence: entry.confidences.length ? Math.round(Math.min(...entry.confidences)) : null, ...(corrections.length ? { corrections } : {}) };
  });
}

// Tesseract reads the superscript in "Nm³" as a stray mark ("Nm?", "Nm;", "Nms"). Only that
// unit, only as a whole token, and every change is kept so a reviewer can see it.
function correctUnits(text) {
  const corrections = [];
  const fixed = text.replace(/(^|[\s|（(])Nm[?;:}\]’'s](?=$|[\s|)）,，])/g, (match, lead) => {
    corrections.push({ from: match.slice(lead.length), to: "Nm³" });
    return `${lead}Nm³`;
  });
  return { text: fixed, corrections };
}

// Local engine: nothing leaves the server. PDF pages are rendered at 300 dpi first.
function tesseractEngine({ bin = "tesseract", pdftoppm = "pdftoppm", tessdata = null, languages = "chi_sim+eng" } = {}) {
  const env = tessdata ? { ...process.env, TESSDATA_PREFIX: tessdata } : process.env;
  return {
    name: "tesseract",
    async version() { return String(await run(bin, ["--version"], { env })).split("\n")[0].trim(); },
    async recognize({ bytes, mediaType }) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumino-ocr-"));
      try {
        let images;
        if (mediaType === "application/pdf") {
          fs.writeFileSync(path.join(dir, "in.pdf"), bytes);
          await run(pdftoppm, ["-r", "300", "-png", "-l", String(LIMITS.pages), path.join(dir, "in.pdf"), path.join(dir, "page")]);
          images = fs.readdirSync(dir).filter((name) => name.startsWith("page") && name.endsWith(".png")).sort().map((name) => path.join(dir, name));
        } else {
          images = [path.join(dir, mediaType === "image/png" ? "in.png" : "in.jpg")];
          fs.writeFileSync(images[0], bytes);
        }
        const pages = [];
        // psm 4: one column of text of variable sizes, which keeps table rows together. TSV is asked for
        // by parameter, so a separate language folder without tesseract's config files still works.
        for (const image of images) pages.push({ lines: linesFromTsv(await run(bin, [image, "stdout", "-l", languages, "--psm", "4", "-c", "tessedit_create_tsv=1"], { env })) });
        return pages;
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    },
  };
}

// Tencent Cloud OCR (GeneralAccurateOCR), TC3-HMAC-SHA256 signed. Needs the service turned on
// and its own key pair; one request per PDF page.
function tencentEngine({ secretId, secretKey, region = "ap-shanghai", action = "GeneralAccurateOCR", fetchImpl = fetch, now = () => new Date() } = {}) {
  const host = "ocr.tencentcloudapi.com";
  const hmac = (key, text) => crypto.createHmac("sha256", key).update(text).digest();
  const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
  async function call(payload) {
    const body = JSON.stringify(payload);
    const time = Math.floor(now().getTime() / 1000);
    const date = new Date(time * 1000).toISOString().slice(0, 10);
    const canonical = ["POST", "/", "", `content-type:application/json; charset=utf-8\nhost:${host}\n`, "content-type;host", sha(body)].join("\n");
    const scope = `${date}/ocr/tc3_request`;
    const toSign = ["TC3-HMAC-SHA256", String(time), scope, sha(canonical)].join("\n");
    const signing = hmac(hmac(hmac(`TC3${secretKey}`, date), "ocr"), "tc3_request");
    const signature = crypto.createHmac("sha256", signing).update(toSign).digest("hex");
    let response;
    try {
      response = await fetchImpl(`https://${host}`, { method: "POST", signal: AbortSignal.timeout(LIMITS.seconds * 1000), body, headers: {
        Authorization: `TC3-HMAC-SHA256 Credential=${secretId}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`,
        "Content-Type": "application/json; charset=utf-8", Host: host, "X-TC-Action": action, "X-TC-Version": "2018-11-19",
        "X-TC-Timestamp": String(time), "X-TC-Region": region } });
    } catch { throw Object.assign(new Error("OCR provider unreachable"), { code: "OCR_UNAVAILABLE", retryable: true }); }
    const data = await response.json().catch(() => ({}));
    const error = data?.Response?.Error;
    if (!response.ok || error) {
      // A page with no text is a result, not a failure.
      if (error?.Code === "FailedOperation.ImageNoText") return [];
      throw Object.assign(new Error("OCR failed"), { code: "OCR_UNAVAILABLE", retryable: !error || /RequestLimitExceeded|InternalError/.test(error.Code || "") });
    }
    return (data.Response.TextDetections || []).map((item) => ({ text: item.DetectedText, confidence: item.Confidence ?? null }));
  }
  return {
    name: "tencent-ocr",
    async version() { return `${action}/2018-11-19`; },
    async recognize({ bytes, mediaType, pageCount = 1 }) {
      const base64 = Buffer.from(bytes).toString("base64");
      if (mediaType !== "application/pdf") return [{ lines: await call({ ImageBase64: base64 }) }];
      const pages = [];
      for (let page = 1; page <= Math.min(pageCount, LIMITS.pages); page += 1) pages.push({ lines: await call({ ImageBase64: base64, IsPdf: true, PdfPageNumber: page }) });
      return pages;
    },
  };
}

// The engine this server is configured for, or null (OCR off: files without text go to a person).
function ocrEngine(env = process.env) {
  const kind = String(env.EVIDENCE_OCR_PROVIDER || "").trim().toLowerCase();
  if (!kind || kind === "off") return null;
  if (kind === "tesseract") return tesseractEngine({ bin: env.EVIDENCE_OCR_TESSERACT_BIN || "tesseract", pdftoppm: env.EVIDENCE_OCR_PDFTOPPM_BIN || "pdftoppm",
    tessdata: env.EVIDENCE_OCR_TESSDATA || null, languages: env.EVIDENCE_OCR_LANGUAGES || "chi_sim+eng" });
  if (kind === "tencent") {
    if (!env.EVIDENCE_OCR_SECRET_ID || !env.EVIDENCE_OCR_SECRET_KEY) throw Object.assign(new Error("OCR keys missing"), { code: "OCR_MISCONFIGURED" });
    return tencentEngine({ secretId: env.EVIDENCE_OCR_SECRET_ID, secretKey: env.EVIDENCE_OCR_SECRET_KEY, region: env.EVIDENCE_OCR_REGION || "ap-shanghai" });
  }
  throw Object.assign(new Error("Unknown OCR provider"), { code: "OCR_MISCONFIGURED" });
}

async function pdfPageCount(bytes) {
  const pdfjs = await require("./evidence-pdf.js").loadPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false }).promise;
  try { return doc.numPages; } finally { await doc.destroy(); }
}

async function recognizeDocument(engine, { bytes, mediaType }) {
  const pageCount = mediaType === "application/pdf" ? await pdfPageCount(bytes) : 1;
  if (pageCount > LIMITS.pages) throw review("TOO_LARGE");
  const pages = await engine.recognize({ bytes, mediaType, pageCount });
  return toOcrDerivative(pages, { name: engine.name, version: await engine.version() });
}

module.exports = { OCR_CODES, LOW_CONFIDENCE, toOcrDerivative, linesFromTsv, correctUnits, tesseractEngine, tencentEngine, ocrEngine, recognizeDocument };
