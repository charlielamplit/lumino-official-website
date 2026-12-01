"use strict";

// What customers can collect. Factors are decimal strings so conversion stays exact in SQL.
const DATA_ITEMS = Object.freeze({
  NATURAL_GAS_NM3: Object.freeze({ title: "天然气用量资料", unit: "Nm3", units: Object.freeze({ Nm3: "1", "万Nm3": "10000" }), purpose: "FUEL_CONSUMPTION", perProduct: false }),
  PRODUCTION_T: Object.freeze({ title: "产量资料", unit: "t", units: Object.freeze({ t: "1", kg: "0.001", "万t": "10000" }), purpose: "PRODUCTION_OUTPUT", perProduct: true,
    // What each supporting document can prove. Exports are not production.
    evidence: Object.freeze({ PRODUCTION_RECORD: Object.freeze(["QUALIFIED_OUTPUT", "TOTAL_OUTPUT"]), CUSTOMS_EXPORT: Object.freeze(["EXPORTED_QUANTITY"]) }) }),
});

function dataItem(code) {
  return Object.hasOwn(DATA_ITEMS, String(code)) ? DATA_ITEMS[code] : null;
}

module.exports = { DATA_ITEMS, dataItem };
