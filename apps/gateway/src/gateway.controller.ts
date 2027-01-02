import { AI_MODEL_KINDS, type AiModelKind } from "@billing/contracts";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Post,
  Param,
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

  private executionHeaders(
    prefix: string,
    idempotencyKey: string | undefined,
    accountId: string | undefined,
    featureId: string | undefined,
    byokModeRaw: string | undefined,
    byokApiKey: string | undefined,
    purchasedCreditsHeader?: string | string[],
  ) {
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    )
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    return {
      idempotencyKey:
        idempotencyKey ?? `${prefix}_${randomUUID().replace(/-/g, "")}`,
      accountId,
      featureId,
      byokMode: this.parseByokMode(byokModeRaw),
      allowPurchasedCredits: purchasedCreditsHeader === "true" || undefined,
      byokApiKey,
    };
  }

  private async withClientSignal<Result>(
    reply: FastifyReply,
    execute: (signal: AbortSignal) => Promise<Result>,
  ) {
    const controller = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.on("close", onClose);
    if (reply.raw.destroyed) onClose();
    try {
      return await execute(controller.signal);
    } finally {
      reply.raw.off("close", onClose);
    }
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
    let kindFilter: AiModelKind | "all" = "llm";
    if (kindRaw !== undefined && kindRaw.trim() !== "") {
      const parsed = z
        .enum([...AI_MODEL_KINDS, "all"])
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
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const token = extractDeepgramApiKey(auth);
    const authContext = await this.service.auth.authenticate(token);
    const options = this.executionHeaders(
      "dg_batch",
      idempotencyKey,
      accountId,
      featureId,
      byokModeRaw,
      byokApiKey,
      reply.request?.headers["x-billing-allow-purchased-credits"],
    );
    return this.withClientSignal(reply, (signal) =>
      handleDeepgramBatchHttp(this.service, {
        authContext,
        ...options,
        query,
        contentType,
        body,
        signal,
      }),
    );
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
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = translateRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const options = this.executionHeaders(
      "mt",
      idempotencyKey,
      accountId,
      featureId,
      byokModeRaw,
      byokApiKey,
      reply.request?.headers["x-billing-allow-purchased-credits"],
    );
    return this.withClientSignal(reply, (signal) =>
      handleTranslateHttp(this.service, {
        authContext,
        ...options,
        body: parsed.data,
        signal,
      }),
    );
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
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = webSearchRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const options = this.executionHeaders(
      "web_s",
      idempotencyKey,
      accountId,
      featureId,
      byokModeRaw,
      byokApiKey,
      reply.request?.headers["x-billing-allow-purchased-credits"],
    );
    return this.withClientSignal(reply, (signal) =>
      handleWebSearchHttp(this.service, {
        authContext,
        ...options,
        body: parsed.data,
        signal,
      }),
    );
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
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const authContext = await this.authenticate(auth);
    const parsed = webFetchRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const options = this.executionHeaders(
      "web_f",
      idempotencyKey,
      accountId,
      featureId,
      byokModeRaw,
      byokApiKey,
      reply.request?.headers["x-billing-allow-purchased-credits"],
    );
    return this.withClientSignal(reply, (signal) =>
      handleWebFetchHttp(this.service, {
        authContext,
        ...options,
        body: parsed.data,
        signal,
      }),
    );
  }

  @Post("requests/:id/cancel")
  @HttpCode(200)
  async cancelChatRequest(
    @Headers("authorization") auth: string | undefined,
    @Param("id") id: string,
  ) {
    return this.service.cancelChatRequest(await this.authenticate(auth), id);
  }

  @Get("requests/:id")
  async chatRequestStatus(
    @Headers("authorization") auth: string | undefined,
    @Param("id") id: string,
  ) {
    return this.service.chatRequestStatus(await this.authenticate(auth), id);
  }

  @Post("chat/completions")
  @HttpCode(200)
  async chatCompletions(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-request-id") requestId: string | undefined,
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
    const options = this.executionHeaders(
      "chat",
      idempotencyKey,
      accountId,
      featureId,
      byokModeRaw,
      byokApiKey,
      reply.request?.headers["x-billing-allow-purchased-credits"],
    );
    const execute = async (
      key: string,
      signal: AbortSignal,
      beforeDispatch?: () => Promise<void>,
    ) => {
      if (parsed.data.stream) {
        await this.service.streamChatCompletion(
          authContext,
          key,
          parsed.data,
          { ...options, signal, beforeDispatch },
          req,
          reply,
        );
        return;
      }
      return this.service.chatCompletion(authContext, key, parsed.data, {
        ...options,
        signal,
        beforeDispatch,
      });
    };
    return this.withClientSignal(reply, (signal) =>
      requestId === undefined
        ? execute(options.idempotencyKey, signal)
        : this.service.trackChatRequest(
            authContext,
            requestId,
            signal,
            execute,
          ),
    );
  }

  @Post("generate")
  async generate(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
    @Headers("x-billing-allow-purchased-credits")
    purchasedCreditsHeader?: string,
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
      allowPurchasedCredits: purchasedCreditsHeader === "true" || undefined,
    });
  }
}
