import assert from "node:assert/strict";
import { AiSupportService } from "../../src/modules/ai/ai-support.service.js";
import { SUPPORT_PROMPT_VERSION } from "../../src/modules/ai/prompts.js";

async function runTests() {
  console.log("==================================================");
  console.log("    SUPPORT SERVICE - AI ASSISTANT UNIT TESTS     ");
  console.log("==================================================");

  const service = new AiSupportService();

  console.log("\n[1. Intent Matching & Action Guidance (Deterministic KB)]");
  {
    // Order tracking
    const resTracking = await service.answerQuestion({
      message: "Where is my package and what is tracking status?",
    });
    assert.equal(resTracking.intent, "ORDER_TRACKING");
    assert.equal(resTracking.suggestedAction, "TRACK_ORDER");
    assert.ok(resTracking.confidence >= 0.7);
    assert.equal(resTracking.confidence, 0.98);
    assert.equal(resTracking.provider, "knowledge_base");
    assert.equal(resTracking.model, "deterministic-kb");
    assert.equal(resTracking.degraded, false);
    assert.equal(resTracking.cached, false);
    assert.equal(resTracking.promptVersion, SUPPORT_PROMPT_VERSION);
    assert.ok(resTracking.conversationId);
    assert.ok(
      Array.isArray(resTracking.sources) && resTracking.sources.length > 0,
    );
    console.log("  ✓ Order tracking intent detected with TRACK_ORDER action");

    // Return policy
    const resReturn = await service.answerQuestion({
      message: "Can I return a damaged item for refund or RMA?",
    });
    assert.equal(resReturn.intent, "RETURN_POLICY");
    assert.equal(resReturn.suggestedAction, "REQUEST_RETURN");
    assert.equal(resReturn.confidence, 0.98);
    console.log("  ✓ Return policy intent detected with REQUEST_RETURN action");

    // Shipping inquiry
    const resShipping = await service.answerQuestion({
      message: "How long does shipping take with TCS delivery?",
    });
    assert.equal(resShipping.intent, "SHIPPING_INQUIRY");
    assert.equal(resShipping.confidence, 0.98);
    assert.ok(resShipping.sources?.includes("Larekmart Shipping Policy v2"));
    console.log("  ✓ Shipping inquiry intent detected with carrier references");

    // Payment methods
    const resPayment = await service.answerQuestion({
      message: "Do you support Stripe credit card and cash on delivery?",
    });
    assert.equal(resPayment.intent, "PAYMENT_METHODS");
    assert.equal(resPayment.suggestedAction, "VIEW_CART");
    assert.equal(resPayment.confidence, 0.98);
    console.log("  ✓ Payment methods intent detected with VIEW_CART action");

    // Seller onboarding
    const resSeller = await service.answerQuestion({
      message: "How do I become a merchant and complete KYB onboarding?",
    });
    assert.equal(resSeller.intent, "SELLER_ONBOARDING");
    assert.equal(resSeller.confidence, 0.98);
    console.log("  ✓ Seller onboarding intent detected with KYB guidance");
  }

  console.log("\n[2. Fallback & Escalation Capability]");
  {
    const resGeneral = await service.answerQuestion({
      message: "What is the meaning of life?",
    });
    assert.equal(resGeneral.intent, "GENERAL_HELP");
    assert.equal(resGeneral.suggestedAction, "OPEN_TICKET");
    assert.equal(resGeneral.canEscalate, true);
    assert.equal(resGeneral.confidence, 0.5);
    assert.equal(resGeneral.provider, "knowledge_base");
    assert.ok(resGeneral.answer.includes("escalate"));
    console.log(
      "  ✓ Unmatched question falls back to GENERAL_HELP with OPEN_TICKET escalation",
    );
  }

  console.log("\n[3. Metrics Aggregation & Recent Inquiries (zero-seeded)]");
  {
    const metrics = service.getMetrics();
    // Metrics start at zero; exactly the 6 inquiries above have been processed.
    assert.equal(metrics.totalInquiries, 6);
    assert.equal(metrics.autoResolved, 5);
    assert.equal(metrics.escalatedToTicket, 1);
    assert.equal(metrics.autoResolutionRate, 83);
    assert.equal(metrics.averageConfidence, 0.9);
    assert.equal(metrics.totalTokens, 0);
    assert.equal(metrics.estimatedCostUsd, 0);
    assert.equal(metrics.providerBreakdown.knowledge_base, 6);
    assert.equal(metrics.recentInquiries.length, 6);
    assert.equal(
      metrics.recentInquiries[0].query,
      "What is the meaning of life?",
    );
    console.log(
      "  ✓ Metrics correctly aggregate total, autoResolved, escalated, and recent inquiries",
    );
  }

  console.log("\n[4. MLOps Drift, Latency & Model Version Telemetry]");
  {
    const mlops = service.getMlopsStatus();
    assert.equal(mlops.service, "support-service");
    assert.equal(mlops.modelVersion, "larekmart-support-kb-v3.0");
    assert.equal(mlops.promptVersion, SUPPORT_PROMPT_VERSION);
    assert.equal(mlops.baselineConfidence, 0.85);
    assert.equal(mlops.currentAverageConfidence, 0.9);
    assert.equal(mlops.confidenceDriftDelta, 0.05);
    assert.equal(mlops.fallbackRate, 0.167);
    assert.equal(mlops.driftStatus, "OK");
    assert.equal(mlops.totalInferences, 6);
    assert.ok(mlops.averageLatencyMs >= 0);
    assert.deepEqual(mlops.activeProviders, []);
    assert.equal(mlops.totalTokens, 0);
    assert.equal(mlops.estimatedCostUsd, 0);
    assert.equal(mlops.cacheHits, 0);
    console.log(
      "  ✓ MLOps status reports modelVersion, driftStatus, fallbackRate, and averageLatencyMs",
    );
  }

  console.log("\n==================================================");
  console.log("  AI ASSISTANT UNIT TESTS COMPLETED: 7 passed, 0 failed");
  console.log("==================================================");
}

runTests().catch((err) => {
  console.error("AI support tests failed:", err);
  process.exit(1);
});
