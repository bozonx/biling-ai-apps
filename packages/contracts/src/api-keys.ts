export const API_KEYS_INVALIDATION_CHANNEL = "billing:api-keys:invalidate";

export const API_KEY_PREFIXES = {
  product: "bill_prod_",
  pat: "bill_pat_",
  staff: "bill_adm_",
} as const;

export type ApiKeyKind = keyof typeof API_KEY_PREFIXES;

export type GatewayTokenKind = "jwt" | "pat" | "product" | "invalid";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const SECRET_PATTERN = /^[A-Za-z0-9_-]{16,}$/;
const CRC32_HEX_PATTERN = /^[0-9a-f]{8}$/;
const TOKEN_CHAR_PATTERN = /^[A-Za-z0-9._-]{4,4096}$/;
const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export function computeCrc32Hex(input: string): string {
  let crc = 0xffffffff;
  const bytes = new TextEncoder().encode(input);
  for (let i = 0; i < bytes.length; i += 1) {
    const tableIndex = (crc ^ bytes[i]!) & 0xff;
    crc = (CRC32_TABLE[tableIndex]! ^ (crc >>> 8)) >>> 0;
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, "0");
}

export function formatPrefixedApiKey(kind: ApiKeyKind, secret: string): string {
  if (!SECRET_PATTERN.test(secret)) {
    throw new Error("Invalid API key secret format");
  }
  const prefix = API_KEY_PREFIXES[kind];
  const body = `${prefix}${secret}`;
  return `${body}${computeCrc32Hex(body)}`;
}

export function verifyPrefixedApiKeyFormat(
  key: string,
  expectedKind?: ApiKeyKind,
): { valid: boolean; kind?: ApiKeyKind } {
  const trimmed = key.trim();
  const kinds: ApiKeyKind[] = expectedKind
    ? [expectedKind]
    : (Object.keys(API_KEY_PREFIXES) as ApiKeyKind[]);

  for (const kind of kinds) {
    const prefix = API_KEY_PREFIXES[kind];
    if (!trimmed.startsWith(prefix)) continue;
    if (trimmed.length < prefix.length + 16 + 8) {
      return { valid: false };
    }
    const body = trimmed.slice(0, -8);
    const checksum = trimmed.slice(-8);
    const secret = body.slice(prefix.length);
    if (!SECRET_PATTERN.test(secret) || !CRC32_HEX_PATTERN.test(checksum)) {
      return { valid: false };
    }
    if (computeCrc32Hex(body) !== checksum) {
      return { valid: false };
    }
    return { valid: true, kind };
  }

  return { valid: false };
}

export function classifyGatewayToken(token: string): GatewayTokenKind {
  const trimmed = token.trim();
  if (!TOKEN_CHAR_PATTERN.test(trimmed)) {
    return "invalid";
  }
  if (JWT_PATTERN.test(trimmed)) {
    return "jwt";
  }
  if (trimmed.startsWith(API_KEY_PREFIXES.pat)) {
    return verifyPrefixedApiKeyFormat(trimmed, "pat").valid ? "pat" : "invalid";
  }
  if (trimmed.startsWith(API_KEY_PREFIXES.product)) {
    return verifyPrefixedApiKeyFormat(trimmed, "product").valid
      ? "product"
      : "invalid";
  }
  if (trimmed.startsWith("bill_")) {
    return "invalid";
  }
  // Legacy S2S ProductApiKey before prefix/CRC32 format migration.
  return "product";
}
