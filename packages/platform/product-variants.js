"use strict";

// Two products may share a CN code when their precursors differ. They are then
// separate products everywhere: master, output, binding and snapshot.
const SOURCING = new Set(["PURCHASED", "OWN"]);
const MAX_PRECURSORS = 10;

function invalid(message) {
  return Object.assign(new Error(message), { code: "VALIDATION_FAILED", httpStatus: 400 });
}

const clean = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (text.length > max) throw invalid(`内容不能超过 ${max} 字符`);
  return text;
};

function normalizePrecursors(raw, { cnCode, isKnownCn }) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_PRECURSORS) throw invalid("前体数量不正确");
  const rows = raw.map((item) => {
    const code = String(item?.cnCode ?? "").trim();
    if (!/^\d{8}(?:\d{2})?$/.test(code) || !isKnownCn(code)) throw invalid("前体 CN 码不在目录中");
    const sourcing = String(item?.sourcing ?? "");
    if (!SOURCING.has(sourcing)) throw invalid("请选择前体来源");
    // Own-made precursors have no supplier; stale form values must not split variants.
    const supplier = sourcing === "PURCHASED" ? clean(item.supplier, 120) : "";
    const country = sourcing === "PURCHASED" ? clean(item.country, 60) : "";
    if (sourcing === "PURCHASED" && !supplier) throw invalid("外购前体须填写供应商");
    // A trader may sell the steel of several mills; the mill decides the emissions.
    const producer = sourcing === "PURCHASED" ? clean(item.producer, 120) : "";
    const consumption = String(item?.consumption ?? "").trim();
    if (consumption && (!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/.test(consumption) || !(Number(consumption) > 0))) throw invalid("单耗不正确");
    return { cnCode: code, sourcing, supplier, country, producer, consumption };
  });
  const keys = rows.map(precursorKey);
  if (new Set(keys).size !== keys.length) throw invalid("前体重复");
  return rows.sort((a, b) => (precursorKey(a) < precursorKey(b) ? -1 : 1));
}

function precursorKey(row) {
  return JSON.stringify([row.cnCode, row.sourcing, row.supplier.toLowerCase(), row.country.toLowerCase(), (row.producer || "").toLowerCase()]);
}

// Identity only: what a document quantity is attributed to.
function normalizePrecursorChoice(raw) {
  const sourcing = String(raw?.sourcing ?? "");
  if (!SOURCING.has(sourcing)) throw invalid("请选择对应的前体");
  const precursor = { cnCode: String(raw.cnCode ?? ""), sourcing, supplier: clean(raw.supplier, 120), country: clean(raw.country, 60), producer: clean(raw.producer, 120) };
  return { precursor, key: precursorKey(precursor) };
}

function declaredPrecursors(products) {
  return products.flatMap((product) => (product.precursors || []).map(({ cnCode, sourcing, supplier = "", country = "", producer = "" }) => {
    const precursor = { cnCode, sourcing, supplier, country, producer };
    return { productRecordId: product.id, precursor, key: precursorKey(precursor) };
  }));
}

// What a quoted company name may refer to.
function namesCompany(precursor, quote) {
  const text = String(quote || "").toLowerCase();
  return [precursor.supplier, precursor.producer].some((name) => name && text.includes(name.toLowerCase()));
}

// Consumption is a measurement of the same route, not a different route.
function precursorSignature(precursors = []) {
  return precursors.map(precursorKey).sort().join("|");
}

// siblings: other products of the same project with the same CN code.
function assertDistinctVariant(product, siblings) {
  if (product.origin === "RESALE" && product.precursors?.length) throw invalid("外购转售品不列前体");
  if (!siblings.length) return;
  const label = (value) => String(value || "").toLowerCase();
  if (!product.variant) throw invalid("同一 CN 码已有产品，请填写区分名称并列出不同的前体");
  if (siblings.some((item) => label(item.variant) === label(product.variant))) throw invalid("同一 CN 码下的区分名称重复");
  const signature = precursorSignature(product.precursors);
  if (signature && siblings.some((item) => precursorSignature(item.precursors) === signature)) throw invalid("同一 CN 码已有前体相同的产品");
}

module.exports = { namesCompany, normalizePrecursors, normalizePrecursorChoice, declaredPrecursors, precursorKey, precursorSignature, assertDistinctVariant, clean };
