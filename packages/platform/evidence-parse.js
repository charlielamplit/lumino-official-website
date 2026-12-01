"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { XLSX } = require("./evidence-formats.js");

// Deterministic reader. It keeps every value as the original string with
// a line/column locator and never infers numbers, units, periods or headers.
const PARSER_NAME = "text-table";
const PARSER_VERSION = "2";
const THREAD = { timeoutMs: 60000, memoryMb: 512 };
const LIMITS = { bytes: 3 * 1024 * 1024, lines: 50000, columns: 200, cells: 500000 };
const DELIMITERS = [",", ";", "\t"];

function review(code) {
  return Object.assign(new Error(code), { code, manualReview: true });
}

function decode(bytes) {
  if (bytes.length > LIMITS.bytes) throw review("TOO_LARGE");
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw review("UNSUPPORTED_ENCODING"); }
  if (text.includes("\0")) throw review("BINARY_CONTENT");
  if (!text.trim()) throw review("EMPTY_CONTENT");
  return text;
}

function parseLines(text) {
  const all = text.split(/\r\n|\n|\r/);
  if (all.length > LIMITS.lines) throw review("TOO_LARGE");
  return all.map((value, index) => ({ line: index + 1, text: value })).filter((item) => item.text.trim());
}

// RFC 4180 with one leniency: a quote inside an unquoted field is literal.
function parseDelimited(text, delimiter) {
  const rows = [];
  let cells = [], field = "", line = 1, startLine = 1, total = 0;
  let state = "start"; // start | plain | quoted | closed
  const endField = () => {
    cells.push(field);
    field = "";
    state = "start";
    if (cells.length > LIMITS.columns || ++total > LIMITS.cells) throw review("TOO_LARGE");
  };
  const endRow = () => {
    endField();
    if (cells.some((cell) => cell.trim())) rows.push({ line: startLine, cells });
    cells = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    let char = text[i];
    if (char === "\r") {
      if (text[i + 1] === "\n") i += 1;
      char = "\n";
    }
    if (char === "\n" && ++line > LIMITS.lines) throw review("TOO_LARGE");
    if (state === "quoted") {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') { field += '"'; i += 1; }
      else state = "closed";
    } else if (char === delimiter) endField();
    else if (char === "\n") { endRow(); startLine = line; }
    else if (state === "closed") throw review("MALFORMED_CSV");
    else if (state === "start" && char === '"') state = "quoted";
    else { field += char; state = "plain"; }
  }
  if (state === "quoted") throw review("MALFORMED_CSV");
  if (cells.length || field || state !== "start") endRow();
  return rows;
}

function shape(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(row.cells.length, (counts.get(row.cells.length) || 0) + 1);
  const [columns, hits] = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return { columns, consistency: hits / rows.length };
}

function parseCsv(text) {
  const candidates = [];
  let failure = null;
  for (const delimiter of DELIMITERS) {
    try {
      const rows = parseDelimited(text, delimiter);
      // Nothing but separators is a blank table whichever way it is read.
      if (!rows.length) throw review("EMPTY_CONTENT");
      candidates.push({ delimiter, rows, ...shape(rows) });
    } catch (error) {
      if (!error.manualReview) throw error;
      if (error.code === "EMPTY_CONTENT") throw error;
      failure = failure || error;
    }
  }
  const tables = candidates.filter((item) => item.columns > 1).sort((a, b) => b.consistency - a.consistency);
  // "1,5;2,5" splits cleanly both ways, and decimal commas can out-vote a ragged
  // semicolon table: guessing would silently change numbers.
  const [best, runnerUp] = tables;
  if (runnerUp && (runnerUp.consistency === best.consistency
    || (best.consistency < 1 && runnerUp.consistency >= 0.5))) throw review("AMBIGUOUS_DELIMITER");
  if (best) return best;
  const single = candidates.find((item) => item.columns === 1 && item.consistency === 1);
  if (single && !failure) {
    if (candidates.some((item) => item.consistency < 1)) throw review("AMBIGUOUS_DELIMITER");
    return { ...single, delimiter: null };
  }
  throw failure || review("AMBIGUOUS_DELIMITER");
}

function parseEvidence({ bytes, mediaType, sha256 }) {
  const text = decode(bytes);
  const base = { schemaVersion: 1, parser: { name: PARSER_NAME, version: PARSER_VERSION }, sourceSha256: sha256, encoding: "utf-8" };
  if (mediaType === "text/plain; charset=utf-8") {
    const lines = parseLines(text);
    return { ...base, format: "TXT", lines, stats: { format: "TXT", lines: lines.length, warnings: [] } };
  }
  if (mediaType !== "text/csv; charset=utf-8") throw review("UNSUPPORTED_FORMAT");
  const { rows, columns, delimiter } = parseCsv(text);
  const ragged = rows.filter((row) => row.cells.length !== columns).length;
  const warnings = [...(ragged ? ["RAGGED_ROWS"] : []), ...(delimiter === null ? ["SINGLE_COLUMN"] : [])];
  return { ...base, format: "CSV", delimiter, rows,
    stats: { format: "CSV", rows: rows.length, columns, raggedRows: ragged, warnings } };
}

async function parseDocument({ bytes, mediaType, sha256 }) {
  if (mediaType.startsWith("text/")) return parseEvidence({ bytes, mediaType, sha256 });
  if (mediaType.startsWith("image/")) throw review("IMAGE_NO_TEXT");
  const base = { schemaVersion: 1, parser: { name: PARSER_NAME, version: PARSER_VERSION }, sourceSha256: sha256 };
  if (mediaType === XLSX) return { ...base, ...require("./evidence-xlsx.js").parseXlsx(bytes) };
  if (mediaType === "application/pdf") return { ...base, ...await require("./evidence-pdf.js").parsePdf(bytes) };
  throw review("UNSUPPORTED_FORMAT");
}

// Binary formats are read in a thread that can be stopped: a crafted file may
// otherwise hold the worker or exhaust its memory.
function parseIsolated(input, { timeoutMs, memoryMb } = THREAD, script = path.join(__dirname, "evidence-parse-thread.js")) {
  if (!["application/pdf", XLSX].includes(input.mediaType)) return parseDocument(input);
  return new Promise((resolve, reject) => {
    const thread = new Worker(script, { workerData: { ...input, bytes: new Uint8Array(input.bytes) }, env: {}, stdout: true, stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: memoryMb, maxYoungGenerationSizeMb: 64 } });
    const timer = setTimeout(() => finish(reject, review("PARSE_TIMEOUT")), timeoutMs);
    function finish(settle, value) {
      clearTimeout(timer);
      settle(value);
      void thread.terminate();
    }
    thread.once("message", (message) => (message.parsed ? finish(resolve, message.parsed)
      : finish(reject, message.code ? review(message.code) : Object.assign(new Error("parser failed"), { code: message.failure }))));
    thread.once("error", (error) => finish(reject, error.code === "ERR_WORKER_OUT_OF_MEMORY" ? review("TOO_LARGE") : error));
    thread.once("exit", () => finish(reject, new Error("parser exited")));
  });
}

module.exports = { PARSER_NAME, PARSER_VERSION, parseEvidence, parseDocument, parseIsolated };
