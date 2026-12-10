import { platformDb } from "./platform-db.js";
import { sendError, sendSuccess } from "./platform-api-response.js";

const bearer = (request) => /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(String(request.headers?.authorization || ""))?.[1] || null;

export async function handleExternalVerifier(request, response, requestId) {
  if (!["GET", "POST", "PATCH"].includes(request.method)) return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
  if (request.method === "POST") return sendSuccess(response, await platformDb.redeemVerifierInvite({
    token: request.body?.token, email: request.body?.email, name: request.body?.name, requestId,
  }), { requestId });
  const token = bearer(request);
  if (!token) return sendError(response, "AUTH_REQUIRED", { requestId });
  if (request.method === "GET" && request.query?.download === "1") {
    const file = await platformDb.externalVerificationPackage(token, { requestId });
    response.statusCode = 200;
    response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.end(file.bytes);
    return;
  }
  if (request.method === "GET") return sendSuccess(response, await platformDb.externalVerifierView(token), { requestId });
  const body = request.body || {};
  const result = body.operation === "add_finding" ? await platformDb.externalAddFinding(token,
    { ref: body.ref, text: body.text, severity: body.severity, bindingId: body.bindingId || null, requestId })
    : body.operation === "close_finding" ? await platformDb.externalCloseFinding(token,
      { findingId: body.findingId, text: body.text, requestId })
      : body.operation === "close_verification" ? await platformDb.externalCloseVerification(token,
        { conclusion: body.conclusion, reportRef: body.reportRef, reportDate: body.reportDate, requestId })
        : null;
  return result ? sendSuccess(response, result, { requestId }) : sendError(response, "METHOD_NOT_ALLOWED", { requestId });
}
