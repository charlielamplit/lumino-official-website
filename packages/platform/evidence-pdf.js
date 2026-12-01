"use strict";

const path = require("node:path");

// Text that is really in the file. Scans, invisible OCR layers, rotated or
// unmapped text are left to a person: nothing here recognises pictures.
const LIMITS = { pages: 60, items: 100000, operators: 400000 };

function review(code) {
  return Object.assign(new Error(code), { code, manualReview: true });
}

async function loadPdfjs() {
  try { return await import("pdfjs-dist/legacy/build/pdf.mjs"); }
  catch { throw Object.assign(new Error("PDF reader unavailable"), { code: "PDF_READER_UNAVAILABLE" }); }
}

// Some writers store radicals that look like ordinary characters, so names never match.
// Not full NFKC: that would turn "m³" into "m3" and lose what the document says.
const RADICALS = new Map([["\u2EC1", "虎"], ["\u2EC4", "西"], ["\u2EC5", "见"], ["\u2EC6", "角"], ["\u2EC9", "贝"], ["\u2ECB", "车"], ["\u2ED3", "长"], ["\u2ED4", "门"], ["\u2ED8", "青"], ["\u2ED9", "韦"], ["\u2EDA", "页"], ["\u2EDB", "风"], ["\u2EDC", "飞"], ["\u2EDD", "食"], ["\u2EE2", "马"], ["\u2EE3", "骨"], ["\u2EE4", "鬼"], ["\u2EE5", "鱼"], ["\u2EE6", "鸟"], ["\u2EE9", "黄"], ["\u2EEC", "齐"], ["\u2EEE", "齿"], ["\u2EF0", "龙"], ["\u2EF3", "龟"], ["\u2E9F", "母"], ["\u2EA0", "民"]]);
const ordinary = (text) => text.replace(/[\u2E80-\u2FDF\uF900-\uFAFF]/g, (char) => RADICALS.get(char) || char.normalize("NFKC"));

const multiply = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];

// Invisible text and page-sized pictures mean that what is read is not what is seen.
function inspect({ fnArray, argsArray }, OPS, area) {
  if (fnArray.length > LIMITS.operators) throw review("TOO_LARGE");
  let matrix = [1, 0, 0, 1, 0, 0];
  let mode = 0;
  const stack = [];
  const images = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintImageMaskXObjectGroup]);
  const shows = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  for (let i = 0; i < fnArray.length; i += 1) {
    const op = fnArray[i];
    const args = argsArray[i];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push([matrix, mode]);
      if (op === OPS.paintFormXObjectBegin && args?.[0]) matrix = multiply(matrix, args[0]);
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) [matrix, mode] = stack.pop() || [[1, 0, 0, 1, 0, 0], 0];
    else if (op === OPS.transform) matrix = multiply(matrix, args);
    else if (op === OPS.setTextRenderingMode) mode = Array.isArray(args) ? args[0] : args;
    else if (shows.has(op) && (mode === 3 || mode === 7)) throw review("INVISIBLE_TEXT");
    else if (images.has(op) && Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]) > area * 0.5) throw review("SCANNED_PAGE");
  }
}

function toLines(items) {
  const words = items.filter((item) => item.str?.trim()).map((item) => {
    const [a, b, c, d, x, y] = item.transform;
    if (Math.abs(b) > Math.abs(a) * 0.02 || Math.abs(c) > Math.abs(d) * 0.4 || a <= 0) throw review("ROTATED_TEXT");
    const text = ordinary(item.str);
    if (/[\uFFFD\uE000-\uF8FF\u2E80-\u2FDF\u0000-\u0008]/.test(text)) throw review("UNREADABLE_TEXT");
    return { text, x, y, width: item.width, size: Math.abs(d) || item.height || 10 };
  }).sort((p, q) => q.y - p.y || p.x - q.x);
  const lines = [];
  for (const word of words) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - word.y) <= Math.min(line.size, word.size) * 0.4) line.words.push(word);
    else lines.push({ y: word.y, size: word.size, words: [word] });
  }
  return lines.map((line) => {
    let text = "";
    let end = null;
    for (const word of line.words.sort((p, q) => p.x - q.x)) {
      const gap = end === null ? 0 : word.x - end;
      // Text printed over other text cannot be put in a reliable order.
      const tight = /[，。、；：》）」』】]$/.test(text) || /^[，。、；：《（「『【]/.test(word.text); // full-width punctuation is set closer
      if (end !== null && gap < -word.size * (tight ? 0.7 : 0.5)) throw review("OVERLAPPING_TEXT");
      text += end === null || gap < word.size * 0.15 ? word.text : gap < word.size * 0.9 ? ` ${word.text}` : ` | ${word.text}`;
      end = word.x + word.width;
    }
    return text.replace(/\s+/g, " ").trim();
  });
}

async function parsePdf(bytes) {
  const pdfjs = await loadPdfjs();
  const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, useWasm: false, stopAtErrors: true,
    enableXfa: false, verbosity: 0, cMapUrl: `${root}/cmaps/`, cMapPacked: true, standardFontDataUrl: `${root}/standard_fonts/` });
  let document;
  try { document = await task.promise; } catch (error) {
    throw review(error?.name === "PasswordException" ? "ENCRYPTED_FILE" : "MALFORMED_FILE");
  }
  try {
    if (document.numPages > LIMITS.pages) throw review("TOO_LARGE");
    const fields = await document.getFieldObjects();
    if (Object.values(fields || {}).flat().some((field) => field.type !== "signature" && field.value)) throw review("FORM_FIELDS");
    const layers = await document.getOptionalContentConfig();
    if ([...layers].some(([, group]) => group.visible === false)) throw review("HIDDEN_CONTENT");
    const pages = [];
    let total = 0;
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const [x1, y1, x2, y2] = page.view;
      const content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: true });
      total += content.items.length;
      if (total > LIMITS.items) throw review("TOO_LARGE");
      inspect(await page.getOperatorList(), pdfjs.OPS, Math.abs((x2 - x1) * (y2 - y1)));
      const lines = toLines(content.items);
      if (!lines.length) throw review("PAGE_WITHOUT_TEXT");
      pages.push({ page: number, lines: lines.map((text, index) => ({ line: index + 1, text })) });
      page.cleanup();
    }
    return { format: "PDF", pages, stats: { format: "PDF", pages: pages.length, lines: pages.reduce((sum, page) => sum + page.lines.length, 0), warnings: [] } };
  } catch (error) {
    if (error.manualReview) throw error;
    throw review("MALFORMED_FILE");
  } finally { await task.destroy(); }
}

module.exports = { parsePdf, loadPdfjs };
