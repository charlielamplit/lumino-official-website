"use strict";

const { review, buildPrompt, validateItems } = require("./energy-extraction.js");
const { massUnit } = require("./precursor-extraction.js");

function litres(unit, quantity) {
  const read = (text) => [...text.matchAll(/千升|kL(?![a-z])|(?<![毫公千])升(?!级)|(?<![a-z])L(?![a-z0-9-])/gi)].map(([raw]) => ({ raw, kilo: /千升|kL/i.test(raw) }));
  if (/万\s*升|百\s*升|加仑|gal/i.test(unit.segment.text)) throw review("UNIT_SCALED");
  const units = read(unit.segment.text);
  if (!read(unit.quote).length || new Set(units.map((item) => item.kilo)).size !== 1) throw review("UNIT_UNSUPPORTED");
  if (unit.segment.ref !== quantity.segment.ref && read(quantity.segment.text).length) throw review("UNIT_ROW_MISMATCH");
  return { raw: units[0].raw, convert: (value) => (units[0].kilo ? thousandfold(value) : value) };
}

function thousandfold(value) {
  const [whole, fraction = ""] = value.split(".");
  const digits = `${whole}${fraction.padEnd(3, "0").slice(0, 3)}`.replace(/^0+(?=\d)/, "");
  const rest = fraction.slice(3).replace(/0+$/, "");
  return rest ? `${digits}.${rest}` : digits;
}

const SPECS = {
  ANTHRACITE_T: { label: "无烟煤", base: "t", metric: /无烟煤|anthracite/i, unit: massUnit },
  BITUMINOUS_T: { label: "烟煤", base: "t", metric: /(?<!无)烟煤|(?<!sub[- ]?)bituminous/i, unit: massUnit },
  COAL_T: { label: "煤", base: "t", metric: /煤(?!气|油|焦油|层气)|\bcoal\b/i, unit: massUnit },
  COKE_T: { label: "焦炭", base: "t", metric: /焦炭|焦丁|\bcoke\b/i, unit: massUnit },
  DIESEL_L: { label: "柴油", base: "L", metric: /柴油|diesel/i, unit: litres },
  LPG_T: { label: "液化石油气", base: "t", metric: /液化石油气|液化气|\bLPG\b/i, unit: massUnit },
};

function fuelPlan(code) {
  const spec = Object.hasOwn(SPECS, code) ? SPECS[code] : null;
  return spec && { prompt: (segments) => buildPrompt(segments, spec.label), validate: (payload, context) => validateItems(payload, { ...context, spec }) };
}

module.exports = { fuelPlan };
