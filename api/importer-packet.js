import { platformDb } from "./_lib/platform-db.js";
import { createRequestId, sendError, sendSuccess, sendDomainError } from "./_lib/platform-api-response.js";

function bearer(request) {
  return /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(String(request.headers?.authorization || ""))?.[1] || null;
}

export default async function handler(request, response) {
  const requestId = createRequestId(request);
  if (!["GET", "POST", "PATCH"].includes(request.method)) return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
  if (process.env.PORTAL_AUTH_ENABLED !== "1") return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
  try {
    platformDb.assertPostgresMode();
    if (request.method === "POST") {
      return sendSuccess(response, await platformDb.redeemImporterPacketLink({
        token: request.body?.token, email: request.body?.email,
        name: request.body?.name, requestId }), { requestId });
    }
    const token = bearer(request);
    if (!token) return sendError(response, "AUTH_REQUIRED", { requestId });
    if (request.method === "PATCH") {
      if (request.body?.operation !== "confirm_receipt") return sendError(response, "VALIDATION_FAILED", { requestId });
      return sendSuccess(response, await platformDb.confirmImporterPacketReceipt(token,
        { accepted: request.body?.accepted, requestId }), { requestId, httpStatus: 201 });
    }
    if (request.query?.download === "1") {
      const file = await platformDb.importerPacketFile(token, { requestId });
      response.statusCode = 200;
      response.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      response.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.end(file.bytes);
      return;
    }
    return sendSuccess(response, await platformDb.importerPacketView(token), { requestId });
  } catch (error) { return sendDomainError(response, error, { requestId }); }
}
