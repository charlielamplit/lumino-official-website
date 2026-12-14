/**
 * ESM adapter for Platform API Response Contract v1.
 */
import crypto from "node:crypto";
import contract from "../../packages/platform/contracts/api-response.js";

const DOMAIN_TO_API_CODE = Object.freeze({
  AUTH_REQUIRED: "AUTH_REQUIRED",
  AUTH_QUERY_KEY_REJECTED: "AUTH_REQUIRED",
  AUTH_INVALID: "AUTH_REQUIRED",
  RATE_LIMITED: "RATE_LIMITED",
  TENANT_FORBIDDEN: "TENANT_FORBIDDEN",
  FORBIDDEN_ROLE: "CAPABILITY_FORBIDDEN",
  CAPABILITY_FORBIDDEN: "CAPABILITY_FORBIDDEN",
  INVALID_STATUS: "VALIDATION_FAILED",
  VALIDATION_FAILED: "VALIDATION_FAILED",
  TENANT_REQUIRED: "VALIDATION_FAILED",
  RESOURCE_NOT_FOUND: "RESOURCE_NOT_FOUND",
  METHOD_NOT_ALLOWED: "METHOD_NOT_ALLOWED",
  REVISION_CONFLICT: "REVISION_CONFLICT",
  P2370: "ANNUAL_SEALED",
  DB_UNAVAILABLE: "DEPENDENCY_UNAVAILABLE",
  DB_MODE_DISABLED: "DEPENDENCY_UNAVAILABLE",
  DEPENDENCY_UNAVAILABLE: "DEPENDENCY_UNAVAILABLE",
});

export function createRequestId(request) {
  const incoming = String(
    request?.headers?.["x-request-id"]
      || request?.headers?.["x-correlation-id"]
      || "",
  ).trim();
  if (/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(incoming)) return incoming;
  return `REQ-${crypto.randomBytes(8).toString("hex")}`;
}

export function sendJson(response, status, body) {
  response.status(status).setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  if (body?.requestId) response.setHeader("X-Request-Id", body.requestId);
  response.end(JSON.stringify(body));
}

export function sendSuccess(response, data, { requestId, revision, httpStatus = 200 } = {}) {
  const body = contract.buildSuccessResponse(data, { requestId, revision });
  sendJson(response, httpStatus, body);
}

export function sendError(response, code, { requestId, fieldErrors, retryAfterSeconds, detail } = {}) {
  const built = contract.buildErrorResponse(code, { requestId, fieldErrors, retryAfterSeconds, detail });
  if (retryAfterSeconds && built.body.error.retryable) {
    response.setHeader("Retry-After", String(retryAfterSeconds));
  }
  sendJson(response, built.httpStatus, built.body);
}

export function sendDomainError(response, error, { requestId, fieldErrors } = {}) {
  // Only refusals the domain layer marked as written for the user carry their text.
  const detail = error?.publicDetail === true && typeof error.message === "string" ? error.message : undefined;
  const mapped = DOMAIN_TO_API_CODE[error?.code];
  if (mapped) {
    return sendError(response, mapped, {
      requestId,
      fieldErrors: fieldErrors || error.fieldErrors,
      retryAfterSeconds: error.retryAfterSeconds,
      detail,
    });
  }
  if (error?.httpStatus === 400) {
    return sendError(response, "VALIDATION_FAILED", { requestId, fieldErrors: fieldErrors || error.fieldErrors, detail });
  }
  if (error?.httpStatus === 401) {
    return sendError(response, "AUTH_REQUIRED", { requestId });
  }
  if (error?.httpStatus === 403) {
    return sendError(response, "CAPABILITY_FORBIDDEN", { requestId, detail });
  }
  if (error?.httpStatus === 404) {
    return sendError(response, "RESOURCE_NOT_FOUND", { requestId, detail });
  }
  if (error?.httpStatus === 405) {
    return sendError(response, "METHOD_NOT_ALLOWED", { requestId });
  }
  if (error?.httpStatus === 409) {
    return sendError(response, "REVISION_CONFLICT", { requestId, detail });
  }
  if (error?.httpStatus === 503) {
    return sendError(response, "DEPENDENCY_UNAVAILABLE", { requestId });
  }
  return sendError(response, "INTERNAL_ERROR", { requestId });
}

export const {
  PLATFORM_API_CONTRACT_VERSION,
  PLATFORM_API_ERROR_CATALOG,
  buildSuccessResponse,
  buildErrorResponse,
} = contract;
