"use strict";

const zlib = require("node:zlib");

const LIMITS = { entries: 2000, entryBytes: 50 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 };

function review(code) {
  return Object.assign(new Error(code), { code, manualReview: true });
}

// Only what an .xlsx needs. Listing never inflates, so it is safe during upload.
function listZip(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) if (bytes.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw review("MALFORMED_FILE");
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  if (count > LIMITS.entries || count === 0xffff || at === 0xffffffff) throw review("TOO_LARGE");
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw review("MALFORMED_FILE");
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    // Two entries of one name are read differently by different programs.
    if (entries.has(name)) throw review("MALFORMED_FILE");
    entries.set(name, { flags: bytes.readUInt16LE(at + 8), method: bytes.readUInt16LE(at + 10), packed: bytes.readUInt32LE(at + 20), offset: bytes.readUInt32LE(at + 42) });
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return entries;
}

function zipReader(bytes) {
  const entries = listZip(bytes);
  let total = 0;
  return {
    has: (name) => entries.has(name),
    read(name) {
      const entry = entries.get(name);
      if (!entry) throw review("MALFORMED_FILE");
      if (entry.flags & 1) throw review("ENCRYPTED_FILE");
      if (entry.offset + 30 > bytes.length || bytes.readUInt32LE(entry.offset) !== 0x04034b50) throw review("MALFORMED_FILE");
      const start = entry.offset + 30 + bytes.readUInt16LE(entry.offset + 26) + bytes.readUInt16LE(entry.offset + 28);
      if (start + entry.packed > bytes.length) throw review("MALFORMED_FILE");
      const packed = bytes.subarray(start, start + entry.packed);
      let body;
      try {
        if (entry.method === 0) body = packed;
        else if (entry.method === 8) body = zlib.inflateRawSync(packed, { maxOutputLength: LIMITS.entryBytes });
        else throw review("MALFORMED_FILE");
      } catch (error) {
        throw error.manualReview ? error : review(error.code === "ERR_BUFFER_TOO_LARGE" ? "TOO_LARGE" : "MALFORMED_FILE");
      }
      total += body.length;
      if (body.length > LIMITS.entryBytes || total > LIMITS.totalBytes) throw review("TOO_LARGE");
      try { return new TextDecoder("utf-8", { fatal: true }).decode(body); } catch { throw review("UNSUPPORTED_ENCODING"); }
    },
  };
}

module.exports = { listZip, zipReader };
