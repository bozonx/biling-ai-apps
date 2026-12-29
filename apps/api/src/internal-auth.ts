import { Injectable, UnauthorizedException } from "@nestjs/common";
import { createHash, timingSafeEqual } from "node:crypto";

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export function parseGatewayServiceApiKeys(
  raw: string | undefined = process.env.GATEWAY_SERVICE_API_KEYS,
): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}

@Injectable()
export class InternalServiceAuth {
  authorize(authorization: string | undefined): void {
    if (!authorization?.startsWith("Bearer ")) {
      throw new UnauthorizedException({ code: "INTERNAL_AUTH_REQUIRED" });
    }
    const token = authorization.slice(7).trim();
    if (!token) {
      throw new UnauthorizedException({ code: "INTERNAL_AUTH_REQUIRED" });
    }

    const activeKeys = parseGatewayServiceApiKeys();
    if (activeKeys.length === 0) {
      throw new UnauthorizedException({ code: "INTERNAL_AUTH_REQUIRED" });
    }

    const presentedDigest = sha256Buffer(token);
    let matched = false;
    for (const activeKey of activeKeys) {
      const expectedDigest = sha256Buffer(activeKey);
      if (timingSafeEqual(presentedDigest, expectedDigest)) {
        matched = true;
      }
    }

    if (!matched) {
      throw new UnauthorizedException({ code: "INTERNAL_AUTH_REQUIRED" });
    }
  }
}
