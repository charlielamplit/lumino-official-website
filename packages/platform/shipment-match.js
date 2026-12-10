"use strict";

// Customs references sometimes include a descriptive prefix in the ledger.
// Remove only known leading labels; preserve the actual identifier characters.
const normalizeDocumentRef = (value) => String(value ?? "").trim()
  .replace(/^(?:(?:出口|海关)?报关单|单据)(?:编号|号码|号)?[\s:：#-]*/u, "")
  .replace(/\s+/g, "").toLocaleUpperCase();

const sameHs6 = (customsCode, euCnCode) => /^\d{8}(?:\d{2})?$/.test(customsCode)
  && /^\d{8}(?:\d{2})?$/.test(euCnCode) && customsCode.slice(0, 6) === euCnCode.slice(0, 6);
const needsCnMapping = (customsCode, euCnCode) => sameHs6(customsCode, euCnCode)
  && customsCode.slice(0, 8) !== euCnCode.slice(0, 8);

module.exports = { normalizeDocumentRef, sameHs6, needsCnMapping };
