import { wishlistRepository } from "../../repositories/wishlist.repository.js";
import { logger } from "../../observability/metrics.js";

interface UserDeletedPayload {
  userId?: string;
  authUserId?: string;
  data?: { userId?: string; authUserId?: string };
}

export async function handleUserDeleted(rawPayload: unknown): Promise<void> {
  try {
    const payload = (rawPayload || {}) as UserDeletedPayload;
    const candidates = [
      payload.authUserId,
      payload.data?.authUserId,
      payload.userId,
      payload.data?.userId,
    ].filter(
      (id): id is string => typeof id === "string" && id.trim() !== "",
    );
    const userIds = [...new Set(candidates.map((id) => id.trim()))];

    if (userIds.length === 0) return;

    for (const userId of userIds) {
      logger.info(
        `[UserDeleted] Cleaning up wishlists for deleted user ${userId}`,
      );
      const deletedCount = await wishlistRepository.deleteByUserId(userId);
      logger.info(
        `[UserDeleted] Deleted ${deletedCount} wishlists for user ${userId}`,
      );
    }
  } catch (error) {
    logger.error("Error processing user deletion event in wishlist-service:", {
      error,
    });
    throw error;
  }
}
