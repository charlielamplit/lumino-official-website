import { platformDb } from "./_lib/platform-db.js";
import { createRequestId, sendSuccess, sendError, sendDomainError } from "./_lib/platform-api-response.js";

export default async function handler(request, response) {
  const requestId = createRequestId(request);
  if (request.method !== "POST") return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
  if (process.env.PORTAL_AUTH_ENABLED !== "1") return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
  try {
    platformDb.assertPostgresMode();
    // A one-time link: first look at whose it is, then set the password and sign in.
    const setupToken = request.body?.setupToken ? String(request.body.setupToken) : null;
    if (setupToken && !request.body?.password) return sendSuccess(response, await platformDb.peekSetupLink({ token: setupToken }), { requestId });
    if (setupToken) {
      const done = await platformDb.completeAccountSetup({ token: setupToken, password: request.body.password, requestId });
      const session = await platformDb.authenticatePortal({ email: done.email, password: String(request.body.password), tenantId: done.tenantId, requestId });
      return sendSuccess(response, { token: session.token, expiresAt: session.expiresAt, user: session.user, tenant: session.tenant }, { requestId });
    }
    const email = String(request.body?.email || "").trim();
    const password = String(request.body?.password || "");
    if (!email || !password) return sendError(response, "VALIDATION_FAILED", { requestId });
    const tenantId = request.body?.tenantId ? String(request.body.tenantId) : null;
    const session = await platformDb.authenticatePortal({ email, password, tenantId, requestId });
    if (session.chooseTenant) return sendSuccess(response, { chooseTenant: true, tenants: session.tenants }, { requestId });
    return sendSuccess(response, {
      token: session.token,
      expiresAt: session.expiresAt,
      user: session.user,
      tenant: session.tenant,
    }, { requestId });
  } catch (error) {
    return sendDomainError(response, error, { requestId });
  }
}
