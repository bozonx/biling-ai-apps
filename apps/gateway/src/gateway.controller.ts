import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  byokModeSchema,
  translateRequestSchema,
  webFetchRequestSchema,
  webSearchRequestSchema,
  wsTicketChannelSchema,
  type ByokMode,
} from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";
import { GatewayService } from "./gateway.service.js";
import { handleTranslateHttp } from "./mt-translate.js";
import { openAiChatRequestSchema } from "./openai-chat.js";
import {
  extractDeepgramApiKey,
  handleDeepgramBatchHttp,
} from "./stt-deepgram.js";
import { handleWebFetchHttp, handleWebSearchHttp } from "./web-search.js";

const wsTicketRequestSchema = z
  .object({
    channel: wsTicketChannelSchema,
  })
  .strict();

@Controller()
export class GatewayController {
  constructor(@Inject(GatewayService) readonly service: GatewayService) {}

  private extractBearerToken(auth: string | undefined): string {
    if (!auth?.startsWith("Bearer ")) {
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    }
    const token = auth.slice(7).trim();
    if (!token) {
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    }
    return token;
  }

  private async authenticate(
    auth: string | undefined,
  ): Promise<GatewayAuthContext> {
    const token = this.extractBearerToken(auth);
    return this.service.auth.authenticate(token);
  }

  private parseByokMode(raw: string | undefined): ByokMode | undefined {
    if (raw === undefined || raw.trim() === "") return undefined;
    const parsed = byokModeSchema.safeParse(raw.trim().toLowerCase());
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_BYOK_MODE" });
    }
    return parsed.data;
  }

  @Get("health")
  health() {
    return { status: "ok", service: "gateway" };
  }

  @Get("ready")
  async ready() {
    try {
      await this.service.checkReady();
      return { status: "ok", service: "gateway" };
    } catch {
      throw new ServiceUnavailableException({ code: "DEPENDENCY_UNAVAILABLE" });
    }
  }

  @Post("ws-ticket")
  @HttpCode(200)
  async createWsTicket(
    @Headers("authorization") auth: string | undefined,
    @Headers("x-billing-account-id") accountIdHeader: string | undefined,
    @Body() body: unknown,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = wsTicketRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const accountId = this.service.resolveAccountId(
      authContext,
      accountIdHeader,
    );
    return this.service.wsTickets.issue(
      authContext,
      accountId,
      parsed.data.channel,
    );
  }

  @Get("models")
  async models(
    @Headers("authorization") auth: string | undefined,
    @Query("kind") kindRaw: string | undefined,
  ) {
    const authContext = await this.authenticate(auth);
    let kindFilter: "llm" | "stt" | "mt" | "search" | "all" = "llm";
    if (kindRaw !== undefined && kindRaw.trim() !== "") {
      const parsed = z
        .enum(["llm", "stt", "mt", "search", "all"])
        .safeParse(kindRaw.trim().toLowerCase());
      if (!parsed.success) {
        throw new BadRequestException({ code: "INVALID_REQUEST" });
      }
      kindFilter = parsed.data;
    }
    return this.service.listModels(authContext, kindFilter);
  }

  @Post("stt/deepgram/v1/listen")
  @HttpCode(200)
  async deepgramBatchListen(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-account-id") accountId: string | undefined,
    @Headers("x-billing-feature-id") featureId: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Query() query: Record<string, string | string[] | undefined>,
    @Body() body: unknown,
  ) {
    const token = extractDeepgramApiKey(auth);
    const authContext = await this.service.auth.authenticate(token);
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    )
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    const byokMode = this.parseByokMode(byokModeRaw);
    const key = idempotencyKey ?? `dg_batch_${randomUUID().replace(/-/g, "")}`;
    return handleDeepgramBatchHttp(this.service, {
      authContext,
      idempotencyKey: key,
      query,
      contentType,
      body,
      accountId,
      featureId,
      byokMode,
      byokApiKey,
    });
  }

  @Post("translate")
  @HttpCode(200)
  async translate(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-account-id") accountId: string | undefined,
    @Headers("x-billing-feature-id") featureId: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = translateRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    ) {
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    }
    const byokMode = this.parseByokMode(byokModeRaw);
    const key = idempotencyKey ?? `mt_${randomUUID().replace(/-/g, "")}`;
    return handleTranslateHttp(this.service, {
      authContext,
      idempotencyKey: key,
      body: parsed.data,
      accountId,
      featureId,
      byokMode,
      byokApiKey,
    });
  }

  @Post("web/search")
  @HttpCode(200)
  async webSearch(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-account-id") accountId: string | undefined,
    @Headers("x-billing-feature-id") featureId: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = webSearchRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    ) {
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    }
    const byokMode = this.parseByokMode(byokModeRaw);
    const key = idempotencyKey ?? `web_s_${randomUUID().replace(/-/g, "")}`;
    const controller = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    req.raw.on("close", onClose);
    try {
      return await handleWebSearchHttp(this.service, {
        authContext,
        idempotencyKey: key,
        body: parsed.data,
        accountId,
        featureId,
        byokMode,
        byokApiKey,
        signal: controller.signal,
      });
    } finally {
      req.raw.off("close", onClose);
    }
  }

  @Post("web/fetch")
  @HttpCode(200)
  async webFetch(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-account-id") accountId: string | undefined,
    @Headers("x-billing-feature-id") featureId: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = webFetchRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    ) {
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    }
    const byokMode = this.parseByokMode(byokModeRaw);
    const key = idempotencyKey ?? `web_f_${randomUUID().replace(/-/g, "")}`;
    const controller = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    req.raw.on("close", onClose);
    try {
      return await handleWebFetchHttp(this.service, {
        authContext,
        idempotencyKey: key,
        body: parsed.data,
        accountId,
        featureId,
        byokMode,
        byokApiKey,
        signal: controller.signal,
      });
    } finally {
      req.raw.off("close", onClose);
    }
  }

  @Post("chat/completions")
  @HttpCode(200)
  async chatCompletions(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-account-id") accountId: string | undefined,
    @Headers("x-billing-feature-id") featureId: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = openAiChatRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    )
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    const byokMode = this.parseByokMode(byokModeRaw);
    const key = idempotencyKey ?? `chat_${randomUUID().replace(/-/g, "")}`;
    if (parsed.data.stream) {
      await this.service.streamChatCompletion(
        authContext,
        key,
        parsed.data,
        { accountId, featureId, byokMode, byokApiKey },
        req,
        reply,
      );
      return;
    }
    return this.service.chatCompletion(authContext, key, parsed.data, {
      accountId,
      featureId,
      byokMode,
      byokApiKey,
    });
  }

  @Post("generate")
  async generate(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = z
      .object({
        accountId: z.uuid(),
        featureId: z.uuid(),
        modelId: z.uuid().optional(),
        byokMode: byokModeSchema.optional(),
        messages: z
          .array(
            z
              .object({
                role: z.enum(["user", "assistant"]),
                content: z.string().min(1).max(100000),
              })
              .strict(),
          )
          .min(1)
          .max(100),
        maxOutputTokens: z.number().int().min(1).max(65536),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success || !key || !/^[a-zA-Z0-9_-]{1,120}$/.test(key))
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    const byokMode = this.parseByokMode(byokModeRaw);
    return this.service.call(authContext, key, parsed.data, {
      byokMode,
      byokApiKey,
    });
  }
}
