"use strict";

// What customers can collect. Factors are decimal strings so conversion stays exact in SQL.
const DATA_ITEMS = Object.freeze({
  NATURAL_GAS_NM3: Object.freeze({ title: "天然气用量资料", unit: "Nm3", units: Object.freeze({ Nm3: "1", "万Nm3": "10000" }), purpose: () => "FUEL_CONSUMPTION", perProduct: () => false, extract: true }),
  PRODUCTION_T: Object.freeze({ title: "产量资料", unit: "t", units: Object.freeze({ t: "1", kg: "0.001", "万t": "10000" }), purpose: () => "PRODUCTION_OUTPUT", perProduct: () => true,
    evidenceError: "产量须以排产或生产记录、海关出口单据为依据",
    // What each supporting document can prove. Exports are not production.
    evidence: Object.freeze({ PRODUCTION_RECORD: Object.freeze(["QUALIFIED_OUTPUT", "TOTAL_OUTPUT"]), CUSTOMS_EXPORT: Object.freeze(["EXPORTED_QUANTITY"]) }) }),
  PRECURSOR_T: Object.freeze({ title: "前体采购与领用资料", unit: "t", units: Object.freeze({ t: "1", kg: "0.001", "万t": "10000" }), perPrecursor: true, extract: true,
    // Purchases and receipts serve the whole facility; only an issue is one product's consumption.
    perProduct: (basis) => basis === "ISSUED_QUANTITY",
    purpose: (basis) => (basis === "ISSUED_QUANTITY" ? "PRECURSOR_CONSUMPTION" : "PRECURSOR_SUPPLY"),
    evidenceError: "前体数量须以采购发票、入库单或生产领料单为依据",
    evidence: Object.freeze({ PURCHASE_INVOICE: Object.freeze(["PURCHASED_QUANTITY"]), GOODS_RECEIPT: Object.freeze(["RECEIVED_QUANTITY"]), MATERIAL_ISSUE: Object.freeze(["ISSUED_QUANTITY"]) }) }),
});
const DOCUMENT_TYPES = Object.freeze(["UNCLASSIFIED", "ENERGY_INVOICE", "METER_RECORD", "USAGE_LEDGER", "PRODUCTION_RECORD", "CUSTOMS_EXPORT",
  "PURCHASE_INVOICE", "GOODS_RECEIPT", "MATERIAL_ISSUE", "OTHER"]);

function dataItem(code) {
  return Object.hasOwn(DATA_ITEMS, String(code)) ? DATA_ITEMS[code] : null;
}

function allowedBases(code, documentType) {
  const evidence = dataItem(code)?.evidence;
  return evidence && Object.hasOwn(evidence, String(documentType)) ? evidence[documentType] : [];
}

module.exports = { DATA_ITEMS, DOCUMENT_TYPES, dataItem, allowedBases };
