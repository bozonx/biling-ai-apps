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
      throw new HttpException({ code: error.code ?? "LIMIT_EXCEEDED" }, 429);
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

export function mapByokProviderError(error: unknown): {
  status: number;
  code: string;
} {
  if (error instanceof ProviderRejected) {
    if (error.status === 401 || error.status === 403) {
      return { status: 401, code: "BYOK_PROVIDER_AUTH_FAILED" };
    }
    if (error.status === 429) {
      return { status: 429, code: "BYOK_PROVIDER_QUOTA_EXCEEDED" };
    }
  }
  return { status: 503, code: "PROVIDER_FAILED" };
}
