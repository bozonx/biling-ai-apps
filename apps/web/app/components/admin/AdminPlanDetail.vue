<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
const props = defineProps<{
  planId: string;
  mode: "product" | "bundle";
  productId?: string;
}>();

type PlanVersionStatus =
  "active" | "scheduled" | "draft" | "revoked" | "archived";

const { t, locale } = useI18n();
const router = useRouter();
const admin = useAdminStore();

const planId = computed(() => props.planId);
const isBundleMode = computed(() => props.mode === "bundle");

const currentProduct = computed(() => {
  if (!props.productId) return null;
  const list = (admin.catalog.products ?? []) as Array<Record<string, any>>;
  return (
    list.find((p) => p.id === props.productId || p.code === props.productId) ??
    null
  );
});

const plan = computed(() => {
  const list = admin.catalog.plans as Array<Record<string, any>> | undefined;
  return (
    list?.find((p) => p.id === planId.value || p.code === planId.value) ?? null
  );
});

const singlePlanProduct = computed(() => {
  if (isBundleMode.value) return null;
  if (currentProduct.value) return currentProduct.value;
  const firstCode = Array.isArray(plan.value?.productScope)
    ? plan.value.productScope[0]
    : null;
  return firstCode ? findProductByCode(String(firstCode)) : null;
});

const backTo = computed(() => {
  if (isBundleMode.value) return "/admin/bundles";
  const prodId = props.productId || currentProduct.value?.id;
  return prodId
    ? `/admin/products/${encodeURIComponent(String(prodId))}/plans`
    : "/admin/bundles";
});

const backLabel = computed(() =>
  isBundleMode.value
    ? t("admin.planDetail.backToBundles")
    : t("admin.planDetail.backToPlans"),
);

const switchAriaLabel = computed(() =>
  isBundleMode.value
    ? t("admin.planDetail.switchBundle")
    : t("admin.planDetail.switchPlan"),
);

const editModalLockedFields = computed(() =>
  isBundleMode.value ? ["kind"] : ["productScope"],
);

const editModalScope = computed(() => {
  if (isBundleMode.value || !currentProduct.value?.id) return undefined;
  return {
    productId: String(currentProduct.value.id),
    productCode: currentProduct.value.code
      ? String(currentProduct.value.code)
      : undefined,
  };
});

const planSwitchItems = computed(() => {
  const list =
    (admin.catalog.plans as Array<Record<string, any>> | undefined) ?? [];
  const filtered = isBundleMode.value
    ? list.filter((p) => p.kind === "bundle")
    : list.filter(
        (p) =>
          p.kind !== "bundle" &&
          (!currentProduct.value?.code ||
            (Array.isArray(p.productScope) &&
              p.productScope.includes(currentProduct.value.code))),
      );
  return filtered.map((p) => ({
    label: `${p.name} (${p.code})`,
    value: String(p.id),
  }));
});

function onSelectPlan(newId: string) {
  if (newId && newId !== plan.value?.id) {
    if (isBundleMode.value) {
      void router.push(`/admin/bundles/${encodeURIComponent(newId)}`);
    } else if (props.productId || currentProduct.value?.id) {
      const prodId = String(props.productId || currentProduct.value?.id);
      void router.push(
        `/admin/products/${encodeURIComponent(prodId)}/plans/${encodeURIComponent(newId)}`,
      );
    }
  }
}

useHead({
  title: () =>
    plan.value
      ? `${plan.value.name} (${plan.value.code})`
      : t("admin.planDetail.notFound"),
});

const planVersions = computed(() => {
  if (!plan.value?.id) return [];
  const list = (admin.catalog.versions ?? []) as Array<Record<string, any>>;
  return list
    .filter((v) => v.planId === plan.value?.id)
    .sort((a, b) => Number(b.version) - Number(a.version));
});

const activeVersion = computed(() => {
  const now = Date.now();
  const candidates = planVersions.value.filter((v) => {
    if (!v.publishedAt || v.revokedAt) return false;
    const from = v.effectiveFrom ? new Date(v.effectiveFrom).getTime() : 0;
    const to = v.effectiveTo ? new Date(v.effectiveTo).getTime() : Infinity;
    return from <= now && to > now;
  });
  if (!candidates.length) return null;
  return candidates.sort((a, b) => {
    const diff =
      new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime();
    if (diff !== 0) return diff;
    return Number(b.version) - Number(a.version);
  })[0];
});

const addonRequiredBasePlan = computed(() => {
  if (plan.value?.kind !== "addon") return null;
  const ver = activeVersion.value ?? planVersions.value[0] ?? null;
  const baseId = ver?.requiresBasePlanId;
  if (!baseId) return null;
  const list = (admin.catalog.plans ?? []) as Array<Record<string, any>>;
  return list.find((p) => p.id === baseId) ?? null;
});

const hasPublishedVersions = computed(() =>
  planVersions.value.some((v) => Boolean(v.publishedAt)),
);

const nextPlanVersion = computed(() => {
  if (!planVersions.value.length) return 1;
  const max = Math.max(
    ...planVersions.value.map((v) => Number(v.version) || 1),
  );
  return max + 1;
});

function getVersionStatus(v: Record<string, any>): PlanVersionStatus {
  if (v.revokedAt) return "revoked";
  if (!v.publishedAt) return "draft";
  if (activeVersion.value?.id === v.id) return "active";
  const now = Date.now();
  const from = v.effectiveFrom ? new Date(v.effectiveFrom).getTime() : 0;
  if (from > now) return "scheduled";
  return "archived";
}

function getStatusBadgeColor(
  status: PlanVersionStatus,
): "success" | "info" | "neutral" | "warning" | "error" {
  switch (status) {
    case "active":
      return "success";
    case "scheduled":
      return "info";
    case "draft":
      return "warning";
    case "revoked":
      return "error";
    case "archived":
    default:
      return "neutral";
  }
}

function formatCreditGrants(
  grants: unknown,
): Array<{ product: string; credits: string }> {
  if (!grants || typeof grants !== "object") return [];
  return Object.entries(grants as Record<string, unknown>).map(
    ([product, raw]) => {
      const num = Number(raw);
      const credits = Number.isFinite(num)
        ? (num / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })
        : String(raw);
      return { product, credits };
    },
  );
}

function formatEntitlements(
  entitlements: unknown,
): Array<{ product: string; key: string; value: string }> {
  if (!entitlements || typeof entitlements !== "object") return [];
  const result: Array<{ product: string; key: string; value: string }> = [];
  for (const [product, map] of Object.entries(
    entitlements as Record<string, unknown>,
  )) {
    if (map && typeof map === "object") {
      for (const [key, val] of Object.entries(map as Record<string, unknown>)) {
        result.push({ product, key, value: String(val) });
      }
    }
  }
  return result;
}

function formatLimitMaxValue(meter: string, raw: unknown): string {
  const num = Number(raw);
  if (!Number.isFinite(num)) return String(raw ?? "");
  if (meter === "credits") {
    return `${(num / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })} ${t("admin.planDetail.limitUnits.credits")}`;
  }
  if (meter === "cost_nanos") {
    return `${(num / 1_000_000_000).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${t("admin.planDetail.limitUnits.cost_nanos")}`;
  }
  return `${num.toLocaleString()} ${t("admin.planDetail.limitUnits.requests")}`;
}

function limitWindowLabel(value: unknown) {
  if (typeof value === "string") return t(localeKeyFor(adminValues, value));
  if (!value || typeof value !== "object") return "";
  const window = value as { type: string; interval: string; count: number };
  const mode =
    window.type === "session"
      ? t("admin.planDetail.limitModes.session")
      : window.type === "subscription"
        ? t("admin.planDetail.limitModes.subscription")
        : t("admin.planDetail.limitModes.calendar");
  return `${formatIntervalForLimit(window.interval, window.count)} · ${mode}`;
}

function formatIntervalForLimit(interval: string, count: number) {
  return `${count} × ${t(localeKeyFor(adminValues, interval))}`;
}

function formatLimitRules(
  limits: unknown,
): Array<{ product: string; label: string }> {
  if (!limits || typeof limits !== "object") return [];
  const result: Array<{ product: string; label: string }> = [];
  for (const [product, rules] of Object.entries(
    limits as Record<string, unknown>,
  )) {
    if (!Array.isArray(rules)) continue;
    for (const rule of rules as Array<Record<string, unknown>>) {
      const scope =
        rule.scope === "actor"
          ? t("admin.planDetail.limitScopes.actor")
          : t("admin.planDetail.limitScopes.account");
      const windowLabel = limitWindowLabel(rule.window);
      const maxLabel = formatLimitMaxValue(
        String(rule.meter ?? "requests"),
        rule.max,
      );
      const featureSuffix = rule.feature ? ` · ${String(rule.feature)}` : "";
      result.push({
        product,
        label: `${scope}: ${maxLabel} / ${windowLabel}${featureSuffix}`,
      });
    }
  }
  return result;
}

function formatInterval(interval?: string, count?: number): string {
  if (!interval) return "—";
  const n = Math.max(1, Math.round(Number(count) || 1));
  if (n === 1) {
    switch (interval) {
      case "day":
        return t("admin.planDetail.accrualEveryOne.day");
      case "week":
        return t("admin.planDetail.accrualEveryOne.week");
      case "month":
        return t("admin.planDetail.accrualEveryOne.month");
      case "year":
        return t("admin.planDetail.accrualEveryOne.year");
    }
  } else {
    switch (interval) {
      case "day":
        return t("admin.planDetail.accrualEveryN.day", { count: n });
      case "week":
        return t("admin.planDetail.accrualEveryN.week", { count: n });
      case "month":
        return t("admin.planDetail.accrualEveryN.month", { count: n });
      case "year":
        return t("admin.planDetail.accrualEveryN.year", { count: n });
    }
  }
  return t(localeKeyFor(adminValues, interval));
}

function getPlanKindColor(kind?: string): "primary" | "info" | "warning" {
  if (kind === "bundle") return "info";
  if (kind === "addon") return "warning";
  return "primary";
}

function formatPlanKind(kind?: string): string {
  if (!kind) return "—";
  return t(localeKeyFor(adminValues, kind));
}

function findProductByCode(code: string): Record<string, any> | null {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return list?.find((p) => p.code === code) ?? null;
}

const activeVersionProducts = computed(() => {
  const codes = new Set<string>();
  if (Array.isArray(plan.value?.productScope)) {
    for (const c of plan.value.productScope) {
      if (typeof c === "string" && c) codes.add(c);
    }
  }
  const ver = activeVersion.value;
  if (ver) {
    for (const field of [
      "creditGrants",
      "trialCreditGrants",
      "entitlements",
      "limits",
    ] as const) {
      const obj = ver[field];
      if (obj && typeof obj === "object") {
        for (const k of Object.keys(obj as Record<string, unknown>)) {
          if (k) codes.add(k);
        }
      }
    }
  }
  return Array.from(codes);
});

function formatCreditsForProduct(grants: unknown, code: string): string | null {
  if (!grants || typeof grants !== "object") return null;
  const raw = (grants as Record<string, unknown>)[code];
  if (raw === undefined || raw === null || raw === "") return null;
  const num = Number(raw);
  return Number.isFinite(num)
    ? (num / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })
    : String(raw);
}

function formatEntitlementsForProduct(
  entitlements: unknown,
  code: string,
): Array<{ key: string; value: string }> {
  if (!entitlements || typeof entitlements !== "object") return [];
  const map = (entitlements as Record<string, unknown>)[code];
  if (!map || typeof map !== "object") return [];
  return Object.entries(map as Record<string, unknown>).map(([key, val]) => ({
    key,
    value: String(val),
  }));
}

function formatLimitRulesForProduct(limits: unknown, code: string): string[] {
  if (!limits || typeof limits !== "object") return [];
  const rules = (limits as Record<string, unknown>)[code];
  if (!Array.isArray(rules)) return [];
  return (rules as Array<Record<string, unknown>>).map((rule) => {
    const scope =
      rule.scope === "actor"
        ? t("admin.planDetail.limitScopes.actor")
        : t("admin.planDetail.limitScopes.account");
    const windowLabel = limitWindowLabel(rule.window);
    const maxLabel = formatLimitMaxValue(
      String(rule.meter ?? "requests"),
      rule.max,
    );
    const featureSuffix = rule.feature ? ` · ${String(rule.feature)}` : "";
    return `${scope}: ${maxLabel} / ${windowLabel}${featureSuffix}`;
  });
}

const isEditModalOpen = ref(false);
const isDeleteConfirmOpen = ref(false);
const lifecycle = useCatalogLifecycle();
const planActions = computed<DropdownMenuItem[]>(() => {
  if (!plan.value || !admin.can("catalog:write")) return [];
  const { id, visibility } = plan.value;
  const archived = visibility === "archived";
  const actions: DropdownMenuItem[] = [
    {
      label: archived
        ? t("admin.lifecycle.unarchive")
        : t("admin.lifecycle.archive"),
      icon: archived ? "i-lucide-archive-restore" : "i-lucide-archive",
      onSelect: () =>
        void lifecycle.apply(
          id,
          "updatePlan",
          "visibility",
          visibility,
          archived ? "unlisted" : "archived",
        ),
    },
  ];
  if (admin.can("audit:read")) {
    actions.push({
      label: t("admin.lifecycle.history"),
      icon: "i-lucide-history",
      to: { path: "/admin/audit", query: { targetId: id } },
    });
  }
  if (!hasPublishedVersions.value) {
    actions.push({
      label: t("common.delete"),
      icon: "i-lucide-trash-2",
      color: "error",
      onSelect: () => {
        isDeleteConfirmOpen.value = true;
      },
    });
  }
  return actions;
});
const isDeleting = ref(false);
const isHistoryExpanded = ref(false);
const isVersionModalOpen = ref(false);
const editVersionId = ref<string | null>(null);
const editVersionNumber = ref<number | null>(null);
const versionInitialData = ref<Record<string, any> | null>(null);
const isPublishingId = ref<string | null>(null);
const isRevokingId = ref<string | null>(null);

const isSchedulePublishOpen = ref(false);
const schedulePublishVersion = ref<Record<string, any> | null>(null);
const scheduleEffectiveFrom = ref("");
const isScheduleSubmitting = ref(false);
const scheduleError = ref("");

const isEndVersionOpen = ref(false);
const endVersionTarget = ref<Record<string, any> | null>(null);
const endEffectiveTo = ref("");
const isEndSubmitting = ref(false);
const endError = ref("");

const isViewVersionOpen = ref(false);
const viewVersion = ref<Record<string, any> | null>(null);

const isRevokeConfirmOpen = ref(false);
const revokeTargetVersion = ref<Record<string, any> | null>(null);

const activeVersionMenuItems = computed(() => {
  const ver = activeVersion.value;
  if (!ver) return [];
  const items: Array<Array<Record<string, any>>> = [
    [
      {
        label: t("admin.routes.cloneVersion"),
        icon: "i-lucide-copy-plus",
        onSelect: () => openCloneVersionModal(ver),
      },
      ...(!ver.effectiveTo
        ? [
            {
              label: t("admin.planDetail.endVersion"),
              icon: "i-lucide-calendar-x",
              onSelect: () => openEndVersionModal(ver),
            },
          ]
        : []),
    ],
    [
      {
        label: t("admin.planDetail.revokeVersion"),
        icon: "i-lucide-ban",
        color: "error",
        onSelect: () => openRevokeConfirm(ver),
      },
    ],
  ];
  return items;
});

function openViewVersionModal(pv: Record<string, any>) {
  viewVersion.value = pv;
  isViewVersionOpen.value = true;
}

function openRevokeConfirm(pv: Record<string, any>) {
  revokeTargetVersion.value = pv;
  isRevokeConfirmOpen.value = true;
}

async function confirmRevokeVersion() {
  if (!revokeTargetVersion.value?.id) return;
  const id = String(revokeTargetVersion.value.id);
  isRevokingId.value = id;
  try {
    const ok = await admin.executeAction("revokeVersion", ["id"], { id });
    if (ok) {
      isRevokeConfirmOpen.value = false;
      revokeTargetVersion.value = null;
    }
  } finally {
    isRevokingId.value = null;
  }
}

function findPlanById(id?: string | null): Record<string, any> | null {
  if (!id) return null;
  const list = (admin.catalog.plans ?? []) as Array<Record<string, any>>;
  return list.find((p) => p.id === id) ?? null;
}

function getSubscribersCount(pv?: Record<string, any> | null): number {
  if (!pv?._count) return 0;
  return (
    Number(pv._count.subscriptions ?? 0) + Number(pv._count.planGrants ?? 0)
  );
}

const GLOBAL_REGION_VALUE = "__global__";
const OFFER_REGION_CODES = [
  "US",
  "EU",
  "GB",
  "CA",
  "AU",
  "DE",
  "FR",
  "ES",
  "IT",
  "NL",
  "PL",
  "BR",
  "MX",
  "AR",
  "IN",
  "ID",
  "JP",
  "KR",
  "TR",
  "UA",
  "KZ",
  "RU",
  "CN",
  "SG",
  "AE",
] as const;

const isOfferModalOpen = ref(false);
const editingOfferId = ref<string | null>(null);
const isOfferSubmitting = ref(false);
const offerFormError = ref("");
const offerForm = reactive({
  planVersionId: "",
  source: "polar" as "manual" | "polar" | "paddle" | "revenuecat",
  interval: "month" as "day" | "week" | "month" | "year",
  intervalCount: 1,
  trialDays: 0,
  amountUsd: 9,
  currency: "USD",
  region: GLOBAL_REGION_VALUE,
  externalPriceId: "",
});

const planVersionIds = computed(
  () => new Set(planVersions.value.map((v) => String(v.id))),
);

const planOffers = computed(() => {
  const list = (admin.catalog.offers ?? []) as Array<Record<string, any>>;
  return list.filter((o) => planVersionIds.value.has(String(o.planVersionId)));
});

const versionById = computed(() => {
  const map = new Map<string, Record<string, any>>();
  for (const v of planVersions.value) {
    map.set(String(v.id), v);
  }
  return map;
});

const offerVersionOptions = computed(() =>
  planVersions.value
    .filter((v) => !v.revokedAt)
    .map((v) => ({
      value: String(v.id),
      label: `v${v.version} (${t(localeKeyFor(planVersionStatuses, getVersionStatus(v)))})`,
    })),
);

const paymentSourceOptions = computed(() =>
  (["polar", "paddle", "revenuecat", "manual"] as const).map((s) => ({
    value: s,
    label: s,
  })),
);

const offerIntervalOptions = computed(() =>
  (["day", "week", "month", "year"] as const).map((val) => ({
    value: val,
    label: t(localeKeyFor(adminValues, val)),
  })),
);

const offerRegionOptions = computed(() => {
  let displayNames: Intl.DisplayNames | null = null;
  try {
    displayNames = new Intl.DisplayNames([locale.value], { type: "region" });
  } catch {
    displayNames = null;
  }

  const codes = new Set<string>(OFFER_REGION_CODES);
  if (
    offerForm.region &&
    offerForm.region !== GLOBAL_REGION_VALUE &&
    !codes.has(offerForm.region)
  ) {
    codes.add(offerForm.region);
  }

  return [
    {
      value: GLOBAL_REGION_VALUE,
      label: t("admin.planDetail.offerRegionGlobal"),
    },
    ...Array.from(codes).map((code) => {
      const name = displayNames?.of(code);
      return {
        value: code,
        label: name && name !== code ? `${code} — ${name}` : code,
      };
    }),
  ];
});

const offerExternalIdMeta = computed(() => {
  switch (offerForm.source) {
    case "paddle":
      return {
        placeholder: "pri_01...",
        hint: t("admin.planDetail.offerExternalIdHintPaddle"),
      };
    case "polar":
      return {
        placeholder: "price_...",
        hint: t("admin.planDetail.offerExternalIdHintPolar"),
      };
    case "revenuecat":
      return {
        placeholder: "pro_monthly",
        hint: t("admin.planDetail.offerExternalIdHintRevenueCat"),
      };
    default:
      return { placeholder: "", hint: "" };
  }
});

function isOfferDraft(offer: Record<string, any>): boolean {
  return !versionById.value.get(String(offer.planVersionId))?.publishedAt;
}

function formatOfferAmount(amountMicros: unknown, currency: string): string {
  const num = Number(amountMicros);
  if (!Number.isFinite(num)) return `${amountMicros} ${currency}`;
  return `${(num / 1_000_000).toFixed(2)} ${currency}`;
}

function openCreateOfferModal() {
  editingOfferId.value = null;
  offerFormError.value = "";
  offerForm.planVersionId = String(
    activeVersion.value?.id ?? planVersions.value[0]?.id ?? "",
  );
  offerForm.source = "polar";
  offerForm.interval = "month";
  offerForm.intervalCount = 1;
  offerForm.trialDays = 0;
  offerForm.amountUsd = 9;
  offerForm.currency = "USD";
  offerForm.region = GLOBAL_REGION_VALUE;
  offerForm.externalPriceId = "";
  isOfferModalOpen.value = true;
}

function openEditOfferModal(offer: Record<string, any>) {
  editingOfferId.value = String(offer.id);
  offerFormError.value = "";
  offerForm.planVersionId = String(offer.planVersionId);
  offerForm.source = offer.source;
  offerForm.interval = offer.interval;
  offerForm.intervalCount = Number(offer.intervalCount) || 1;
  offerForm.trialDays = Number(offer.trialDays) || 0;
  const amountNum = Number(offer.amountMicros);
  offerForm.amountUsd = Number.isFinite(amountNum) ? amountNum / 1_000_000 : 0;
  offerForm.currency = String(offer.currency || "USD").toUpperCase();
  offerForm.region = offer.region
    ? String(offer.region).toUpperCase()
    : GLOBAL_REGION_VALUE;
  offerForm.externalPriceId = offer.externalPriceId
    ? String(offer.externalPriceId)
    : "";
  isOfferModalOpen.value = true;
}

async function onSaveOffer() {
  offerFormError.value = "";
  if (!offerForm.planVersionId) return;
  isOfferSubmitting.value = true;
  try {
    const amountMicros = String(
      Math.max(0, Math.round(Number(offerForm.amountUsd) * 1_000_000)),
    );
    const region =
      offerForm.region && offerForm.region !== GLOBAL_REGION_VALUE
        ? offerForm.region.trim().toUpperCase()
        : null;
    const externalPriceId =
      offerForm.source === "manual"
        ? null
        : offerForm.externalPriceId.trim() || null;

    const ok = editingOfferId.value
      ? await admin.executeAction(
          "updateOffer",
          [
            "id",
            "source",
            "interval",
            "intervalCount",
            "trialDays",
            "amountMicros",
            "currency",
            "region",
            "externalPriceId",
          ],
          {
            id: editingOfferId.value,
            source: offerForm.source,
            interval: offerForm.interval,
            intervalCount: Math.max(
              1,
              Math.round(Number(offerForm.intervalCount) || 1),
            ),
            trialDays: Math.max(
              0,
              Math.round(Number(offerForm.trialDays) || 0),
            ),
            amountMicros,
            currency: offerForm.currency.trim().toUpperCase(),
            region,
            externalPriceId,
          },
        )
      : await admin.executeAction(
          "offer",
          [
            "planVersionId",
            "source",
            "interval",
            "intervalCount",
            "trialDays",
            "amountMicros",
            "currency",
            "region",
            "externalPriceId",
          ],
          {
            planVersionId: offerForm.planVersionId,
            source: offerForm.source,
            interval: offerForm.interval,
            intervalCount: Math.max(
              1,
              Math.round(Number(offerForm.intervalCount) || 1),
            ),
            trialDays: Math.max(
              0,
              Math.round(Number(offerForm.trialDays) || 0),
            ),
            amountMicros,
            currency: offerForm.currency.trim().toUpperCase(),
            region,
            externalPriceId,
          },
        );
    if (!ok) {
      offerFormError.value = admin.error ? t(admin.error) : t("admin.failed");
      return;
    }
    isOfferModalOpen.value = false;
  } finally {
    isOfferSubmitting.value = false;
  }
}

async function onToggleOfferActive(offer: Record<string, any>) {
  await admin.executeAction("updateOffer", ["id", "isActive"], {
    id: offer.id,
    isActive: !offer.isActive,
  });
}

const pendingDeleteOffer = ref<{ id: string; code: string } | null>(null);
const isDeleteOfferConfirmOpen = computed({
  get: () => Boolean(pendingDeleteOffer.value),
  set: (v) => {
    if (!v) pendingDeleteOffer.value = null;
  },
});
const isDeletingOffer = ref(false);

function openDeleteOfferConfirm(offer: Record<string, any>) {
  pendingDeleteOffer.value = {
    id: String(offer.id),
    code: String(offer.code ?? offer.id),
  };
}

async function confirmDeleteOffer() {
  if (!pendingDeleteOffer.value) return;
  isDeletingOffer.value = true;
  try {
    const ok = await admin.deleteEntity("offer", pendingDeleteOffer.value.id);
    if (ok) {
      pendingDeleteOffer.value = null;
    }
  } finally {
    isDeletingOffer.value = false;
  }
}

function openCreateVersionModal() {
  if (!plan.value?.id) return;
  editVersionId.value = null;
  editVersionNumber.value = null;
  versionInitialData.value = null;
  isVersionModalOpen.value = true;
}

function openEditVersionModal(pv: Record<string, any>) {
  if (!plan.value?.id) return;
  editVersionId.value = String(pv.id);
  editVersionNumber.value = Number(pv.version) || null;
  versionInitialData.value = {
    creditGrants: pv.creditGrants ?? {},
    trialCreditGrants: pv.trialCreditGrants ?? {},
    limits: pv.limits ?? {},
    entitlements: pv.entitlements ?? {},
    creditGrantInterval: pv.creditGrantInterval ?? "month",
    creditGrantIntervalCount: pv.creditGrantIntervalCount ?? 1,
    continuousCreditGrants: pv.continuousCreditGrants ?? false,
    requiresBasePlanId: pv.requiresBasePlanId ?? null,
  };
  isVersionModalOpen.value = true;
}

function openCloneVersionModal(pv: Record<string, any>) {
  if (!plan.value?.id) return;
  editVersionId.value = null;
  editVersionNumber.value = null;
  versionInitialData.value = {
    creditGrants: pv.creditGrants ?? {},
    trialCreditGrants: pv.trialCreditGrants ?? {},
    limits: pv.limits ?? {},
    entitlements: pv.entitlements ?? {},
    creditGrantInterval: pv.creditGrantInterval ?? "month",
    creditGrantIntervalCount: pv.creditGrantIntervalCount ?? 1,
    continuousCreditGrants: pv.continuousCreditGrants ?? false,
    requiresBasePlanId: pv.requiresBasePlanId ?? null,
  };
  isVersionModalOpen.value = true;
}

function openSchedulePublishModal(pv: Record<string, any>) {
  schedulePublishVersion.value = pv;
  scheduleEffectiveFrom.value = new Date(
    Date.now() + 3600 * 1000,
  ).toISOString();
  scheduleError.value = "";
  isSchedulePublishOpen.value = true;
}

async function onSchedulePublishSubmit() {
  if (!schedulePublishVersion.value?.id || !scheduleEffectiveFrom.value) return;
  scheduleError.value = "";
  isScheduleSubmitting.value = true;
  try {
    const ok = await admin.executeAction(
      "publish",
      ["target", "id", "effectiveFrom"],
      {
        target: "version",
        id: schedulePublishVersion.value.id,
        effectiveFrom: scheduleEffectiveFrom.value,
      },
    );
    if (!ok) {
      scheduleError.value = admin.error ? t(admin.error) : t("admin.failed");
      return;
    }
    isSchedulePublishOpen.value = false;
  } finally {
    isScheduleSubmitting.value = false;
  }
}

function openEndVersionModal(pv: Record<string, any>) {
  endVersionTarget.value = pv;
  endEffectiveTo.value = new Date().toISOString();
  endError.value = "";
  isEndVersionOpen.value = true;
}

async function onEndVersionSubmit() {
  if (!endVersionTarget.value?.id || !endEffectiveTo.value) return;
  endError.value = "";
  isEndSubmitting.value = true;
  try {
    const ok = await admin.executeAction("endVersion", ["id", "effectiveTo"], {
      id: endVersionTarget.value.id,
      effectiveTo: endEffectiveTo.value,
    });
    if (!ok) {
      endError.value = admin.error ? t(admin.error) : t("admin.failed");
      return;
    }
    isEndVersionOpen.value = false;
  } finally {
    isEndSubmitting.value = false;
  }
}

const pendingPublishVersion = ref<{ id: string; version: number } | null>(null);
const isPublishVersionConfirmOpen = computed({
  get: () => Boolean(pendingPublishVersion.value),
  set: (v) => {
    if (!v) pendingPublishVersion.value = null;
  },
});

function openPublishVersionConfirm(pv: Record<string, any>) {
  pendingPublishVersion.value = {
    id: String(pv.id),
    version: Number(pv.version) || 1,
  };
}

async function confirmPublishVersion() {
  if (!pendingPublishVersion.value) return;
  const versionId = pendingPublishVersion.value.id;
  isPublishingId.value = versionId;
  try {
    const ok = await admin.executeAction("publish", ["target", "id"], {
      target: "version",
      id: versionId,
    });
    if (ok) {
      pendingPublishVersion.value = null;
    }
  } finally {
    isPublishingId.value = null;
  }
}

const pendingDeleteVersion = ref<{ id: string; version: number } | null>(null);
const isDeleteVersionConfirmOpen = computed({
  get: () => Boolean(pendingDeleteVersion.value),
  set: (v) => {
    if (!v) pendingDeleteVersion.value = null;
  },
});
const isDeletingVersion = ref(false);

function openDeleteVersionConfirm(pv: Record<string, any>) {
  pendingDeleteVersion.value = {
    id: String(pv.id),
    version: Number(pv.version) || 1,
  };
}

async function confirmDeleteVersion() {
  if (!pendingDeleteVersion.value) return;
  isDeletingVersion.value = true;
  try {
    const ok = await admin.deleteEntity(
      "version",
      pendingDeleteVersion.value.id,
    );
    if (ok) {
      pendingDeleteVersion.value = null;
    }
  } finally {
    isDeletingVersion.value = false;
  }
}

async function confirmDelete() {
  if (!plan.value?.id) return;
  isDeleting.value = true;
  try {
    const ok = await admin.deleteEntity("plan", plan.value.id);
    if (ok) {
      isDeleteConfirmOpen.value = false;
      await router.push(backTo.value);
    }
  } finally {
    isDeleting.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Breadcrumbs -->
    <AppBreadcrumb
      :back-to="backTo"
      :back-label="backLabel"
      :current-label="plan?.name ?? planId"
      :current-value="plan?.id ?? planId"
      :switch-items="planSwitchItems"
      :switch-aria-label="switchAriaLabel"
      @select="onSelectPlan"
    >
      <template #current-suffix>
        <AppInfoTooltip
          v-if="isBundleMode && plan"
          :text="
            t('admin.planDetail.bundleHint', {
              count: Array.isArray(plan.productScope)
                ? plan.productScope.length
                : 0,
            })
          "
          wide
        />
      </template>
    </AppBreadcrumb>

    <!-- Plan not found -->
    <div v-if="!plan" class="py-12">
      <AppEmptyState
        :title="t('admin.planDetail.notFound')"
        :description="t('admin.planDetail.notFoundDesc')"
        icon="i-lucide-layers"
      >
        <template #actions>
          <UButton :to="backTo" color="primary" icon="i-lucide-arrow-left">
            {{ backLabel }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <!-- Plan Content -->
    <div v-else class="space-y-6">
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="text-xl font-bold tracking-tight">
                {{ plan.name }}
              </h1>
              <UBadge color="neutral" variant="outline" size="sm">
                {{ plan.code }}
              </UBadge>
              <UBadge
                :color="getPlanKindColor(plan.kind)"
                variant="subtle"
                size="sm"
                class="inline-flex items-center gap-1"
              >
                <UIcon
                  v-if="plan.kind === 'bundle'"
                  name="i-lucide-boxes"
                  class="size-3.5"
                />
                <span>{{ formatPlanKind(plan.kind) }}</span>
              </UBadge>
              <UBadge
                v-if="plan.visibility"
                :color="
                  plan.visibility === 'public'
                    ? 'success'
                    : plan.visibility === 'unlisted'
                      ? 'warning'
                      : 'neutral'
                "
                variant="subtle"
                size="sm"
              >
                {{ t(localeKeyFor(visibility, plan.visibility)) }}
              </UBadge>
            </div>
            <div
              class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted pt-1.5"
            >
              <div class="flex items-center gap-1 font-mono">
                <span>ID:</span>
                <AppCopyValue :value="plan.id" />
              </div>
              <template v-if="!isBundleMode && singlePlanProduct">
                <span class="text-default/30">·</span>
                <div class="inline-flex items-center gap-1">
                  <span>{{ t("admin.planDetail.product") }}:</span>
                  <NuxtLink
                    :to="`/admin/products/${singlePlanProduct.id}`"
                    class="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                  >
                    <span>{{ singlePlanProduct.name }}</span>
                    <span class="text-muted font-mono">
                      ({{ singlePlanProduct.code }})
                    </span>
                  </NuxtLink>
                </div>
              </template>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <UButton
              color="neutral"
              variant="soft"
              size="sm"
              icon="i-lucide-pencil"
              @click="isEditModalOpen = true"
            >
              {{ t("common.edit") }}
            </UButton>
            <UDropdownMenu
              v-if="planActions.length"
              :items="planActions"
              :content="{ align: 'end' }"
            >
              <UButton
                color="neutral"
                variant="ghost"
                size="sm"
                icon="i-lucide-ellipsis-vertical"
                :aria-label="t('admin.moreActions')"
              />
            </UDropdownMenu>
          </div>
        </div>

        <template v-if="isBundleMode">
          <USeparator class="my-4" />

          <!-- Covered Products (productScope) -->
          <div class="space-y-2">
            <span
              class="text-xs font-medium text-muted uppercase tracking-wider"
            >
              {{ t("admin.planDetail.productScope") }}:
            </span>
            <div class="flex flex-wrap items-center gap-2">
              <template
                v-if="
                  Array.isArray(plan.productScope) &&
                  plan.productScope.length > 0
                "
              >
                <template
                  v-for="scopeCode in plan.productScope"
                  :key="scopeCode"
                >
                  <NuxtLink
                    v-if="findProductByCode(scopeCode)"
                    :to="`/admin/products/${findProductByCode(scopeCode)!.id}`"
                    class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-muted/40 hover:bg-muted text-xs font-medium transition-colors"
                  >
                    <UIcon
                      name="i-lucide-package"
                      class="size-3 text-primary"
                    />
                    <span>{{ findProductByCode(scopeCode)!.name }}</span>
                    <span class="text-muted">({{ scopeCode }})</span>
                    <UIcon
                      name="i-lucide-arrow-right"
                      class="size-2.5 text-muted ml-0.5"
                    />
                  </NuxtLink>
                  <UBadge v-else color="neutral" variant="subtle" size="sm">
                    {{ scopeCode }}
                  </UBadge>
                </template>
              </template>
              <span v-else class="text-xs text-muted">
                {{ t("common.noData") }}
              </span>
            </div>
          </div>
        </template>
        <UAlert
          v-else-if="plan.kind === 'addon'"
          color="warning"
          variant="subtle"
          icon="i-lucide-puzzle"
          :description="
            addonRequiredBasePlan
              ? t('admin.planDetail.addonHintSpecific', {
                  plan: `${addonRequiredBasePlan.name} (${addonRequiredBasePlan.code})`,
                })
              : t('admin.planDetail.addonHintAny')
          "
          class="mt-4"
        />
      </UCard>

      <!-- Section: Active Plan Version -->
      <UCard>
        <template #header>
          <div class="flex items-center justify-between gap-4">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <h2 class="font-semibold text-base">
                  {{ t("admin.planDetail.activeVersion") }}
                </h2>
                <UBadge
                  v-if="activeVersion"
                  color="success"
                  variant="subtle"
                  size="sm"
                >
                  v{{ activeVersion.version }}
                </UBadge>
                <UBadge
                  v-if="activeVersion?.creditGrantInterval"
                  color="neutral"
                  variant="outline"
                  size="xs"
                >
                  {{
                    formatInterval(
                      activeVersion.creditGrantInterval,
                      activeVersion.creditGrantIntervalCount,
                    )
                  }}
                </UBadge>
                <NuxtLink
                  v-if="activeVersion"
                  :to="`/admin/accounts?planVersionId=${activeVersion.id}`"
                  class="inline-flex"
                >
                  <UBadge
                    color="neutral"
                    variant="subtle"
                    size="xs"
                    class="inline-flex items-center gap-1 hover:bg-muted transition-colors"
                  >
                    <UIcon name="i-lucide-users" class="size-3" />
                    <span>
                      {{
                        t("admin.planDetail.subscribersCount", {
                          count: getSubscribersCount(activeVersion),
                        })
                      }}
                    </span>
                  </UBadge>
                </NuxtLink>
              </div>
              <p v-if="activeVersion" class="text-xs text-muted mt-0.5">
                {{ t("admin.planDetail.effectiveFrom") }}:
                <AppDateTime :value="String(activeVersion.effectiveFrom)" />
                <template v-if="activeVersion.effectiveTo">
                  · {{ t("admin.planDetail.effectiveTo") }}:
                  <AppDateTime :value="String(activeVersion.effectiveTo)" />
                </template>
              </p>
              <p v-else class="text-xs text-muted mt-0.5">
                {{ t("admin.planDetail.noActiveVersion") }}
              </p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <UButton
                v-if="activeVersion"
                color="neutral"
                variant="outline"
                size="xs"
                icon="i-lucide-eye"
                class="whitespace-nowrap"
                @click="openViewVersionModal(activeVersion)"
              >
                {{ t("admin.planDetail.viewVersion") }}
              </UButton>
              <UDropdownMenu
                v-if="activeVersion"
                :items="activeVersionMenuItems"
                :content="{ align: 'end' }"
              >
                <UButton
                  color="neutral"
                  variant="outline"
                  size="xs"
                  icon="i-lucide-ellipsis-vertical"
                  :aria-label="t('admin.actionsColumn')"
                />
              </UDropdownMenu>
              <UButton
                color="primary"
                size="xs"
                icon="i-lucide-plus"
                class="whitespace-nowrap"
                @click="openCreateVersionModal"
              >
                {{ t("admin.planDetail.addVersion") }}
              </UButton>
            </div>
          </div>
        </template>

        <!-- Bundle: grouped by product -->
        <div
          v-if="activeVersion && isBundleMode"
          class="grid grid-cols-1 lg:grid-cols-2 gap-3"
        >
          <div
            v-for="code in activeVersionProducts"
            :key="code"
            class="rounded-lg border border-default bg-muted/15 p-3.5 space-y-3"
          >
            <div
              class="flex items-center justify-between gap-2 pb-2 border-b border-default/60"
            >
              <NuxtLink
                v-if="findProductByCode(code)"
                :to="`/admin/products/${findProductByCode(code)!.id}`"
                class="inline-flex items-center gap-1.5 text-sm font-semibold hover:text-primary transition-colors"
              >
                <UIcon name="i-lucide-package" class="size-4 text-primary" />
                <span>{{ findProductByCode(code)!.name }}</span>
                <span class="text-xs text-muted font-mono">({{ code }})</span>
              </NuxtLink>
              <span v-else class="text-sm font-semibold font-mono">
                {{ code }}
              </span>
            </div>

            <div class="space-y-2.5 text-xs">
              <!-- Credits -->
              <div class="space-y-1">
                <div class="font-medium text-muted">
                  {{ t("admin.planDetail.creditsSummary") }}
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <UBadge
                    v-if="
                      formatCreditsForProduct(
                        activeVersion.creditGrants,
                        code,
                      ) !== null
                    "
                    color="primary"
                    variant="subtle"
                    size="sm"
                    class="font-mono"
                  >
                    {{
                      formatCreditsForProduct(activeVersion.creditGrants, code)
                    }}
                  </UBadge>
                  <span v-else class="text-muted">{{
                    t("common.noData")
                  }}</span>
                  <UBadge
                    v-if="
                      formatCreditsForProduct(
                        activeVersion.trialCreditGrants,
                        code,
                      ) !== null
                    "
                    color="info"
                    variant="subtle"
                    size="xs"
                    class="font-mono"
                  >
                    {{ t("admin.planDetail.trialCredits") }}:
                    {{
                      formatCreditsForProduct(
                        activeVersion.trialCreditGrants,
                        code,
                      )
                    }}
                  </UBadge>
                </div>
              </div>

              <!-- Entitlements -->
              <div class="space-y-1">
                <div class="font-medium text-muted">
                  {{ t("admin.planDetail.entitlementsSummary") }}
                </div>
                <div
                  v-if="
                    formatEntitlementsForProduct(
                      activeVersion.entitlements,
                      code,
                    ).length > 0
                  "
                  class="flex flex-wrap gap-1.5"
                >
                  <UBadge
                    v-for="item in formatEntitlementsForProduct(
                      activeVersion.entitlements,
                      code,
                    )"
                    :key="item.key"
                    color="neutral"
                    variant="subtle"
                    size="xs"
                    class="font-mono"
                  >
                    {{ item.key }}={{ item.value }}
                  </UBadge>
                </div>
                <div v-else class="text-muted">
                  {{ t("common.noData") }}
                </div>
              </div>

              <!-- Limits -->
              <div class="space-y-1">
                <div class="font-medium text-muted">
                  {{ t("admin.planDetail.limitsSummary") }}
                </div>
                <div
                  v-if="
                    formatLimitRulesForProduct(activeVersion.limits, code)
                      .length > 0
                  "
                  class="flex flex-wrap gap-1.5"
                >
                  <UBadge
                    v-for="(label, idx) in formatLimitRulesForProduct(
                      activeVersion.limits,
                      code,
                    )"
                    :key="idx"
                    color="neutral"
                    variant="subtle"
                    size="xs"
                    class="font-mono"
                  >
                    {{ label }}
                  </UBadge>
                </div>
                <div v-else class="text-muted">
                  {{ t("common.noData") }}
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Product plan: 3-column summary without redundant product prefix -->
        <div
          v-else-if="activeVersion"
          class="grid grid-cols-1 md:grid-cols-3 gap-3"
        >
          <!-- Credit Grants -->
          <div
            class="rounded-lg border border-default bg-muted/15 px-3 py-2.5 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.creditsSummary") }}
            </div>
            <div
              v-if="formatCreditGrants(activeVersion.creditGrants).length > 0"
              class="flex flex-wrap gap-1.5"
            >
              <UBadge
                v-for="item in formatCreditGrants(activeVersion.creditGrants)"
                :key="item.product"
                color="primary"
                variant="subtle"
                size="sm"
                class="font-mono"
              >
                {{ item.credits }}
              </UBadge>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
            <div
              v-if="
                formatCreditGrants(activeVersion.trialCreditGrants).length > 0
              "
              class="pt-1 border-t border-default/60 space-y-1"
            >
              <div class="text-[11px] text-muted">
                {{ t("admin.planDetail.trialCredits") }}
              </div>
              <div class="flex flex-wrap gap-1.5">
                <UBadge
                  v-for="item in formatCreditGrants(
                    activeVersion.trialCreditGrants,
                  )"
                  :key="item.product"
                  color="info"
                  variant="subtle"
                  size="xs"
                  class="font-mono whitespace-nowrap"
                >
                  {{ item.credits }}
                </UBadge>
              </div>
            </div>
          </div>

          <!-- Entitlements -->
          <div
            class="rounded-lg border border-default bg-muted/15 px-3 py-2.5 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.entitlementsSummary") }}
            </div>
            <div
              v-if="formatEntitlements(activeVersion.entitlements).length > 0"
              class="flex flex-wrap gap-1.5"
            >
              <UBadge
                v-for="(item, idx) in formatEntitlements(
                  activeVersion.entitlements,
                )"
                :key="idx"
                color="neutral"
                variant="subtle"
                size="xs"
                class="font-mono"
              >
                {{ item.key }}={{ item.value }}
              </UBadge>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
          </div>

          <!-- Limits -->
          <div
            class="rounded-lg border border-default bg-muted/15 px-3 py-2.5 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.limitsSummary") }}
            </div>
            <div
              v-if="formatLimitRules(activeVersion.limits).length > 0"
              class="flex flex-wrap gap-1.5"
            >
              <UBadge
                v-for="(item, idx) in formatLimitRules(activeVersion.limits)"
                :key="idx"
                color="neutral"
                variant="subtle"
                size="xs"
                class="font-mono"
              >
                {{ item.label }}
              </UBadge>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
          </div>
        </div>
        <div v-else class="text-sm text-muted py-2">
          {{ t("admin.planDetail.noActiveVersionHint") }}
        </div>
      </UCard>

      <!-- Section: Version History (collapsed by default) -->
      <UCard :ui="{ body: isHistoryExpanded ? 'p-0' : 'hidden' }">
        <template #header>
          <button
            type="button"
            class="w-full flex items-center justify-between gap-4 text-left cursor-pointer"
            @click="isHistoryExpanded = !isHistoryExpanded"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <h2 class="font-semibold text-base">
                  {{ t("admin.planDetail.versionHistory") }}
                </h2>
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ planVersions.length }}
                </UBadge>
              </div>
              <p class="text-xs text-muted">
                {{ t("admin.planDetail.versionHistoryDesc") }}
              </p>
            </div>
            <UIcon
              :name="
                isHistoryExpanded
                  ? 'i-lucide-chevron-up'
                  : 'i-lucide-chevron-down'
              "
              class="size-5 text-muted shrink-0"
            />
          </button>
        </template>

        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="bg-muted/40 text-muted font-medium text-xs">
              <tr>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.version") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.effectiveFrom") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.creditGrantInterval") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.creditsSummary") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.entitlementsSummary") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.subscribers") }}
                </th>
                <th class="w-px px-4 py-3 text-right whitespace-nowrap" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="planVersions.length === 0">
                <td
                  colspan="7"
                  class="px-4 py-8 text-center text-muted text-sm"
                >
                  {{ t("admin.planDetail.noVersions") }}
                </td>
              </tr>
              <tr
                v-for="pv in planVersions"
                :key="pv.id"
                class="hover:bg-muted/20 transition-colors"
              >
                <td class="px-4 py-3 whitespace-nowrap">
                  <div class="flex items-center gap-2">
                    <button
                      type="button"
                      class="font-mono font-bold text-xs hover:text-primary hover:underline"
                      @click="openViewVersionModal(pv)"
                    >
                      v{{ pv.version }}
                    </button>
                    <UBadge
                      :color="getStatusBadgeColor(getVersionStatus(pv))"
                      variant="subtle"
                      size="xs"
                    >
                      {{
                        t(
                          localeKeyFor(
                            planVersionStatuses,
                            getVersionStatus(pv),
                          ),
                        )
                      }}
                    </UBadge>
                  </div>
                </td>
                <td class="px-4 py-3 text-xs whitespace-nowrap">
                  <AppDateTime
                    v-if="pv.effectiveFrom"
                    :value="String(pv.effectiveFrom)"
                  />
                  <span v-else class="text-muted">—</span>
                </td>
                <td class="px-4 py-3 text-xs text-muted whitespace-nowrap">
                  {{
                    formatInterval(
                      pv.creditGrantInterval,
                      pv.creditGrantIntervalCount,
                    )
                  }}
                </td>
                <td class="px-4 py-3">
                  <div
                    v-if="formatCreditGrants(pv.creditGrants).length > 0"
                    class="flex flex-wrap gap-1"
                  >
                    <UBadge
                      v-for="item in formatCreditGrants(pv.creditGrants)"
                      :key="item.product"
                      color="primary"
                      variant="subtle"
                      size="xs"
                      class="font-mono whitespace-nowrap"
                    >
                      {{ item.product }}: {{ item.credits }}
                    </UBadge>
                  </div>
                  <span v-else class="text-xs text-muted">—</span>
                </td>
                <td class="px-4 py-3">
                  <div
                    v-if="formatEntitlements(pv.entitlements).length > 0"
                    class="flex flex-wrap items-center gap-1"
                  >
                    <UBadge
                      v-for="(item, idx) in formatEntitlements(
                        pv.entitlements,
                      ).slice(0, 2)"
                      :key="idx"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="font-mono whitespace-nowrap"
                    >
                      {{ item.key }}={{ item.value }}
                    </UBadge>
                    <button
                      v-if="formatEntitlements(pv.entitlements).length > 2"
                      type="button"
                      class="inline-flex"
                      @click="openViewVersionModal(pv)"
                    >
                      <UBadge
                        color="neutral"
                        variant="outline"
                        size="xs"
                        class="font-mono"
                      >
                        +{{ formatEntitlements(pv.entitlements).length - 2 }}
                      </UBadge>
                    </button>
                  </div>
                  <span v-else class="text-xs text-muted">—</span>
                </td>
                <td class="px-4 py-3 whitespace-nowrap">
                  <NuxtLink
                    v-if="getSubscribersCount(pv) > 0"
                    :to="`/admin/accounts?planVersionId=${pv.id}`"
                    class="inline-flex"
                  >
                    <UBadge
                      color="primary"
                      variant="subtle"
                      size="xs"
                      class="inline-flex items-center gap-1 hover:opacity-80 transition-opacity"
                    >
                      <UIcon name="i-lucide-users" class="size-3" />
                      <span>{{ getSubscribersCount(pv) }}</span>
                    </UBadge>
                  </NuxtLink>
                  <span v-else class="text-xs text-muted">0</span>
                </td>
                <td class="px-4 py-3 text-right whitespace-nowrap">
                  <div class="flex items-center justify-end gap-1.5">
                    <UButton
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-eye"
                      :title="t('admin.planDetail.viewVersion')"
                      @click="openViewVersionModal(pv)"
                    />
                    <UButton
                      v-if="!pv.publishedAt"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-pencil"
                      :title="t('common.edit')"
                      @click="openEditVersionModal(pv)"
                    />
                    <UButton
                      v-if="!pv.publishedAt"
                      color="primary"
                      variant="subtle"
                      size="xs"
                      icon="i-lucide-check-circle"
                      :loading="isPublishingId === pv.id"
                      @click="openPublishVersionConfirm(pv)"
                    >
                      {{ t("admin.routes.publishNow") }}
                    </UButton>
                    <UButton
                      v-if="!pv.publishedAt"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-calendar-clock"
                      :title="t('admin.planDetail.schedulePublish')"
                      @click="openSchedulePublishModal(pv)"
                    />
                    <UButton
                      v-if="pv.publishedAt"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-copy-plus"
                      :title="t('admin.routes.cloneVersion')"
                      @click="openCloneVersionModal(pv)"
                    />
                    <UButton
                      v-if="
                        (getVersionStatus(pv) === 'active' ||
                          getVersionStatus(pv) === 'scheduled') &&
                        !pv.effectiveTo
                      "
                      color="warning"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-calendar-x"
                      :title="t('admin.planDetail.endVersion')"
                      @click="openEndVersionModal(pv)"
                    />
                    <UButton
                      v-if="
                        getVersionStatus(pv) === 'active' ||
                        getVersionStatus(pv) === 'scheduled'
                      "
                      color="error"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-ban"
                      :loading="isRevokingId === pv.id"
                      :title="t('admin.planDetail.revokeVersion')"
                      @click="openRevokeConfirm(pv)"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <!-- Section: Offers -->
      <UCard :ui="{ body: 'p-0' }">
        <template #header>
          <div class="flex items-center justify-between gap-4">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <h2 class="font-semibold text-base">
                  {{ t("admin.planDetail.offers") }}
                </h2>
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ planOffers.length }}
                </UBadge>
              </div>
              <p class="text-xs text-muted">
                {{ t("admin.planDetail.offersDesc") }}
              </p>
            </div>
            <UButton
              color="primary"
              size="xs"
              icon="i-lucide-plus"
              :disabled="offerVersionOptions.length === 0"
              class="whitespace-nowrap shrink-0"
              @click="openCreateOfferModal"
            >
              {{ t("admin.planDetail.addOffer") }}
            </UButton>
          </div>
        </template>

        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="bg-muted/40 text-muted font-medium text-xs">
              <tr>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.offerPlanVersion") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.offerSource") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.offerInterval") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.offerPrice") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.offerRegion") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.offerTrialDays") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.offerExternalId") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.status") }}
                </th>
                <th class="w-px px-4 py-3 text-right whitespace-nowrap" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="planOffers.length === 0">
                <td
                  colspan="9"
                  class="px-4 py-8 text-center text-muted text-sm"
                >
                  {{ t("admin.planDetail.noOffers") }}
                </td>
              </tr>
              <tr
                v-for="offer in planOffers"
                :key="offer.id"
                class="hover:bg-muted/20 transition-colors"
              >
                <td
                  class="px-4 py-3 font-mono font-bold text-xs whitespace-nowrap"
                >
                  v{{
                    versionById.get(String(offer.planVersionId))?.version ?? "?"
                  }}
                </td>
                <td class="px-4 py-3 text-xs whitespace-nowrap">
                  <UBadge color="neutral" variant="outline" size="xs">
                    {{ offer.source }}
                  </UBadge>
                </td>
                <td class="px-4 py-3 text-xs whitespace-nowrap">
                  {{ formatInterval(offer.interval, offer.intervalCount) }}
                </td>
                <td class="px-4 py-3 font-mono text-xs whitespace-nowrap">
                  {{ formatOfferAmount(offer.amountMicros, offer.currency) }}
                </td>
                <td class="px-4 py-3 text-xs text-muted whitespace-nowrap">
                  <UBadge
                    v-if="offer.region"
                    color="neutral"
                    variant="subtle"
                    size="xs"
                    class="font-mono"
                  >
                    {{ offer.region }}
                  </UBadge>
                  <span v-else>{{
                    t("admin.planDetail.offerRegionGlobalShort")
                  }}</span>
                </td>
                <td class="px-4 py-3 text-xs text-muted whitespace-nowrap">
                  {{ offer.trialDays || "—" }}
                </td>
                <td
                  class="px-4 py-3 font-mono text-xs text-muted whitespace-nowrap"
                >
                  {{ offer.externalPriceId || "—" }}
                </td>
                <td class="px-4 py-3 whitespace-nowrap">
                  <UBadge
                    :color="offer.isActive ? 'success' : 'neutral'"
                    variant="subtle"
                    size="xs"
                  >
                    {{
                      offer.isActive
                        ? t("admin.enums.active")
                        : t("admin.enums.disabled")
                    }}
                  </UBadge>
                </td>
                <td class="px-4 py-3 text-right whitespace-nowrap">
                  <div class="flex items-center justify-end gap-1.5">
                    <UTooltip
                      :text="
                        offer.isActive
                          ? t('admin.planDetail.offerPauseTooltip')
                          : t('admin.planDetail.offerResumeTooltip')
                      "
                    >
                      <UButton
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        :icon="
                          offer.isActive ? 'i-lucide-pause' : 'i-lucide-play'
                        "
                        @click="onToggleOfferActive(offer)"
                      />
                    </UTooltip>
                    <UTooltip
                      v-if="isOfferDraft(offer)"
                      :text="t('admin.planDetail.offerEditTooltip')"
                    >
                      <UButton
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        icon="i-lucide-pencil"
                        @click="openEditOfferModal(offer)"
                      />
                    </UTooltip>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <!-- Create / Edit Offer Modal -->
      <AppModal
        v-model:open="isOfferModalOpen"
        :title="
          editingOfferId
            ? t('admin.planDetail.editOffer')
            : t('admin.planDetail.addOffer')
        "
        size="md"
      >
        <form class="space-y-4" @submit.prevent="onSaveOffer">
          <UFormField
            :label="t('admin.planDetail.offerPlanVersion')"
            :description="t('admin.planDetail.offerPlanVersionHint')"
            :required="!editingOfferId"
          >
            <USelect
              v-model="offerForm.planVersionId"
              :items="offerVersionOptions"
              value-key="value"
              label-key="label"
              :disabled="Boolean(editingOfferId)"
              class="w-full"
            />
          </UFormField>

          <div class="grid grid-cols-2 gap-3">
            <UFormField
              :label="t('admin.planDetail.offerSource')"
              :required="!editingOfferId"
            >
              <USelect
                v-model="offerForm.source"
                :items="paymentSourceOptions"
                value-key="value"
                label-key="label"
                class="w-full"
              />
            </UFormField>
            <UFormField
              :label="t('admin.planDetail.offerInterval')"
              :required="!editingOfferId"
            >
              <USelect
                v-model="offerForm.interval"
                :items="offerIntervalOptions"
                value-key="value"
                label-key="label"
                class="w-full"
              />
            </UFormField>
          </div>

          <div class="grid grid-cols-3 gap-3">
            <UFormField
              :label="t('admin.planDetail.offerPrice')"
              :required="!editingOfferId"
            >
              <AppNumberInput
                v-model="offerForm.amountUsd"
                :min="0"
                :step="0.01"
              />
            </UFormField>
            <UFormField
              :label="t('admin.planDetail.offerCurrency')"
              :required="!editingOfferId"
            >
              <UInput
                v-model="offerForm.currency"
                maxlength="3"
                class="w-full font-mono uppercase"
              />
            </UFormField>
            <UFormField :label="t('admin.planDetail.offerTrialDays')">
              <AppNumberInput
                v-model="offerForm.trialDays"
                :min="0"
                :max="365"
                :step="1"
              />
            </UFormField>
          </div>

          <div
            class="grid gap-3"
            :class="
              offerForm.source === 'manual' ? 'grid-cols-1' : 'grid-cols-2'
            "
          >
            <UFormField :label="t('admin.planDetail.offerRegion')">
              <USelectMenu
                v-model="offerForm.region"
                :items="offerRegionOptions"
                value-key="value"
                label-key="label"
                class="w-full"
              />
            </UFormField>
            <UFormField
              v-if="offerForm.source !== 'manual'"
              :label="t('admin.planDetail.offerExternalId')"
              :description="offerExternalIdMeta.hint"
            >
              <UInput
                v-model="offerForm.externalPriceId"
                :placeholder="offerExternalIdMeta.placeholder"
                class="w-full font-mono"
              />
            </UFormField>
          </div>

          <UAlert
            v-if="offerFormError"
            color="error"
            variant="subtle"
            :title="offerFormError"
            icon="i-lucide-alert-circle"
          />

          <div
            class="flex items-center gap-2 pt-2"
            :class="editingOfferId ? 'justify-between' : 'justify-end'"
          >
            <UButton
              v-if="editingOfferId"
              type="button"
              color="error"
              variant="ghost"
              icon="i-lucide-trash-2"
              :disabled="isOfferSubmitting"
              @click="
                isOfferModalOpen = false;
                openDeleteOfferConfirm({ id: editingOfferId });
              "
            >
              {{ t("common.delete") }}
            </UButton>
            <div class="flex items-center gap-2">
              <UButton
                type="button"
                color="neutral"
                variant="outline"
                :disabled="isOfferSubmitting"
                @click="isOfferModalOpen = false"
              >
                {{ t("common.cancel") }}
              </UButton>
              <UButton
                type="submit"
                color="primary"
                :loading="isOfferSubmitting"
              >
                {{ editingOfferId ? t("common.save") : t("common.create") }}
              </UButton>
            </div>
          </div>
        </form>
      </AppModal>

      <!-- View Plan Version Modal -->
      <AppModal
        v-model:open="isViewVersionOpen"
        :title="
          t('admin.planDetail.viewVersionTitle', {
            version: viewVersion?.version ?? '',
          })
        "
        size="lg"
      >
        <div v-if="viewVersion" class="space-y-4">
          <div class="flex flex-wrap items-center gap-2">
            <UBadge
              :color="getStatusBadgeColor(getVersionStatus(viewVersion))"
              variant="subtle"
              size="sm"
            >
              {{
                t(
                  localeKeyFor(
                    planVersionStatuses,
                    getVersionStatus(viewVersion),
                  ),
                )
              }}
            </UBadge>
            <UBadge color="neutral" variant="outline" size="sm">
              {{
                formatInterval(
                  viewVersion.creditGrantInterval,
                  viewVersion.creditGrantIntervalCount,
                )
              }}
            </UBadge>
            <NuxtLink
              :to="`/admin/accounts?planVersionId=${viewVersion.id}`"
              class="inline-flex"
              @click="isViewVersionOpen = false"
            >
              <UBadge
                color="primary"
                variant="subtle"
                size="sm"
                class="inline-flex items-center gap-1 hover:opacity-80 transition-opacity"
              >
                <UIcon name="i-lucide-users" class="size-3.5" />
                <span>
                  {{
                    t("admin.planDetail.subscribersCount", {
                      count: getSubscribersCount(viewVersion),
                    })
                  }}
                </span>
              </UBadge>
            </NuxtLink>
            <span class="text-xs text-muted font-mono ml-auto">
              ID: <AppCopyValue :value="String(viewVersion.id)" />
            </span>
          </div>

          <div
            class="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-default bg-muted/10 p-3 text-xs"
          >
            <div>
              <span class="text-muted"
                >{{ t("admin.planDetail.effectiveFrom") }}:</span
              >
              <div class="font-medium mt-0.5">
                <AppDateTime
                  v-if="viewVersion.effectiveFrom"
                  :value="String(viewVersion.effectiveFrom)"
                />
                <span v-else>—</span>
              </div>
            </div>
            <div v-if="viewVersion.publishedAt">
              <span class="text-muted"
                >{{ t("admin.planDetail.publishedAt") }}:</span
              >
              <div class="font-medium mt-0.5">
                <AppDateTime :value="String(viewVersion.publishedAt)" />
              </div>
            </div>
            <div v-if="viewVersion.effectiveTo">
              <span class="text-muted"
                >{{ t("admin.planDetail.effectiveTo") }}:</span
              >
              <div class="font-medium mt-0.5">
                <AppDateTime :value="String(viewVersion.effectiveTo)" />
              </div>
            </div>
            <div v-if="viewVersion.revokedAt">
              <span class="text-muted"
                >{{ t("admin.planDetail.revokedAt") }}:</span
              >
              <div class="font-medium text-error mt-0.5">
                <AppDateTime :value="String(viewVersion.revokedAt)" />
              </div>
            </div>
            <div v-if="plan.kind === 'addon'" class="sm:col-span-2">
              <span class="text-muted"
                >{{ t("admin.planDetail.requiresBasePlan") }}:</span
              >
              <div class="font-medium mt-0.5">
                {{
                  findPlanById(viewVersion.requiresBasePlanId)
                    ? `${findPlanById(viewVersion.requiresBasePlanId)!.name} (${findPlanById(viewVersion.requiresBasePlanId)!.code})`
                    : t("admin.planDetail.anyBasePlan")
                }}
              </div>
            </div>
          </div>

          <!-- Credits & Trial -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="rounded-lg border border-default p-3 space-y-1.5">
              <div class="text-xs font-medium text-muted">
                {{ t("admin.planDetail.creditsPerPeriod") }}
              </div>
              <div
                v-if="formatCreditGrants(viewVersion.creditGrants).length > 0"
                class="flex flex-wrap gap-1.5"
              >
                <UBadge
                  v-for="item in formatCreditGrants(viewVersion.creditGrants)"
                  :key="item.product"
                  color="primary"
                  variant="subtle"
                  size="sm"
                  class="font-mono whitespace-nowrap"
                >
                  {{ item.product }}: {{ item.credits }}
                </UBadge>
              </div>
              <div v-else class="text-xs text-muted">
                {{ t("common.noData") }}
              </div>
            </div>

            <div class="rounded-lg border border-default p-3 space-y-1.5">
              <div class="text-xs font-medium text-muted">
                {{ t("admin.planDetail.trialCredits") }}
              </div>
              <div
                v-if="
                  formatCreditGrants(viewVersion.trialCreditGrants).length > 0
                "
                class="flex flex-wrap gap-1.5"
              >
                <UBadge
                  v-for="item in formatCreditGrants(
                    viewVersion.trialCreditGrants,
                  )"
                  :key="item.product"
                  color="info"
                  variant="subtle"
                  size="sm"
                  class="font-mono whitespace-nowrap"
                >
                  {{ item.product }}: {{ item.credits }}
                </UBadge>
              </div>
              <div v-else class="text-xs text-muted">
                {{ t("common.noData") }}
              </div>
            </div>
          </div>

          <!-- Entitlements -->
          <div
            v-if="plan.kind !== 'addon'"
            class="rounded-lg border border-default p-3 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.entitlementsSummary") }}
            </div>
            <div
              v-if="formatEntitlements(viewVersion.entitlements).length > 0"
              class="flex flex-wrap gap-1.5"
            >
              <UBadge
                v-for="(item, idx) in formatEntitlements(
                  viewVersion.entitlements,
                )"
                :key="idx"
                color="neutral"
                variant="subtle"
                size="xs"
                class="font-mono whitespace-nowrap"
              >
                {{ item.product }}.{{ item.key }}={{ item.value }}
              </UBadge>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
          </div>

          <!-- Limits -->
          <div
            v-if="plan.kind !== 'addon'"
            class="rounded-lg border border-default p-3 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.limitsSummary") }}
            </div>
            <div
              v-if="formatLimitRules(viewVersion.limits).length > 0"
              class="flex flex-wrap gap-1.5"
            >
              <UBadge
                v-for="(item, idx) in formatLimitRules(viewVersion.limits)"
                :key="idx"
                color="neutral"
                variant="subtle"
                size="xs"
                class="font-mono whitespace-nowrap"
              >
                {{ item.product }} · {{ item.label }}
              </UBadge>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
          </div>
        </div>

        <template #footer>
          <div class="flex items-center justify-between gap-2 w-full">
            <div>
              <UButton
                v-if="viewVersion?.publishedAt && !viewVersion.revokedAt"
                color="error"
                variant="ghost"
                icon="i-lucide-ban"
                @click="
                  isViewVersionOpen = false;
                  openRevokeConfirm(viewVersion);
                "
              >
                {{ t("admin.planDetail.revokeVersion") }}
              </UButton>
            </div>
            <div class="flex items-center gap-2">
              <UButton
                v-if="viewVersion && !viewVersion.publishedAt"
                color="neutral"
                variant="outline"
                icon="i-lucide-pencil"
                @click="
                  isViewVersionOpen = false;
                  openEditVersionModal(viewVersion);
                "
              >
                {{ t("common.edit") }}
              </UButton>
              <UButton
                v-if="viewVersion?.publishedAt"
                color="neutral"
                variant="outline"
                icon="i-lucide-copy-plus"
                @click="
                  isViewVersionOpen = false;
                  openCloneVersionModal(viewVersion);
                "
              >
                {{ t("admin.routes.cloneVersion") }}
              </UButton>
              <UButton color="primary" @click="isViewVersionOpen = false">
                {{ t("common.close") }}
              </UButton>
            </div>
          </div>
        </template>
      </AppModal>

      <!-- Revoke Version Confirmation Modal -->
      <AppConfirmModal
        v-model:open="isRevokeConfirmOpen"
        :title="
          t('admin.planDetail.revokeVersionTitle', {
            version: revokeTargetVersion?.version ?? '',
          })
        "
        :description="
          getSubscribersCount(revokeTargetVersion) > 0
            ? t('admin.planDetail.revokeVersionConfirmWithSubscribers', {
                count: getSubscribersCount(revokeTargetVersion),
              })
            : t('admin.planDetail.revokeVersionConfirm')
        "
        :confirm-label="t('admin.planDetail.revokeVersion')"
        confirm-color="error"
        :loading="Boolean(isRevokingId)"
        @confirm="confirmRevokeVersion"
      />

      <!-- Schedule Publish Modal -->
      <AppModal
        v-model:open="isSchedulePublishOpen"
        :title="
          t('admin.planDetail.schedulePublishTitle', {
            version: schedulePublishVersion?.version ?? '',
          })
        "
        size="sm"
      >
        <form
          id="schedule-publish-form"
          class="space-y-4"
          @submit.prevent="onSchedulePublishSubmit"
        >
          <UFormField :label="t('admin.fields.effectiveFrom')">
            <AppDateTimeInput v-model="scheduleEffectiveFrom" />
          </UFormField>
          <UAlert
            v-if="scheduleError"
            color="error"
            variant="subtle"
            :title="scheduleError"
            icon="i-lucide-alert-circle"
          />
        </form>
        <template #footer>
          <div class="flex items-center justify-end gap-2 w-full">
            <UButton
              type="button"
              color="neutral"
              variant="outline"
              :disabled="isScheduleSubmitting"
              @click="isSchedulePublishOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              type="submit"
              form="schedule-publish-form"
              color="primary"
              :loading="isScheduleSubmitting"
            >
              {{ t("admin.planDetail.schedulePublish") }}
            </UButton>
          </div>
        </template>
      </AppModal>

      <!-- End Version Sales Modal -->
      <AppModal
        v-model:open="isEndVersionOpen"
        :title="
          t('admin.planDetail.endVersionTitle', {
            version: endVersionTarget?.version ?? '',
          })
        "
        size="sm"
      >
        <form
          id="end-version-form"
          class="space-y-4"
          @submit.prevent="onEndVersionSubmit"
        >
          <p class="text-xs text-muted">
            {{ t("admin.planDetail.endVersionDesc") }}
          </p>
          <UFormField :label="t('admin.fields.effectiveTo')">
            <AppDateTimeInput v-model="endEffectiveTo" />
          </UFormField>
          <UAlert
            v-if="endError"
            color="error"
            variant="subtle"
            :title="endError"
            icon="i-lucide-alert-circle"
          />
        </form>
        <template #footer>
          <div class="flex items-center justify-end gap-2 w-full">
            <UButton
              type="button"
              color="neutral"
              variant="outline"
              :disabled="isEndSubmitting"
              @click="isEndVersionOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              type="submit"
              form="end-version-form"
              color="warning"
              :loading="isEndSubmitting"
            >
              {{ t("admin.planDetail.endVersion") }}
            </UButton>
          </div>
        </template>
      </AppModal>

      <!-- Create / Edit Plan Version Modal -->
      <AdminPlanVersionModal
        v-model:open="isVersionModalOpen"
        :plan-id="plan.id"
        :plan-kind="plan.kind"
        :product-scope="
          Array.isArray(plan.productScope) ? plan.productScope : []
        "
        :next-version="nextPlanVersion"
        :edit-version-id="editVersionId"
        :edit-version-number="editVersionNumber"
        :initial-data="versionInitialData"
        @success="admin.load()"
      />

      <!-- Edit Plan Modal -->
      <AdminEntityModal
        v-model:open="isEditModalOpen"
        action="plan"
        mode="edit"
        :initial-data="plan"
        :locked-fields="editModalLockedFields"
        :scope="editModalScope"
        :disabled-fields="hasPublishedVersions ? ['kind', 'productScope'] : []"
        :disabled-field-hints="{
          kind: t('admin.planDetail.publishedFieldsLocked'),
          productScope: t(
            isBundleMode
              ? 'admin.planDetail.publishedBundleScopeLocked'
              : 'admin.planDetail.publishedFieldsLocked',
          ),
        }"
      />

      <UCard class="ring-error/40">
        <template #header>
          <h2 class="font-semibold text-error">
            {{ t("admin.planDetail.dangerZone") }}
          </h2>
        </template>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-sm text-muted">
            {{ t("admin.planDetail.deleteHint") }}
          </p>
          <UButton
            color="error"
            variant="soft"
            size="sm"
            icon="i-lucide-trash-2"
            @click="isDeleteConfirmOpen = true"
          >
            {{ t("common.delete") }}
          </UButton>
        </div>
      </UCard>

      <!-- Delete Confirmation Modal -->
      <AppConfirmModal
        v-model:open="isDeleteConfirmOpen"
        :title="t('admin.planDetail.deleteTitle')"
        :description="t('admin.planDetail.deleteConfirm', { name: plan.name })"
        :confirm-text="t('common.delete')"
        color="error"
        :loading="isDeleting"
        @confirm="confirmDelete"
      />

      <!-- Delete Offer Confirmation Modal -->
      <AppConfirmModal
        v-model:open="isDeleteOfferConfirmOpen"
        :title="t('admin.planDetail.deleteOfferTitle')"
        :description="
          t('admin.planDetail.deleteOfferConfirm', {
            code: pendingDeleteOffer?.code ?? '',
          })
        "
        :confirm-text="t('common.delete')"
        color="error"
        :loading="isDeletingOffer"
        @confirm="confirmDeleteOffer"
      />

      <!-- Delete Version Confirmation Modal -->
      <AppConfirmModal
        v-model:open="isDeleteVersionConfirmOpen"
        :title="t('admin.planDetail.deleteVersionTitle')"
        :description="
          t('admin.planDetail.deleteVersionConfirm', {
            version: pendingDeleteVersion?.version ?? '',
          })
        "
        :confirm-text="t('common.delete')"
        color="error"
        :loading="isDeletingVersion"
        @confirm="confirmDeleteVersion"
      />

      <!-- Publish Version Confirmation Modal -->
      <AppConfirmModal
        v-model:open="isPublishVersionConfirmOpen"
        :title="t('admin.planDetail.publishVersionTitle')"
        :description="
          t('admin.planDetail.publishVersionConfirm', {
            version: pendingPublishVersion?.version ?? '',
          })
        "
        :confirm-text="t('admin.routes.publishNow')"
        color="primary"
        :loading="isPublishingId === pendingPublishVersion?.id"
        @confirm="confirmPublishVersion"
      />
    </div>
  </div>
</template>
