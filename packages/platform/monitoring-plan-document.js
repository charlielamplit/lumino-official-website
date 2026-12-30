"use strict";

const { Document, Packer, Paragraph, TextRun, ImageRun, Footer, HeadingLevel, PageNumber, AlignmentType } = require("docx");
const { annexReadiness } = require("./monitoring-plan-annex.js");
const { expertReviewReadiness } = require("./monitoring-plan-review.js");
const { ledgerFormDrafts } = require("./monitoring-plan-ledger-forms.js");
const { translationProgress, appendixDeliveryProgress } = require("./monitoring-plan-bilingual.js");

const words = (value) => String(value ?? "").trim();
const date = (value) => value ? new Date(value).toISOString().slice(0, 10) : "";
const paragraph = (label, value) => new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: `${label}: `, bold: true }), new TextRun(words(value))] });

async function monitoringPlanDocument(plan, year, operator, diagram, bilingual = null, englishOnly = false) {
  if (plan.status !== "SIGNED" || plan.current === false || annexReadiness(plan.content).missing.length || !diagram?.bytes)
    throw new Error("只有完整、与当前范围一致且已签收的版本可以生成正式计划");
  const chineseFirst = plan.content.languageWorkflow === "ZH_FIRST";
  if (englishOnly && !bilingual) throw new Error("英文版须先完成并复核全部译文");
  if (bilingual && (!chineseFirst || bilingual.status !== "APPROVED" || bilingual.planId !== plan.id
    || translationProgress(bilingual.translations).missing.length
    || !appendixDeliveryProgress(bilingual.translations, plan.content).total
    || appendixDeliveryProgress(bilingual.translations, plan.content).missing.length))
    throw new Error("中英对照稿须对应当前已签收的中文版，且章节与附表均已翻译并复核");
  const paired = Boolean(bilingual && !englishOnly);
  const label = (zh, en) => englishOnly || !chineseFirst ? en : paired ? `${zh} / ${en}` : zh;
  const annex = plan.content.sections.find((section) => section.id === "annex").items;
  const png = diagram.media_type === "image/png";
  const originalWidth = png ? diagram.bytes.readUInt32BE(16) : 1600;
  const originalHeight = png ? diagram.bytes.readUInt32BE(20) : 1000;
  if (!originalWidth || !originalHeight) throw new Error("边界图尺寸不正确");
  const width = Math.min(520, originalWidth);
  const height = Math.max(1, Math.round(width * originalHeight / originalWidth));
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 180 }, children: [new TextRun(paired ? "CBAM 监测计划 · 中英对照版 / Bilingual Monitoring Plan" : chineseFirst && !englishOnly ? "CBAM 监测计划 · 中文确认稿" : "CBAM Monitoring Plan")] }),
    new Paragraph({ spacing: { after: 260 }, children: [new TextRun({ text: `${operator} · ${label("申报年度", "Reporting year")} ${year}`, size: 24 })] }),
    paragraph(label("受控版本", "Controlled revision"), `${plan.revision} · ${date(plan.publishedAt)}`),
    paragraph(label("编制人", "Prepared by"), `${plan.preparedBy} · ${date(plan.preparedAt)}`),
    paragraph(label("独立复核人", "Independently reviewed by"), plan.reviewedBy),
    paragraph(label("发布人", "Published by"), `${plan.publishedBy} · ${date(plan.publishedAt)}`),
    paragraph(label("企业确认人", "Accepted by the operator"), `${plan.decidedBy} · ${date(plan.decidedAt)}`),
    paragraph("Content SHA-256", plan.contentSha256),
    ...(bilingual ? [paragraph(label("译文复核", "Translation reviewed by"), `${bilingual.reviewedBy} · ${date(bilingual.reviewedAt)}`),
      paragraph("Translation SHA-256", bilingual.translationSha256)] : []),
    new Paragraph({ spacing: { before: 260, after: 260 }, children: [new TextRun(chineseFirst && !englishOnly
      ? paired ? "本文件以企业已确认的中文版为唯一来源；英文为独立复核后的对照译文。中文来源、译文或年度范围发生变化时，须重新审查交付版本。 / This document pairs the operator-accepted Chinese source with its independently reviewed English translation."
        : "本文件记录企业已确认的中文监测计划内容及其适用范围。英文翻译和中英对照文件须在本版确认后另行编制与复核；修改本版内容须重新发起修订。"
      : "This document records the approved methodology for the identified reporting year and installation scope. The referenced source documents and controlled boundary diagram form part of its evidence set. Changes require a new reviewed and accepted revision.")] }),
  ];
  for (const item of annex) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: item.number === 2,
      children: [new TextRun(`${String(item.number).padStart(2, "0")}. ${paired ? `${item.label} / ${item.title}` : chineseFirst && !englishOnly ? item.label : item.title}`)] }));
    if (item.number === 1) {
      if (chineseFirst && !englishOnly) children.push(paragraph("版本与日期", `${plan.revision}; 发布 ${date(plan.publishedAt)}; 企业确认 ${date(plan.decidedAt)}`));
      if (englishOnly || paired || !chineseFirst) children.push(paragraph("Version and date", `Revision ${plan.revision}; published ${date(plan.publishedAt)}; accepted by operator ${date(plan.decidedAt)}`));
      continue;
    }
    children.push(paragraph(label("适用性", "Applicability"),
      item.applicability === "APPLICABLE" ? label("适用", "Applicable") : label("不适用", "Not applicable")));
    for (const line of String(englishOnly ? bilingual.translations[String(item.number)].englishText : chineseFirst ? item.chineseText : item.englishText).split(/\n+/).filter(Boolean))
      children.push(new Paragraph({ spacing: { after: 130 }, children: [new TextRun(line)] }));
    children.push(paragraph(label("判断依据", "Basis and decision"), englishOnly ? bilingual.translations[String(item.number)].englishBasis : item.basis));
    if (paired) {
      children.push(new Paragraph({ spacing: { after: 130 }, children: [new TextRun(bilingual.translations[String(item.number)].englishText)] }));
      children.push(paragraph("Basis and decision", bilingual.translations[String(item.number)].englishBasis));
    }
    if (item.evidence) children.push(paragraph(label("证据编号", "Evidence references"), item.evidence));
    if (item.number === 13) {
      children.push(paragraph(label("受控边界图", "Controlled diagram"), `${diagram.filename} · SHA-256 ${diagram.sha256}`));
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 160, after: 160 },
        children: [new ImageRun({ data: diagram.bytes, type: png ? "png" : "jpg", transformation: { width, height } })] }));
    }
  }
  const review = expertReviewReadiness(plan.content);
  if (bilingual || (review.total && review.done === review.total)) {
    const data = plan.content.sections.find((section) => section.id === "data")?.items || [];
    const controls = plan.content.sections.find((section) => section.id === "controls")?.items || [];
    const heading = (value) => children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(value)] }));
    const translatedAppendix = (kind, key) => {
      if (!bilingual) return;
      const translated = bilingual.translations.appendices[`${kind}:${key}`];
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2,
        children: [new TextRun({ text: translated.englishTitle, italics: true })] }));
      for (const line of translated.englishText.split(/\n+/).filter(Boolean))
        children.push(new Paragraph({ spacing: { after: 130 }, children: [new TextRun(line)] }));
    };
    heading(paired ? "附表 A · 数据来源与监测方法 / Data sources and methods" : englishOnly ? "Appendix A · Data sources and methods" : "附表 A · 数据来源与监测方法");
    for (const item of data) {
      if (!englishOnly) {
        children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`${item.facilityName || "申报资料"} · ${item.title}`)] }));
        children.push(paragraph("实际来源", item.source));
        children.push(paragraph("监测方法", item.method));
        children.push(paragraph("交叉核对与差异处理", item.check));
        children.push(paragraph("频次 / 责任岗位", `${item.frequency} · ${item.owner}`));
        if (item.note) children.push(paragraph("备注", item.note));
      }
      translatedAppendix("data", item.key);
    }
    heading(paired ? "附表 B · 逐设施质量控制 / Installation controls" : englishOnly ? "Appendix B · Installation controls" : "附表 B · 逐设施质量控制");
    for (const item of controls) {
      if (!englishOnly) {
        children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`${item.facilityName} · ${item.title}`)] }));
        children.push(paragraph("适用性", item.applicability === "NOT_APPLICABLE" ? "不适用" : "适用"));
        children.push(paragraph("执行程序或不适用原因", item.applicability === "NOT_APPLICABLE" ? item.reason : item.procedure));
        if (item.applicability !== "NOT_APPLICABLE") {
          children.push(paragraph("频次 / 责任岗位", `${item.frequency} · ${item.ownerRole}`));
          children.push(paragraph("执行记录", item.record));
        }
      }
      translatedAppendix("control", item.key);
    }
    heading(paired ? "附表 C · 监测台账字段表 / Monitoring ledgers" : englishOnly ? "Appendix C · Monitoring ledgers" : "附表 C · 监测台账字段表");
    for (const form of ledgerFormDrafts(plan.content).filter((row) => row.confirmed)) {
      if (!englishOnly) {
        children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(`${form.code} · ${form.facilityName} · ${form.title}`)] }));
        children.push(paragraph("记录字段", form.fields.join("、")));
        children.push(paragraph("关联数据项", form.dataItems.join("、")));
        children.push(paragraph("实际来源", form.sources.join("；")));
        children.push(paragraph("对账与差异处理", form.checks.join("；")));
        children.push(paragraph("责任岗位", form.ownerRoles.join("、")));
      }
      translatedAppendix("ledger", form.key);
    }
  }
  const doc = new Document({
    creator: "Lumino CBAM",
    title: paired ? `CBAM 监测计划 ${year} 第 ${plan.revision} 版中英对照稿` : chineseFirst && !englishOnly ? `CBAM 监测计划 ${year} 第 ${plan.revision} 版中文确认稿` : `CBAM Monitoring Plan ${year} Revision ${plan.revision}`,
    styles: { default: { document: { run: { font: "Arial", size: 21 } } }, paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Arial", size: 25, bold: true, color: "08764F" }, paragraph: { spacing: { before: 250, after: 130 }, outlineLevel: 0 } },
    ] },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1100, right: 1100, bottom: 1100, left: 1100 } } },
      children, footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT,
        children: [new TextRun(`Revision ${plan.revision} · Page `), new TextRun({ children: [PageNumber.CURRENT] })] })] }) } }],
  });
  const suffix = paired ? "-zh-en-reviewed" : englishOnly ? "-en-reviewed" : chineseFirst ? "-zh-confirmed" : "";
  return { bytes: await Packer.toBuffer(doc), filename: `CBAM-Monitoring-Plan-${year}-v${plan.revision}${suffix}.docx`,
    asciiName: `cbam-monitoring-plan-${year}-v${plan.revision}${suffix}.docx`,
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
}

module.exports = { monitoringPlanDocument };
