import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { Redis } from "ioredis";
import type { WsTicketChannel, WsTicketResponse } from "@billing/contracts";
import { createGatewayRedisClient, type GatewayRedisConfig } from "./redis.js";
import type { GatewayAuthContext } from "./auth.js";

export const WS_TICKET_TTL_SEC = 30;
const KEY_PREFIX = "gateway:ws-ticket:";

export interface WsTicketStore {
  set(key: string, value: string, mode: "EX", ttlSec: number): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

interface StoredWsTicket {
  accountId: string;
  productId: string;
  productCode: string;
  actorId?: string;
  channel: WsTicketChannel;
}

export class WsTicketService {
  private redis?: WsTicketStore;
  private readonly ownedRedis: boolean;

  constructor(redisOrConfig?: WsTicketStore | GatewayRedisConfig) {
    if (
      redisOrConfig &&
      typeof (redisOrConfig as WsTicketStore).getdel === "function"
    ) {
      this.redis = redisOrConfig as WsTicketStore;
      this.ownedRedis = false;
    } else if (redisOrConfig) {
      const cfg = redisOrConfig as GatewayRedisConfig;
      const client = createGatewayRedisClient(cfg, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      });
      client.on("error", () => undefined);
      this.redis = client;
      this.ownedRedis = true;
    } else {
      this.ownedRedis = false;
    }
  }

  async start(): Promise<void> {
    if (this.ownedRedis && this.redis instanceof Redis) {
      try {
        if (this.redis.status === "wait") {
          await this.redis.connect();
        }
      } catch {
        // Commands will fail gracefully until Redis becomes available.
      }
    }
  }

  async close(): Promise<void> {
    if (!this.ownedRedis || !this.redis) return;
    try {
      await this.redis.quit?.();
    } catch {
      this.redis.disconnect?.();
    }
  }

  async issue(
    authContext: GatewayAuthContext,
    accountId: string,
    channel: WsTicketChannel,
  ): Promise<WsTicketResponse> {
    if (!this.redis) {
      throw new UnauthorizedException({ code: "INVALID_WS_TICKET" });
    }
    const ticket = randomBytes(32).toString("base64url");
    const payload: StoredWsTicket = {
      accountId,
      productId: authContext.productId,
      productCode: authContext.productCode,
      ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
      channel,
    };
    await this.redis.set(
      `${KEY_PREFIX}${ticket}`,
      JSON.stringify(payload),
      "EX",
      WS_TICKET_TTL_SEC,
    );
    return { ticket, expiresInSec: WS_TICKET_TTL_SEC };
  }

  async consume(
    ticket: string,
    expectedChannel: WsTicketChannel,
  ): Promise<GatewayAuthContext> {
    if (!this.redis || !ticket || ticket.length < 16) {
      throw new UnauthorizedException({ code: "INVALID_WS_TICKET" });
    }
    const raw = await this.redis.getdel(`${KEY_PREFIX}${ticket}`);
    if (!raw) {
      throw new UnauthorizedException({ code: "INVALID_WS_TICKET" });
    }
    let payload: StoredWsTicket;
    try {
      payload = JSON.parse(raw) as StoredWsTicket;
    } catch {
      throw new UnauthorizedException({ code: "INVALID_WS_TICKET" });
    }
    if (
      !payload.accountId ||
      !payload.productId ||
      !payload.productCode ||
      !payload.channel
    ) {
      throw new UnauthorizedException({ code: "INVALID_WS_TICKET" });
    }
    if (payload.channel !== expectedChannel) {
      throw new ForbiddenException({ code: "INVALID_WS_TICKET_CHANNEL" });
    }
    return {
      mode: "ws_ticket",
      productId: payload.productId,
      productCode: payload.productCode,
      accountId: payload.accountId,
      ...(payload.actorId ? { actorId: payload.actorId } : {}),
      principalKey: `ticket:${payload.accountId}`,
    };
  }
}
