"use strict";

// One file, handled at once (2026-12-15): the person checks a file's values against the
// original in one table and confirms them with one named action. Each value still goes
// through the same entry and confirmation as before, so every rule and record applies;
// on the CBAM page a confirmed value is also chosen for the year, unless that period is
// already covered, which is then said plainly.
const { decideExtractionCandidate, enterManualUsage } = require("./extraction-repository");
const { bindCbamUsage } = require("./service-binding-repository");

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus });

async function submitEvidenceValues(session, { evidenceId, projectId, rows, confirm = true, bind = true,
  volumeReference = null, outputBasis = null, page = null, requestId = null } = {}) {
  if (!session?.userId || !session.tenantId) throw fail("AUTH_REQUIRED", 401, "请先登录");
  if (!UUID.test(String(evidenceId || "")) || !UUID.test(String(projectId || "")) || !Array.isArray(rows) || !rows.length || rows.length > 60) {
    throw fail("VALIDATION_FAILED", 400, "请选择文件并填写至少一行数值");
  }
  const note = Number.isInteger(Number(page)) && Number(page) > 0 ? `对照原件第 ${Number(page)} 页录入` : "对照原件录入";
  const results = [];
  for (const row of rows) {
    const label = String(row?.label || "").slice(0, 60);
    try {
      let candidateId = row?.candidateId || null;
      let revision = Number.isInteger(row?.revision) ? row.revision : null;
      // A month the Agent did not read: entered from the original, then confirmed (or left for confirmation).
      if (!candidateId) {
        const entered = await enterManualUsage(session, { evidenceId, value: row?.value, unit: row?.unit,
          periodStart: row?.periodStart, periodEnd: row?.periodEnd, sourceNote: note,
          productRecordId: row?.productRecordId || null, outputBasis: row?.productRecordId || row?.precursor ? outputBasis : null,
          precursor: row?.precursor || null, documentRef: row?.documentRef || null, expectedProjectId: projectId, requestId });
        candidateId = entered.candidateId;
        revision = entered.revision;
      }
      if (!confirm) { results.push({ label, ok: true, candidateId, status: "READY_FOR_REVIEW" }); continue; }
      // A read precursor document names its precursor (and, for an issue slip, the product) here.
      const read = Boolean(row?.candidateId);
      const decided = await decideExtractionCandidate(session, { candidateId, expectedRevision: revision, decision: "confirm",
        volumeReference, edit: row?.edit || null, productRecordId: read ? row?.chooseProductId || null : null,
        precursor: read ? row?.precursor || null : null, expectedEvidenceId: evidenceId, expectedProjectId: projectId, requestId });
      let bound = false;
      let bindNote = null;
      if (bind && decided.fact) {
        try {
          await bindCbamUsage(session, { projectId, factId: decided.fact.id, factVersionId: decided.fact.versionId, requestId });
          bound = true;
        } catch (error) {
          bindNote = error.message || "未能选用于本年度";
        }
      }
      results.push({ label, ok: true, candidateId, factId: decided.fact?.id || null, bound, bindNote });
    } catch (error) {
      results.push({ label, ok: false, code: error.code || "FAILED", message: error.message || "未能保存" });
    }
  }
  return { results, confirmed: results.filter((item) => item.ok && item.factId).length, bound: results.filter((item) => item.bound).length,
    failed: results.filter((item) => !item.ok).length };
}

module.exports = { submitEvidenceValues };
