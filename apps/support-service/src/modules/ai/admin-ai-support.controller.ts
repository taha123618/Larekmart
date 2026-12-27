import "reflect-metadata";
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  UseGuards,
} from "@nestjs/common";
import { AuthGuard } from "../../common/guards/auth.guard.js";
import { AdminGuard } from "../../common/guards/admin.guard.js";
import {
  AiSupportService,
  type AiSupportMetrics,
  type AiSupportMlopsStatus,
} from "./ai-support.service.js";

/**
 * Administrative AI observability endpoints. Guarded by AuthGuard + AdminGuard
 * and reachable only through the gateway's admin route prefix so internal
 * performance and MLOps telemetry is never exposed publicly.
 */
@Controller("api/v1/admin/support/ai")
@UseGuards(AuthGuard, AdminGuard)
export class AdminAiSupportController {
  constructor(
    @Inject(AiSupportService)
    private readonly aiSupportService: AiSupportService,
  ) {}

  @Get("metrics")
  @HttpCode(HttpStatus.OK)
  getMetrics(): { success: boolean; data: AiSupportMetrics } {
    return {
      success: true,
      data: this.aiSupportService.getMetrics(),
    };
  }

  @Get("mlops/status")
  @HttpCode(HttpStatus.OK)
  getMlopsStatus(): { success: boolean; data: AiSupportMlopsStatus } {
    return {
      success: true,
      data: this.aiSupportService.getMlopsStatus(),
    };
  }
}
