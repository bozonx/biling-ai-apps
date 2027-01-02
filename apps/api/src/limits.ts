import {
  calendarIntervalWindow,
  intervalBoundary,
  intervalWindow,
  limitRuleKey,
  limitWindow,
  type LimitRule,
} from "@billing/core";
import { HttpException } from "@nestjs/common";
import type { Prisma } from "./generated/prisma/client.js";

type Reservation = {
  scopeKey: string;
  windowStart: string;
  meter: LimitRule["meter"];
  amount: string;
  max?: string;
};

type Context = {
  productId: string;
  accountId: string;
  rules: LimitRule[];
  actorId?: string;
  featureId?: string;
  featureKey?: string;
};

function scopeKey(rule: LimitRule, context: Context) {
  const prefix = `policy:${rule.scope}:${context.accountId}:${rule.scope === "actor" ? context.actorId : "*"}:${context.productId}`;
  if (
    typeof rule.window === "string" &&
    !rule.id &&
    rule.appliesTo !== "subscription"
  )
    return `${prefix}:${rule.window}:${rule.meter}:${rule.feature ?? "*"}`;
  return `${prefix}:${limitRuleKey(rule)}:${JSON.stringify(rule.window)}:${rule.resetWith ?? ""}`;
}

async function clientWindow(
  tx: Prisma.TransactionClient,
  rule: LimitRule,
  context: Context,
  now: Date,
  startSession: boolean,
): Promise<{ start: Date; end: Date } | null> {
  const window = rule.window;
  if (typeof window === "string") return limitWindow(window, now);
  if (window.type === "calendar")
    return calendarIntervalWindow(window.interval, window.count, now);
  if (window.type === "subscription") {
    const period = rule.period;
    if (!period || period.start > now || (period.end && period.end <= now))
      return null;
    const range = intervalWindow(
      period.start,
      window.interval,
      window.count,
      now,
    );
    return {
      start: range.start,
      end: period.end && period.end < range.end ? period.end : range.end,
    };
  }
  const parent = context.rules.find(
    (candidate) =>
      candidate.id &&
      candidate.id === rule.resetWith &&
      candidate.scope === rule.scope &&
      !candidate.feature &&
      (candidate.appliesTo ?? "all") === (rule.appliesTo ?? "all") &&
      (typeof candidate.window === "string" ||
        candidate.window.type !== "session"),
  );
  const parentWindow =
    parent && (await clientWindow(tx, parent, context, now, false));
  if (rule.resetWith && !parentWindow) return null;
  const active = await tx.limitUsageWindow.findFirst({
    where: {
      scopeKey: scopeKey(rule, context),
      meter: rule.meter,
      windowStart: {
        lte: now,
        gte: parentWindow ? parentWindow.start : undefined,
      },
      windowEnd: { gt: now },
    },
    orderBy: { windowStart: "desc" },
  });
  const start = active?.windowStart ?? now;
  if (!active && !startSession) return null;
  const naturalEnd =
    active?.windowEnd ??
    intervalBoundary(start, window.interval, window.count, 1);
  return {
    start,
    end:
      parentWindow && parentWindow.end < naturalEnd
        ? parentWindow.end
        : naturalEnd,
  };
}

async function readLimits(
  tx: Prisma.TransactionClient,
  context: Context,
  options?: { requestsOnly?: boolean },
) {
  const now = new Date();
  const policies = await tx.limitPolicy.findMany({
    where: {
      isActive: true,
      meter: options?.requestsOnly ? "requests" : undefined,
      OR: [
        { scope: "deployment" },
        { scope: "product", productId: context.productId },
      ],
    },
    orderBy: { id: "asc" },
  });
  const entries = [];
  for (const policy of policies) {
    if (options)
      await tx.$queryRaw`SELECT id FROM "LimitPolicy" WHERE id = ${policy.id}::uuid FOR UPDATE`;
    entries.push({
      ...policy,
      feature: undefined,
      resetWith: undefined,
      appliesTo: "all" as const,
      onExhausted: "block" as const,
      scopeKey: `policy:${policy.id}`,
      range: limitWindow(policy.window, now),
    });
  }
  for (const rule of context.rules) {
    if (
      options?.requestsOnly &&
      (rule.meter !== "requests" || rule.appliesTo === "subscription")
    )
      continue;
    if (
      context.featureId &&
      rule.feature &&
      rule.feature !== context.featureId &&
      rule.feature !== context.featureKey
    )
      continue;
    if (rule.scope === "actor" && !context.actorId) {
      if (options) throw new HttpException({ code: "ACTOR_REQUIRED" }, 409);
      continue;
    }
    const key = scopeKey(rule, context);
    entries.push({
      ...rule,
      id: rule.id ?? key,
      appliesTo: rule.appliesTo ?? "all",
      onExhausted: rule.onExhausted ?? "block",
      max: BigInt(rule.max),
      scopeKey: key,
      range: await clientWindow(tx, rule, context, now, !!options),
    });
  }
  return Promise.all(
    entries.map(async (entry) => {
      const key = entry.range && {
        scopeKey: entry.scopeKey,
        meter: entry.meter,
        windowStart: entry.range.start,
      };
      const usage = key
        ? await tx.limitUsageWindow.findUnique({
            where: { scopeKey_windowStart_meter: key },
          })
        : null;
      return {
        ...entry,
        key,
        used: usage?.consumed ?? 0n,
        reserved: usage?.reserved ?? 0n,
      };
    }),
  );
}

type LimitEntry = Awaited<ReturnType<typeof readLimits>>[number];

function limitExceeded(entry: { id: string; range: { end: Date } | null }) {
  return new HttpException(
    {
      code: "LIMIT_EXCEEDED",
      limitId: entry.id,
      resetsAt: entry.range?.end.toISOString() ?? null,
    },
    429,
  );
}

export async function limitStatus(
  tx: Prisma.TransactionClient,
  context: Context,
) {
  return (await readLimits(tx, context)).map((entry) => {
    const remaining = entry.max - entry.used - entry.reserved;
    return {
      id: entry.id,
      scope: entry.scope,
      meter: entry.meter,
      window: entry.window,
      resetWith: entry.resetWith,
      feature: entry.feature,
      appliesTo: entry.appliesTo,
      onExhausted: entry.onExhausted,
      used: entry.used,
      reserved: entry.reserved,
      max: entry.max,
      remaining: remaining > 0n ? remaining : 0n,
      resetsAt: entry.range?.end ?? null,
      blockingReason: remaining <= 0n ? ("LIMIT_EXCEEDED" as const) : null,
    };
  });
}

async function record(
  tx: Prisma.TransactionClient,
  entry: LimitEntry,
  value: bigint,
  consume: boolean,
) {
  if (!entry.key || !entry.range) return;
  const field = consume ? "consumed" : "reserved";
  await tx.limitUsageWindow.upsert({
    where: { scopeKey_windowStart_meter: entry.key },
    create: { ...entry.key, windowEnd: entry.range.end, [field]: value },
    update: { [field]: { increment: value } },
  });
}

export async function reserveLimits(
  tx: Prisma.TransactionClient,
  context: Context,
  amount: bigint,
  estimatedCostNanos: bigint | undefined,
  funding: {
    planAvailable: bigint;
    packAvailable: bigint;
    allowPurchasedCredits: boolean;
  },
) {
  const entries = await readLimits(tx, context, {});
  const planLimits = entries.filter(
    (entry) => entry.appliesTo === "subscription",
  );
  const valueFor = (entry: LimitEntry) => {
    if (entry.meter === "cost_nanos" && estimatedCostNanos === undefined)
      throw new HttpException({ code: "COST_ESTIMATE_REQUIRED" }, 409);
    return entry.meter === "requests"
      ? 1n
      : entry.meter === "credits"
        ? amount
        : estimatedCostNanos!;
  };
  const exceeded = (entry: LimitEntry) =>
    !entry.range || entry.used + entry.reserved + valueFor(entry) > entry.max;
  const blocked = planLimits.filter(exceeded);
  let fundingSource: "plan" | "pack" | null = planLimits.length ? "plan" : null;
  if (planLimits.length && (blocked.length || funding.planAvailable < amount)) {
    const mayUsePack =
      funding.allowPurchasedCredits &&
      funding.packAvailable >= amount &&
      (blocked.length
        ? blocked.every((entry) => entry.onExhausted === "use_purchased")
        : planLimits.every((entry) => entry.onExhausted === "use_purchased"));
    if (mayUsePack) fundingSource = "pack";
    else if (blocked.length) throw limitExceeded(blocked[0]!);
    else throw new HttpException({ code: "INSUFFICIENT_CREDITS" }, 402);
  }
  const reservations: Reservation[] = [];
  for (const entry of entries) {
    if (entry.appliesTo === "subscription" && fundingSource === "pack")
      continue;
    if (exceeded(entry)) throw limitExceeded(entry);
    const value = valueFor(entry);
    await record(tx, entry, value, false);
    reservations.push({
      scopeKey: entry.scopeKey,
      windowStart: entry.range!.start.toISOString(),
      meter: entry.meter,
      amount: value.toString(),
      max: entry.max.toString(),
    });
  }
  return { reservations, fundingSource };
}

export async function consumeRequestLimits(
  tx: Prisma.TransactionClient,
  productId: string,
  accountId: string,
  featureId: string,
  rules: LimitRule[],
  actorId?: string,
  featureKey?: string,
) {
  const entries = await readLimits(
    tx,
    { productId, accountId, featureId, rules, actorId, featureKey },
    { requestsOnly: true },
  );
  for (const entry of entries) {
    if (!entry.range || entry.used + entry.reserved + 1n > entry.max)
      throw limitExceeded(entry);
    await record(tx, entry, 1n, true);
  }
}

export async function extendLimits(
  tx: Prisma.TransactionClient,
  productId: string,
  value: Prisma.JsonValue,
  deltaCredits: bigint,
  deltaCostNanos: bigint,
  accountId: string,
  featureId: string,
  rules: LimitRule[],
  actorId?: string,
  featureKey?: string,
): Promise<Reservation[]> {
  const reservations = (Array.isArray(value) ? value : []).map((r) => ({
    ...(r as Reservation),
  }));
  if (deltaCredits <= 0n && deltaCostNanos <= 0n) {
    return reservations;
  }
  const policies = await tx.limitPolicy.findMany({
    where: {
      isActive: true,
      OR: [{ scope: "deployment" }, { scope: "product", productId }],
    },
    orderBy: { id: "asc" },
  });
  const policyMap = new Map<
    string,
    { max: bigint; isShared: boolean; policyId: string }
  >();
  for (const policy of policies) {
    policyMap.set(`policy:${policy.id}`, {
      max: policy.max,
      isShared: true,
      policyId: policy.id,
    });
  }
  for (const rule of rules) {
    if (
      rule.feature &&
      rule.feature !== featureId &&
      rule.feature !== featureKey
    ) {
      continue;
    }
    if (rule.scope === "actor" && !actorId) {
      throw new HttpException({ code: "ACTOR_REQUIRED" }, 409);
    }
    const id = scopeKey(rule, { accountId, actorId, productId, rules });
    policyMap.set(id, {
      max: BigInt(rule.max),
      isShared: false,
      policyId: id,
    });
  }

  for (const reservation of reservations) {
    const delta =
      reservation.meter === "credits"
        ? deltaCredits
        : reservation.meter === "cost_nanos"
          ? deltaCostNanos
          : 0n;
    if (delta <= 0n) continue;
    const policy = policyMap.get(reservation.scopeKey);
    if (policy?.isShared) {
      await tx.$queryRaw`SELECT id FROM "LimitPolicy" WHERE id = ${policy.policyId}::uuid FOR UPDATE`;
    }
    const key = {
      scopeKey: reservation.scopeKey,
      windowStart: new Date(reservation.windowStart),
      meter: reservation.meter,
    };
    const row = await tx.limitUsageWindow.findUnique({
      where: { scopeKey_windowStart_meter: key },
    });
    const max =
      policy?.max ??
      (reservation.max === undefined ? undefined : BigInt(reservation.max));
    if (row && max !== undefined && row.consumed + row.reserved + delta > max) {
      throw limitExceeded({
        id: reservation.scopeKey,
        range: { end: row.windowEnd },
      });
    }
    if (row) {
      await tx.limitUsageWindow.update({
        where: { scopeKey_windowStart_meter: key },
        data: { reserved: { increment: delta } },
      });
      reservation.amount = (BigInt(reservation.amount) + delta).toString();
    }
  }
  return reservations;
}

export async function closeLimits(
  tx: Prisma.TransactionClient,
  value: Prisma.JsonValue,
  commit: boolean,
  actual?: { credits: bigint; cost_nanos: bigint },
  releaseReserved = true,
) {
  for (const reservation of value as Reservation[]) {
    await tx.limitUsageWindow.updateMany({
      where: {
        scopeKey: reservation.scopeKey,
        windowStart: new Date(reservation.windowStart),
        meter: reservation.meter,
      },
      data: {
        reserved: {
          decrement: releaseReserved ? BigInt(reservation.amount) : 0n,
        },
        consumed: {
          increment: commit
            ? reservation.meter === "requests"
              ? BigInt(reservation.amount)
              : (actual?.[reservation.meter] ?? BigInt(reservation.amount))
            : 0n,
        },
      },
    });
  }
}
