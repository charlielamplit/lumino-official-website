"use strict";

// Reference values offered to the expert, who confirms or replaces them with the source
// used. Net calorific value is per data unit of the item; the emission factor is per GJ.
// IPCC 2006 Guidelines, Vol. 2, Ch. 1, Tables 1.2 (NCV) and 1.4 (CO2 EF). A value per
// volume or litre depends on the gas or the density, so it is taken from the supplier.
const IPCC = "IPCC 2006 国家温室气体清单指南 第 2 卷第 1 章 表 1.2（低位发热量）、表 1.4（CO₂ 排放因子）";
const GAS = { ncv: "0.038931", ncvNote: "389.31 GJ/万Nm³（国内常用值；应优先采用供气方提供的热值）", ef: "0.0561", efNote: `56.1 t CO₂/TJ（${IPCC}）` };
const REFERENCE = Object.freeze({
  NATURAL_GAS_NM3: { unit: "Nm³", ...GAS },
  OUTSOURCED_GAS_NM3: { unit: "Nm³", ...GAS },
  ANTHRACITE_T: { unit: "t", ncv: "26.7", ncvNote: `26.7 GJ/t（${IPCC}）`, ef: "0.0983", efNote: `98.3 t CO₂/TJ（${IPCC}）` },
  BITUMINOUS_T: { unit: "t", ncv: "25.8", ncvNote: `25.8 GJ/t（${IPCC}，其他烟煤）`, ef: "0.0946", efNote: `94.6 t CO₂/TJ（${IPCC}，其他烟煤）` },
  COAL_T: { unit: "t", ncv: null, ncvNote: "煤种不明，须按化验单或供应商热值确定", ef: null, efNote: "按确定的煤种取值" },
  COKE_T: { unit: "t", ncv: "28.2", ncvNote: `28.2 GJ/t（${IPCC}，焦炉焦炭）`, ef: "0.107", efNote: `107 t CO₂/TJ（${IPCC}，焦炉焦炭）` },
  DIESEL_L: { unit: "L", ncv: null, ncvNote: "43.0 GJ/t × 密度（t/L），须按油品密度换算", ef: "0.0741", efNote: `74.1 t CO₂/TJ（${IPCC}，柴油）` },
  LPG_T: { unit: "t", ncv: "47.3", ncvNote: `47.3 GJ/t（${IPCC}）`, ef: "0.0631", efNote: `63.1 t CO₂/TJ（${IPCC}）` },
});

const FACTOR_ITEMS = Object.freeze(Object.keys(REFERENCE));

// t CO2 per data unit.
const perUnit = (factor) => Number(factor.ncv) * Number(factor.ef);

module.exports = { REFERENCE, FACTOR_ITEMS, perUnit };
