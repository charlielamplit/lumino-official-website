const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { checkEvidenceFile, MEDIA_TYPES, XLSX, MAX_EVIDENCE_BYTES } = require("../evidence-formats.js");
const { parseDocument, parseIsolated } = require("../evidence-parse.js");
const { toSegments } = require("../energy-extraction.js");
const { validatePrecursorItems } = require("../precursor-extraction.js");

function zip(files, { flags = 0 } = {}) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, body] of files) {
    const raw = Buffer.from(body), packed = zlib.deflateRawSync(raw), label = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(flags, 6); head.writeUInt16LE(8, 8); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(label.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(flags, 8); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(label.length, 28); entry.writeUInt32LE(offset, 42);
    local.push(head, label, packed); central.push(entry, label);
    offset += 30 + label.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const WORKSHEET = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
function book(sheets, { formats = [], strings = [], workbookPr = "", extra = [], flags } = {}) {
  const list = (Array.isArray(sheets) ? sheets : [sheets]).map((item) => (typeof item === "string" ? { xml: item } : item));
  return zip([["[Content_Types].xml", "<Types/>"],
    ["xl/workbook.xml", `<workbook xmlns:r="r">${workbookPr}<sheets>${list.map((item, i) => `<sheet name="${item.name || `表${i + 1}`}" sheetId="${i + 1}" r:id="rId${i + 1}" ${item.state ? `state="${item.state}"` : ""}/>`).join("")}</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<Relationships>${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${WORKSHEET}" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`],
    ["xl/styles.xml", `<styleSheet><numFmts>${formats.map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${code.replace(/"/g, "&quot;")}"/>`).join("")}</numFmts><cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/>${formats.map((_, i) => `<xf numFmtId="${164 + i}"/>`).join("")}<xf numFmtId="57"/></cellXfs></styleSheet>`],
    ["xl/sharedStrings.xml", `<sst>${strings.join("")}</sst>`],
    ...list.map((item, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet>${item.xml}</worksheet>`]), ...extra], { flags });
}
const row = (cells, attrs = "", r = 1) => `<row r="${r}" ${attrs}>${cells}</row>`;
const data = (body) => `<sheetData>${body}</sheetData>`;
const read = (bytes, mediaType = XLSX) => parseDocument({ bytes, mediaType, sha256: "a".repeat(64) });
const texts = async (...args) => (await read(book(...args))).sheets.flatMap((sheet) => sheet.rows.map((item) => item.cells.map((cell) => cell.text)));
const refused = (promise, code) => assert.rejects(promise, (error) => error.code === code && error.manualReview === true);

test("a spreadsheet keeps sheet, row and column of every stored value", async () => {
  const parsed = await read(book([{ name: "入库&amp;台账", xml: data(row('<c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>数量(吨)</t></is></c>') + row('<c r="A2" s="1"><v>46027</v></c><c r="C2"><v>120.5</v></c>', "", 2)) }],
    { strings: ["<si><r><t>单据</t></r><r><t>号</t></r><rPh><t>かな</t></rPh></si>"] }));
  assert.deepEqual(parsed.sheets, [{ index: 1, name: "入库&台账", rows: [{ row: 1, cells: [{ col: "A", text: "单据号" }, { col: "C", text: "数量(吨)" }] }, { row: 2, cells: [{ col: "A", text: "2026-01-05" }, { col: "C", text: "120.5" }] }] }]);
  const segments = toSegments(parsed);
  assert.deepEqual(segments[1], { ref: "S1R2", locator: { sheet: "入库&台账", line: 2 }, text: "2026-01-05 | 120.5", scope: 1 });
});

test("numbers lose binary noise only and dates keep their shown precision", async () => {
  const number = async (value) => (await texts(data(row(`<c r="A1"><v>${value}</v></c>`))))[0][0];
  for (const [stored, shown] of [["0.30000000000000004", "0.3"], ["1234567.891", "1234567.891"], ["1E-3", "0.001"], ["1.5E+21", "1500000000000000000000"], ["100", "100"], ["-2.50", "-2.5"], ["0", "0"], ["1200", "1200"]]) assert.equal(await number(stored), shown);
  await refused(read(book(data(row('<c r="A1"><v>NaN</v></c>')))), "MALFORMED_FILE");
  const styled = async (format, value) => (await texts(data(row(`<c r="A1" s="2"><v>${value}</v></c>`)), { formats: [format] }))[0][0];
  assert.equal(await styled('yyyy"年"m"月"d"日"', 46027), "2026-01-05");
  assert.equal(await styled('yyyy"年"m"月"', 46027), "2026-01", "a month is not turned into one day");
  assert.equal(await styled("yyyy", 46027), "2026");
  assert.equal(await styled("[$-804]yyyy/m/d;@", 46027.5), "2026-01-05");
  assert.equal(await styled("0.0%", 0.125), "12.5%");
  assert.equal(await styled('#,##0.00_);[Red](#,##0.00)', 12.5), "12.5");
  assert.equal(await styled('"¥"#,##0.00', 12.5), "12.5");
  assert.equal((await texts(data(row('<c r="A1" s="2"><v>46027</v></c>'))))[0][0], "2026-01", "built-in month format");
  assert.equal((await texts(data(row('<c r="A1" s="1"><v>44565</v></c>')), { workbookPr: '<workbookPr date1904="1"/>' }))[0][0], "2026-01-05");
  await refused(styled("yyyy-mm-dd", 60), "DATE_INVALID");
});

test("formats that show another value than is stored are refused", async () => {
  for (const format of ["#,##0.0,", "0.0,,", '0.0,"k"', '0"万"', '0.00"吨"', "0.0万", '0.00\\k']) {
    await refused(read(book(data(row('<c r="A1" s="2"><v>12500</v></c>')), { formats: [format] })), "NUMBER_FORMAT_UNSUPPORTED");
  }
});

test("content a person does not see, or that has no value, is refused", async () => {
  const cell = '<c r="A1"><v>1</v></c>';
  await refused(read(book(data(row(cell, 'hidden="1"')))), "HIDDEN_CONTENT");
  await refused(read(book(data(row(cell, 'ht="0"')))), "HIDDEN_CONTENT");
  await refused(read(book(`<cols><col min="1" max="2" hidden="1"/></cols>${data(row(cell))}`)), "HIDDEN_CONTENT");
  assert.equal((await texts([data(row(cell)), { xml: data(row(cell)), state: "veryHidden" }])).length, 1, "a hidden sheet is left out");
  assert.equal((await texts([data(row(cell)), { xml: data(""), state: "hidden" }])).length, 1);
  await refused(read(book(data(row('<c r="A1"><f>B1*2</f></c>')))), "FORMULA_WITHOUT_VALUE");
  await refused(read(book(data(row('<c r="A1" t="e"><v>#REF!</v></c>')))), "ERROR_CELLS");
  await refused(read(book(data(""))), "EMPTY_CONTENT");
  const formula = await read(book(`${data(row('<c r="A1"><f>B1*2</f><v>4</v></c>'))}<mergeCells><mergeCell ref="A1:A2"/></mergeCells>`));
  assert.deepEqual(formula.stats.warnings, ["FORMULA_VALUES", "MERGED_CELLS"]);
});

test("a sheet that cannot be trusted is named and left out, the others are read", async () => {
  const cell = '<c r="A1"><v>1</v></c>';
  const parsed = await read(book([{ name: "T2", xml: data(row(cell)) }, { name: "T6", xml: data(row('<c r="A1"><f>B1*2</f></c>')) }, { name: "T9", xml: data(row(cell)), state: "hidden" }]));
  assert.deepEqual(parsed.sheets.map((sheet) => sheet.name), ["T2"]);
  assert.deepEqual(parsed.stats.skippedSheets, [{ name: "T6", code: "FORMULA_WITHOUT_VALUE" }, { name: "T9", code: "HIDDEN_CONTENT" }]);
  await refused(read(book([data(row(cell)), data('<row r="1"><c r="B2"><v>1</v></c></row>')])), "MALFORMED_FILE");
});

test("broken, encrypted or oversized spreadsheets are refused without exhausting memory", async () => {
  await refused(read(Buffer.from("PK not a zip")), "MALFORMED_FILE");
  await refused(read(book(data(row('<c r="A1"><v>1</v></c>')), { flags: 1 })), "ENCRYPTED_FILE");
  await refused(read(book(`<!DOCTYPE x [<!ENTITY a "b">]>${data("")}`)), "MALFORMED_FILE");
  await refused(read(book(data("x"), { extra: [["xl/workbook.xml", "<workbook/>"]] })), "MALFORMED_FILE");
  await refused(read(book(data(Buffer.alloc(60 * 1024 * 1024, 32).toString()))), "TOO_LARGE");
  await refused(read(book(data(row('<c r="ZZZ1"><v>1</v></c>')))), "TOO_LARGE");
  const good = book(data(row('<c r="A1"><v>1</v></c>')));
  for (let cut = 1; cut < good.length; cut += 37) await assert.rejects(read(good.subarray(0, cut)), (error) => error.manualReview === true);
});

test("a unit or date on another worksheet proves nothing", () => {
  const segments = toSegments({ format: "XLSX", sheets: [{ index: 1, name: "甲", rows: [{ row: 1, cells: [{ col: "A", text: "数量(kg)" }] }] },
    { index: 2, name: "乙", rows: [{ row: 1, cells: ["RK-1", "2026-01-05", "方坯", "300"].map((text) => ({ text })) }] }] });
  const item = { quantity: "300", quantityRef: "S2R1", quantityQuote: "300", unitRef: "S1R1", unitQuote: "数量(kg)", periodRef: "S2R1", periodQuote: "2026-01-05", materialRef: "S2R1", materialQuote: "方坯", documentNo: "RK-1", documentRef: "S2R1", documentQuote: "RK-1" };
  assert.throws(() => validatePrecursorItems({ items: [item] }, { segments, requestedPeriod: "2026-Q1", facilityName: "一厂", basis: "RECEIVED_QUANTITY" }), { code: "SHEET_MISMATCH" });
});

// A minimal PDF with a Chinese font that is named but not embedded.
function pdf(content, { pages = [content], resources = "", extra = [], catalog = "" } = {}) {
  const objects = [`<</Type/Catalog/Pages 2 0 R ${catalog}>>`, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${10 + i * 2} 0 R`).join(" ")}]>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
    "<</Type/Font/Subtype/Type0/BaseFont/STSong-Light/Encoding/UniGB-UCS2-H/DescendantFonts[5 0 R]>>",
    "<</Type/Font/Subtype/CIDFontType0/BaseFont/STSong-Light/CIDSystemInfo<</Registry(Adobe)/Ordering(GB1)/Supplement 2>>/DW 1000/FontDescriptor 6 0 R>>",
    "<</Type/FontDescriptor/FontName/STSong-Light/Flags 6/FontBBox[-25 -254 1000 880]/ItalicAngle 0/Ascent 880/Descent -120/CapHeight 880/StemV 93>>",
    "<</Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8/Length 1>>stream\n0\nendstream", "null", "null",
    ...pages.flatMap((body, i) => [`<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents ${11 + i * 2} 0 R/Resources<</Font<</F1 3 0 R/F2 4 0 R>>/XObject<</I 7 0 R>>${resources}>>>>`, `<</Length ${Buffer.byteLength(body)}>>stream\n${body}\nendstream`]), ...extra];
  let out = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => { const at = Buffer.byteLength(out); out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(out);
}
const at = (x, y, text, font = "F1") => `BT /${font} 10 Tf 1 0 0 1 ${x} ${y} Tm ${/[^\x00-\x7f]/.test(text) ? `<${Buffer.from(text, "utf16le").swap16().toString("hex")}>` : `(${text})`} Tj ET\n`;
const zh = (x, y, text) => at(x, y, text, "F2");
const readPdf = (bytes) => read(bytes, "application/pdf");

test("a text PDF keeps pages and lines, in reading order, with Chinese", async () => {
  const page = at(300, 700, "120.5") + zh(50, 700, "方坯") + zh(50, 720, "数量(吨)") + at(150, 701, "RK-001");
  const parsed = await readPdf(pdf(page, { pages: [page, at(50, 700, "page two")] }));
  assert.deepEqual(parsed.pages, [{ page: 1, lines: [{ line: 1, text: "数量(吨)" }, { line: 2, text: "方坯 | RK-001 | 120.5" }] }, { page: 2, lines: [{ line: 1, text: "page two" }] }]);
  assert.deepEqual(toSegments(parsed)[1], { ref: "P1L2", locator: { page: 1, line: 2 }, text: "方坯 | RK-001 | 120.5" });
});

test("look-alike radicals become ordinary characters and units stay as written", async () => {
  const [page] = (await readPdf(pdf(zh(50, 700, "\u2F00\u2F1A\u2ED3\u2F9Cm\u00B3")))).pages;
  assert.equal(page.lines[0].text, "一厂长足m³");
  await refused(readPdf(pdf(zh(50, 700, "\u2E80"))), "UNREADABLE_TEXT");
});

test("PDFs whose text is not what a person sees are left to a person", async () => {
  const ok = at(50, 700, "text");
  await refused(readPdf(pdf(ok, { pages: [ok, "0 0 m"] })), "PAGE_WITHOUT_TEXT");
  await refused(readPdf(pdf(`${ok}BT 3 Tr /F1 10 Tf 1 0 0 1 50 600 Tm (hidden) Tj ET`)), "INVISIBLE_TEXT");
  await refused(readPdf(pdf(`${ok}q 600 0 0 800 0 0 cm /I Do Q`)), "SCANNED_PAGE");
  assert.ok(await readPdf(pdf(`${ok}q 60 0 0 60 0 0 cm /I Do Q`)), "a seal or logo is fine");
  await refused(readPdf(pdf("BT /F1 10 Tf 0 1 -1 0 50 600 Tm (turned) Tj ET")), "ROTATED_TEXT");
  await refused(readPdf(pdf(at(50, 700, "1200000") + at(60, 700, "999"))), "OVERLAPPING_TEXT");
  await refused(readPdf(Buffer.from("%PDF-1.7 broken")), "MALFORMED_FILE");
});

test("parsing runs in a thread that can be stopped", async () => {
  const input = (bytes, mediaType) => ({ bytes, mediaType, sha256: "a".repeat(64) });
  assert.equal((await parseIsolated(input(book(data(row('<c r="A1"><v>1</v></c>'))), XLSX))).format, "XLSX");
  assert.equal((await parseIsolated(input(pdf(at(50, 700, "x")), "application/pdf"))).format, "PDF");
  await refused(parseIsolated(input(Buffer.from("%PDF-1.7 broken"), "application/pdf")), "MALFORMED_FILE");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lumino-thread-"));
  const script = (body) => { const file = path.join(dir, `${Math.random()}.cjs`); fs.writeFileSync(file, body); return file; };
  try {
    await refused(parseIsolated(input(Buffer.from("x"), XLSX), { timeoutMs: 300, memoryMb: 64 }, script("for (;;);")), "PARSE_TIMEOUT");
    await refused(parseIsolated(input(Buffer.from("x"), XLSX), { timeoutMs: 30000, memoryMb: 32 }, script("const a = []; for (;;) a.push(new Array(1e5).fill({}));")), "TOO_LARGE");
    await assert.rejects(parseIsolated(input(Buffer.from("x"), XLSX), undefined, script("process.exit(0)")), (error) => !error.manualReview);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("pictures are kept but never read", async () => {
  await refused(read(Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg"), "IMAGE_NO_TEXT");
  await refused(read(Buffer.from("x"), "image/svg+xml"), "IMAGE_NO_TEXT");
});

test("uploads must be what their extension says", () => {
  const sheet = book(data(""));
  assert.equal(checkEvidenceFile("a.XLSX", sheet), XLSX);
  assert.equal(checkEvidenceFile("a.pdf", pdf("")), "application/pdf");
  assert.equal(checkEvidenceFile("a.jpeg", Buffer.from([0xff, 0xd8, 0xff, 0])), MEDIA_TYPES.jpg);
  assert.equal(checkEvidenceFile("a.csv", Buffer.from("a,b")), MEDIA_TYPES.csv);
  const macro = book(data(""), { extra: [["xl/vbaProject.bin", "x"]] });
  for (const [name, bytes] of [["a.pdf", sheet], ["a.xlsx", pdf("")], ["a.xlsx", macro], ["a.xlsx", Buffer.from([0xd0, 0xcf, 0x11, 0xe0])], ["a.xlsx", zip([["word/document.xml", "x"]])], ["a.png", Buffer.from([0xff, 0xd8, 0xff])],
    ["a.jpg", Buffer.from("<svg/>")], ["a.svg", Buffer.from("<svg/>")], ["a.html", Buffer.from("x")], ["a.xls", sheet], ["a.xlsm", sheet], ["a.pdf.exe", pdf("")], ["pdf", pdf("")], ["a.constructor", Buffer.from("x")],
    ["a.txt", Buffer.from([0xff, 0xfe])], ["a.csv", Buffer.from("a\0b")]]) assert.throws(() => checkEvidenceFile(name, bytes), { code: "VALIDATION_FAILED" }, name);
  assert.ok(Math.ceil(MAX_EVIDENCE_BYTES / 3) * 4 + 4096 < 4.5 * 1000 * 1000, "fits one Vercel request");
});
