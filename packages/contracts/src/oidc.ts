/**
 * Parses `OIDC_PRODUCT_CLIENTS` (either a JSON object or comma-separated `clientId:productCode` pairs).
 */
export function parseOidcProductClients(
  raw: string | undefined = process.env.OIDC_PRODUCT_CLIENTS,
): Map<string, string> {
  const result = new Map<string, string>();
  if (!raw) return result;
  const trimmed = raw.trim();
  if (!trimmed) return result;

  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [clientId, productCode] of Object.entries(parsed)) {
          if (typeof productCode === "string") {
            const c = clientId.trim();
            const p = productCode.trim();
            if (c && p) result.set(c, p);
          }
        }
      }
      return result;
    } catch {
      return result;
    }
  }

  for (const entry of trimmed.split(",")) {
    const sepIndex = entry.indexOf(":");
    if (sepIndex <= 0) continue;
    const clientId = entry.slice(0, sepIndex).trim();
    const productCode = entry.slice(sepIndex + 1).trim();
    if (clientId && productCode) {
      result.set(clientId, productCode);
    }
  }
  return result;
}
