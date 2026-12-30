export interface GatewayCorsConfig {
  origins: "*" | string[];
}

export function resolveCorsConfig(cfg: {
  GATEWAY_CORS_ORIGIN?: string;
  NODE_ENV: string;
  DEV_ACCOUNT_ENABLED?: boolean;
}): GatewayCorsConfig | null {
  const raw = cfg.GATEWAY_CORS_ORIGIN?.trim();
  if (raw) {
    if (raw === "*") return { origins: "*" };
    const list = raw
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    if (list.length === 0) return null;
    if (list.includes("*")) return { origins: "*" };
    return { origins: list };
  }
  if (cfg.NODE_ENV !== "production" && cfg.DEV_ACCOUNT_ENABLED) {
    return { origins: "*" };
  }
  return null;
}

export function matchCorsOrigin(
  cors: GatewayCorsConfig | null,
  requestOrigin: string | undefined,
): string | undefined {
  if (!cors) return undefined;
  if (cors.origins === "*") return "*";
  if (!requestOrigin) return undefined;
  return cors.origins.includes(requestOrigin) ? requestOrigin : undefined;
}
