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

import { getApiGatewayUrl } from "./gateway.service";

const MEDIA_BASE = getApiGatewayUrl();

const cache = new Map<string, string | null>();

// Batching mechanism to prevent N+1 requests when resolving media images
// (e.g., when a grid of 24 products mounts and each resolves its own image independently).
let batchQueue: Array<{
  id: string;
  resolve: (url: string | null) => void;
}> = [];
let batchTimeout: ReturnType<typeof setTimeout> | null = null;

async function flushBatch() {
  const currentBatch = batchQueue;
  batchQueue = [];
  batchTimeout = null;

  const idsToFetch = [...new Set(currentBatch.map((item) => item.id))];

  if (idsToFetch.length > 0) {
    try {
      const res = await fetch(`${MEDIA_BASE}/api/v1/media/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: idsToFetch }),
      });
      if (res.ok) {
        const data: { items: Record<string, string | null> } = await res.json();
        for (const [ref, url] of Object.entries(data.items ?? {})) {
          cache.set(ref, url);
        }
      }
    } catch {
      // media-service unavailable → fall through to cached/legacy values.
    }
  }

  // Resolve all promises in the batch
  for (const { id, resolve } of currentBatch) {
    resolve(cache.get(id) ?? null);
  }
}

/** Resolves a single media reference, batching concurrent requests. */
async function resolveMediaUrl(ref: string): Promise<string | null> {
  if (cache.has(ref)) {
    return cache.get(ref) ?? null;
  }

  const isMediaRef = ref.startsWith("media:") || /^[0-9a-f-]{36}$/i.test(ref);
  if (!isMediaRef) {
    return ref; // Legacy URL or local path
  }

  return new Promise<string | null>((resolve) => {
    batchQueue.push({ id: ref, resolve });

    if (!batchTimeout) {
      batchTimeout = setTimeout(flushBatch, 50); // 50ms accumulation window
    }
  });
}

/** Batch-resolves media references; results are memoized for the session. */
export async function resolveMediaUrls(
  refs: string[],
): Promise<Record<string, string | null>> {
  const uniqueRefs = [...new Set(refs.filter(Boolean))];
  const results = await Promise.all(
    uniqueRefs.map((ref) => resolveMediaUrl(ref).then((url) => ({ ref, url }))),
  );

  const result: Record<string, string | null> = {};
  for (const { ref, url } of results) {
    result[ref] = url;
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

  const createRes = await fetch(`${MEDIA_BASE}/api/v1/media/uploads`, {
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
  });

  if (!createRes.ok) {
    const detail = await createRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to create upload session");
  }

  const session = (await createRes.json()) as {
    mediaId: string;
    uploadUrl: string;
  };

  const putRes = await fetch(session.uploadUrl, {
    method: "PUT",
    body: file,
    headers: { "Content-Type": file.type },
  });
  if (!putRes.ok) {
    throw new Error("Direct upload to storage failed");
  }

  const completeRes = await fetch(
    `${MEDIA_BASE}/api/v1/media/${session.mediaId}/complete`,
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

  const createRes = await fetch(`${MEDIA_BASE}/api/v1/media/uploads`, {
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
  });

  if (!createRes.ok) {
    const detail = await createRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to create upload session");
  }

  const session = (await createRes.json()) as {
    mediaId: string;
    uploadUrl: string;
  };

  const putRes = await fetch(session.uploadUrl, {
    method: "PUT",
    body: file,
    headers: { "Content-Type": file.type },
  });
  if (!putRes.ok) {
    throw new Error("Direct upload to storage failed");
  }

  const completeRes = await fetch(
    `${MEDIA_BASE}/api/v1/media/${session.mediaId}/complete`,
    { method: "POST", headers: { Authorization: `Bearer ${token}` } },
  );
  if (!completeRes.ok) {
    const detail = await completeRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to complete upload");
  }

  return {
    mediaId: session.mediaId,
    mediaUrl: `${MEDIA_BASE}/api/v1/media/${session.mediaId}`,
    mediaType: file.type,
  };
}
