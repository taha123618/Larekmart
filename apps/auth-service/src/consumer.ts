import { createKafkaClient, createConsumer } from "@repo/kafka";
import { SELLER_TOPICS } from "@repo/types";
import { createLogger, captureError } from "@repo/monitoring";
import clerkClient from "./utils/clerk.js";

const logger = createLogger("auth-service:consumer");

export interface SellerActivatedPayload {
  sellerId: string;
  vendorId?: string;
  userId?: string;
  primaryUserId?: string;
  isSeller?: boolean;
}

export interface SellerSuspendedPayload {
  sellerId: string;
  vendorId?: string;
  userId?: string;
  primaryUserId?: string;
  isSeller?: boolean;
  reason?: string;
}

export interface AdminDelegationPayload {
  delegationId?: string;
  adminUserId: string;
  permission?: string;
  action?: "GRANTED" | "REVOKED";
}

export interface UserDeletionRequestedPayload {
  // Internal user UUID is accepted in the event shape but never forwarded to Clerk.
  userId?: string;
  authUserId?: string;
  data?: { authUserId?: string; userId?: string };
}

/**
 * Deletes the Clerk identity when user-service emits user.deletion_requested.
 * Only the Clerk `authUserId` is accepted — the internal user UUID is never
 * forwarded to Clerk. A 404 from Clerk is treated as idempotent success.
 */
export async function handleUserDeletionRequestedEvent(
  payload: UserDeletionRequestedPayload,
  client = clerkClient,
): Promise<boolean> {
  const candidate = payload?.authUserId || payload?.data?.authUserId;
  if (typeof candidate !== "string" || candidate.trim() === "") {
    logger.warn(
      "[Kafka:user.deletion_requested] Missing authUserId in payload",
    );
    return false;
  }
  const targetUserId = candidate.trim();

  try {
    logger.info(
      `[Kafka:user.deletion_requested] Deleting Clerk identity for userId=${targetUserId}`,
    );
    await client.users.deleteUser(targetUserId);
    return true;
  } catch (error) {
    const status = (error as { status?: number; statusCode?: number } | null)
      ?.status ??
      (error as { statusCode?: number } | null)?.statusCode;
    if (status === 404) {
      logger.info(
        `[Kafka:user.deletion_requested] Clerk user ${targetUserId} already deleted; skipping`,
      );
      return true;
    }
    logger.error(
      `[Kafka:user.deletion_requested] Failed to delete Clerk user ${targetUserId}:`,
      error,
    );
    captureError(error, {
      serviceName: "auth-service",
      logger,
      context: "handleUserDeletionRequestedEvent",
    });
    throw error;
  }
}

/**
 * Updates Clerk user publicMetadata to reflect verified seller status (isSeller: true).
 */
export async function handleSellerActivatedEvent(
  payload: SellerActivatedPayload,
  client = clerkClient,
): Promise<boolean> {
  const targetUserId = payload.userId || payload.primaryUserId;
  if (!targetUserId) {
    logger.warn(
      `[Kafka:seller.activated] Missing target userId for sellerId=${payload.sellerId}`,
    );
    return false;
  }

  try {
    logger.info(
      `[Kafka:seller.activated] Synchronizing isSeller=true in Clerk for userId=${targetUserId}`,
    );
    await client.users.updateUserMetadata(targetUserId, {
      publicMetadata: {
        isSeller: true,
      },
    });
    return true;
  } catch (error) {
    logger.error(
      `[Kafka:seller.activated] Failed to update Clerk metadata for userId=${targetUserId}:`,
      error,
    );
    captureError(error, {
      serviceName: "auth-service",
      logger,
      context: "handleSellerActivatedEvent",
    });
    throw error;
  }
}

/**
 * Updates Clerk user publicMetadata to disable seller status (isSeller: false).
 */
export async function handleSellerSuspendedEvent(
  payload: SellerSuspendedPayload,
  client = clerkClient,
): Promise<boolean> {
  const targetUserId = payload.userId || payload.primaryUserId;
  if (!targetUserId) {
    logger.warn(
      `[Kafka:seller.suspended] Missing target userId for sellerId=${payload.sellerId}`,
    );
    return false;
  }

  try {
    logger.info(
      `[Kafka:seller.suspended] Synchronizing isSeller=false in Clerk for userId=${targetUserId} (Reason: ${payload.reason ?? "N/A"})`,
    );
    await client.users.updateUserMetadata(targetUserId, {
      publicMetadata: {
        isSeller: false,
      },
    });
    return true;
  } catch (error) {
    logger.error(
      `[Kafka:seller.suspended] Failed to reset Clerk isSeller for userId=${targetUserId}:`,
      error,
    );
    captureError(error, {
      serviceName: "auth-service",
      logger,
      context: "handleSellerSuspendedEvent",
    });
    throw error;
  }
}

/**
 * Grants delegated Manage Admin verification authority in Clerk publicMetadata (canManageSellers: true).
 */
export async function handleDelegationGrantedEvent(
  payload: AdminDelegationPayload,
  client = clerkClient,
): Promise<boolean> {
  const { adminUserId } = payload;
  if (!adminUserId) {
    logger.warn(
      "[Kafka:admin.delegation.granted] Missing target adminUserId in payload",
    );
    return false;
  }

  try {
    logger.info(
      `[Kafka:admin.delegation.granted] Synchronizing canManageSellers=true in Clerk for adminUserId=${adminUserId}`,
    );
    await client.users.updateUserMetadata(adminUserId, {
      publicMetadata: {
        canManageSellers: true,
      },
    });
    return true;
  } catch (error) {
    logger.error(
      `[Kafka:admin.delegation.granted] Failed to grant canManageSellers in Clerk for adminUserId=${adminUserId}:`,
      error,
    );
    captureError(error, {
      serviceName: "auth-service",
      logger,
      context: "handleDelegationGrantedEvent",
    });
    throw error;
  }
}

/**
 * Revokes delegated Manage Admin verification authority in Clerk publicMetadata (canManageSellers: false).
 */
export async function handleDelegationRevokedEvent(
  payload: AdminDelegationPayload,
  client = clerkClient,
): Promise<boolean> {
  const { adminUserId } = payload;
  if (!adminUserId) {
    logger.warn(
      "[Kafka:admin.delegation.revoked] Missing target adminUserId in payload",
    );
    return false;
  }

  try {
    logger.info(
      `[Kafka:admin.delegation.revoked] Revoking canManageSellers in Clerk for adminUserId=${adminUserId}`,
    );
    await client.users.updateUserMetadata(adminUserId, {
      publicMetadata: {
        canManageSellers: false,
      },
    });
    return true;
  } catch (error) {
    logger.error(
      `[Kafka:admin.delegation.revoked] Failed to revoke canManageSellers in Clerk for adminUserId=${adminUserId}:`,
      error,
    );
    captureError(error, {
      serviceName: "auth-service",
      logger,
      context: "handleDelegationRevokedEvent",
    });
    throw error;
  }
}

let activeConsumer: ReturnType<typeof createConsumer> | null = null;

/**
 * Initializes and starts Kafka consumer subscriptions for auth-service.
 */
export async function startAuthConsumer(): Promise<void> {
  const kafkaBrokers = (
    process.env.KAFKA_BROKERS || "localhost:9094,localhost:9095,localhost:9096"
  )
    .split(",")
    .map((b) => b.trim());

  const kafka = createKafkaClient("auth-service-consumer", kafkaBrokers);
  const consumer = createConsumer(kafka, "auth-service-metadata-group");
  activeConsumer = consumer;

  try {
    await consumer.connect();
    await consumer.subscribe([
      {
        topicName: SELLER_TOPICS.ACTIVATED,
        topicHandler: async (message) => {
          const payload =
            message && typeof message === "object" && "value" in message
              ? message.value
              : message;
          await handleSellerActivatedEvent(payload);
        },
      },
      {
        topicName: SELLER_TOPICS.SUSPENDED,
        topicHandler: async (message) => {
          const payload =
            message && typeof message === "object" && "value" in message
              ? message.value
              : message;
          await handleSellerSuspendedEvent(payload);
        },
      },
      {
        topicName: SELLER_TOPICS.DELEGATION_GRANTED,
        topicHandler: async (message) => {
          const payload =
            message && typeof message === "object" && "value" in message
              ? message.value
              : message;
          await handleDelegationGrantedEvent(payload);
        },
      },
      {
        topicName: SELLER_TOPICS.DELEGATION_REVOKED,
        topicHandler: async (message) => {
          const payload =
            message && typeof message === "object" && "value" in message
              ? message.value
              : message;
          await handleDelegationRevokedEvent(payload);
        },
      },
      {
        topicName: "user.deletion_requested",
        topicHandler: async (message) => {
          const payload =
            message && typeof message === "object" && "value" in message
              ? message.value
              : message;
          await handleUserDeletionRequestedEvent(payload);
        },
      },
    ]);
    logger.info(
      "Auth-service Kafka metadata consumer started and subscribed to seller/delegation topics.",
    );
  } catch (error) {
    logger.warn(
      "Auth-service Kafka consumer could not connect (broker may be unavailable in local dev); continuing HTTP listener.",
      { error: String(error) },
    );
  }
}

export async function stopAuthConsumer(): Promise<void> {
  if (activeConsumer) {
    await activeConsumer.disconnect();
    activeConsumer = null;
  }
}
