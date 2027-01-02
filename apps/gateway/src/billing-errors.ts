import { HttpException, UnauthorizedException } from "@nestjs/common";
import { BillingHttpError } from "@billing/client";
import { ProviderRejected } from "./generation.js";

export function rethrowBillingError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  if (error instanceof BillingHttpError) {
    if (error.status === 401)
      throw new UnauthorizedException({
        code: error.code ?? "INVALID_API_KEY",
      });
    if (error.status === 402)
      throw new HttpException(
        { code: error.code ?? "INSUFFICIENT_CREDITS" },
        402,
      );
    if (error.status === 403)
      throw new HttpException(
        { code: error.code ?? "ENTITLEMENT_DENIED" },
        403,
      );
    if (error.status === 429)
      throw new HttpException(
        {
          code: error.code ?? "LIMIT_EXCEEDED",
          limitId: error.limitId,
          resetsAt: error.resetsAt,
        },
        429,
      );
    if (error.status === 400 || error.status === 404 || error.status === 409)
      throw new HttpException(
        { code: error.code ?? "BILLING_REJECTED" },
        error.status,
      );
  }
  if (error instanceof Error) {
    const match = /^Billing HTTP (\d{3})$/.exec(error.message);
    if (match) {
      const status = Number(match[1]);
      if (status === 401)
        throw new UnauthorizedException({ code: "INVALID_API_KEY" });
      if (status === 402)
        throw new HttpException({ code: "INSUFFICIENT_CREDITS" }, 402);
      if (status === 403)
        throw new HttpException({ code: "ENTITLEMENT_DENIED" }, 403);
      if (status === 429)
        throw new HttpException({ code: "LIMIT_EXCEEDED" }, 429);
      if (status === 400 || status === 404 || status === 409)
        throw new HttpException({ code: "BILLING_REJECTED" }, status);
    }
  }
  throw error;
}

export function mapProviderHttpError(
  byok: boolean,
  status: number,
  options?: {
    invalidRequest?: boolean;
    quotaExceeded?: boolean;
    preservePlatformStatus?: boolean;
  },
): { status: number; code: string } {
  if (byok && (status === 429 || options?.quotaExceeded))
    return { status: 429, code: "BYOK_PROVIDER_QUOTA_EXCEEDED" };
  if (byok && (status === 401 || status === 403))
    return { status: 401, code: "BYOK_PROVIDER_AUTH_FAILED" };
  if (!byok && options?.preservePlatformStatus && status >= 400 && status < 600)
    return { status, code: "PROVIDER_FAILED" };
  if (options?.invalidRequest && status === 400)
    return { status: 400, code: "INVALID_REQUEST" };
  if (!byok && status === 429 && options?.invalidRequest)
    return { status: 429, code: "PROVIDER_RATE_LIMITED" };
  return { status: 503, code: "PROVIDER_FAILED" };
}

export function mapByokProviderError(error: unknown) {
  return mapProviderHttpError(
    true,
    error instanceof ProviderRejected ? (error.status ?? 503) : 503,
  );
}
