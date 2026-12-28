"use strict";

const short = (value) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 160);

// A scope-derived sketch for review. The approved diagram remains a separate,
// controlled evidence file attached to chapter 13.
function processFlowDraft(scope) {
  if (!scope) return [];
  const products = new Map((scope.products || []).map((item) => [item.id, item]));
  const facilities = new Map((scope.facilities || []).map((item) => [item.id, item]));
  return (scope.links || []).flatMap((link) => {
    const facility = facilities.get(link.facilityId);
    const product = products.get(link.productId);
    if (!facility || !product) return [];
    return [{ facility: short(facility.name), location: short(facility.location), product: short(product.name),
      cnCode: short(product.cnCode), process: short(link.processSummary) || "具体工序待企业核对",
      precursors: (product.precursors || []).map((item) => ({ cnCode: short(item.cnCode), supplier: short(item.supplier) })),
      outsourced: (link.outsourced || []).map((item) => ({ step: short(item.step), contractor: short(item.contractor) })) }];
  });
}

module.exports = { processFlowDraft };
