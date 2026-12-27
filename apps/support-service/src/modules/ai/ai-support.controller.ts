import "reflect-metadata";
import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  AiSupportMessageSchema,
  type AiSupportResponse,
  type AiSupportStreamEvent,
} from "@repo/types";
import { AiSupportService } from "./ai-support.service.js";
import { resolveAiIdentity } from "./ai-identity.js";
import {
  AiQuotaExceededError,
  AiRateLimitExceededError,
} from "./providers/ai-provider.types.js";

const RATE_LIMITED_MESSAGE =
  "Too many AI assistant requests. Please try again shortly.";
const QUOTA_EXCEEDED_MESSAGE =
  "Daily AI assistant quota reached. Please try again tomorrow or open a support ticket.";
const INTERNAL_ERROR_MESSAGE = "AI support is temporarily unavailable";

@Controller("api/v1/support/ai")
export class AiSupportController {
  private readonly logger = new Logger(AiSupportController.name);

  constructor(
    @Inject(AiSupportService)
    private readonly aiSupportService: AiSupportService,
  ) {}

  @Post("chat")
  @HttpCode(HttpStatus.OK)
  async chat(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
  ): Promise<{ success: boolean; data: AiSupportResponse }> {
    const validated = AiSupportMessageSchema.parse(body);
    try {
      const result = await this.aiSupportService.answerQuestion(validated, {
        identity: resolveAiIdentity(req),
      });
      return {
        success: true,
        data: result,
      };
    } catch (error) {
      if (error instanceof AiRateLimitExceededError) {
        const retryAfter = Math.max(1, Math.ceil(error.retryAfterSeconds));
        res.header("Retry-After", String(retryAfter));
        throw new HttpException(
          { message: RATE_LIMITED_MESSAGE, code: "AI_RATE_LIMITED" },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      if (error instanceof AiQuotaExceededError) {
        throw new HttpException(
          { message: QUOTA_EXCEEDED_MESSAGE, code: "AI_QUOTA_EXCEEDED" },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw error;
    }
  }

  @Post("chat/stream")
  async chatStream(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ): Promise<void> {
    const parsed = AiSupportMessageSchema.safeParse(body);
    if (!parsed.success) {
      res.status(HttpStatus.BAD_REQUEST).send({
        statusCode: HttpStatus.BAD_REQUEST,
        message: "Validation error",
        code: "VALIDATION_ERROR",
        errors: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
        path: req.url,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const identity = resolveAiIdentity(req);
    let headersFlushed = false;

    const flushHeaders = (): void => {
      if (headersFlushed || res.raw.headersSent) {
        headersFlushed = true;
        return;
      }
      headersFlushed = true;
      res.raw.writeHead(HttpStatus.OK, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      });
    };

    const writeEvent = (event: AiSupportStreamEvent): void => {
      try {
        if (res.raw.writableEnded || res.raw.destroyed) return;
        flushHeaders();
        res.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      } catch {
        // Client closed the connection mid-stream.
      }
    };

    try {
      await this.aiSupportService.answerQuestion(parsed.data, {
        identity,
        onEvent: writeEvent,
      });
      if (!headersFlushed) {
        flushHeaders();
      }
    } catch (error) {
      if (
        error instanceof AiRateLimitExceededError ||
        error instanceof AiQuotaExceededError
      ) {
        const retryAfter =
          error instanceof AiRateLimitExceededError
            ? Math.max(1, Math.ceil(error.retryAfterSeconds))
            : undefined;
        const code =
          error instanceof AiRateLimitExceededError
            ? "AI_RATE_LIMITED"
            : "AI_QUOTA_EXCEEDED";
        const message =
          error instanceof AiRateLimitExceededError
            ? RATE_LIMITED_MESSAGE
            : QUOTA_EXCEEDED_MESSAGE;

        if (!headersFlushed) {
          if (retryAfter !== undefined) {
            res.header("Retry-After", String(retryAfter));
          }
          res.status(HttpStatus.TOO_MANY_REQUESTS).send({
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message,
            code,
            path: req.url,
            timestamp: new Date().toISOString(),
          });
          return;
        }
        writeEvent({
          type: "error",
          code,
          message,
          ...(retryAfter !== undefined
            ? { retryAfterSeconds: retryAfter }
            : {}),
        });
      } else {
        this.logger.error(
          `AI support stream failed (${
            error instanceof Error ? error.name : "unknown"
          })`,
        );
        if (!headersFlushed) {
          res.status(HttpStatus.INTERNAL_SERVER_ERROR).send({
            statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
            message: INTERNAL_ERROR_MESSAGE,
            code: "AI_STREAM_ERROR",
            path: req.url,
            timestamp: new Date().toISOString(),
          });
          return;
        }
        writeEvent({
          type: "error",
          code: "AI_STREAM_ERROR",
          message: INTERNAL_ERROR_MESSAGE,
        });
      }
    } finally {
      if (!res.sent && !res.raw.writableEnded) {
        try {
          res.raw.end();
        } catch {
          // Socket already closed.
        }
      }
    }
  }
}
