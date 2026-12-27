import { reviewRepository } from "../repositories/review.repository.js";

/**
 * Collects every non-empty user identifier carried by a deletion event.
 * `user.deletion_requested` carries both the internal user id and the Clerk
 * `authUserId` (which is what `x-user-id` resolves to in review rows), while
 * `user.deleted` from auth-service carries the Clerk id in `userId`.
 */
function collectDeletionUserIds(payload: any): string[] {
  const data = payload?.data || payload || {};
  const candidates = [
    payload?.authUserId,
    data?.authUserId,
    payload?.userId,
    data?.userId,
    data?.id,
  ];
  const ids = candidates
    .filter((id): id is string => typeof id === "string" && id.trim() !== "")
    .map((id) => id.trim());
  return [...new Set(ids)];
}

export async function handleUserDeleted(payload: any): Promise<void> {
  try {
    const userIds = collectDeletionUserIds(payload);

    if (userIds.length === 0) {
      console.warn("[UserConsumer] Missing userId in user deletion event");
      return;
    }

    for (const userId of userIds) {
      console.log(
        `[UserConsumer] Anonymizing reviews for deleted user ${userId}`,
      );
      await reviewRepository.anonymizeUserReviews(userId);
    }
  } catch (error) {
    console.error("[UserConsumer] Error handling user deletion event:", error);
    throw error;
  }
}

