"use strict";

const { zipReader } = require("./evidence-zip.js");

// Reads stored values, never what a formula would compute. Anything a person would
// see differently from the stored value (hidden rows, scaled formats) is refused.
const LIMITS = { sheets: 50, rows: 50000, columns: 200, cells: 200000, chars: 4000000 };

const SHEET_ONLY = new Set(["HIDDEN_CONTENT", "NUMBER_FORMAT_UNSUPPORTED", "ERROR_CELLS", "FORMULA_WITHOUT_VALUE", "DATE_INVALID"]);

function review(code) {
  return Object.assign(new Error(code), { code, manualReview: true });
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec, hex, name) => {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
  if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  return ENTITIES[name] ?? whole;
});

function* tags(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw review("MALFORMED_FILE");
  for (const match of xml.matchAll(/<(?:[^"'<>]|"[^"<]*"|'[^'<]*')+>|[^<]+/g)) {
    const token = match[0];
    if (token[0] !== "<") { yield { text: decode(token) }; continue; }
    if (token[1] === "?" || token[1] === "!") continue;
    const parts = /^<(\/?)(?:[\w.-]+:)?([\w.-]+)/.exec(token);
    if (!parts) throw review("MALFORMED_FILE");
    const attrs = {};
    for (const [, name, double, single] of token.matchAll(/\s(?:[\w.-]+:)?([\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[name] = decode(double ?? single);
    const close = parts[1] === "/";
    yield { name: parts[2], open: !close, close: close || token.endsWith("/>"), attrs };
  }
}

const isTrue = (value) => value === "1" || value === "true";

function sharedStrings(xml) {
  const list = [];
  let text = null;
  let inT = false;
  let phonetic = false;
  for (const tag of tags(xml)) {
    if (tag.text !== undefined) { if (text !== null && inT && !phonetic) text += tag.text; continue; }
    if (tag.name === "si") { if (tag.open) text = ""; if (tag.close) { list.push(text); text = null; } }
    else if (tag.name === "t") inT = tag.open && !tag.close;
    else if (tag.name === "rPh") phonetic = tag.open && !tag.close;
  }
  return list;
}

const DATE = new Set([14, 15, 16, 22, 28, 29, 30, 31, 51, 53, 54, 58]);
const MONTH = new Set([17, 27, 36, 50, 52, 57]);
const TIME = new Set([18, 19, 20, 21, 32, 33, 34, 35, 45, 46, 47, 55, 56]);

function classify(id, custom) {
  const raw = custom.get(id);
  if (raw === undefined) return DATE.has(id) ? "date" : MONTH.has(id) ? "month" : TIME.has(id) ? "time" : id === 9 || id === 10 ? "percent" : "number";
  const literals = [...raw.matchAll(/"([^"]*)"|\\(.)/g)].map((match) => match[1] ?? match[2]).join("");
  const code = raw.replace(/"[^"]*"|\\.|\[[^\]]*\]|[_*]./g, "").toLowerCase();
  const day = /d/.test(code), year = /y|e(?![+-])/.test(code), clock = /h|s/.test(code), month = /m/.test(code);
  if (!/[0#?]/.test(code) || clock) {
    if (day && (month || year)) return "date";
    if (month && year) return "month";
    if (year) return "year";
    if (clock || month || day) return "time";
  }
  // "0.0," shows thousands and 0"万" shows ten-thousands: not the stored value.
  if (/[0#?],+(?:[^0#?.,]|$)/.test(code) || /[\p{L}\p{N}×]/u.test(literals) || /[\p{Script=Han}]/u.test(code)) return "refused";
  return /%/.test(code) ? "percent" : "number";
}

function styles(xml) {
  const custom = new Map();
  const formats = [];
  let inXfs = false;
  for (const tag of tags(xml)) {
    if (tag.name === "numFmt" && tag.open) custom.set(Number(tag.attrs.numFmtId), tag.attrs.formatCode || "");
    else if (tag.name === "cellXfs") inXfs = tag.open && !tag.close;
    else if (tag.name === "xf" && tag.open && inXfs) formats.push(Number(tag.attrs.numFmtId || 0));
  }
  return formats.map((id) => classify(id, custom));
}

// Excel keeps 15 significant digits; the rest is binary noise such as 0.30000000000000004.
function plain(raw, shift = 0) {
  if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(Number(raw))) throw review("MALFORMED_FILE");
  const [mantissa, exponent] = Number(raw).toExponential(14).split("e");
  const negative = mantissa.startsWith("-");
  const digits = mantissa.replace("-", "").replace(".", "");
  const point = 1 + Number(exponent) + shift;
  const padded = point <= 0 ? "0".repeat(1 - point) + digits : digits.padEnd(point, "0");
  const at = Math.max(point, 1);
  const fraction = padded.slice(at).replace(/0+$/, "");
  const text = fraction ? `${padded.slice(0, at)}.${fraction}` : padded.slice(0, at);
  return negative && text !== "0" ? `-${text}` : text;
}

function dateText(raw, kind, date1904) {
  const serial = Math.floor(Number(raw));
  // Serials up to 60 fall in Excel's fictitious February 1900.
  if (!Number.isFinite(serial) || serial < (date1904 ? 0 : 61) || serial > 2958465) throw review("DATE_INVALID");
  const iso = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + serial * 86400000).toISOString();
  return iso.slice(0, { date: 10, month: 7, year: 4 }[kind]);
}

function column(ref) {
  const match = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref || "");
  if (!match) throw review("MALFORMED_FILE");
  return { col: [...match[1]].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0), letters: match[1], row: Number(match[2]) };
}

function readSheet(xml, { strings, kinds, date1904, budget, warnings }) {
  const rows = [];
  const hiddenColumns = [];
  let row = null;
  let cell = null;
  let target = null; // v | t
  let phonetic = false;
  const endCell = () => {
    const { attrs, value, text, hasFormula } = cell;
    const type = attrs.t || "n";
    let out = null;
    if (type === "e") throw review("ERROR_CELLS");
    if (type === "inlineStr") out = text;
    else if (hasFormula && value === null) throw review("FORMULA_WITHOUT_VALUE");
    else if (value !== null) {
      if (type === "s") {
        if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) throw review("MALFORMED_FILE");
        out = strings[Number(value)];
      } else if (type === "str" || type === "d") out = value;
      else if (type === "b") out = value === "1" ? "TRUE" : "FALSE";
      else {
        const kind = kinds[Number(attrs.s || 0)] || "number";
        if (kind === "refused") throw review("NUMBER_FORMAT_UNSUPPORTED");
        out = ["date", "month", "year"].includes(kind) ? dateText(value, kind, date1904) : kind === "percent" ? `${plain(value, 2)}%` : plain(value);
      }
    }
    if (hasFormula) warnings.add("FORMULA_VALUES");
    out = (out ?? "").replace(/\s+/g, " ").trim();
    if (out) {
      const place = column(attrs.r);
      if (place.row !== row.row) throw review("MALFORMED_FILE");
      if (row.hidden || hiddenColumns.some(([min, max]) => place.col >= min && place.col <= max)) throw review("HIDDEN_CONTENT");
      budget.cells += 1;
      budget.chars += out.length;
      if (budget.cells > LIMITS.cells || budget.chars > LIMITS.chars || place.col > LIMITS.columns) throw review("TOO_LARGE");
      row.cells.push({ col: place.letters, text: out });
    }
    cell = null;
  };
  for (const tag of tags(xml)) {
    if (tag.text !== undefined) {
      if (cell && target === "v") cell.value = (cell.value ?? "") + tag.text;
      else if (cell && target === "t" && !phonetic) cell.text += tag.text;
      continue;
    }
    const { name, open, close, attrs } = tag;
    if (name === "col" && open && (isTrue(attrs.hidden) || Number(attrs.width) === 0)) hiddenColumns.push([Number(attrs.min), Number(attrs.max)]);
    else if (name === "row") {
      if (open) {
        if (!/^\d{1,7}$/.test(attrs.r || "")) throw review("MALFORMED_FILE");
        row = { row: Number(attrs.r), cells: [], hidden: isTrue(attrs.hidden) || (attrs.ht !== undefined && Number(attrs.ht) === 0) };
      }
      if (close && row) {
        if (row.cells.length) rows.push({ row: row.row, cells: row.cells });
        if (rows.length > LIMITS.rows) throw review("TOO_LARGE");
        row = null;
      }
    } else if (name === "c" && row) {
      if (open) cell = { attrs, value: null, text: "", hasFormula: false };
      if (close && cell) endCell();
    } else if (cell && name === "f") { if (open) cell.hasFormula = true; target = null; }
    else if (cell && name === "v") { target = open && !close ? "v" : null; }
    else if (cell && name === "t") { target = open && !close ? "t" : null; }
    else if (cell && name === "rPh") phonetic = open && !close;
    else if (name === "mergeCell" && open) warnings.add("MERGED_CELLS");
  }
  return rows;
}

function parseXlsx(bytes) {
  const zip = zipReader(bytes);
  let date1904 = false;
  const sheets = [];
  for (const tag of tags(zip.read("xl/workbook.xml"))) {
    if (!tag.open) continue;
    if (tag.name === "workbookPr") date1904 = isTrue(tag.attrs.date1904);
    if (tag.name === "sheet") sheets.push(tag.attrs);
  }
  if (!sheets.length) throw review("EMPTY_CONTENT");
  if (sheets.length > LIMITS.sheets) throw review("TOO_LARGE");
  const targets = new Map();
  for (const tag of tags(zip.read("xl/_rels/workbook.xml.rels"))) if (tag.name === "Relationship" && tag.open) targets.set(tag.attrs.Id, tag.attrs);
  const strings = zip.has("xl/sharedStrings.xml") ? sharedStrings(zip.read("xl/sharedStrings.xml")) : [];
  const kinds = zip.has("xl/styles.xml") ? styles(zip.read("xl/styles.xml")) : [];
  const budget = { cells: 0, chars: 0 };
  const warnings = new Set();
  const result = [];
  const skipped = [];
  for (const [index, sheet] of sheets.entries()) {
    const relation = targets.get(sheet.id);
    if (!relation) throw review("MALFORMED_FILE");
    if (!/\/worksheet$/.test(relation.Type || "")) continue; // chart sheets hold no cells
    const target = relation.Target.startsWith("/") ? relation.Target.slice(1) : `xl/${relation.Target}`;
    let rows;
    try {
      rows = readSheet(zip.read(target), { strings, kinds, date1904, budget, warnings });
      if (!rows.length) continue;
      if (sheet.state && sheet.state !== "visible") throw review("HIDDEN_CONTENT");
    } catch (error) {
      // One sheet that cannot be trusted does not hide the others; it is named instead.
      if (!SHEET_ONLY.has(error.code)) throw error;
      skipped.push({ name: sheet.name || "", code: error.code });
      continue;
    }
    result.push({ index: index + 1, name: sheet.name || "", rows });
  }
  if (!result.length) throw review(skipped[0]?.code || "EMPTY_CONTENT");
  return { format: "XLSX", sheets: result, skipped, stats: { format: "XLSX", skippedSheets: skipped, sheets: result.length, rows: result.reduce((sum, item) => sum + item.rows.length, 0), warnings: [...warnings].sort() } };
}

module.exports = { parseXlsx };
