import { randomBytes } from "node:crypto";
import {
  CredentialsCryptoError,
  decryptSecret,
  encryptSecret,
  isEncryptionConfigured,
  makeKeyHint,
} from "../../apps/api/src/crypto.js";

const origKey = process.env.CREDENTIALS_ENCRYPTION_KEY;
const origVersion = process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION;
const origPrev = process.env.CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS;

afterEach(() => {
  if (origKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
  else process.env.CREDENTIALS_ENCRYPTION_KEY = origKey;
  if (origVersion === undefined)
    delete process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION;
  else process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = origVersion;
  if (origPrev === undefined)
    delete process.env.CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS;
  else process.env.CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS = origPrev;
});

test("encrypts and decrypts secrets with AES-256-GCM and unique IVs", () => {
  process.env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = "1";
  delete process.env.CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS;

  expect(isEncryptionConfigured()).toBe(true);

  const a = encryptSecret("sk-test-secret-1234", "prod-1:openai");
  const b = encryptSecret("sk-test-secret-1234", "prod-1:openai");

  expect(a.keyVersion).toBe(1);
  expect(a.ciphertext).not.toBe(b.ciphertext);
  expect(a.ciphertext.startsWith("v1:")).toBe(true);
  expect(decryptSecret(a.ciphertext, "prod-1:openai")).toBe(
    "sk-test-secret-1234",
  );
  expect(decryptSecret(b.ciphertext, "prod-1:openai")).toBe(
    "sk-test-secret-1234",
  );
});

test("fails decryption when AAD does not match", () => {
  process.env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = "1";

  const { ciphertext } = encryptSecret(
    "sk-user-key-9999",
    "acc-1:prod-1:openai",
  );
  expect(() => decryptSecret(ciphertext, "acc-2:prod-1:openai")).toThrow(
    CredentialsCryptoError,
  );
});

test("supports master key rotation via CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS", () => {
  const keyV1 = randomBytes(32).toString("hex");
  const keyV2 = randomBytes(32).toString("hex");

  process.env.CREDENTIALS_ENCRYPTION_KEY = keyV1;
  process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = "1";
  const oldEncrypted = encryptSecret("sk-legacy-key", "prod-1:anthropic");
  expect(oldEncrypted.keyVersion).toBe(1);

  process.env.CREDENTIALS_ENCRYPTION_KEY = keyV2;
  process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = "2";
  process.env.CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS = `1:${keyV1}`;

  expect(decryptSecret(oldEncrypted.ciphertext, "prod-1:anthropic")).toBe(
    "sk-legacy-key",
  );

  const newEncrypted = encryptSecret("sk-new-key", "prod-1:anthropic");
  expect(newEncrypted.keyVersion).toBe(2);
  expect(decryptSecret(newEncrypted.ciphertext, "prod-1:anthropic")).toBe(
    "sk-new-key",
  );
});

test("throws CREDENTIALS_KEY_NOT_CONFIGURED when master key is missing", () => {
  delete process.env.CREDENTIALS_ENCRYPTION_KEY;
  expect(isEncryptionConfigured()).toBe(false);
  expect(() => encryptSecret("sk-foo", "aad")).toThrow(
    "CREDENTIALS_KEY_NOT_CONFIGURED",
  );
});

test("masks API keys safely with makeKeyHint", () => {
  expect(makeKeyHint("sk-proj-1234567890abcd")).toBe("sk-...abcd");
  expect(makeKeyHint("short")).toBe("****");
});
