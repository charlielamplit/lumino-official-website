export function evidenceConfigured(env = process.env) {
  return env.PORTAL_EVIDENCE_UPLOAD_ENABLED === "1"
    && env.PORTAL_EVIDENCE_SCAN_ENABLED === "1"
    && Boolean(env.COS_BUCKET && env.COS_REGION && env.COS_SECRET_ID && env.COS_SECRET_KEY);
}
