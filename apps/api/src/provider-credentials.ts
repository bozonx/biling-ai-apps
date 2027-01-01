import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Redis } from "ioredis";
import {
  AI_PROVIDERS,
  supportsProviderCredentialTest,
  providerCredentialConfigSchema,
  type ProviderCredentialConfig,
  type ProviderCredentialStatus,
  type ProviderCredentialTestResult,
} from "@billing/contracts";
import { Prisma } from "./generated/prisma/client.js";
import { createRedisClient, resolveRedisConnection } from "./redis.js";
import { Database } from "./database.js";
import { WalletService } from "./wallet.js";
import {
  CredentialsCryptoError,
  decryptSecret,
  encryptSecret,
  makeKeyHint,
} from "./crypto.js";

export const CREDENTIALS_INVALIDATION_CHANNEL =
  "billing:credentials:invalidate";

const LAST_USED_THROTTLE_MS = 60_000;

function productAad(productId: string, provider: string): string {
  return `${productId}:${provider}`;
}

function accountAad(
  accountId: string,
  productId: string,
  provider: string,
): string {
  return `${accountId}:${productId}:${provider}`;
}

function normalizeProvider(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  if (!normalized || !AI_PROVIDERS.includes(normalized)) {
    throw new BadRequestException({ code: "UNSUPPORTED_PROVIDER" });
  }
  return normalized;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  const version = isIP(normalized);
  if (version === 4) {
    return isPrivateOrReservedIpv4(normalized);
  }
  if (version === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    const v4MappedMatch = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
    if (v4MappedMatch?.[1]) {
      return isPrivateOrReservedIpv4(v4MappedMatch[1]);
    }
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(normalized)) return true;
    if (normalized.startsWith("ff")) return true;
    return false;
  }
  return true;
}

function parseAndCheckProviderBaseUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  if (parsed.protocol !== "https:") {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  if (parsed.username || parsed.password) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  const hostname = parsed.hostname
    .replace(/^\[|\]$/g, "")
    .trim()
    .toLowerCase();
  if (!hostname) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return parsed;
  }
  if (!hostname.includes(".")) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  return parsed;
}

export function assertSafeProviderBaseUrl(rawUrl: string): void {
  parseAndCheckProviderBaseUrl(rawUrl);
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family: number }>>;

export async function assertSafeProviderBaseUrlAsync(
  rawUrl: string,
  lookupFn: DnsLookupFn = dnsLookup,
): Promise<void> {
  const parsed = parseAndCheckProviderBaseUrl(rawUrl);
  const hostname = parsed.hostname
    .replace(/^\[|\]$/g, "")
    .trim()
    .toLowerCase();
  if (isIP(hostname) !== 0) {
    return;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookupFn(hostname, { all: true });
  } catch {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  if (
    addresses.length === 0 ||
    addresses.some((entry) => isPrivateOrReservedIp(entry.address))
  ) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
}

function parseConfig(
  value: unknown,
): ProviderCredentialConfig | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const parsed = providerCredentialConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  if (parsed.data.baseUrl) {
    assertSafeProviderBaseUrl(parsed.data.baseUrl);
  }
  return parsed.data;
}

function toJsonConfig(value: unknown): ProviderCredentialConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const parsed = providerCredentialConfigSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function mapCryptoError(error: unknown): never {
  if (error instanceof CredentialsCryptoError) {
    throw new ServiceUnavailableException({ code: error.code });
  }
  throw error;
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export async function validateProviderKey(
  provider: string,
  apiKey: string,
  config?: ProviderCredentialConfig | null,
  transport: typeof fetch = fetch,
  lookupFn: DnsLookupFn = dnsLookup,
): Promise<ProviderCredentialTestResult> {
  if (config?.baseUrl) {
    try {
      await assertSafeProviderBaseUrlAsync(config.baseUrl, lookupFn);
    } catch {
      return { valid: false, errorCode: "INVALID_REQUEST" };
    }
  }
  if (!supportsProviderCredentialTest(provider)) {
    return { valid: true, skipped: true };
  }
  const signal = AbortSignal.timeout(5000);
  let url: string | undefined;
  let headers: Record<string, string> = {};

  switch (provider) {
    case "openai":
      url = `${trimTrailingSlash(config?.baseUrl ?? "https://api.openai.com/v1")}/models`;
      headers = {
        Authorization: `Bearer ${apiKey}`,
        ...(config?.organizationId
          ? { "OpenAI-Organization": config.organizationId }
          : {}),
      };
      break;
    case "openrouter":
      url = `${trimTrailingSlash(config?.baseUrl ?? "https://openrouter.ai/api/v1")}/auth/key`;
      headers = { Authorization: `Bearer ${apiKey}` };
      break;
    case "anthropic":
      url = `${trimTrailingSlash(config?.baseUrl ?? "https://api.anthropic.com/v1")}/models`;
      headers = {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      };
      break;
    case "google": {
      const base = trimTrailingSlash(
        config?.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta",
      );
      url = `${base}/models?pageSize=1`;
      headers = { "x-goog-api-key": apiKey };
      break;
    }
    case "deepseek":
      url = `${trimTrailingSlash(config?.baseUrl ?? "https://api.deepseek.com/v1")}/models`;
      headers = { Authorization: `Bearer ${apiKey}` };
      break;
    case "groq":
      url = `${trimTrailingSlash(config?.baseUrl ?? "https://api.groq.com/openai/v1")}/models`;
      headers = { Authorization: `Bearer ${apiKey}` };
      break;
    case "deepgram":
      url = `${trimTrailingSlash(config?.baseUrl ?? "https://api.deepgram.com/v1")}/projects`;
      headers = { Authorization: `Token ${apiKey}` };
      break;
    case "deepl": {
      const base = trimTrailingSlash(
        config?.baseUrl ??
          (apiKey.trim().endsWith(":fx")
            ? "https://api-free.deepl.com"
            : "https://api.deepl.com"),
      );
      url = `${base}/v2/usage`;
      headers = { Authorization: `DeepL-Auth-Key ${apiKey}` };
      break;
    }
    case "google_translate": {
      const base = trimTrailingSlash(
        config?.baseUrl ?? "https://translation.googleapis.com",
      );
      url = `${base}/language/translate/v2/languages?target=en`;
      headers = { "x-goog-api-key": apiKey };
      break;
    }
    default:
      return { valid: true, skipped: true };
  }

  try {
    const response = await transport(url, { method: "GET", headers, signal });
    if (response.ok) {
      return { valid: true, status: response.status };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        valid: false,
        status: response.status,
        errorCode: "PROVIDER_AUTH_FAILED",
      };
    }
    if (response.status === 429) {
      return {
        valid: false,
        status: response.status,
        errorCode: "PROVIDER_RATE_LIMITED",
      };
    }
    return {
      valid: false,
      status: response.status,
      errorCode: "PROVIDER_UNREACHABLE",
    };
  } catch {
    return { valid: false, errorCode: "PROVIDER_UNREACHABLE" };
  }
}

export interface UpsertCredentialInput {
  provider: string;
  apiKey: string;
  config?: ProviderCredentialConfig | null;
  status?: ProviderCredentialStatus;
  validate?: boolean;
}

export interface UpdateProductCredentialInput {
  apiKey?: string;
  config?: ProviderCredentialConfig | null;
  status?: ProviderCredentialStatus;
  validate?: boolean;
}

@Injectable()
export class ProviderCredentialsService implements OnModuleDestroy {
  private publisher?: Redis;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
  ) {}

  private getPublisher(): Redis | undefined {
    const connection = resolveRedisConnection();
    if (!connection) return undefined;
    if (!this.publisher) {
      this.publisher = createRedisClient(connection, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        retryStrategy: () => null,
      });
      this.publisher.on("error", () => undefined);
    }
    return this.publisher;
  }

  private async publishInvalidation(
    payload:
      | { scope: "product"; productId: string; provider: string }
      | {
          scope: "account";
          accountId: string;
          productId: string;
          provider: string;
        },
  ) {
    const pub = this.getPublisher();
    if (!pub) return;
    try {
      if (pub.status === "wait") await pub.connect();
      await pub.publish(
        CREDENTIALS_INVALIDATION_CHANNEL,
        JSON.stringify(payload),
      );
    } catch {
      // Cache still expires by TTL if Redis Pub/Sub is unavailable.
    }
  }

  async onModuleDestroy() {
    if (this.publisher) {
      try {
        await this.publisher.quit();
      } catch {
        this.publisher.disconnect();
      }
      this.publisher = undefined;
    }
  }

  private toProductSummary(row: {
    id: string;
    productId: string;
    provider: string;
    keyHint: string;
    keyVersion: number;
    config: unknown;
    status: ProviderCredentialStatus;
    lastUsedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      productId: row.productId,
      provider: row.provider,
      keyHint: row.keyHint,
      keyVersion: row.keyVersion,
      config: toJsonConfig(row.config),
      status: row.status,
      lastUsedAt: row.lastUsedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toAccountSummary(row: {
    id: string;
    accountId: string;
    productId: string;
    provider: string;
    keyHint: string;
    keyVersion: number;
    config: unknown;
    status: ProviderCredentialStatus;
    lastUsedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      accountId: row.accountId,
      productId: row.productId,
      provider: row.provider,
      keyHint: row.keyHint,
      keyVersion: row.keyVersion,
      config: toJsonConfig(row.config),
      status: row.status,
      lastUsedAt: row.lastUsedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // ---------------------------------------------------------------------------
  // Product credentials (admin)
  // ---------------------------------------------------------------------------

  async listProductCredentials(productId?: string) {
    const rows = await this.db.productProviderCredential.findMany({
      where: productId ? { productId } : undefined,
      orderBy: [{ productId: "asc" }, { provider: "asc" }],
    });
    return rows.map((row) => this.toProductSummary(row));
  }

  async upsertProductCredential(
    productId: string,
    input: UpsertCredentialInput,
    actorIdentityId: string,
  ) {
    const provider = normalizeProvider(input.provider);
    const config = parseConfig(input.config);
    if (config?.baseUrl) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const trimmedKey = input.apiKey.trim();
    if (!trimmedKey) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    if (input.validate) {
      const check = await validateProviderKey(provider, trimmedKey, config);
      if (!check.valid) {
        throw new BadRequestException({
          code: check.errorCode ?? "PROVIDER_AUTH_FAILED",
        });
      }
    }
    const { ciphertext, keyVersion } = (() => {
      try {
        return encryptSecret(trimmedKey, productAad(productId, provider));
      } catch (error) {
        mapCryptoError(error);
      }
    })();
    const keyHint = makeKeyHint(trimmedKey);
    const status = input.status ?? "active";

    const result = await this.db.$transaction(async (tx) => {
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product) {
        throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
      }
      const existing = await tx.productProviderCredential.findUnique({
        where: { productId_provider: { productId, provider } },
      });
      const saved = await tx.productProviderCredential.upsert({
        where: { productId_provider: { productId, provider } },
        create: {
          productId,
          provider,
          secretEncrypted: ciphertext,
          keyVersion,
          keyHint,
          config: (config ?? undefined) as Prisma.InputJsonValue | undefined,
          status,
        },
        update: {
          secretEncrypted: ciphertext,
          keyVersion,
          keyHint,
          ...(config !== undefined
            ? { config: (config ?? Prisma.DbNull) as Prisma.InputJsonValue }
            : {}),
          status,
        },
      });
      await tx.adminAuditLog.create({
        data: {
          actorIdentityId,
          action: existing
            ? "productProviderCredential.rotate"
            : "productProviderCredential.create",
          targetType: "productProviderCredential",
          targetId: saved.id,
          before: existing
            ? {
                provider: existing.provider,
                keyHint: existing.keyHint,
                keyVersion: existing.keyVersion,
                status: existing.status,
              }
            : Prisma.JsonNull,
          after: {
            productId: saved.productId,
            provider: saved.provider,
            keyHint: saved.keyHint,
            keyVersion: saved.keyVersion,
            status: saved.status,
          },
        },
      });
      return saved;
    });

    await this.publishInvalidation({ scope: "product", productId, provider });
    return this.toProductSummary(result);
  }

  async updateProductCredential(
    productId: string,
    id: string,
    input: UpdateProductCredentialInput,
    actorIdentityId: string,
  ) {
    const existing = await this.db.productProviderCredential.findFirst({
      where: { id, productId },
    });
    if (!existing) {
      throw new NotFoundException({ code: "CREDENTIAL_NOT_FOUND" });
    }
    const config = parseConfig(input.config);
    const trimmedKey = input.apiKey?.trim();
    if (input.apiKey !== undefined && !trimmedKey) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    if (input.validate) {
      let keyToValidate = trimmedKey;
      if (!keyToValidate) {
        try {
          keyToValidate = decryptSecret(
            existing.secretEncrypted,
            productAad(productId, existing.provider),
          );
        } catch (error) {
          mapCryptoError(error);
        }
      }
      const check = await validateProviderKey(
        existing.provider,
        keyToValidate,
        config !== undefined ? config : toJsonConfig(existing.config),
      );
      if (!check.valid) {
        throw new BadRequestException({
          code: check.errorCode ?? "PROVIDER_AUTH_FAILED",
        });
      }
    }
    const encrypted = trimmedKey
      ? (() => {
          try {
            return encryptSecret(
              trimmedKey,
              productAad(productId, existing.provider),
            );
          } catch (error) {
            mapCryptoError(error);
          }
        })()
      : undefined;

    const updated = await this.db.$transaction(async (tx) => {
      const saved = await tx.productProviderCredential.update({
        where: { id: existing.id },
        data: {
          ...(encrypted
            ? {
                secretEncrypted: encrypted.ciphertext,
                keyVersion: encrypted.keyVersion,
                keyHint: makeKeyHint(trimmedKey!),
              }
            : {}),
          ...(config !== undefined
            ? { config: (config ?? Prisma.DbNull) as Prisma.InputJsonValue }
            : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
        },
      });
      await tx.adminAuditLog.create({
        data: {
          actorIdentityId,
          action: "productProviderCredential.update",
          targetType: "productProviderCredential",
          targetId: saved.id,
          before: {
            provider: existing.provider,
            keyHint: existing.keyHint,
            keyVersion: existing.keyVersion,
            status: existing.status,
          },
          after: {
            productId: saved.productId,
            provider: saved.provider,
            keyHint: saved.keyHint,
            keyVersion: saved.keyVersion,
            status: saved.status,
          },
        },
      });
      return saved;
    });

    await this.publishInvalidation({
      scope: "product",
      productId,
      provider: existing.provider,
    });
    return this.toProductSummary(updated);
  }

  async deleteProductCredential(
    productId: string,
    id: string,
    actorIdentityId: string,
  ) {
    const existing = await this.db.productProviderCredential.findFirst({
      where: { id, productId },
    });
    if (!existing) {
      throw new NotFoundException({ code: "CREDENTIAL_NOT_FOUND" });
    }
    await this.db.$transaction(async (tx) => {
      await tx.productProviderCredential.delete({ where: { id: existing.id } });
      await tx.adminAuditLog.create({
        data: {
          actorIdentityId,
          action: "productProviderCredential.delete",
          targetType: "productProviderCredential",
          targetId: existing.id,
          before: {
            productId: existing.productId,
            provider: existing.provider,
            keyHint: existing.keyHint,
            keyVersion: existing.keyVersion,
            status: existing.status,
          },
          after: Prisma.JsonNull,
        },
      });
    });
    await this.publishInvalidation({
      scope: "product",
      productId,
      provider: existing.provider,
    });
    return { deleted: true, id: existing.id };
  }

  async testNewProductCredential(
    productId: string,
    input: Pick<UpsertCredentialInput, "provider" | "apiKey" | "config">,
  ): Promise<ProviderCredentialTestResult> {
    const provider = normalizeProvider(input.provider);
    const config = parseConfig(input.config);
    if (config?.baseUrl) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const product = await this.db.product.findUnique({
      where: { id: productId },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
    }
    return validateProviderKey(provider, input.apiKey, config);
  }

  async testProductCredential(
    productId: string,
    id: string,
    input?: Pick<UpdateProductCredentialInput, "apiKey" | "config">,
  ): Promise<ProviderCredentialTestResult> {
    const existing = await this.db.productProviderCredential.findFirst({
      where: { id, productId },
    });
    if (!existing) {
      throw new NotFoundException({ code: "CREDENTIAL_NOT_FOUND" });
    }
    const config = parseConfig(input?.config);
    let apiKey = input?.apiKey;
    if (apiKey === undefined) {
      try {
        apiKey = decryptSecret(
          existing.secretEncrypted,
          productAad(productId, existing.provider),
        );
      } catch (error) {
        mapCryptoError(error);
      }
    }
    return validateProviderKey(
      existing.provider,
      apiKey,
      config === undefined ? toJsonConfig(existing.config) : config,
    );
  }

  // ---------------------------------------------------------------------------
  // Account BYOK credentials (user / S2S)
  // ---------------------------------------------------------------------------

  async listAccountCredentials(accountId: string, productId: string) {
    const rows = await this.db.accountProviderCredential.findMany({
      where: { accountId, productId },
      orderBy: { provider: "asc" },
    });
    return rows.map((row) => this.toAccountSummary(row));
  }

  async upsertAccountCredential(
    accountId: string,
    productId: string,
    input: UpsertCredentialInput,
  ) {
    const entitlements = await this.wallets.entitlements(accountId, productId);
    if (entitlements["byok.allowed"] !== true) {
      throw new ForbiddenException({ code: "BYOK_NOT_ALLOWED" });
    }
    const provider = normalizeProvider(input.provider);
    const config = parseConfig(input.config);
    if (config?.baseUrl) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const trimmedKey = input.apiKey.trim();
    if (!trimmedKey) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    if (input.validate) {
      const check = await validateProviderKey(provider, trimmedKey, config);
      if (!check.valid) {
        throw new BadRequestException({
          code: check.errorCode ?? "PROVIDER_AUTH_FAILED",
        });
      }
    }
    const { ciphertext, keyVersion } = (() => {
      try {
        return encryptSecret(
          trimmedKey,
          accountAad(accountId, productId, provider),
        );
      } catch (error) {
        mapCryptoError(error);
      }
    })();
    const keyHint = makeKeyHint(trimmedKey);
    const status = input.status ?? "active";

    const saved = await this.db.accountProviderCredential.upsert({
      where: {
        accountId_productId_provider: { accountId, productId, provider },
      },
      create: {
        accountId,
        productId,
        provider,
        secretEncrypted: ciphertext,
        keyVersion,
        keyHint,
        config: (config ?? undefined) as Prisma.InputJsonValue | undefined,
        status,
      },
      update: {
        secretEncrypted: ciphertext,
        keyVersion,
        keyHint,
        ...(config !== undefined
          ? { config: (config ?? Prisma.DbNull) as Prisma.InputJsonValue }
          : {}),
        status,
      },
    });
    await this.publishInvalidation({
      scope: "account",
      accountId,
      productId,
      provider,
    });
    return this.toAccountSummary(saved);
  }

  async deleteAccountCredential(
    accountId: string,
    productId: string,
    providerRaw: string,
  ) {
    const provider = normalizeProvider(providerRaw);
    const existing = await this.db.accountProviderCredential.findUnique({
      where: {
        accountId_productId_provider: { accountId, productId, provider },
      },
    });
    if (!existing) {
      throw new NotFoundException({ code: "CREDENTIAL_NOT_FOUND" });
    }
    await this.db.accountProviderCredential.delete({
      where: { id: existing.id },
    });
    await this.publishInvalidation({
      scope: "account",
      accountId,
      productId,
      provider,
    });
    return { deleted: true, provider };
  }

  async testAccountCredential(
    accountId: string,
    productId: string,
    providerRaw: string,
  ): Promise<ProviderCredentialTestResult> {
    const provider = normalizeProvider(providerRaw);
    const existing = await this.db.accountProviderCredential.findUnique({
      where: {
        accountId_productId_provider: { accountId, productId, provider },
      },
    });
    if (!existing) {
      throw new NotFoundException({ code: "CREDENTIAL_NOT_FOUND" });
    }
    let apiKey: string;
    try {
      apiKey = decryptSecret(
        existing.secretEncrypted,
        accountAad(accountId, productId, provider),
      );
    } catch (error) {
      mapCryptoError(error);
    }
    return validateProviderKey(provider, apiKey, toJsonConfig(existing.config));
  }

  // ---------------------------------------------------------------------------
  // Gateway S2S resolution
  // ---------------------------------------------------------------------------

  async resolveProductCredentials(productId: string) {
    const rows = await this.db.productProviderCredential.findMany({
      where: { productId, status: "active" },
      orderBy: { provider: "asc" },
    });
    const now = new Date();
    const cutoff = new Date(now.getTime() - LAST_USED_THROTTLE_MS);
    const credentials = rows.map((row) => {
      let apiKey: string;
      try {
        apiKey = decryptSecret(
          row.secretEncrypted,
          productAad(productId, row.provider),
        );
      } catch (error) {
        mapCryptoError(error);
      }
      return {
        provider: row.provider,
        apiKey,
        config: toJsonConfig(row.config),
        source: "product" as const,
      };
    });
    const staleIds = rows
      .filter((row) => !row.lastUsedAt || row.lastUsedAt < cutoff)
      .map((row) => row.id);
    if (staleIds.length > 0) {
      await this.db.productProviderCredential.updateMany({
        where: {
          id: { in: staleIds },
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }],
        },
        data: { lastUsedAt: now },
      });
    }
    return { productId, credentials };
  }

  async resolveAccountCredential(
    accountId: string,
    productId: string,
    providerRaw: string,
  ) {
    const provider = normalizeProvider(providerRaw);
    const row = await this.db.accountProviderCredential.findUnique({
      where: {
        accountId_productId_provider: { accountId, productId, provider },
      },
    });
    if (!row || row.status !== "active") {
      return { credential: null };
    }
    let apiKey: string;
    try {
      apiKey = decryptSecret(
        row.secretEncrypted,
        accountAad(accountId, productId, provider),
      );
    } catch (error) {
      mapCryptoError(error);
    }
    const now = new Date();
    const cutoff = new Date(now.getTime() - LAST_USED_THROTTLE_MS);
    if (!row.lastUsedAt || row.lastUsedAt < cutoff) {
      await this.db.accountProviderCredential.updateMany({
        where: {
          id: row.id,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }],
        },
        data: { lastUsedAt: now },
      });
    }
    return {
      credential: {
        provider: row.provider,
        apiKey,
        config: toJsonConfig(row.config),
        source: "account" as const,
      },
    };
  }
}
