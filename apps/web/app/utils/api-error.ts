import { defineLocaleKeys, localeKey, lookupLocaleKey } from "./locale-keys";

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
  ) {
    super(code);
    this.name = "ApiError";
  }
}

const errorKeys = defineLocaleKeys({
  RETIRED_CATALOG_KEY: "errors.RETIRED_CATALOG_KEY",
  MODEL_IS_DEFAULT: "errors.MODEL_IS_DEFAULT",
  PLAN_ARCHIVED: "errors.PLAN_ARCHIVED",
  PLAN_IS_DEFAULT: "errors.PLAN_IS_DEFAULT",
  PUBLISHED_IMMUTABLE: "errors.PUBLISHED_IMMUTABLE",
  CATALOG_ENTITY_IN_USE: "errors.CATALOG_ENTITY_IN_USE",
  LIFECYCLE_STATE_CHANGED: "errors.LIFECYCLE_STATE_CHANGED",
  PLAN_PUBLISHED_IMMUTABLE_FIELDS: "errors.PLAN_PUBLISHED_IMMUTABLE_FIELDS",
  INVALID_REQUEST: "errors.INVALID_REQUEST",
  UNAUTHORIZED: "errors.UNAUTHORIZED",
  NOT_FOUND: "errors.NOT_FOUND",
  NETWORK_ERROR: "errors.NETWORK_ERROR",
  INVALID_RESPONSE: "errors.INVALID_RESPONSE",
  DEV_LOGIN_UNAVAILABLE: "errors.DEV_LOGIN_UNAVAILABLE",
  SSO_UNAVAILABLE: "errors.SSO_UNAVAILABLE",
  SSO_FAILED: "errors.SSO_FAILED",
  CSRF_ORIGIN_MISMATCH: "errors.CSRF_ORIGIN_MISMATCH",
  RATE_LIMITED: "errors.RATE_LIMITED",
  AUTH_REQUIRED: "errors.AUTH_REQUIRED",
  STAFF_AUTH_REQUIRED: "errors.STAFF_AUTH_REQUIRED",
  STAFF_ACCESS_DENIED: "errors.STAFF_ACCESS_DENIED",
  ACCOUNT_SUSPENDED: "errors.ACCOUNT_SUSPENDED",
  ACCOUNT_DELETED: "errors.ACCOUNT_DELETED",
  EMAIL_NOT_VERIFIED: "errors.EMAIL_NOT_VERIFIED",
  SERVER_ERROR: "errors.SERVER_ERROR",
  BYOK_NOT_ALLOWED: "errors.BYOK_NOT_ALLOWED",
  BYOK_KEY_NOT_CONFIGURED: "errors.BYOK_KEY_NOT_CONFIGURED",
  BYOK_PROVIDER_AUTH_FAILED: "errors.BYOK_PROVIDER_AUTH_FAILED",
  BYOK_PROVIDER_QUOTA_EXCEEDED: "errors.BYOK_PROVIDER_QUOTA_EXCEEDED",
  CREDENTIALS_KEY_NOT_CONFIGURED: "errors.CREDENTIALS_KEY_NOT_CONFIGURED",
  CREDENTIALS_DECRYPTION_FAILED: "errors.CREDENTIALS_DECRYPTION_FAILED",
  PROVIDER_AUTH_FAILED: "errors.PROVIDER_AUTH_FAILED",
  PROVIDER_RATE_LIMITED: "errors.PROVIDER_RATE_LIMITED",
  PROVIDER_UNREACHABLE: "errors.PROVIDER_UNREACHABLE",
  INVALID_WEBHOOK_URL: "errors.INVALID_WEBHOOK_URL",
  WEBHOOK_DESTINATION_BLOCKED: "errors.WEBHOOK_DESTINATION_BLOCKED",
  WEBHOOK_ENDPOINT_HAS_DELIVERIES: "errors.WEBHOOK_ENDPOINT_HAS_DELIVERIES",
  WEBHOOK_ENDPOINT_NOT_FOUND: "errors.WEBHOOK_ENDPOINT_NOT_FOUND",
  WEBHOOK_ENDPOINT_DISABLED: "errors.WEBHOOK_ENDPOINT_DISABLED",
  WEBHOOK_DELIVERY_NOT_FOUND: "errors.WEBHOOK_DELIVERY_NOT_FOUND",
  WEBHOOK_DELIVERY_NOT_RETRYABLE: "errors.WEBHOOK_DELIVERY_NOT_RETRYABLE",
  WEBHOOKS_SERVICE_UNAVAILABLE: "errors.WEBHOOKS_SERVICE_UNAVAILABLE",
  PRICING_SYNC_FETCH_FAILED: "errors.PRICING_SYNC_FETCH_FAILED",
  PRICING_SYNC_SERVICE_UNAVAILABLE: "errors.PRICING_SYNC_SERVICE_UNAVAILABLE",
  UNPRICED_METER: "errors.UNPRICED_METER",
  AMBIGUOUS_PRICE_TIER: "errors.AMBIGUOUS_PRICE_TIER",
  MODEL_IN_USE: "errors.MODEL_IN_USE",
  MODEL_NOT_FOUND: "errors.MODEL_NOT_FOUND",
  PRODUCT_MODEL_IN_USE: "errors.PRODUCT_MODEL_IN_USE",
  INVALID_ENTITLEMENT_CONFIGURATION: "errors.INVALID_ENTITLEMENT_CONFIGURATION",
  ENTITLEMENT_KEY_IN_USE: "errors.ENTITLEMENT_KEY_IN_USE",
});

/** Normalizes any thrown value into an ApiError with a stable code. */
export function toApiError(cause: unknown): ApiError {
  if (cause instanceof ApiError) return cause;
  const error = cause as {
    statusCode?: number;
    response?: { status?: number };
    data?: { code?: unknown };
  };
  const status = error?.response?.status ?? error?.statusCode;
  const code =
    typeof error?.data?.code === "string" ? error.data.code : undefined;
  if (code) return new ApiError(code, status);
  if (status === undefined) return new ApiError("NETWORK_ERROR");
  if (status === 401 || status === 403)
    return new ApiError("UNAUTHORIZED", status);
  if (status === 404) return new ApiError("NOT_FOUND", status);
  if (status >= 500) return new ApiError("SERVER_ERROR", status);
  return new ApiError("INVALID_REQUEST", status);
}

/** i18n key for an error; raw backend text is never shown. */
export function errorMessageKey(error: unknown): string {
  const { code } = toApiError(error);
  return lookupLocaleKey(errorKeys, code) ?? localeKey("errors.UNKNOWN");
}
