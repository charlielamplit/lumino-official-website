const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { writeXlsx, crc32 } = require("../xlsx-writer.js");
const { parseXlsx } = require("../evidence-xlsx.js");

test("written workbooks read back with text, numbers and escaped characters", () => {
  const bytes = writeXlsx([{ name: "说明", rows: [["项目", "内容"], ["企业", "甲 & <乙>"], ["数值", 2.5]], widths: [10, 40] }, { name: "产品", rows: [["CN"], ["72085120"]] }]);
  const book = parseXlsx(bytes);
  assert.deepEqual(book.sheets.map((sheet) => [sheet.name, sheet.rows.map((row) => row.cells.map((cell) => cell.text))]),
    [["说明", [["项目", "内容"], ["企业", "甲 & <乙>"], ["数值", "2.5"]]], ["产品", [["CN"], ["72085120"]]]]);
});

test("the same input gives the same bytes, and bad sheets are refused", () => {
  const sheets = [{ name: "a", rows: [["x", 1]] }];
  assert.ok(writeXlsx(sheets).equals(writeXlsx(sheets)));
  assert.throws(() => writeXlsx([]));
  assert.throws(() => writeXlsx([{ name: "a", rows: [] }, { name: "a", rows: [] }]));
});

test("the checksum matches the standard CRC-32", () => {
  const data = Buffer.from("123456789");
  assert.equal(crc32(data), 0xcbf43926);
  assert.equal(crc32(data), zlib.crc32 ? zlib.crc32(data) : 0xcbf43926);
});
