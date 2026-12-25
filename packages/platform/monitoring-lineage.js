(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.LuminoMonitoringLineage = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // A plan method is a requirement, not proof that a business record exists.
  // Supporting records are shown separately from facts used for emissions.
  const fuelCodes = ["NATURAL_GAS_NM3", "ANTHRACITE_T", "BITUMINOUS_T", "COAL_T", "COKE_T", "DIESEL_L", "LPG_T"];
  const source = (code, key) => ({
    RAW_RECEIPT: { code: "RAW_RECEIPT", supporting: true },
    PRECURSOR_T: { code: "PRECURSOR_T", basis: ["ISSUED_QUANTITY"] },
    PRODUCTION_T: { code: "PRODUCTION_T", basis: ["QUALIFIED_OUTPUT", "TOTAL_OUTPUT"] },
    FINISHED_MOVEMENT: { code: "FINISHED_MOVEMENT", supporting: true },
    RAW_BALANCE: { code: "RAW_BALANCE", supporting: true }, OUTSOURCED_MOVEMENT: { code: "OUTSOURCED_MOVEMENT", supporting: true },
    ELECTRICITY_FLOW: { code: "ELECTRICITY_FLOW", supporting: true },
  })[code] ?? (String(key || "").endsWith("|FUEL") ? { codes: fuelCodes, supporting: true } : (code ? { code } : null));

  function outsourcedStep(entry) {
    if (entry.outsourcedStep) return entry.outsourcedStep;
    if (!entry.stepKey) return null;
    try {
      const parts = JSON.parse(entry.stepKey);
      return Array.isArray(parts) ? { step: parts[0], contractor: parts[1] } : null;
    } catch {
      return null;
    }
  }

  function itemLineage(data, project, plan, item) {
    const spec = source(item.dataItemCode, item.key);
    const year = String(project.year);
    const code = spec?.code;
    const keyParts = String(item.key || "").split("|");
    const match = (entry) => (spec.codes ? spec.codes.includes(entry.dataItemCode) : entry.dataItemCode === code)
      && (!item.facilityId || entry.facilityRecordId === item.facilityId)
      && (!spec.basis || spec.basis.includes(entry.outputBasis))
      && (item.dataItemCode !== "OUTSOURCED_GAS_NM3" || (entry.productRecordId === keyParts[2]
        && outsourcedStep(entry)?.step === keyParts[3]
        && outsourcedStep(entry)?.contractor === keyParts.slice(4).join("|")));
    const requests = spec ? (data.records || []).filter((row) => row.kind === "material_request" && row.projectId === project.id
      && (spec.codes ? spec.codes.includes(row.dataItemCode) : row.dataItemCode === code)
      && (!item.facilityId || row.facilityId === item.facilityId)).sort((a, b) => String(a.period || "").localeCompare(String(b.period || ""))) : [];
    const requestIds = new Set(requests.map((row) => row.id));
    const files = (data.evidence || []).filter((row) => row.projectId === project.id && requestIds.has(row.materialRequestId));
    const supportingLinks = (data.monitoringDataEvidence || []).filter((row) => row.projectId === project.id
      && row.planId === plan.id && row.itemKey === item.key);
    const currentSupporting = supportingLinks.filter((row) => plan.status === "SIGNED" && plan.current !== false
      && !row.voidedAt && !row.replaced && !row.evidenceVoided && !row.versionChanged);
    const fileIds = new Set(files.map((row) => row.id));
    const replacedIds = new Set(files.map((row) => row.supersedesEvidenceId).filter(Boolean));
    const voidedIds = new Set((data.voidedEvidence || []).filter((row) => row.projectId === project.id).map((row) => row.id));
    const currentFiles = files.filter((row) => !replacedIds.has(row.id) && !voidedIds.has(row.id));
    const currentFileIds = new Set(currentFiles.map((row) => row.id));
    const assets = (data.assets || []).filter((row) => fileIds.has(row.evidenceId));
    const candidates = spec ? (data.usage?.candidates || []).filter((row) => fileIds.has(row.evidenceId) && match(row)) : [];
    const currentCandidates = candidates.filter((row) => currentFileIds.has(row.evidenceId));
    const facts = spec ? (data.usage?.facts || []).filter((row) => fileIds.has(row.evidenceId) && match(row)) : [];
    const voidedFacts = spec ? (data.usage?.voidedFacts || []).filter((row) => row.projectId === project.id && match(row)) : [];
    const relevantFactIds = new Set([...facts.map((row) => row.id), ...voidedFacts.map((row) => row.factId)]);
    const currentVersionIds = new Set(facts.map((row) => row.versionId));
    const previousVersions = (data.usage?.factVersions || []).filter((row) => relevantFactIds.has(row.factId)
      && fileIds.has(row.evidenceId) && !currentVersionIds.has(row.versionId));
    const cbam = (data.cbam || []).find((row) => row.projectId === project.id);
    const snapshot = cbam?.snapshots?.[0] || null;
    const bound = new Map((cbam?.bindings || []).map((row) => [row.factVersionId, row]));
    const frozen = new Set((snapshot?.inputs || []).filter((row) => spec && match(row)).map((row) => row.factVersionId));
    const currentFacts = facts.filter((row) => !replacedIds.has(row.evidenceId) && !voidedIds.has(row.evidenceId));
    const entries = files.map((file) => {
      const asset = assets.find((row) => row.evidenceId === file.id);
      const attached = facts.filter((row) => row.evidenceId === file.id);
      return { ...file, assetVersionId: asset?.versionId || null, assetRevision: asset?.revision || null,
        replaced: replacedIds.has(file.id), voided: voidedIds.has(file.id),
        candidates: candidates.filter((row) => row.evidenceId === file.id),
        previousVersions: previousVersions.filter((row) => row.evidenceId === file.id),
        facts: attached.map((fact) => ({ ...fact, binding: bound.get(fact.versionId) || null,
          inSnapshot: frozen.has(fact.versionId), snapshotCurrent: Boolean(snapshot?.current),
          historical: replacedIds.has(file.id) || voidedIds.has(file.id) })) };
    });
    const counts = { requests: requests.length, files: currentFiles.length, supportingFiles: currentSupporting.length, candidates: currentCandidates.length,
      facts: currentFacts.length, bound: currentFacts.filter((row) => bound.has(row.versionId)).length,
      frozen: currentFacts.filter((row) => frozen.has(row.versionId)).length,
      voided: voidedFacts.length, previousVersions: previousVersions.length, historicalFiles: files.length - currentFiles.length };
    const requestRows = requests.map((request) => {
      const attachedFiles = currentFiles.filter((file) => file.materialRequestId === request.id);
      const attachedIds = new Set(attachedFiles.map((file) => file.id));
      const attachedCandidates = currentCandidates.filter((row) => attachedIds.has(row.evidenceId));
      const attachedFacts = currentFacts.filter((row) => attachedIds.has(row.evidenceId));
      const pinned = attachedFacts.filter((row) => frozen.has(row.versionId));
      return { id: request.id, period: request.period, fileCount: attachedFiles.length,
        candidateCount: attachedCandidates.length, factCount: attachedFacts.length, pinnedCount: pinned.length,
        status: pinned.length ? "IN_SNAPSHOT" : attachedCandidates.length ? "NEEDS_REVIEW"
          : attachedFacts.length ? "CONFIRMED" : attachedFiles.length ? "UPLOADED" : "NOT_COLLECTED" };
    });
    const periodGaps = requestRows.filter((row) => !["CONFIRMED", "IN_SNAPSHOT"].includes(row.status));
    const planCurrent = plan.status === "SIGNED" && plan.current !== false;
    const isPrimary = Boolean(spec && !spec.supporting && item.request);
    let status = "NOT_COLLECTED";
    if (!spec || !isPrimary) status = counts.supportingFiles ? "SUPPORTING_FILES" : counts.facts ? "SUPPORTING_FACTS"
      : currentFiles.length && item.dataItemCode === "OUTSOURCED_MOVEMENT" ? "NEEDS_LINK"
        : currentFiles.length ? "UPLOADED" : counts.requests && item.request ? "NOT_COLLECTED" : "PLAN_ONLY";
    else if (currentCandidates.length) status = "NEEDS_REVIEW";
    else if (counts.facts && counts.frozen && snapshot?.current && cbam?.estimate && cbam?.review?.current) status = "REVIEWED_RESULT";
    else if (counts.facts && counts.frozen && snapshot?.current && cbam?.estimate) status = "CALCULATED";
    else if (counts.facts && counts.frozen && snapshot?.current) status = "IN_SNAPSHOT";
    else if (counts.facts && counts.bound) status = "BOUND";
    else if (counts.facts) status = "CONFIRMED";
    else if (currentFiles.length) status = "UPLOADED";
    if (!planCurrent && isPrimary) status = "PLAN_STALE";
    if (snapshot && !snapshot.current && frozen.size && isPrimary) status = "SNAPSHOT_STALE";
    const planRef = snapshot?.monitoringPlan || null;
    const planMatchesSnapshot = Boolean(planRef && planRef.id === plan.id && planRef.sha256 === plan.contentSha256);
    if (isPrimary && counts.frozen && snapshot && planCurrent && !planMatchesSnapshot) status = "PLAN_UNPINNED";
    return { itemKey: item.key, planId: plan.id, planRevision: plan.revision, planCurrent, year, spec,
      requests: requestRows, periodGaps, files: entries, supportingLinks, voidedFacts, counts, snapshot: snapshot ? { id: snapshot.id, revision: snapshot.revision,
        sha256: snapshot.sha256, current: snapshot.current, monitoringPlan: planRef, matchesPlan: planMatchesSnapshot } : null,
      estimate: cbam?.estimate ? { id: cbam.estimate.id, sha256: cbam.estimate.sha256, reviewCurrent: Boolean(cbam.review?.current) } : null,
      status };
  }

  // Ledger values are independent from emissions facts. A missing movement is
  // unknown, never zero; an invalidated original removes the current value.
  function businessBalances(links, { projectId, planId } = {}) {
    const raw = new Set(["RECEIPT", "OPENING_STOCK", "ISSUE", "CLOSING_STOCK", "RETURN", "SCRAP"]);
    const finished = new Set(["FINISHED_OPENING_STOCK", "FINISHED_RECEIPT", "FINISHED_DISPATCH", "FINISHED_CLOSING_STOCK", "CUSTOMS_EXPORT"]);
    const groups = new Map();
    const tonnes = (value) => {
      const [whole, fraction = ""] = String(value).split(".");
      return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"));
    };
    const format = (value) => `${value < 0n ? "-" : ""}${(value < 0n ? -value : value) / 1000000n}.${String((value < 0n ? -value : value) % 1000000n).padStart(6, "0")}`;
    for (const link of links || []) {
      if ((projectId && link.projectId !== projectId) || (planId && link.planId !== planId)
        || link.voidedAt || link.replaced || link.evidenceVoided || link.versionChanged || !link.values?.length) continue;
      const kind = raw.has(link.recordType) ? "RAW" : finished.has(link.recordType) ? "FINISHED" : null;
      if (!kind) continue;
      const value = link.values[0];
      const month = String(value.occurredOn).slice(0, 7);
      const key = JSON.stringify([link.facilityRecordId, kind, value.subjectKey, value.batchRef, month]);
      const group = groups.get(key) || { facilityRecordId: link.facilityRecordId, kind, subjectKey: value.subjectKey,
        batchRef: value.batchRef, month, events: {} };
      const event = group.events[link.recordType] || { quantityT: "0.000000", sources: [] };
      event.quantityT = format(tonnes(event.quantityT) + tonnes(value.quantityT));
      event.sources.push({ valueId: value.id, linkId: link.id });
      group.events[link.recordType] = event;
      groups.set(key, group);
    }
    return [...groups.values()].map((group) => {
      const required = group.kind === "RAW" ? ["OPENING_STOCK", "RECEIPT", "RETURN", "ISSUE", "SCRAP", "CLOSING_STOCK"]
        : ["FINISHED_OPENING_STOCK", "FINISHED_RECEIPT", "FINISHED_DISPATCH", "FINISHED_CLOSING_STOCK"];
      const missing = required.filter((type) => !group.events[type]);
      let differenceT = null;
      if (!missing.length) {
        const q = (type) => tonnes(group.events[type].quantityT);
        differenceT = group.kind === "RAW"
          ? format(q("OPENING_STOCK") + q("RECEIPT") + q("RETURN") - q("ISSUE") - q("SCRAP") - q("CLOSING_STOCK"))
          : format(q("FINISHED_OPENING_STOCK") + q("FINISHED_RECEIPT") - q("FINISHED_DISPATCH") - q("FINISHED_CLOSING_STOCK"));
      }
      const exportOverDispatch = group.kind === "FINISHED" && group.events.CUSTOMS_EXPORT && group.events.FINISHED_DISPATCH
        && tonnes(group.events.CUSTOMS_EXPORT.quantityT) > tonnes(group.events.FINISHED_DISPATCH.quantityT);
      return { ...group, missing, differenceT, exportOverDispatch,
        status: exportOverDispatch || (differenceT !== null && differenceT !== "0.000000")
          ? "DIFFERENCE" : missing.length ? "INCOMPLETE" : "READY_FOR_REVIEW" };
    }).sort((a, b) => a.month.localeCompare(b.month) || a.batchRef.localeCompare(b.batchRef));
  }

  return { itemLineage, businessBalances };
});
