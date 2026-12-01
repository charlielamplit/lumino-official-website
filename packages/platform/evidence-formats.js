"use strict";

const { listZip } = require("./evidence-zip.js");

// Vercel accepts 4.5 MB per request and uploads travel as Base64.
const MAX_EVIDENCE_BYTES = 3 * 1024 * 1024;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const MEDIA_TYPES = Object.freeze({ txt: "text/plain; charset=utf-8", csv: "text/csv; charset=utf-8", pdf: "application/pdf", xlsx: XLSX,
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" });

function invalid(message) {
  return Object.assign(new Error(message), { code: "VALIDATION_FAILED", httpStatus: 400 });
}

const startsWith = (bytes, ...head) => head.every((value, index) => bytes[index] === value);

// The extension chooses the type and the content must agree with it.
function checkEvidenceFile(filename, bytes) {
  const extension = /\.([a-z]+)$/i.exec(filename)?.[1]?.toLowerCase();
  if (extension === "xls") throw invalid("旧版 .xls 请另存为 .xlsx 后上传");
  if (extension === "xlsm") throw invalid("含宏的表格请另存为 .xlsx 后上传");
  if (!Object.hasOwn(MEDIA_TYPES, String(extension))) throw invalid("仅支持 PDF、XLSX、JPG、PNG、TXT、CSV 文件");
  const mediaType = MEDIA_TYPES[extension];
  if (mediaType.startsWith("text/")) {
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw invalid("文件必须使用 UTF-8 编码"); }
    if (text.includes("\0")) throw invalid("文本文件不能包含空字节");
  } else if (extension === "pdf") {
    if (bytes.toString("latin1", 0, 5) !== "%PDF-") throw invalid("文件内容不是 PDF");
  } else if (extension === "xlsx") {
    if (startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0)) throw invalid("加密或旧版表格无法读取，请另存为未加密的 .xlsx");
    let entries;
    try { entries = listZip(bytes); } catch { throw invalid("文件内容不是有效的 .xlsx"); }
    if (!entries.has("[Content_Types].xml") || !entries.has("xl/workbook.xml")) throw invalid("文件内容不是有效的 .xlsx");
    if ([...entries.keys()].some((name) => /vbaProject/i.test(name))) throw invalid("含宏的表格请另存为 .xlsx 后上传");
  } else if (extension === "png" ? !startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) : !startsWith(bytes, 0xff, 0xd8, 0xff)) throw invalid("文件内容与图片格式不符");
  return mediaType;
}

module.exports = { MAX_EVIDENCE_BYTES, MEDIA_TYPES, XLSX, checkEvidenceFile };
