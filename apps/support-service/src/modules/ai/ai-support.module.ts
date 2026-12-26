import { Module } from "@nestjs/common";
import { AiSupportController } from "./ai-support.controller.js";
import { AiSupportService } from "./ai-support.service.js";
import { AiProviderService } from "./ai-provider.service.js";

@Module({
  controllers: [AiSupportController],
  providers: [AiSupportService, AiProviderService],
  exports: [AiSupportService, AiProviderService],
})
export class AiSupportModule {}
