/**
 * media.service.ts — storefront client for media-service (:8013).
 *
 * Products reference media by id (`media:<uuid>` in the images JSON); URLs
 * are resolved dynamically so no storage internals leak into this app.
 * Legacy values (raw URLs) pass through untouched.
 *
 * Also hosts the authenticated avatar upload flow (presigned direct to
 * storage — binaries never traverse media-service's API).
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import { getApiGatewayUrl } from "./gateway.service";

const MAX_MEDIA_CACHE_ENTRIES = 2_000;
const cache = new Map<string, string | null>();

function setMediaCache(ref: string, url: string | null): void {
  if (cache.has(ref)) {
    cache.delete(ref);
  } else if (cache.size >= MAX_MEDIA_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(ref, url);
}

// Micro-batch coalescer: collapses concurrent <MediaImage> mounts within 16ms into one POST
let pendingIds = new Set<string>();
let pendingResolvers: Array<() => void> = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleBatchFlush(): Promise<void> {
  return new Promise((resolve) => {
    pendingResolvers.push(resolve);
    if (flushTimer !== null) return;

    flushTimer = setTimeout(async () => {
      flushTimer = null;
      const idsToFetch = Array.from(pendingIds);
      const resolvers = pendingResolvers;
      pendingIds = new Set<string>();
      pendingResolvers = [];

      if (idsToFetch.length > 0) {
        try {
          const res = await fetchWithTimeout(
            `${getApiGatewayUrl()}/api/v1/media/resolve`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ids: idsToFetch }),
              signal: AbortSignal.timeout(8_000),
            },
          );
          if (res.ok) {
            const data: { items: Record<string, string | null> } =
              await res.json();
            for (const [ref, url] of Object.entries(data.items ?? {})) {
              setMediaCache(ref, url);
            }
          }
        } catch {
          // media-service unavailable → fall through to cached/legacy values.
        }
      }

      for (const done of resolvers) done();
    }, 16);
  });
}

/** Batch-resolves media references; concurrent calls coalesce and results memoize for the session. */
export async function resolveMediaUrls(
  refs: string[],
): Promise<Record<string, string | null>> {
  const missing = [...new Set(refs.filter(Boolean))].filter(
    (ref) =>
      !cache.has(ref) &&
      (ref.startsWith("media:") || /^[0-9a-f-]{36}$/i.test(ref)),
  );

  if (missing.length > 0) {
    for (const ref of missing) pendingIds.add(ref);
    await scheduleBatchFlush();
  }

  const result: Record<string, string | null> = {};
  for (const ref of refs.filter(Boolean)) {
    if (cache.has(ref)) {
      result[ref] = cache.get(ref) ?? null;
    } else {
      // Not a media reference (legacy URL / local path) → passthrough.
      result[ref] = ref;
    }
  }
  return result;
}

export interface AvatarUploadResult {
  mediaId: string;
}

/**
 * Uploads a new avatar through the presigned direct-to-storage flow and
 * completes the session (starting async variant processing). Returns the
 * media reference (`media:<uuid>`) to persist as the profile's
 * avatarMediaId. The user-service profile update then announces
 * `user.avatar_uploaded` so media-service claims ownership.
 */
export async function uploadAvatar(
  file: File,
  ownerId: string,
  getToken: () => Promise<string | null>,
): Promise<AvatarUploadResult> {
  const token = await getToken();

  const createRes = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/media/uploads`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ownerType: "user",
        ownerId,
        filename: file.name,
        contentType: file.type,
        size: file.size,
        category: "avatar",
        visibility: "PUBLIC",
      }),
    },
  );

  if (!createRes.ok) {
    const detail = await createRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to create upload session");
  }

  const session = (await createRes.json()) as {
    mediaId: string;
    uploadUrl: string;
  };

  const putRes = await fetchWithTimeout(session.uploadUrl, {
    method: "PUT",
    body: file,
    headers: { "Content-Type": file.type },
  });
  if (!putRes.ok) {
    throw new Error("Direct upload to storage failed");
  }

  const completeRes = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/media/${session.mediaId}/complete`,
    { method: "POST", headers: { Authorization: `Bearer ${token}` } },
  );
  if (!completeRes.ok) {
    const detail = await completeRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to complete upload");
  }

  return { mediaId: `media:${session.mediaId}` };
}

export interface ReviewMediaUploadResult {
  mediaId: string;
  mediaUrl: string;
  mediaType: string;
}

/**
 * Uploads a customer review attachment photo through the direct-to-storage flow.
 */
export async function uploadReviewPhoto(
  file: File,
  productId: string,
  getToken: () => Promise<string | null>,
): Promise<ReviewMediaUploadResult> {
  const token = await getToken();

  const createRes = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/media/uploads`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ownerType: "review",
        ownerId: productId,
        filename: file.name,
        contentType: file.type,
        size: file.size,
        category: "review_attachment",
        visibility: "PUBLIC",
      }),
    },
  );

  if (!createRes.ok) {
    const detail = await createRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to create upload session");
  }

  const session = (await createRes.json()) as {
    mediaId: string;
    uploadUrl: string;
  };

  const putRes = await fetchWithTimeout(session.uploadUrl, {
    method: "PUT",
    body: file,
    headers: { "Content-Type": file.type },
  });
  if (!putRes.ok) {
    throw new Error("Direct upload to storage failed");
  }

  const completeRes = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/media/${session.mediaId}/complete`,
    { method: "POST", headers: { Authorization: `Bearer ${token}` } },
  );
  if (!completeRes.ok) {
    const detail = await completeRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to complete upload");
  }

  return {
    mediaId: session.mediaId,
    mediaUrl: `${getApiGatewayUrl()}/api/v1/media/${session.mediaId}`,
    mediaType: file.type,
  };
}
