"use strict";

const { annexItemBlockers } = require("./monitoring-plan-annex.js");
const { controlComplete } = require("./monitoring-plan.js");
const { ledgerFormDrafts } = require("./monitoring-plan-ledger-forms.js");

const items = (content, section) => content?.sections?.find((row) => row.id === section)?.items || [];

function expertReviewReadiness(content) {
  const chapters = items(content, "annex").filter((row) => row.number !== 1);
  const data = items(content, "data");
  const controls = items(content, "controls");
  const ledgers = ledgerFormDrafts(content);
  const count = (rows) => ({ done: rows.filter((row) => row.confirmed === true).length, total: rows.length });
  const groups = { chapters: count(chapters), data: count(data), controls: count(controls), ledgers: count(ledgers) };
  return { ...groups, done: Object.values(groups).reduce((sum, group) => sum + group.done, 0),
    total: Object.values(groups).reduce((sum, group) => sum + group.total, 0) };
}

function chapterReviewStatus(content, number) {
  const chapter = items(content, "annex").find((row) => row.number === Number(number) && row.number !== 1);
  if (!chapter) return null;
  const blockers = annexItemBlockers(content, chapter);
  if (chapter.number === 7) {
    const methods = items(content, "data");
    const forms = ledgerFormDrafts(content);
    const incompleteMethods = methods.filter((row) => !row.method?.trim() || !row.source?.trim() || !row.check?.trim() || !row.owner?.trim());
    const incompleteForms = forms.filter((form) => !form.fields.length || !form.sources.length || !form.checks.length || !form.ownerRoles.length ||
      !methods.some((row) => row.facilityId === form.facilityId && form.dataCodes.includes(row.dataItemCode)));
    if (!methods.length) blockers.push("建立数据方法");
    else if (incompleteMethods.length) blockers.push(`补齐数据方法（${incompleteMethods.length}/${methods.length} 项未完成）`);
    if (!forms.length) blockers.push("建立关联台账");
    else if (incompleteForms.length) blockers.push(`补齐关联台账（${incompleteForms.length}/${forms.length} 张未完成）`);
  }
  if (chapter.number === 22) {
    const controls = items(content, "controls");
    const incomplete = controls.filter((row) => !controlComplete(row));
    const generic = blockers.indexOf("完成逐设施质量控制项的审核");
    if (generic !== -1) blockers.splice(generic, 1);
    if (!controls.length) blockers.push("建立逐设施质量控制项");
    else if (incomplete.length) blockers.push(`核定逐设施质量控制（${incomplete.length}/${controls.length} 项待审核或补齐）`);
  }
  return { number: chapter.number, confirmed: chapter.confirmed === true, canAccept: !blockers.length && chapter.confirmed !== true, blockers };
}

function confirmPlanUnit(content, kind, key) {
  if (kind === "chapter") {
    const item = items(content, "annex").find((row) => row.number === Number(key) && row.number !== 1);
    if (!item || chapterReviewStatus(content, item.number)?.blockers.length) return null;
    if (item.number === 7) {
      const methods = items(content, "data");
      const forms = ledgerFormDrafts(content);
      methods.forEach((row) => { row.confirmed = true; });
      content.ledgerFormReviews ||= {};
      forms.forEach((form) => { content.ledgerFormReviews[form.key] = { ...content.ledgerFormReviews[form.key], confirmed: true }; });
    }
    if (item.number === 22) {
      const controls = items(content, "controls");
      controls.forEach((row) => { row.confirmed = true; });
    }
    item.confirmed = true;
    return item;
  }
  if (kind === "data") {
    const item = items(content, "data").find((row) => row.key === key);
    if (!item || !item.method?.trim() || !item.source?.trim() || !item.check?.trim() || !item.owner?.trim()) return null;
    item.confirmed = true;
    return item;
  }
  if (kind === "control") {
    const item = items(content, "controls").find((row) => row.key === key);
    if (!item || !controlComplete(item)) return null;
    item.confirmed = true;
    return item;
  }
  if (kind === "ledger") {
    const form = ledgerFormDrafts(content).find((row) => row.key === key);
    if (!form || !form.fields.length || !form.sources.length || !form.checks.length || !form.ownerRoles.length) return null;
    const related = items(content, "data").filter((row) => row.facilityId === form.facilityId && form.dataCodes.includes(row.dataItemCode));
    if (!related.length || related.some((row) => !row.confirmed)) return null;
    content.ledgerFormReviews ||= {};
    content.ledgerFormReviews[key] = { ...content.ledgerFormReviews[key], confirmed: true };
    return content.ledgerFormReviews[key];
  }
  return null;
}

function acceptCompletePlanOnSubmit(content) {
  const acceptedChapters = [];
  const acceptedControls = [];
  for (const control of items(content, "controls")) {
    if (!control.reviewed && controlComplete(control)) {
      control.reviewed = true;
      acceptedControls.push(control.key);
    }
  }
  for (const chapter of items(content, "annex").filter((row) => row.number !== 1)) {
    const wasConfirmed = chapter.confirmed === true;
    if (confirmPlanUnit(content, "chapter", String(chapter.number)) && !wasConfirmed) acceptedChapters.push(chapter.number);
  }
  return { acceptedChapters, acceptedControls, readiness: expertReviewReadiness(content),
    blockedChapters: items(content, "annex").filter((row) => row.number !== 1 && (!row.confirmed || chapterReviewStatus(content, row.number).blockers.length))
      .map((row) => chapterReviewStatus(content, row.number)) };
}

function editLedgerForm(content, key, fields) {
  const form = ledgerFormDrafts(content).find((row) => row.key === key);
  if (!form || typeof fields !== "string") return null;
  const names = fields.split(/\r?\n/).map((row) => row.trim()).filter(Boolean);
  if (new Set(names).size !== names.length) return null;
  if (names.length < 3 || names.length > 40 || names.some((row) => row.length > 80)) return null;
  content.ledgerFormReviews ||= {};
  content.ledgerFormReviews[key] = { fields: names, confirmed: false };
  const methodChapter = items(content, "annex").find((row) => row.number === 7);
  if (methodChapter) methodChapter.confirmed = false;
  return content.ledgerFormReviews[key];
}

module.exports = { expertReviewReadiness, chapterReviewStatus, confirmPlanUnit, acceptCompletePlanOnSubmit, editLedgerForm };
