const KNOWN_KINDS = new Set([
  "accrual",
  "purchase",
  "grant",
  "commit",
  "expiry",
  "refund",
  "revoke",
  "adjustment",
]);

const KNOWN_BUCKET_KINDS = new Set([
  "plan",
  "pack",
  "promo",
  "referral",
  "compensation",
  "trial",
]);

/** Localized label for an operation kind; unknown kinds fall back to the raw code. */
export function operationKindLabel(kind: string): string {
  const { $i18n } = useNuxtApp();
  return KNOWN_KINDS.has(kind) ? $i18n.t(`operations.kinds.${kind}`) : kind;
}

/** Localized label for a credit bucket kind; unknown kinds fall back to the raw code. */
export function bucketKindLabel(kind: string): string {
  const { $i18n } = useNuxtApp();
  return KNOWN_BUCKET_KINDS.has(kind)
    ? $i18n.t(`wallet.bucketKinds.${kind}`)
    : kind;
}
