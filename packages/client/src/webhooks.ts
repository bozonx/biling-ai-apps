import { createHmac, timingSafeEqual } from "node:crypto";
import {
  WEBHOOK_SIGNATURE_HEADERS,
  webhookEnvelopeSchema,
  type WebhookEnvelope,
} from "@billing/contracts";

export type WebhookVerificationErrorCode =
  | "MISSING_HEADERS"
  | "INVALID_TIMESTAMP"
  | "TIMESTAMP_OUT_OF_TOLERANCE"
  | "INVALID_SIGNATURE"
  | "INVALID_PAYLOAD";

export class WebhookVerificationError extends Error {
  constructor(readonly code: WebhookVerificationErrorCode) {
    super(code);
    this.name = "WebhookVerificationError";
  }
}

export function signWebhookPayload(input: {
  id: string;
  timestamp: number | string;
  payload: string;
  secrets: string | string[];
}): string {
  const secretList = (
    Array.isArray(input.secrets) ? input.secrets : [input.secrets]
  ).filter((value) => value.length > 0);
  if (secretList.length === 0) {
    throw new Error("At least one webhook signing secret is required");
  }
  const signedContent = `${input.id}.${String(input.timestamp)}.${input.payload}`;
  return secretList
    .map(
      (secret) =>
        `v1,${createHmac("sha256", secret).update(signedContent, "utf8").digest("base64")}`,
    )
    .join(" ");
}

function getHeader(
  headers: Headers | Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  if (headers instanceof Headers) {
    return headers.get(name) ?? undefined;
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    if (Array.isArray(value)) return value[0];
    return value;
  }
  return undefined;
}

export function verifyWebhookSignature(input: {
  payload: string | Buffer;
  headers: Headers | Record<string, string | string[] | undefined>;
  secret: string | string[];
  toleranceSec?: number;
  nowSec?: number;
}): WebhookEnvelope {
  const webhookId = getHeader(input.headers, WEBHOOK_SIGNATURE_HEADERS.id);
  const webhookTimestamp = getHeader(
    input.headers,
    WEBHOOK_SIGNATURE_HEADERS.timestamp,
  );
  const webhookSignature = getHeader(
    input.headers,
    WEBHOOK_SIGNATURE_HEADERS.signature,
  );

  if (!webhookId || !webhookTimestamp || !webhookSignature) {
    throw new WebhookVerificationError("MISSING_HEADERS");
  }

  if (!/^\d+$/.test(webhookTimestamp.trim())) {
    throw new WebhookVerificationError("INVALID_TIMESTAMP");
  }
  const ts = Number.parseInt(webhookTimestamp.trim(), 10);
  if (!Number.isSafeInteger(ts) || ts <= 0) {
    throw new WebhookVerificationError("INVALID_TIMESTAMP");
  }

  const toleranceSec = input.toleranceSec ?? 300;
  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > toleranceSec) {
    throw new WebhookVerificationError("TIMESTAMP_OUT_OF_TOLERANCE");
  }

  const rawBody =
    typeof input.payload === "string"
      ? input.payload
      : input.payload.toString("utf8");
  const signedContent = `${webhookId}.${webhookTimestamp.trim()}.${rawBody}`;

  const receivedSigs: Buffer[] = [];
  for (const part of webhookSignature.trim().split(/\s+/)) {
    if (!part.startsWith("v1,")) continue;
    const rawSig = part.slice(3);
    if (!rawSig) continue;
    receivedSigs.push(Buffer.from(rawSig, "base64"));
  }
  if (receivedSigs.length === 0) {
    throw new WebhookVerificationError("INVALID_SIGNATURE");
  }

  const secrets = (
    Array.isArray(input.secret) ? input.secret : [input.secret]
  ).filter((value) => value.length > 0);
  let matched = false;
  for (const secret of secrets) {
    const expected = createHmac("sha256", secret)
      .update(signedContent, "utf8")
      .digest();
    for (const candidate of receivedSigs) {
      if (
        candidate.length === expected.length &&
        timingSafeEqual(candidate, expected)
      ) {
        matched = true;
        break;
      }
    }
    if (matched) break;
  }
  if (!matched) {
    throw new WebhookVerificationError("INVALID_SIGNATURE");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    throw new WebhookVerificationError("INVALID_PAYLOAD");
  }
  const envelope = webhookEnvelopeSchema.safeParse(parsedJson);
  if (!envelope.success) {
    throw new WebhookVerificationError("INVALID_PAYLOAD");
  }
  return envelope.data;
}
