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
    return [{ linkId: link.id || "", facility: short(facility.name), location: short(facility.location), product: short(product.name),
      cnCode: short(product.cnCode), process: short(link.processSummary) || "具体工序待企业核对",
      steps: short(link.processSummary) ? short(link.processSummary).split(/(?:、|，|,|→|后)/).map(short).filter(Boolean).map((label) => ({ label, status: "SCOPE" })) : [],
      precursors: (product.precursors || []).map((item) => ({ cnCode: short(item.cnCode), supplier: short(item.supplier) })),
      outsourced: (link.outsourced || []).map((item) => ({ step: short(item.step), contractor: short(item.contractor) })) }];
  });
}

// An Agent proposal is tied to a frozen source manifest. It can be shown for
// review, but never changes the confirmed annual scope or the controlled file.
function withFlowProposal(routes, proposal, candidates = []) {
  if (!Array.isArray(proposal) || !Array.isArray(routes)) return routes;
  const cited = new Map(candidates.map((item) => [item.id, item]));
  const byLink = new Map(proposal.map((item) => [item.linkId, item]));
  return routes.map((route) => {
    if (route.steps.length) return route;
    const proposed = byLink.get(route.linkId);
    if (!proposed || !Array.isArray(proposed.steps) || proposed.steps.length < 2 || proposed.steps.length > 8) return route;
    const steps = proposed.steps.map((step) => ({ label: short(step.label), location: step.location === "OUTSIDE" ? "OUTSIDE" : "INSIDE",
      sources: (step.candidateIds || []).map((id) => cited.get(id)).filter(Boolean)
        .map((item) => `${short(item.filename)} · ${short(item.sourceRef)}`) }));
    if (steps.some((step) => !step.label || !step.sources.length)) return route;
    return { ...route, steps, process: steps.map((step) => step.label).join(" → "), proposal: true,
      openQuestions: Array.isArray(proposed.openQuestions) ? proposed.openQuestions.map(short).filter(Boolean).slice(0, 6) : [] };
  });
}

module.exports = { processFlowDraft, withFlowProposal };
