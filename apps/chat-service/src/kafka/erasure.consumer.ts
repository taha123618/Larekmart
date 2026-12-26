import { inArray, or } from "drizzle-orm";
import { createKafkaClient, createConsumer } from "@repo/kafka";
import { db } from "../db/connection.js";
import { env } from "../config/env.js";
import {
  conversationBlocks,
  conversationParticipants,
  conversations,
  messageAttachments,
  messageReceipts,
  messages,
} from "../db/schema.js";

const DELETED_USER_ID = "deleted-user";
const REDACTED_CONTENT = "[REDACTED: user data erased]";

export interface ChatErasureResult {
  messagesAnonymized: number;
  attachmentsRemoved: number;
  participantsRemoved: number;
  receiptsRemoved: number;
  blocksRemoved: number;
  conversationsAnonymized: number;
}

/**
 * Collects non-empty user identifiers from `user.deletion_requested` and
 * `user.deleted` envelopes. Supports both the bare payload and the
 * `@repo/kafka` wrapper shape `{ value: payload }`.
 */
export function collectDeletionUserIds(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const envelope = raw as Record<string, unknown>;
  const payload =
    envelope.value && typeof envelope.value === "object"
      ? (envelope.value as Record<string, unknown>)
      : envelope;
  const data =
    payload.data && typeof payload.data === "object"
      ? (payload.data as Record<string, unknown>)
      : {};

  const candidates = [
    payload.authUserId,
    data.authUserId,
    payload.userId,
    data.userId,
    payload.id,
  ];
  const ids = candidates
    .filter((id): id is string => typeof id === "string" && id.trim() !== "")
    .map((id) => id.trim());
  return [...new Set(ids)];
}

/**
 * GDPR Art. 17 cascade anonymization for chat data. Redacts the deleted user's
 * messages and attachments, removes their receipts/participant/block rows, and
 * anonymizes conversations they created while preserving the counterpart's view.
 */
export async function anonymizeUserChatData(
  identifiers: string[],
): Promise<ChatErasureResult> {
  const ids = [
    ...new Set(
      identifiers
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];

  if (ids.length === 0) {
    return {
      messagesAnonymized: 0,
      attachmentsRemoved: 0,
      participantsRemoved: 0,
      receiptsRemoved: 0,
      blocksRemoved: 0,
      conversationsAnonymized: 0,
    };
  }

  const ownedMessages = await db
    .select({ id: messages.id })
    .from(messages)
    .where(inArray(messages.senderId, ids));
  const messageIds = ownedMessages.map((m) => m.id);

  let attachmentsRemoved = 0;
  let receiptsRemoved = 0;
  if (messageIds.length > 0) {
    const deletedAttachments = await db
      .delete(messageAttachments)
      .where(inArray(messageAttachments.messageId, messageIds))
      .returning({ id: messageAttachments.id });
    attachmentsRemoved = deletedAttachments.length;

    const deletedReceipts = await db
      .delete(messageReceipts)
      .where(inArray(messageReceipts.messageId, messageIds))
      .returning({ id: messageReceipts.id });
    receiptsRemoved = deletedReceipts.length;
  }

  const updatedMessages = await db
    .update(messages)
    .set({
      senderId: DELETED_USER_ID,
      content: REDACTED_CONTENT,
      metadata: {},
      isDeleted: true,
      updatedAt: new Date(),
    })
    .where(inArray(messages.senderId, ids))
    .returning({ id: messages.id });

  const updatedConversations = await db
    .update(conversations)
    .set({
      createdById: DELETED_USER_ID,
      metadata: {},
      updatedAt: new Date(),
    })
    .where(inArray(conversations.createdById, ids))
    .returning({ id: conversations.id });

  const removedParticipants = await db
    .delete(conversationParticipants)
    .where(inArray(conversationParticipants.userId, ids))
    .returning({ id: conversationParticipants.id });

  const removedUserReceipts = await db
    .delete(messageReceipts)
    .where(inArray(messageReceipts.userId, ids))
    .returning({ id: messageReceipts.id });

  const removedBlocks = await db
    .delete(conversationBlocks)
    .where(
      or(
        inArray(conversationBlocks.blockerUserId, ids),
        inArray(conversationBlocks.blockedUserId, ids),
      ),
    )
    .returning({ id: conversationBlocks.id });

  return {
    messagesAnonymized: updatedMessages.length,
    attachmentsRemoved,
    participantsRemoved: removedParticipants.length,
    receiptsRemoved: receiptsRemoved + removedUserReceipts.length,
    blocksRemoved: removedBlocks.length,
    conversationsAnonymized: updatedConversations.length,
  };
}

async function handleUserDeletion(message: unknown): Promise<void> {
  const ids = collectDeletionUserIds(message);
  if (ids.length === 0) return;

  try {
    const result = await anonymizeUserChatData(ids);
    console.log(
      "[ChatService:Kafka] Anonymized chat data for deleted user:",
      result,
    );
  } catch (err) {
    console.warn(
      "[ChatService:Kafka] Failed to anonymize chat data for deleted user:",
      err,
    );
    throw err;
  }
}

let consumer: ReturnType<typeof createConsumer> | null = null;
let isConnected = false;

export async function startUserErasureConsumer(): Promise<void> {
  if (process.env.NODE_ENV === "test") {
    return;
  }
  try {
    const brokers = env.KAFKA_BROKERS.split(",").map((b) => b.trim());
    const kafka = createKafkaClient("chat-service-erasure", brokers);
    consumer = createConsumer(kafka, "chat-service-erasure-group");
    await consumer.connect();
    isConnected = true;
    await consumer.subscribe([
      {
        topicName: "user.deleted",
        topicHandler: async (message) => {
          await handleUserDeletion(message);
        },
      },
      {
        topicName: "user.deletion_requested",
        topicHandler: async (message) => {
          await handleUserDeletion(message);
        },
      },
    ]);
    console.log("[ChatService:Kafka] Erasure consumer subscribed.");
  } catch (err) {
    console.warn(
      "[ChatService:Kafka] Erasure consumer connection deferred / offline:",
      err,
    );
  }
}

export async function stopUserErasureConsumer(): Promise<void> {
  if (consumer && isConnected) {
    await consumer.disconnect().catch(() => { });
    isConnected = false;
  }
}

