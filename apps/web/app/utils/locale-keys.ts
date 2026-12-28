export function localeKey<const Key extends string>(key: Key): Key {
  return key;
}

export function defineLocaleKeys<const Keys extends Record<string, string>>(
  keys: Keys,
): Keys {
  return keys;
}

export function lookupLocaleKey(
  keys: Record<string, string>,
  value: unknown,
): string | undefined {
  return typeof value === "string" && Object.hasOwn(keys, value)
    ? keys[value]
    : undefined;
}

export function localeKeyFor(
  keys: Record<string, string>,
  value: unknown,
): string {
  return lookupLocaleKey(keys, value) ?? localeKey("common.unknown");
}
