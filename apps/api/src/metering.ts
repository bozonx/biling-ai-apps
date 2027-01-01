import { ConflictException } from "@nestjs/common";
import { ceilDivide } from "@billing/core";
import {
  AI_METER_REGISTRY,
  type AiOperation,
  getAiProviderCostMode,
  getAiProviderSpec,
  supportsAiOperation,
  getMeterFallback,
  meterNameSchema,
  modelPriceTierSchema,
  pricingDimensionsSchema,
  type PricingDimensions,
  usageItemsSchema,
  type UsageItem,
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
    items: usageItemsSchema.optional(),
    providerCostNanos: meterAmount.optional(),
    rawUsage: z.record(z.string(), z.unknown()).optional(),
    status: z.enum(["ok", "partial", "error"]).default("ok"),
  })
  .strict()
  .refine((usage) => !usage.items || Object.keys(usage.meters).length === 0);
export type MeteredUsage = z.infer<typeof meteredUsageSchema>;
export function modelCost(
  items: {
    meter: string;
    unitNanos: bigint;
    per: bigint;
    minBillableUnits: bigint | null;
    billingIncrement?: bigint | null;
    tier: unknown;
  }[],
  meters: Record<string, string>,
  dimensions: PricingDimensions = {},
  context = contextTokens(meters),
  billableItems?: UsageItem[],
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
      } else if (attributes.length === best.attributes && from === best.from) {
        ambiguous = true;
      }
    }
    if (ambiguous)
      throw new ConflictException({ code: "AMBIGUOUS_PRICE_TIER" });
    if (!best) throw new ConflictException({ code: "UNPRICED_METER" });
    const { item } = best;
    const minimum = item.minBillableUnits ?? 0n;
    const increment = item.billingIncrement ?? 1n;
    const billable =
      ceilDivide(units < minimum ? minimum : units, increment) * increment;
    cost += ceilDivide(billable * item.unitNanos, item.per);
    billableItems?.push({ meter, quantity: String(billable), dimensions });
  }
  return cost;
}
const contextMeters = Object.entries(AI_METER_REGISTRY)
  .filter(([, spec]) => "contextInput" in spec && spec.contextInput)
  .map(([name]) => name);

function contextTokens(meters: Record<string, string>) {
  return contextMeters.reduce(
    (total, meter) => total + BigInt(meters[meter] ?? "0"),
    0n,
  );
}

export function sumUsageItems(items: UsageItem[]): Record<string, string> {
  const totals = new Map<string, bigint>();
  for (const { meter, quantity } of items) {
    const total = (totals.get(meter) ?? 0n) + BigInt(quantity);
    if (total > 9223372036854775807n)
      throw new ConflictException({ code: "PRICING_OVERFLOW" });
    totals.set(meter, total);
  }
  return Object.fromEntries(
    [...totals].map(([meter, total]) => [meter, String(total)]),
  );
}

export function itemizedCost(
  prices: Parameters<typeof modelCost>[0],
  items: UsageItem[],
  commonDimensions: PricingDimensions = {},
  billableItems?: UsageItem[],
) {
  const groups = new Map<
    string,
    { dimensions: PricingDimensions; items: UsageItem[] }
  >();
  for (const item of items) {
    const dimensions = { ...commonDimensions, ...item.dimensions };
    const key = JSON.stringify(
      Object.entries(dimensions).sort(([a], [b]) => a.localeCompare(b)),
    );
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { dimensions, items: [item] });
  }
  const context = contextTokens(sumUsageItems(items));
  let cost = 0n;
  for (const group of groups.values())
    cost += modelCost(
      prices,
      sumUsageItems(group.items),
      group.dimensions,
      context,
      billableItems,
    );
  return cost;
}

export function validateModelPrice(
  model: Parameters<typeof supportsAiOperation>[0],
  prices: Parameters<typeof modelCost>[0],
) {
  const selectors = new Set<string>();
  for (const line of prices) {
    const tier =
      line.tier == null ? null : modelPriceTierSchema.parse(line.tier);
    const attributes =
      tier && "attributes" in tier
        ? Object.entries(tier.attributes).sort()
        : [];
    const threshold =
      tier && "from" in tier
        ? tier.from
        : tier && "fromContextTokens" in tier
          ? tier.fromContextTokens
          : 0;
    const key = JSON.stringify([line.meter, threshold ?? 0, attributes]);
    if (selectors.has(key))
      throw new ConflictException({ code: "AMBIGUOUS_PRICE_TIER" });
    selectors.add(key);
  }
  const operations = getAiProviderSpec(model.provider)?.operations;
  if (!operations) return;
  for (const [operation, spec] of Object.entries(operations) as Array<
    [AiOperation, NonNullable<(typeof operations)[AiOperation]>]
  >) {
    if (!supportsAiOperation(model, operation)) continue;
    const required =
      spec.estimate ??
      (operation === "text.generate" || operation === "text.stream"
        ? { input_tokens: "1", output_tokens: "1" }
        : operation === "text.translate"
          ? { characters: "1" }
          : undefined);
    if (required) modelCost(prices, required);
  }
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
    items?: UsageItem[];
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
  const billableItems: UsageItem[] = [];
  const cost =
    effectiveProviderCostNanos === undefined
      ? options?.items
        ? itemizedCost(
            price.items,
            options.items,
            options.dimensions,
            billableItems,
          )
        : modelCost(
            price.items,
            meters,
            options?.dimensions,
            undefined,
            billableItems,
          )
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
    billableItems:
      effectiveProviderCostNanos === undefined ? billableItems : undefined,
    costSource:
      effectiveProviderCostNanos === undefined ? "price_table" : "provider",
  };
}
