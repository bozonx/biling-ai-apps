import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  catalogCreditPacksSchema,
  catalogPlansSchema,
  meCatalogSchema,
  type CatalogCreditPacks,
  type CatalogPlans,
  type MeCatalog,
} from "@billing/contracts";
import { z } from "zod";
import { Database } from "./database.js";
import { json } from "./json.js";

export interface OfferFilterInput {
  source?: string;
  region?: string;
  currency?: string;
}

const offerSourceSchema = z.enum(["paddle", "polar", "revenuecat", "manual"]);
const offerRegionSchema = z.string().min(1).max(32);
const offerCurrencySchema = z
  .string()
  .length(3)
  .transform((v) => v.toUpperCase());

function normalizeOptionalFilter(value?: string): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  return result.data;
}

export function parseOfferFilters(filters?: OfferFilterInput) {
  const source = normalizeOptionalFilter(filters?.source);
  const region = normalizeOptionalFilter(filters?.region);
  const currency = normalizeOptionalFilter(filters?.currency);

  return {
    ...(source !== undefined
      ? { source: parseOrThrow(offerSourceSchema, source) }
      : {}),
    ...(region !== undefined
      ? {
          region: {
            equals: parseOrThrow(offerRegionSchema, region),
            mode: "insensitive" as const,
          },
        }
      : {}),
    ...(currency !== undefined
      ? { currency: parseOrThrow(offerCurrencySchema, currency) }
      : {}),
  };
}

export function pickProductScope(
  value: unknown,
  productCode: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  return Object.prototype.hasOwnProperty.call(record, productCode)
    ? { [productCode]: record[productCode] }
    : {};
}

function toDisplayObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

@Injectable()
export class CatalogService {
  constructor(@Inject(Database) private readonly db: Database) {}

  private async requireActiveProduct(productId: string) {
    const product = await this.db.product.findUnique({
      where: { id: productId },
      select: { id: true, code: true, status: true, settings: true },
    });
    if (!product || product.status !== "active") {
      throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
    }
    return product;
  }

  private extractDefaultPlanId(settings: unknown): string | null {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      return null;
    }
    const raw = (settings as Record<string, unknown>).defaultPlanId;
    return typeof raw === "string" && raw.length > 0 ? raw : null;
  }

  private async queryPlans(
    productCode: string,
    offerFilters: ReturnType<typeof parseOfferFilters>,
    now: Date,
    includePlanIds?: string[],
  ) {
    const extraIds = includePlanIds?.filter((id) => id.length > 0) ?? [];
    const plans = await this.db.plan.findMany({
      where: {
        productScope: { has: productCode },
        ...(extraIds.length > 0
          ? {
              OR: [
                { visibility: "public" },
                { id: { in: extraIds }, visibility: "unlisted" },
              ],
            }
          : { visibility: "public" }),
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: {
        versions: {
          where: {
            publishedAt: { not: null },
            revokedAt: null,
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          },
          orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
          take: 1,
          include: {
            offers: {
              where: { isActive: true, ...offerFilters },
              orderBy: [{ amountMicros: "asc" }, { createdAt: "asc" }],
            },
          },
        },
      },
    });

    return plans
      .filter((p) => p.versions.length > 0)
      .map((p) => {
        const v = p.versions[0]!;
        return {
          id: p.id,
          code: p.code,
          name: p.name,
          kind: p.kind,
          productScope: p.productScope,
          sortOrder: p.sortOrder,
          display: toDisplayObject(p.display),
          activeVersion: {
            id: v.id,
            version: v.version,
            creditGrantInterval: v.creditGrantInterval,
            creditGrantIntervalCount: v.creditGrantIntervalCount,
            continuousCreditGrants: v.continuousCreditGrants,
            creditGrants: pickProductScope(v.creditGrants, productCode),
            trialCreditGrants: pickProductScope(
              v.trialCreditGrants,
              productCode,
            ),
            entitlements: pickProductScope(v.entitlements, productCode),
            quotas: pickProductScope(v.quotas, productCode),
            limits: pickProductScope(v.limits, productCode),
            effectiveFrom: v.effectiveFrom,
            offers: v.offers.map((o) => ({
              id: o.id,
              source: o.source,
              interval: o.interval,
              intervalCount: o.intervalCount,
              trialDays: o.trialDays,
              externalPriceId: o.externalPriceId,
              amountMicros: o.amountMicros,
              currency: o.currency,
              region: o.region,
            })),
          },
        };
      });
  }

  private async queryCreditPacks(
    productId: string,
    offerFilters: ReturnType<typeof parseOfferFilters>,
  ) {
    const packs = await this.db.creditPack.findMany({
      where: { productId, visibility: "public" },
      orderBy: [{ creditsMilli: "asc" }, { createdAt: "asc" }],
      include: {
        offers: {
          where: { isActive: true, ...offerFilters },
          orderBy: [{ amountMicros: "asc" }, { createdAt: "asc" }],
        },
      },
    });

    return packs.map((pack) => ({
      id: pack.id,
      code: pack.code,
      creditsMilli: pack.creditsMilli,
      validityDays: pack.validityDays,
      display: toDisplayObject(pack.display),
      offers: pack.offers.map((o) => ({
        id: o.id,
        source: o.source,
        externalPriceId: o.externalPriceId,
        amountMicros: o.amountMicros,
        currency: o.currency,
        region: o.region,
      })),
    }));
  }

  async getPlans(
    productId: string,
    filters?: OfferFilterInput,
  ): Promise<CatalogPlans> {
    const offerFilters = parseOfferFilters(filters);
    const product = await this.requireActiveProduct(productId);
    const plans = await this.queryPlans(product.code, offerFilters, new Date());
    return catalogPlansSchema.parse(json({ plans }));
  }

  async getCreditPacks(
    productId: string,
    filters?: OfferFilterInput,
  ): Promise<CatalogCreditPacks> {
    const offerFilters = parseOfferFilters(filters);
    await this.requireActiveProduct(productId);
    const creditPacks = await this.queryCreditPacks(productId, offerFilters);
    return catalogCreditPacksSchema.parse(json({ creditPacks }));
  }

  async getMeCatalog(
    accountId: string,
    productId: string,
    filters?: OfferFilterInput,
  ): Promise<MeCatalog> {
    const offerFilters = parseOfferFilters(filters);
    const product = await this.requireActiveProduct(productId);
    const defaultPlanId = this.extractDefaultPlanId(product.settings);
    const now = new Date();

    const [plans, creditPacks, subscriptions, grants] = await Promise.all([
      this.queryPlans(
        product.code,
        offerFilters,
        now,
        defaultPlanId ? [defaultPlanId] : undefined,
      ),
      this.queryCreditPacks(productId, offerFilters),
      this.db.subscription.findMany({
        where: {
          accountId,
          status: { in: ["active", "trialing", "past_due", "read_only"] },
          endedAt: null,
          planVersion: {
            plan: { productScope: { has: product.code } },
          },
        },
        select: {
          planVersion: {
            select: {
              plan: { select: { code: true, kind: true } },
            },
          },
        },
      }),
      this.db.planGrant.findMany({
        where: {
          accountId,
          productId,
          status: "active",
          startsAt: { lte: now },
          OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        select: {
          source: true,
          plan: { select: { code: true, kind: true } },
          planVersion: {
            select: {
              plan: { select: { code: true, kind: true } },
            },
          },
        },
      }),
    ]);

    const hasHigherBasePlan =
      subscriptions.some(
        (sub) =>
          sub.planVersion.plan.kind === "base" ||
          sub.planVersion.plan.kind === "bundle",
      ) ||
      grants.some((grant) => {
        if (grant.source === "default") return false;
        const kind = grant.planVersion?.plan.kind ?? grant.plan?.kind;
        return kind === "base" || kind === "bundle";
      });

    const activePlanCodesSet = new Set<string>();
    for (const sub of subscriptions) {
      activePlanCodesSet.add(sub.planVersion.plan.code);
    }
    for (const grant of grants) {
      if (grant.source === "default" && hasHigherBasePlan) continue;
      const code = grant.planVersion?.plan.code ?? grant.plan?.code;
      if (code) activePlanCodesSet.add(code);
    }

    const defaultPlanCode = defaultPlanId
      ? (plans.find((p) => p.id === defaultPlanId)?.code ?? null)
      : null;

    const scopeCodes = new Set<string>([product.code]);
    for (const plan of plans) {
      for (const code of plan.productScope) scopeCodes.add(code);
    }
    const scopeProducts = await this.db.product.findMany({
      where: { code: { in: Array.from(scopeCodes) } },
      select: { code: true, name: true },
    });
    const productNames: Record<string, string> = {};
    for (const item of scopeProducts) productNames[item.code] = item.name;

    return meCatalogSchema.parse(
      json({
        productId: product.id,
        productCode: product.code,
        plans,
        creditPacks,
        activePlanCodes: Array.from(activePlanCodesSet),
        defaultPlanCode,
        productNames,
      }),
    );
  }
}
