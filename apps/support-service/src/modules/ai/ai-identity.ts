export interface AiIdentityRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}

/**
 * Derives the caller identity used for AI rate limits, quotas, and
 * conversation isolation. Prefers the gateway-verified `x-user-id` header and
 * otherwise falls back to the trusted client IP (never a client-supplied
 * forwarding header).
 */
export function resolveAiIdentity(request: AiIdentityRequest): string {
  const rawUserId = request.headers["x-user-id"];
  const userId = Array.isArray(rawUserId) ? rawUserId[0] : rawUserId;
  if (typeof userId === "string" && userId.trim().length > 0) {
    return `user:${userId.trim()}`;
  }
  const ip = request.ip || request.socket?.remoteAddress || "unknown";
  return `ip:${ip}`;
}
