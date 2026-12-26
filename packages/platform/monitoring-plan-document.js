"use strict";

const { Document, Packer, Paragraph, TextRun, ImageRun, Footer, HeadingLevel, PageNumber, AlignmentType } = require("docx");
const { annexReadiness } = require("./monitoring-plan-annex.js");

const words = (value) => String(value ?? "").trim();
const date = (value) => value ? new Date(value).toISOString().slice(0, 10) : "";
const paragraph = (label, value) => new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: `${label}: `, bold: true }), new TextRun(words(value))] });

async function monitoringPlanDocument(plan, year, operator, diagram) {
  if (plan.status !== "SIGNED" || plan.current === false || annexReadiness(plan.content).missing.length || !diagram?.bytes)
    throw new Error("只有完整、与当前范围一致且已签收的版本可以生成正式计划");
  const annex = plan.content.sections.find((section) => section.id === "annex").items;
  const png = diagram.media_type === "image/png";
  const originalWidth = png ? diagram.bytes.readUInt32BE(16) : 1600;
  const originalHeight = png ? diagram.bytes.readUInt32BE(20) : 1000;
  if (!originalWidth || !originalHeight) throw new Error("边界图尺寸不正确");
  const width = Math.min(520, originalWidth);
  const height = Math.max(1, Math.round(width * originalHeight / originalWidth));
  const children = [
    new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 180 }, children: [new TextRun("CBAM Monitoring Plan")] }),
    new Paragraph({ spacing: { after: 260 }, children: [new TextRun({ text: `${operator} · Reporting year ${year}`, size: 24 })] }),
    paragraph("Controlled revision", `${plan.revision} · ${date(plan.publishedAt)}`),
    paragraph("Prepared by", `${plan.preparedBy} · ${date(plan.preparedAt)}`),
    paragraph("Independently reviewed by", plan.reviewedBy),
    paragraph("Published by", `${plan.publishedBy} · ${date(plan.publishedAt)}`),
    paragraph("Accepted by the operator", `${plan.decidedBy} · ${date(plan.decidedAt)}`),
    paragraph("Content SHA-256", plan.contentSha256),
    new Paragraph({ spacing: { before: 260, after: 260 }, children: [new TextRun("This document records the approved methodology for the identified reporting year and installation scope. The referenced source documents and controlled boundary diagram form part of its evidence set. Changes require a new reviewed and accepted revision.")] }),
  ];
  for (const item of annex) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: item.number === 2,
      children: [new TextRun(`${String(item.number).padStart(2, "0")}. ${item.title}`)] }));
    if (item.number === 1) {
      children.push(paragraph("Version and date", `Revision ${plan.revision}; published ${date(plan.publishedAt)}; accepted ${date(plan.decidedAt)}`));
      continue;
    }
    children.push(paragraph("Applicability", item.applicability === "APPLICABLE" ? "Applicable" : "Not applicable"));
    children.push(new Paragraph({ spacing: { after: 130 }, children: [new TextRun(item.englishText)] }));
    children.push(paragraph("Basis and decision", item.basis));
    if (item.evidence) children.push(paragraph("Evidence and record references", item.evidence));
    if (item.number === 13) {
      children.push(paragraph("Controlled diagram", `${diagram.filename} · SHA-256 ${diagram.sha256}`));
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 160, after: 160 },
        children: [new ImageRun({ data: diagram.bytes, type: png ? "png" : "jpg", transformation: { width, height } })] }));
    }
  }
  const doc = new Document({
    creator: "Lumino CBAM",
    title: `CBAM Monitoring Plan ${year} Revision ${plan.revision}`,
    styles: { default: { document: { run: { font: "Arial", size: 21 } } }, paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true,
        run: { font: "Arial", size: 25, bold: true, color: "08764F" }, paragraph: { spacing: { before: 250, after: 130 }, outlineLevel: 0 } },
    ] },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1100, right: 1100, bottom: 1100, left: 1100 } } },
      children, footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT,
        children: [new TextRun(`Revision ${plan.revision} · Page `), new TextRun({ children: [PageNumber.CURRENT] })] })] }) } }],
  });
  return { bytes: await Packer.toBuffer(doc), filename: `CBAM-Monitoring-Plan-${year}-v${plan.revision}.docx`,
    asciiName: `cbam-monitoring-plan-${year}-v${plan.revision}.docx`,
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
}

module.exports = { monitoringPlanDocument };
