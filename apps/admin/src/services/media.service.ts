"use client";

/**
 * media.service.ts — admin-side client for media-service (:8013).
 *
 * Uploads use the presigned direct-to-storage flow: the browser PUTs the
 * file straight to S3/MinIO; binaries never pass through the API service.
 * Products reference media by `mediaId` — never by storage URL.
 */

import { fetchWithTimeout } from "@/lib/fetch-with-timeout";
import { getApiGatewayUrl } from "./gateway.service";

const MAX_MEDIA_CACHE_ENTRIES = 2_000;
const mediaCache = new Map<string, string | null>();
let pendingIds = new Set<string>();
let pendingResolvers: Array<() => void> = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function setMediaCache(ref: string, url: string | null): void {
  if (mediaCache.has(ref)) {
    mediaCache.delete(ref);
  } else if (mediaCache.size >= MAX_MEDIA_CACHE_ENTRIES) {
    const oldest = mediaCache.keys().next().value;
    if (oldest !== undefined) mediaCache.delete(oldest);
  }
  mediaCache.set(ref, url);
}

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
            const data: MediaResolveResponse = await res.json();
            for (const [ref, url] of Object.entries(data.items ?? {})) {
              setMediaCache(ref, url);
            }
          }
        } catch {
          // media-service unavailable → callers render fallbacks.
        }
      }

      for (const done of resolvers) done();
    }, 16);
  });
}

export interface MediaUploadResponse {
  mediaId: string;
  uploadUrl: string;
  objectKey: string;
  bucket: string;
  expiresAt: string;
  media: {
    id: string;
    status: string;
    visibility: string;
  };
}

export interface MediaResolveResponse {
  items: Record<string, string | null>;
}

export interface UploadMediaOptions {
  ownerType:
    | "product"
    | "category"
    | "brand"
    | "collection"
    | "user"
    | "review"
    | "seller"
    | "marketing";
  ownerId: string;
  category?: string;
  visibility?: "PUBLIC" | "PRIVATE" | "PROTECTED";
}

/**
 * Creates a media record + presigned upload URL, uploads the file directly
 * to object storage, then completes the session (starts async variant
 * processing). Returns the canonical mediaId reference.
 */
export async function uploadMedia(
  file: File,
  options: UploadMediaOptions,
  getToken: () => Promise<string | null>,
): Promise<string> {
  const token = await getToken();

  // 1. Create the upload session (validation + authorization happen here).
  const createRes = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/media/uploads`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ownerType: options.ownerType,
        ownerId: options.ownerId,
        filename: file.name,
        contentType: file.type,
        size: file.size,
        category: options.category || "general",
        visibility: options.visibility || "PUBLIC",
      }),
    },
  );

  if (!createRes.ok) {
    const detail = await createRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to create upload session");
  }

  const session: MediaUploadResponse = await createRes.json();

  // 2. Upload directly to S3/MinIO with the presigned URL.
  const putRes = await fetchWithTimeout(session.uploadUrl, {
    method: "PUT",
    body: file,
    headers: { "Content-Type": file.type },
  });
  if (!putRes.ok) {
    throw new Error("Direct upload to storage failed");
  }

  // 3. Complete the session → verify object + enqueue processing.
  const completeRes = await fetchWithTimeout(
    `${getApiGatewayUrl()}/api/v1/media/${session.mediaId}/complete`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!completeRes.ok) {
    const detail = await completeRes.json().catch(() => null);
    throw new Error(detail?.message || "Failed to complete upload");
  }

  return session.mediaId;
}

/**
 * Uploads a product image using the direct-to-storage presigned upload flow.
 */
export async function uploadProductImage(
  file: File,
  productIdHint: string,
  getToken: () => Promise<string | null>,
): Promise<string> {
  return uploadMedia(
    file,
    {
      ownerType: "product",
      ownerId: productIdHint,
      category: "product-image",
      visibility: "PUBLIC",
    },
    getToken,
  );
}

/**
 * Uploads a category banner/thumbnail using the direct-to-storage presigned upload flow.
 */
export async function uploadCategoryImage(
  file: File,
  categorySlugHint: string,
  getToken: () => Promise<string | null>,
): Promise<string> {
  return uploadMedia(
    file,
    {
      ownerType: "category",
      ownerId: categorySlugHint,
      category: "category-image",
      visibility: "PUBLIC",
    },
    getToken,
  );
}

/**
 * Uploads a brand logo/asset using the direct-to-storage presigned upload flow.
 */
export async function uploadBrandLogo(
  file: File,
  brandSlugHint: string,
  getToken: () => Promise<string | null>,
): Promise<string> {
  return uploadMedia(
    file,
    {
      ownerType: "brand",
      ownerId: brandSlugHint,
      category: "brand-logo",
      visibility: "PUBLIC",
    },
    getToken,
  );
}

/** Batch-resolves media references (`media:<uuid>` or legacy URLs) with 16ms request coalescing. */
export async function resolveMediaUrls(
  refs: string[],
): Promise<Record<string, string | null>> {
  const uniqueRefs = [...new Set(refs.filter(Boolean))];
  if (uniqueRefs.length === 0) return {};

  const missing = uniqueRefs.filter(
    (ref) =>
      !mediaCache.has(ref) &&
      (ref.startsWith("media:") || /^[0-9a-f-]{36}$/i.test(ref)),
  );

  if (missing.length > 0) {
    for (const ref of missing) pendingIds.add(ref);
    await scheduleBatchFlush();
  }

  const result: Record<string, string | null> = {};
  for (const ref of uniqueRefs) {
    if (mediaCache.has(ref)) {
      result[ref] = mediaCache.get(ref) ?? null;
    }
  }
  return result;
}
