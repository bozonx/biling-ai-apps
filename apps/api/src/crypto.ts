import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;
const AUTH_TAG_LENGTH_BYTES = 16;

export class CredentialsCryptoError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "CredentialsCryptoError";
  }
}

function decodeKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const buf = Buffer.from(trimmed, "base64");
  if (buf.length !== KEY_LENGTH_BYTES) {
    throw new CredentialsCryptoError("CREDENTIALS_KEY_INVALID");
  }
  return buf;
}

function parseKeyVersion(raw: string | undefined): number {
  if (!raw || !raw.trim()) return 1;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new CredentialsCryptoError("CREDENTIALS_KEY_INVALID");
  }
  return parsed;
}

function loadKeyRing(): {
  currentVersion: number;
  keys: Map<number, Buffer>;
} {
  const primaryRaw = process.env.CREDENTIALS_ENCRYPTION_KEY?.trim();
  if (!primaryRaw) {
    throw new CredentialsCryptoError("CREDENTIALS_KEY_NOT_CONFIGURED");
  }
  const currentVersion = parseKeyVersion(
    process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION,
  );
  const keys = new Map<number, Buffer>();
  keys.set(currentVersion, decodeKey(primaryRaw));

  const previousRaw = process.env.CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS?.trim();
  if (previousRaw) {
    for (const entry of previousRaw.split(",")) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const sep = trimmed.indexOf(":");
      if (sep <= 0) {
        throw new CredentialsCryptoError("CREDENTIALS_KEY_INVALID");
      }
      const version = parseKeyVersion(trimmed.slice(0, sep));
      const key = decodeKey(trimmed.slice(sep + 1));
      if (!keys.has(version)) {
        keys.set(version, key);
      }
    }
  }
  return { currentVersion, keys };
}

export function isEncryptionConfigured(): boolean {
  return Boolean(process.env.CREDENTIALS_ENCRYPTION_KEY?.trim());
}

export function encryptSecret(
  plaintext: string,
  aad: string,
): { ciphertext: string; keyVersion: number } {
  const { currentVersion, keys } = loadKeyRing();
  const key = keys.get(currentVersion)!;
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    keyVersion: currentVersion,
    ciphertext: `v${currentVersion}:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`,
  };
}

export function decryptSecret(payload: string, aad: string): string {
  const { keys } = loadKeyRing();
  const parts = payload.split(":");
  if (parts.length !== 4 || !parts[0]?.startsWith("v")) {
    throw new CredentialsCryptoError("CREDENTIALS_DECRYPTION_FAILED");
  }
  const version = Number.parseInt(parts[0].slice(1), 10);
  const key = keys.get(version);
  if (!Number.isInteger(version) || version <= 0 || !key) {
    throw new CredentialsCryptoError("CREDENTIALS_DECRYPTION_FAILED");
  }
  try {
    const iv = Buffer.from(parts[1]!, "base64");
    const tag = Buffer.from(parts[2]!, "base64");
    const encrypted = Buffer.from(parts[3]!, "base64");
    if (iv.length !== IV_LENGTH_BYTES || tag.length !== AUTH_TAG_LENGTH_BYTES) {
      throw new CredentialsCryptoError("CREDENTIALS_DECRYPTION_FAILED");
    }
    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new CredentialsCryptoError("CREDENTIALS_DECRYPTION_FAILED");
  }
}

export function makeKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length < 10) return "****";
  return `${trimmed.slice(0, 3)}...${trimmed.slice(-4)}`;
}
