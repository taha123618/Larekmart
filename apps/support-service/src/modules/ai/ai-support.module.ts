import "reflect-metadata";
import { Module } from "@nestjs/common";
import { AiSupportController } from "./ai-support.controller.js";
import { AdminAiSupportController } from "./admin-ai-support.controller.js";
import { AiSupportService } from "./ai-support.service.js";
import { AiProviderService } from "./ai-provider.service.js";
import { AiUsageService } from "./ai-usage.service.js";
import { AI_CONFIG, getAiConfig } from "./ai.config.js";
import { KnowledgeRetrievalService } from "./retrieval/knowledge-retrieval.service.js";
import { AiSafetyService } from "./safety/ai-safety.service.js";

@Module({
  controllers: [AiSupportController, AdminAiSupportController],
  providers: [
    { provide: AI_CONFIG, useFactory: () => getAiConfig() },
    AiSupportService,
    AiProviderService,
    AiUsageService,
    KnowledgeRetrievalService,
    AiSafetyService,
  ],
  exports: [
    AiSupportService,
    AiProviderService,
    AiUsageService,
    KnowledgeRetrievalService,
    AiSafetyService,
  ],
})
export class AiSupportModule {}
