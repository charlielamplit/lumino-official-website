const test = require("node:test");
const assert = require("node:assert/strict");
const { parseEvidence } = require("../evidence-parse.js");

const CSV = "text/csv; charset=utf-8";
const TXT = "text/plain; charset=utf-8";
const parse = (value, mediaType = CSV) => parseEvidence({ bytes: Buffer.isBuffer(value) ? value : Buffer.from(value), mediaType, sha256: "a".repeat(64) });
const code = (value, expected, mediaType) => assert.throws(() => parse(value, mediaType), (error) => error.code === expected && error.manualReview === true);

test("CSV keeps raw strings with source lines", () => {
  const result = parse('﻿月份,用量,单位\r\n2026-01,"1,234.50",Nm3\r\n\r\n2026-02,0099,Nm3\r\n');
  assert.equal(result.delimiter, ",");
  assert.deepEqual(result.rows, [
    { line: 1, cells: ["月份", "用量", "单位"] },
    { line: 2, cells: ["2026-01", "1,234.50", "Nm3"] },
    { line: 4, cells: ["2026-02", "0099", "Nm3"] },
  ]);
  assert.deepEqual(result.stats, { format: "CSV", rows: 3, columns: 3, raggedRows: 0, warnings: [] });
});

test("quoted newlines and quotes keep the line number of the record start", () => {
  const { rows } = parse('a,b\n"x\ny","he said ""hi"""\nc,d');
  assert.deepEqual(rows, [{ line: 1, cells: ["a", "b"] }, { line: 2, cells: ["x\ny", 'he said "hi"'] }, { line: 4, cells: ["c", "d"] }]);
});

test("semicolon files with decimal commas are not split on the comma", () => {
  const result = parse("month;gas\n2026-01;1,5\n2026-02;2,5\n");
  assert.equal(result.delimiter, ";");
  assert.deepEqual(result.rows[1].cells, ["2026-01", "1,5"]);
});

test("ambiguous, malformed and unreadable files go to manual review instead of guessing", () => {
  code("1,5;2,5\n3,5;4,5\n", "AMBIGUOUS_DELIMITER");
  code("Invoice\nmonth;gas\na;1,5\nb;2,5\nc;3,5\nd;4,5;note\n", "AMBIGUOUS_DELIMITER");
  code("gas\n100\n1,234\n99\n", "AMBIGUOUS_DELIMITER");
  code('a,b\n"open,1\n', "MALFORMED_CSV");
  code('a,b\n"x"y,1\n', "MALFORMED_CSV");
  code(" \r\n\t\n", "EMPTY_CONTENT");
  code(",,,\n,,,\n", "EMPTY_CONTENT");
  code(Buffer.from([0xc4, 0xea, 0xd4, 0xc2]), "UNSUPPORTED_ENCODING");
  code("a\0b", "BINARY_CONTENT");
  code("x\n".repeat(50001), "TOO_LARGE");
  code("x\n".repeat(50001), "TOO_LARGE", TXT);
  code(`${"a,".repeat(300)}b\n`, "TOO_LARGE");
  code("%PDF-1.7", "UNSUPPORTED_FORMAT", "application/pdf");
});

test("ragged and single-column tables are flagged, not repaired", () => {
  const ragged = parse("title\na,b\nc,d\ne,f\n");
  assert.deepEqual(ragged.stats, { format: "CSV", rows: 4, columns: 2, raggedRows: 1, warnings: ["RAGGED_ROWS"] });
  assert.deepEqual(ragged.rows[0].cells, ["title"]);
  const single = parse("gas\n100\n200\n");
  assert.equal(single.delimiter, null);
  assert.deepEqual(single.stats.warnings, ["SINGLE_COLUMN"]);
});

test("TXT keeps non-empty lines with their numbers", () => {
  const result = parse("天然气\n\n用量: 100 Nm3\r\n", TXT);
  assert.deepEqual(result.lines, [{ line: 1, text: "天然气" }, { line: 3, text: "用量: 100 Nm3" }]);
});
