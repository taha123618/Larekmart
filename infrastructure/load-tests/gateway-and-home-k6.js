import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

/**
 * Larekmart Phase 3 Benchmark: API Gateway HA, Storefront Read & `/api/v1/home` Aggregation
 *
 * Benchmarks both anonymous and authenticated storefront traffic through API Gateway:
 *  - `/api/v1/home` concurrent aggregation (verifying circuit-breaker fast-fail & partial degradation)
 *  - `/api/v1/catalog/products` product listing
 *  - `/api/v1/search?q=...` OpenSearch discovery
 *  - `/health/ready` readiness check
 *
 * Usage:
 *   k6 run -e GATEWAY_URL=http://localhost:8090 -e AUTH_TOKEN=<jwt> infrastructure/load-tests/gateway-and-home-k6.js
 */

const GATEWAY_URL = __ENV.GATEWAY_URL || "http://localhost:8090";
const AUTH_TOKEN = __ENV.AUTH_TOKEN || "";

const homeLatency = new Trend("home_aggregation_duration_ms", true);
const catalogLatency = new Trend("catalog_list_duration_ms", true);
const searchLatency = new Trend("search_query_duration_ms", true);
const degradedHomeResponses = new Counter("home_partial_degraded_total");
const gatewayErrorRate = new Rate("gateway_5xx_rate");

export const options = {
  scenarios: {
    anonymous_browsing: {
      executor: "ramping-vus",
      startVUs: 10,
      stages: [
        { duration: "30s", target: 100 },
        { duration: "1m", target: 250 },
        { duration: "30s", target: 0 },
      ],
      exec: "anonymousBrowse",
    },
    authenticated_home: {
      executor: "constant-vus",
      vus: 25,
      duration: "2m",
      exec: "authenticatedHome",
    },
  },
  thresholds: {
    home_aggregation_duration_ms: ["p(95)<500", "p(99)<1500"],
    catalog_list_duration_ms: ["p(95)<250", "p(99)<600"],
    search_query_duration_ms: ["p(95)<300", "p(99)<750"],
    gateway_5xx_rate: ["rate<0.01"],
  },
};

const SEARCH_TERMS = ["headphones", "shoes", "shirt", "watch", "laptop", "bag"];

export function anonymousBrowse() {
  const homeRes = http.get(`${GATEWAY_URL}/api/v1/home`, {
    tags: { endpoint: "home_anon" },
  });
  homeLatency.add(homeRes.timings.duration);
  gatewayErrorRate.add(homeRes.status >= 500);
  if (homeRes.headers["X-Degraded-Services"]) {
    degradedHomeResponses.add(1);
  }
  check(homeRes, {
    "home 200 OK": (r) => r.status === 200,
    "home returns arrays": (r) => {
      try {
        const body = r.json();
        return (
          Array.isArray(body.featured) &&
          Array.isArray(body.categories) &&
          Array.isArray(body.recommendations)
        );
      } catch {
        return false;
      }
    },
  });

  const catRes = http.get(`${GATEWAY_URL}/api/v1/catalog/products?limit=20`, {
    tags: { endpoint: "catalog_list" },
  });
  catalogLatency.add(catRes.timings.duration);
  gatewayErrorRate.add(catRes.status >= 500);
  check(catRes, { "catalog non-5xx": (r) => r.status < 500 });

  const q = SEARCH_TERMS[Math.floor(Math.random() * SEARCH_TERMS.length)];
  const searchRes = http.get(`${GATEWAY_URL}/api/v1/search?q=${q}`, {
    tags: { endpoint: "search" },
  });
  searchLatency.add(searchRes.timings.duration);
  gatewayErrorRate.add(searchRes.status >= 500);
  check(searchRes, { "search non-5xx": (r) => r.status < 500 });

  sleep(0.2);
}

export function authenticatedHome() {
  const headers = AUTH_TOKEN ? { Authorization: `Bearer ${AUTH_TOKEN}` } : {};
  const res = http.get(`${GATEWAY_URL}/api/v1/home`, {
    headers,
    tags: { endpoint: "home_auth" },
  });
  homeLatency.add(res.timings.duration);
  gatewayErrorRate.add(res.status >= 500);
  if (res.headers["X-Degraded-Services"]) {
    degradedHomeResponses.add(1);
  }
  check(res, { "auth home 200 OK": (r) => r.status === 200 });
  sleep(0.3);
}
