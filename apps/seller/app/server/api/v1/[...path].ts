/**
 * Runtime Nitro reverse-proxy for `/api/v1/**`.
 *
 * Resolves `apiGatewayUrl` from Nuxt runtimeConfig (`NUXT_API_GATEWAY_URL`) on
 * every request instead of baking the target URL at build time via `routeRules`,
 * allowing the exact same container image to be promoted across Compose,
 * staging, and Kubernetes production environments.
 */
export default defineEventHandler((event) => {
  const config = useRuntimeConfig(event);
  const gatewayBase = (
    (config.apiGatewayUrl as string) ||
    process.env.NUXT_API_GATEWAY_URL ||
    "http://localhost:8090"
  ).replace(/\/+$/, "");

  const rawPath = event.context.params?.path || "";
  const cleanPath = String(rawPath).replace(/^\/+/, "");
  const queryIndex = event.node.req.url?.indexOf("?") ?? -1;
  const search = queryIndex >= 0 ? event.node.req.url!.slice(queryIndex) : "";
  const target = `${gatewayBase}/api/v1/${cleanPath}${search}`;

  return proxyRequest(event, target);
});
