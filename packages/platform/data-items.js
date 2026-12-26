"use strict";

// What customers can collect. Factors are decimal strings so conversion stays exact in SQL.
const MASS = Object.freeze({ t: "1", kg: "0.001", "万t": "10000" });
const fuel = (title, unit, units) => Object.freeze({ title, unit, units: Object.freeze(units), purpose: () => "FUEL_CONSUMPTION", perProduct: () => false, extract: true });
// Collection tasks for original records. These documents do not create usage facts.
const support = (title, types) => Object.freeze({ title, annual: true, supporting: true, extract: false,
  purpose: () => "SUPPORTING_RECORD", perProduct: () => false,
  evidence: Object.freeze(Object.fromEntries(types.map((type) => [type, Object.freeze([])]))) });
const DATA_ITEMS = Object.freeze({
  NATURAL_GAS_NM3: Object.freeze({ ...fuel("天然气用量资料", "Nm3", { Nm3: "1", "万Nm3": "10000" }), gasVolume: true }),
  ANTHRACITE_T: fuel("无烟煤用量资料", "t", MASS),
  BITUMINOUS_T: fuel("烟煤用量资料", "t", MASS),
  // Coal whose kind is not known; it has no factor of its own.
  COAL_T: fuel("煤用量资料（煤种不明或其他）", "t", MASS),
  COKE_T: fuel("焦炭用量资料", "t", MASS),
  DIESEL_L: fuel("柴油用量资料", "L", { L: "1", kL: "1000" }),
  LPG_T: fuel("液化石油气用量资料", "t", MASS),
  PRODUCTION_T: Object.freeze({ title: "产量资料", unit: "t", units: Object.freeze({ t: "1", kg: "0.001", "万t": "10000" }), purpose: () => "PRODUCTION_OUTPUT", perProduct: () => true, extract: true,
    evidenceError: "产量须以排产或生产记录、海关出口单据为依据",
    // What each supporting document can prove. Exports are not production.
    evidence: Object.freeze({ PRODUCTION_RECORD: Object.freeze(["QUALIFIED_OUTPUT", "TOTAL_OUTPUT"]), CUSTOMS_EXPORT: Object.freeze(["EXPORTED_QUANTITY"]) }) }),
  PRECURSOR_T: Object.freeze({ title: "前体采购与领用资料", unit: "t", units: Object.freeze({ t: "1", kg: "0.001", "万t": "10000" }), perPrecursor: true, extract: true,
    // Purchases and receipts serve the whole facility; only an issue is one product's consumption.
    perProduct: (basis) => basis === "ISSUED_QUANTITY",
    purpose: (basis) => (basis === "ISSUED_QUANTITY" ? "PRECURSOR_CONSUMPTION" : "PRECURSOR_SUPPLY"),
    evidenceError: "前体数量须以采购发票、入库单或生产领料单为依据",
    evidence: Object.freeze({ PURCHASE_INVOICE: Object.freeze(["PURCHASED_QUANTITY"]), GOODS_RECEIPT: Object.freeze(["RECEIVED_QUANTITY"]), MATERIAL_ISSUE: Object.freeze(["ISSUED_QUANTITY"]) }) }),
  // Collected once a year. Usable only with a verification report on file.
  PRECURSOR_SEE: Object.freeze({ title: "供应商排放声明", unit: "tCO2e/t", units: Object.freeze({ "tCO2e/t": "1", "kgCO2e/t": "0.001", "kgCO2e/kg": "1" }), perPrecursor: true, extract: true, annual: true, yearsBack: 1, verified: true, max: 100,
    perProduct: () => false, purpose: () => "PRECURSOR_EMISSIONS", evidenceError: "须以供应商排放声明为依据",
    evidence: Object.freeze({ SUPPLIER_DECLARATION: Object.freeze(["DIRECT_SEE", "EMBEDDED_ALLOCATION"]) }) }),
  // Read by a person: what share of a contractor's gas is ours is a judgement, not a quote.
  OUTSOURCED_GAS_NM3: Object.freeze({ title: "外协工序用能资料", unit: "Nm3", units: Object.freeze({ Nm3: "1", "万Nm3": "10000" }), perStep: true, annual: true, gasVolume: true,
    perProduct: () => true, purpose: () => "OUTSOURCED_FUEL", evidenceError: "须以外协厂批次计量记录或年度数据确认函为依据",
    evidence: Object.freeze({ CONTRACTOR_BATCH_RECORD: Object.freeze(["BATCH_METERED"]), CONTRACTOR_CONFIRMATION: Object.freeze(["SHARE_ALLOCATED"]) }) }),
  RAW_RECEIPT: support("原材料采购与入库原件", ["PURCHASE_INVOICE", "GOODS_RECEIPT"]),
  RAW_BALANCE: support("原料库存、退料与边角料对账原件", ["USAGE_LEDGER", "MATERIAL_ISSUE"]),
  FINISHED_MOVEMENT: support("成品入库、出库与出口原件", ["PRODUCTION_RECORD", "SHIPMENT_LEDGER", "CUSTOMS_EXPORT"]),
  OUTSOURCED_MOVEMENT: support("外协发出、回厂与损耗原件", ["OUTSOURCING_ORDER", "CONTRACTOR_BATCH_RECORD"]),
  ELECTRICITY_FLOW: support("电力购入、自发自用与外送原件", ["ENERGY_INVOICE", "METER_RECORD", "USAGE_LEDGER"]),
  // What is exported and how it is made. Read into scope candidates, never into usage.
  SCOPE_DOCUMENTS: Object.freeze({ title: "年度范围资料", annual: true, extract: true, scope: true, projectLevel: true, perProduct: () => false, purpose: () => "SCOPE",
    evidence: Object.freeze({ CUSTOMS_EXPORT: Object.freeze(["SCOPE"]), SHIPMENT_LEDGER: Object.freeze(["SCOPE"]), PRODUCT_LIST: Object.freeze(["SCOPE"]),
      BILL_OF_MATERIALS: Object.freeze(["SCOPE"]), PURCHASE_INVOICE: Object.freeze(["SCOPE"]), OUTSOURCING_ORDER: Object.freeze(["SCOPE"]) }) }),
  // Uploaded without saying what it is; never read for quantities until filed.
  UNFILED_DOCUMENTS: Object.freeze({ title: "待归类资料", annual: true, extract: true, inbox: true, projectLevel: true, perProduct: () => false, purpose: () => "INBOX" }),
});
const DOCUMENT_TYPES = Object.freeze(["UNCLASSIFIED", "ENERGY_INVOICE", "METER_RECORD", "USAGE_LEDGER", "PRODUCTION_RECORD", "CUSTOMS_EXPORT",
  "PURCHASE_INVOICE", "GOODS_RECEIPT", "MATERIAL_ISSUE", "SUPPLIER_DECLARATION", "VERIFICATION_REPORT", "CONTRACTOR_BATCH_RECORD", "CONTRACTOR_CONFIRMATION",
  "SHIPMENT_LEDGER", "PRODUCT_LIST", "BILL_OF_MATERIALS", "OUTSOURCING_ORDER", "OTHER"]);

// Items whose documents carry quantities.
const USAGE_ITEMS = Object.freeze(Object.keys(DATA_ITEMS).filter((code) => !DATA_ITEMS[code].scope && !DATA_ITEMS[code].inbox && !DATA_ITEMS[code].supporting));
// Where an unfiled document may be filed, and what it may be declared as there.
const FILING_TARGETS = Object.freeze([...USAGE_ITEMS, ...Object.keys(DATA_ITEMS).filter((code) => DATA_ITEMS[code].supporting), "SCOPE_DOCUMENTS"]);
const FUEL_DOCUMENTS = Object.freeze(["ENERGY_INVOICE", "METER_RECORD", "USAGE_LEDGER"]);
function filingDocumentTypes(code) {
  const item = dataItem(code);
  if (!item || !FILING_TARGETS.includes(code)) return [];
  // Supporting documents filed beside the main ones: a verification report next to a
  // supplier declaration, the contractor's gas bill next to its allocation letter.
  const support = { PRECURSOR_SEE: ["VERIFICATION_REPORT"], OUTSOURCED_GAS_NM3: ["ENERGY_INVOICE"] }[code] || [];
  return item.evidence ? [...Object.keys(item.evidence), ...support] : FUEL_DOCUMENTS;
}
const FUEL_ITEMS = Object.freeze(Object.keys(DATA_ITEMS).filter((code) => DATA_ITEMS[code].purpose() === "FUEL_CONSUMPTION"));

function dataItem(code) {
  return Object.hasOwn(DATA_ITEMS, String(code)) ? DATA_ITEMS[code] : null;
}

function allowedBases(code, documentType) {
  const evidence = dataItem(code)?.evidence;
  return evidence && Object.hasOwn(evidence, String(documentType)) ? evidence[documentType] : [];
}

module.exports = { FUEL_ITEMS, USAGE_ITEMS, FILING_TARGETS, filingDocumentTypes, DATA_ITEMS, DOCUMENT_TYPES, dataItem, allowedBases };
