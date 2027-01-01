import { ConflictException } from "@nestjs/common";
import { ceilDivide } from "@billing/core";
import {
  getAiProviderCostMode,
  getMeterFallback,
  meterNameSchema,
  modelPriceTierSchema,
  pricingDimensionsSchema,
  type PricingDimensions,
} from "@billing/contracts";
import { z } from "zod";
import type { Prisma } from "./generated/prisma/client.js";

export const meterAmount = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine((v) => BigInt(v) <= 9223372036854775807n);
export const metersSchema = z.record(meterNameSchema, meterAmount);
export const tiersSchema = z
  .array(
    z
      .object({
        fromCostNanos: meterAmount,
        multiplierBps: z.number().int().min(10000).max(1000000),
      })
      .strict(),
  )
  .min(1)
  .refine(
    (t) =>
      t[0]?.fromCostNanos === "0" &&
      t.every(
        (v, i) =>
          i === 0 || BigInt(v.fromCostNanos) > BigInt(t[i - 1]!.fromCostNanos),
      ),
  );
export const meteredUsageSchema = z
  .object({
    meters: metersSchema,
    dimensions: pricingDimensionsSchema.optional(),
    providerCostNanos: meterAmount.optional(),
    rawUsage: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(["ok", "partial", "error"]).default("ok"),
  })
  .strict();
export type MeteredUsage = z.infer<typeof meteredUsageSchema>;
export function modelCost(
  items: {
    meter: string;
    unitNanos: bigint;
    per: bigint;
    minBillableUnits: bigint | null;
    tier: unknown;
  }[],
  meters: Record<string, string>,
  dimensions: PricingDimensions = {},
) {
  const itemMeters = new Set(items.map((i) => i.meter));
  const effectiveMeters = new Map<string, bigint>();
  for (const [meter, rawValue] of Object.entries(meters)) {
    const units = BigInt(rawValue);
    if (units === 0n) continue;
    const target = itemMeters.has(meter) ? meter : getMeterFallback(meter);
    if (!target || !itemMeters.has(target))
      throw new ConflictException({ code: "UNPRICED_METER" });
    effectiveMeters.set(target, (effectiveMeters.get(target) ?? 0n) + units);
  }
  const context =
    BigInt(meters.input_tokens ?? "0") +
    BigInt(meters.cached_input_tokens ?? "0") +
    BigInt(meters.cache_write_tokens ?? "0") +
    BigInt(meters.audio_input_tokens ?? "0");
  let cost = 0n;
  for (const [meter, units] of effectiveMeters.entries()) {
    let best:
      | { item: (typeof items)[number]; attributes: number; from: bigint }
      | undefined;
    let ambiguous = false;
    for (const item of items) {
      if (item.meter !== meter) continue;
      const tier =
        item.tier == null ? null : modelPriceTierSchema.parse(item.tier);
      const attributes =
        tier && "attributes" in tier ? Object.entries(tier.attributes) : [];
      const from =
        tier && "fromContextTokens" in tier
          ? BigInt(tier.fromContextTokens)
          : tier && "from" in tier
            ? BigInt(tier.from)
            : 0n;
      if (
        from > context ||
        attributes.some(([key, value]) => dimensions[key] !== value)
      )
        continue;
      if (
        !best ||
        attributes.length > best.attributes ||
        (attributes.length === best.attributes && from > best.from)
      ) {
        best = { item, attributes: attributes.length, from };
        ambiguous = false;
      } else if (
        attributes.length > 0 &&
        attributes.length === best.attributes &&
        from === best.from
      ) {
        ambiguous = true;
      }
    }
    if (ambiguous)
      throw new ConflictException({ code: "AMBIGUOUS_PRICE_TIER" });
    if (!best) throw new ConflictException({ code: "UNPRICED_METER" });
    const { item } = best;
    cost += ceilDivide(
      (units < (item.minBillableUnits ?? 0n) ? item.minBillableUnits! : units) *
        item.unitNanos,
      item.per,
    );
  }
  return cost;
}
export async function priceUsage(
  tx: Prisma.TransactionClient,
  productId: string,
  modelId: string,
  meters: Record<string, string>,
  at: Date,
  pinned?: {
    modelPriceVersionId: string | null;
    creditRateVersionId: string | null;
    markupPolicyVersionId: string | null;
  },
  providerCostNanos?: string,
  options?: {
    isZeroError?: boolean;
    estimate?: boolean;
    dimensions?: PricingDimensions;
  },
) {
  const active = { publishedAt: { not: null }, effectiveFrom: { lte: at } };
  const [aiModel, price, rate, markup] = await Promise.all([
    tx.aiModel.findUniqueOrThrow({ where: { id: modelId } }),
    tx.modelPriceVersion.findFirst({
      where: pinned
        ? { id: pinned.modelPriceVersionId ?? "", modelId }
        : { modelId, ...active },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
      include: { items: true },
    }),
    tx.creditRateVersion.findFirst({
      where: pinned
        ? { id: pinned.creditRateVersionId ?? "", productId }
        : { productId, ...active },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
    }),
    tx.markupPolicyVersion.findFirst({
      where: pinned
        ? { id: pinned.markupPolicyVersionId ?? "", productId }
        : { productId, ...active },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
    }),
  ]);
  if (!price || !rate || !markup)
    throw new ConflictException({ code: "PRICING_UNAVAILABLE" });
  const usesProviderCost =
    getAiProviderCostMode(aiModel.provider) === "provider_cost";
  if (providerCostNanos !== undefined && !usesProviderCost)
    throw new ConflictException({ code: "INVALID_PROVIDER_COST" });
  const effectiveProviderCostNanos =
    providerCostNanos ??
    (pinned && usesProviderCost && options?.isZeroError ? "0" : undefined);
  if (
    pinned &&
    usesProviderCost &&
    !options?.estimate &&
    effectiveProviderCostNanos === undefined
  )
    throw new ConflictException({ code: "MISSING_PROVIDER_COST" });
  const cost =
    effectiveProviderCostNanos === undefined
      ? modelCost(price.items, meters, options?.dimensions)
      : BigInt(effectiveProviderCostNanos);
  const tiers = tiersSchema.parse(markup.tiers);
  const tier = [...tiers]
    .reverse()
    .find((t) => cost >= BigInt(t.fromCostNanos))!;
  const computed = ceilDivide(
    cost * BigInt(tier.multiplierBps),
    rate.creditValueMicros * 10000n,
  );
  const credits =
    cost > 0n && computed < (markup.minChargeMilli ?? 0n)
      ? markup.minChargeMilli!
      : computed;
  if (cost > 9223372036854775807n || credits > 9223372036854775807n)
    throw new ConflictException({ code: "PRICING_OVERFLOW" });
  return {
    cost,
    credits,
    model: aiModel,
    price,
    rate,
    markup,
    costSource:
      effectiveProviderCostNanos === undefined ? "price_table" : "provider",
  };
}
