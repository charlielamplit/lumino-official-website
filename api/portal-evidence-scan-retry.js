import { platformDb } from "./_lib/platform-db.js";
import { evidenceConfigured } from "./_lib/portal-evidence-config.js";
import { createRequestId, sendError, sendSuccess, sendDomainError } from "./_lib/platform-api-response.js";

export default async function handler(request, response) {
  const requestId = createRequestId(request);
  if (request.method !== "POST") return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
  if (process.env.PORTAL_AUTH_ENABLED !== "1" || !evidenceConfigured()) {
    return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
  }
  try {
    platformDb.assertPostgresMode();
    const token = /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(String(request.headers?.authorization || ""))?.[1];
    const session = await platformDb.resolvePortalSession(token);
    if (!session) return sendError(response, "AUTH_REQUIRED", { requestId });
    const result = await platformDb.requeueEvidenceScanJob(session, request.body?.evidenceId, requestId);
    return sendSuccess(response, result, { requestId });
  } catch (error) {
    return sendDomainError(response, error, { requestId });
  }
}
