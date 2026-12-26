import { runRouteRegistryTests } from "./unit/route-registry.test.js";
import { runCircuitBreakerTests } from "./unit/circuit-breaker.test.js";
import { runCircuitBreakerDynamicTests } from "./unit/circuit-breaker-dynamic.test.js";
import { runSlidingWindowMetricsTests } from "./unit/sliding-window-metrics.test.js";
import { runRetryTests } from "./unit/retry.test.js";
import { runSingleFlightTests } from "./unit/singleflight.test.js";
import { runRouteLabelAndRywTests } from "./unit/route-label-and-ryw.test.js";
import { runAuthTests } from "./auth/auth.test.js";
import { runSecurityTests } from "./security/security.test.js";
import { runHealthIntegrationTests } from "./integration/health.test.js";
import { runInventoryEdgeTests } from "./integration/inventory-edge.test.js";
import { runChaosGuardrailsTests } from "./resilience/chaos-guardrails.test.js";
import { runFeatureFlagsAdminTests } from "./integration/feature-flags-admin.test.js";
import { runCanaryAdminTests } from "./integration/canary-admin.test.js";
import { runClientErrorsTelemetryTests } from "./integration/client-errors.test.js";
import { runDastSecurityTests } from "./security/dast.test.js";
import { runHomeAggregationAndReadinessTests } from "./resilience/home-aggregation-and-readiness.test.js";
import { runCellRouterTests } from "./unit/cell-router.test.js";
import { runRegionRoutingTests } from "./unit/region-routing.test.js";

async function main() {
  console.log("=================================================");
  console.log("🚀 Larekmart API Gateway Test Suite Execution");
  console.log("=================================================\n");

  const start = Date.now();

  try {
    await runRouteRegistryTests();
    await runCircuitBreakerTests();
    await runCircuitBreakerDynamicTests();
    await runSlidingWindowMetricsTests();
    await runRetryTests();
    await runSingleFlightTests();
    await runRouteLabelAndRywTests();
    await runAuthTests();
    await runSecurityTests();
    await runHealthIntegrationTests();
    await runInventoryEdgeTests();
    await runChaosGuardrailsTests();
    await runFeatureFlagsAdminTests();
    await runCanaryAdminTests();
    await runClientErrorsTelemetryTests();
    await runDastSecurityTests();
    await runHomeAggregationAndReadinessTests();
    await runCellRouterTests();
    await runRegionRoutingTests();

    const elapsed = Date.now() - start;
    console.log("\n=================================================");
    console.log(`✅ All API Gateway test suites passed in ${elapsed}ms!`);
    console.log("=================================================");
    process.exit(0);
  } catch (error) {
    console.error("\n❌ API Gateway test suite failure:", error);
    process.exit(1);
  }
}

main();
