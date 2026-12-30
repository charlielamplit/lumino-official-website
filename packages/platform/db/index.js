"use strict";

const pool = require("./pool");
const migrate = require("./migrate");
const identity = require("./identity-repository");
const portal = require("./portal-repository");
const evidenceParse = require("./evidence-parse-repository");
const extraction = require("./extraction-repository");
const usageFile = require("./usage-file-repository");
const factCorrection = require("./fact-correction-repository");
const scope = require("./scope-repository");
const productScope = require("./product-scope-repository");
const shipmentEvidenceReview = require("./shipment-evidence-review-repository");
const shipmentSource = require("./shipment-source-repository");
const shipmentProduction = require("./shipment-production-repository");
const shipmentEmission = require("./shipment-emission-repository");
const quarterExportPack = require("./quarter-export-pack-repository");
const importerPacket = require("./importer-packet-repository");
const filing = require("./filing-repository");
const agentLog = require("./agent-log-repository");
const review = require("./review-repository");
const expertJudgement = require("./expert-judgement-repository");
const annualSeal = require("./annual-seal-repository");
const admin = require("./admin-repository");
const members = require("./members-repository");
const ops = require("./ops-repository");
const deadlines = require("./deadlines-repository");
const deadlineNotifications = require("./deadline-notifications-repository");
const verification = require("./verification-repository");
const monitoringPlan = require("./monitoring-plan-repository");
const monitoringPlanBilingual = require("./monitoring-plan-bilingual-repository");
const monitoringPlanAgent = require("./monitoring-plan-agent-repository");
const monitoringDataEvidence = require("./monitoring-data-evidence-repository");
const { portalMasters } = require("./enterprise-master-repository");
const serviceBinding = require("./service-binding-repository");
const leads = require("./leads-repository");
const outboxNotify = require("./outbox-notify");
const leadsJsonImport = require("./leads-json-import");

function isPostgresMode() {
  const store = String(process.env.LEADS_STORE || "").trim().toLowerCase();
  if (store === "postgres") return true;
  if (store === "file") return false;
  return Boolean(String(process.env.DATABASE_URL || "").trim());
}

function assertPostgresMode() {
  if (!isPostgresMode()) {
    const error = new Error("PostgreSQL mode is not enabled. Set DATABASE_URL and/or LEADS_STORE=postgres.");
    error.code = "DB_MODE_DISABLED";
    error.httpStatus = 503;
    throw error;
  }
  pool.requireDatabaseUrl();
}

module.exports = {
  ...pool,
  ...migrate,
  ...identity,
  ...portal,
  ...evidenceParse,
  ...extraction,
  ...usageFile,
  ...factCorrection,
  ...scope,
  ...productScope,
  ...shipmentEvidenceReview,
  ...shipmentSource,
  ...shipmentProduction,
  ...shipmentEmission,
  ...quarterExportPack,
  ...importerPacket,
  ...filing,
  ...agentLog,
  ...review,
  ...expertJudgement,
  ...annualSeal,
  ...members,
  ...ops,
  ...deadlines,
  ...deadlineNotifications,
  listStaff: admin.listStaff, createStaff: admin.createStaff, setStaffRoles: admin.setStaffRoles, setStaffActive: admin.setStaffActive, reissueStaffLink: admin.reissueStaffLink,
  listTenants: admin.listTenants, setTenantActive: admin.setTenantActive, setTenantAgent: admin.setTenantAgent, replaceTenantAdmin: admin.replaceTenantAdmin,
  supportSession: admin.supportSession, supportMembers: admin.supportMembers, auditLog: admin.auditLog, systemStatus: admin.systemStatus, retryJob: admin.retryJob,
  ...verification,
  ...monitoringPlan,
  ...monitoringPlanBilingual,
  ...monitoringPlanAgent,
  ...monitoringDataEvidence,
  portalMasters,
  ...serviceBinding,
  ...leads,
  ...outboxNotify,
  ...leadsJsonImport,
  isPostgresMode,
  assertPostgresMode,
};
