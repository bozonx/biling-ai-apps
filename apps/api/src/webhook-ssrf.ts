import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export type WebhookUrlErrorCode =
  "INVALID_WEBHOOK_URL" | "WEBHOOK_DESTINATION_BLOCKED";

export class WebhookUrlError extends Error {
  constructor(readonly code: WebhookUrlErrorCode) {
    super(code);
    this.name = "WebhookUrlError";
  }
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_IPV4_CIDRS: Array<[number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8
  [0x0a000000, 8], // 10.0.0.0/8
  [0x64400000, 10], // 100.64.0.0/10
  [0x7f000000, 8], // 127.0.0.0/8
  [0xa9fe0000, 16], // 169.254.0.0/16
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0000000, 24], // 192.0.0.0/24
  [0xc0000200, 24], // 192.0.2.0/24
  [0xc0a80000, 16], // 192.168.0.0/16
  [0xc6120000, 15], // 198.18.0.0/15
  [0xc6336400, 24], // 198.51.100.0/24
  [0xcb007100, 24], // 203.0.113.0/24
  [0xe0000000, 4], // 224.0.0.0/4
  [0xf0000000, 4], // 240.0.0.0/4
];

function parseIpv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number.parseInt(part, 10);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function isBlockedIpv4(ip: string): boolean {
  const addr = parseIpv4(ip);
  if (addr === null) return true;
  for (const [network, prefix] of BLOCKED_IPV4_CIDRS) {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    if ((addr & mask) >>> 0 === network) {
      return true;
    }
  }
  return false;
}

function expandIpv6(ip: string): string[] | null {
  const clean = ip.toLowerCase().split("%")[0] ?? "";
  if (!clean) return null;
  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right =
    halves.length === 2 && halves[1]
      ? halves[1].split(":").filter(Boolean)
      : [];

  const convertTail = (parts: string[]): string[] | null => {
    const out: string[] = [];
    for (const part of parts) {
      if (part.includes(".")) {
        const ipv4 = parseIpv4(part);
        if (ipv4 === null) return null;
        out.push(((ipv4 >>> 16) & 0xffff).toString(16));
        out.push((ipv4 & 0xffff).toString(16));
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(part);
      }
    }
    return out;
  };

  const leftExpanded = convertTail(left);
  const rightExpanded = convertTail(right);
  if (!leftExpanded || !rightExpanded) return null;

  if (halves.length === 1) {
    return leftExpanded.length === 8 ? leftExpanded : null;
  }
  const missing = 8 - leftExpanded.length - rightExpanded.length;
  if (missing < 1) return null;
  return [
    ...leftExpanded,
    ...Array.from({ length: missing }, () => "0"),
    ...rightExpanded,
  ];
}

function isBlockedIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;
  const nums = groups.map((g) => Number.parseInt(g, 16));

  // Unspecified :: or loopback ::1
  if (
    nums.slice(0, 7).every((n) => n === 0) &&
    (nums[7] === 0 || nums[7] === 1)
  ) {
    return true;
  }

  // IPv4-mapped ::ffff:0:0/96
  if (
    nums[0] === 0 &&
    nums[1] === 0 &&
    nums[2] === 0 &&
    nums[3] === 0 &&
    nums[4] === 0 &&
    nums[5] === 0xffff
  ) {
    const mapped = `${(nums[6]! >>> 8) & 0xff}.${nums[6]! & 0xff}.${(nums[7]! >>> 8) & 0xff}.${nums[7]! & 0xff}`;
    return isBlockedIpv4(mapped);
  }

  const first = nums[0]!;
  // Unique local fc00::/7
  if ((first & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10
  if ((first & 0xffc0) === 0xfe80) return true;
  // Multicast ff00::/8
  if ((first & 0xff00) === 0xff00) return true;
  // Documentation 2001:db8::/32
  if (first === 0x2001 && nums[1] === 0x0db8) return true;

  return false;
}

export function isInsecureLocalWebhookAllowed(): boolean {
  return process.env.WEBHOOK_ALLOW_INSECURE_LOCAL === "true";
}

export function isBlockedIp(ip: string): boolean {
  const normalized = ip.replace(/^\[|\]$/g, "");
  const version = isIP(normalized);
  if (version === 4) return isBlockedIpv4(normalized);
  if (version === 6) return isBlockedIpv6(normalized);
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  );
}

export function validateWebhookUrl(rawUrl: string): URL {
  if (
    typeof rawUrl !== "string" ||
    rawUrl.length === 0 ||
    rawUrl.length > 500
  ) {
    throw new WebhookUrlError("INVALID_WEBHOOK_URL");
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new WebhookUrlError("INVALID_WEBHOOK_URL");
  }
  if (url.username || url.password) {
    throw new WebhookUrlError("INVALID_WEBHOOK_URL");
  }
  const allowInsecure = isInsecureLocalWebhookAllowed();
  if (
    url.protocol !== "https:" &&
    !(allowInsecure && url.protocol === "http:")
  ) {
    throw new WebhookUrlError("INVALID_WEBHOOK_URL");
  }
  if (!allowInsecure) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!host || isBlockedHostname(host)) {
      throw new WebhookUrlError("INVALID_WEBHOOK_URL");
    }
    if (isIP(host) !== 0 && isBlockedIp(host)) {
      throw new WebhookUrlError("INVALID_WEBHOOK_URL");
    }
  }
  return url;
}

export async function assertSafeWebhookDestination(
  rawUrl: string,
  lookupFn: DnsLookupFn = (hostname, options) => dnsLookup(hostname, options),
): Promise<URL> {
  const url = validateWebhookUrl(rawUrl);
  if (isInsecureLocalWebhookAllowed()) {
    return url;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) {
    if (isBlockedIp(host)) {
      throw new WebhookUrlError("WEBHOOK_DESTINATION_BLOCKED");
    }
    return url;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookupFn(host, { all: true, verbatim: true });
  } catch {
    throw new WebhookUrlError("WEBHOOK_DESTINATION_BLOCKED");
  }
  if (!addresses.length) {
    throw new WebhookUrlError("WEBHOOK_DESTINATION_BLOCKED");
  }
  for (const entry of addresses) {
    if (isBlockedIp(entry.address)) {
      throw new WebhookUrlError("WEBHOOK_DESTINATION_BLOCKED");
    }
  }
  return url;
}
