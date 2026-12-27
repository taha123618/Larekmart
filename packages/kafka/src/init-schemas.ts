import { SchemaRegistryClient } from "./schema-registry/client.js";
import { createLogger } from "@repo/monitoring";

const logger = createLogger("schema-init");

export interface JsonSchemaProperty {
  type?: string | string[];
  default?: unknown;
  items?: JsonSchemaDefinition;
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
}

export interface JsonSchemaDefinition {
  $schema?: string;
  title?: string;
  type: "object" | "array" | "string" | "number" | "integer" | "boolean";
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
  items?: JsonSchemaDefinition;
}

/**
 * Canonical JSON Schema (Draft-07) definitions for cross-language Larekmart event
 * contracts consumed across Node.js, Go (`notification-service`, `analytic-service`),
 * and Python (`fraud-service`, `recommendation-service`).
 *
 * Registered with Karapace / Confluent Schema Registry under `<topic>-value`.
 * Enforced in CI across all three runtimes via `packages/kafka/schemas/fixtures/cross-language-events.json`.
 */
export const CORE_EVENT_SCHEMAS: Record<string, JsonSchemaDefinition> = {
  // 1. Order Created (Node.js order-service -> Go notification/analytic, Python fraud/recommendation, Node email)
  "order.created-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "OrderCreatedPayload",
    type: "object",
    properties: {
      orderId: { type: "string" },
      userId: { type: ["string", "null"] },
      email: { type: "string" },
      amount: { type: "number" },
      taxAmount: { type: ["number", "null"] },
      taxCalculationId: { type: ["string", "null"] },
      reservationId: { type: ["string", "null"] },
      paymentSessionId: { type: ["string", "null"] },
      currency: { type: "string", default: "PKR" },
      status: { type: "string" },
      paymentMethod: { type: ["string", "null"] },
      isCod: { type: ["boolean", "null"] },
      deviceFingerprint: { type: ["string", "null"] },
      products: {
        type: "array",
        items: {
          type: "object",
          properties: {
            productId: { type: ["integer", "string"] },
            name: { type: "string" },
            quantity: { type: "integer" },
            price: { type: "number" },
          },
          required: ["quantity", "price"],
        },
      },
      createdAt: { type: "string" },
    },
    required: ["orderId", "email", "amount"],
  },

  // 2. Order Confirmed (Node.js order-service -> Go notification/analytic, Node shipping/commission)
  "order.confirmed-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "OrderConfirmedPayload",
    type: "object",
    properties: {
      orderId: { type: "string" },
      userId: { type: "string" },
      email: { type: "string" },
      paymentSessionId: { type: ["string", "null"] },
      reservationId: { type: ["string", "null"] },
      amount: { type: "number" },
      products: { type: "array" },
      confirmedAt: { type: "string" },
    },
    required: ["orderId", "userId", "email", "amount"],
  },

  // 3. Order Cancelled (Node.js order-service -> Go analytic, Node inventory/payment)
  "order.cancelled-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "OrderCancelledPayload",
    type: "object",
    properties: {
      orderId: { type: "string" },
      userId: { type: ["string", "null"] },
      reason: { type: "string" },
      paymentSessionId: { type: ["string", "null"] },
      reservationId: { type: ["string", "null"] },
      cancelledAt: { type: "string" },
    },
    required: ["orderId", "reason"],
  },

  // 4. Payment Successful (Node.js payment-service -> Node order, Go notification/analytic, Python fraud/recommendation)
  "payment.successful-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "PaymentSuccessfulPayload",
    type: "object",
    properties: {
      sessionId: { type: ["string", "null"] },
      referenceId: { type: ["string", "null"] },
      reservationId: { type: ["string", "null"] },
      orderId: { type: ["string", "null"] },
      paymentIntentId: { type: ["string", "null"] },
      amount: { type: "number" },
      currency: { type: "string", default: "PKR" },
      userId: { type: ["string", "null"] },
      email: { type: ["string", "null"] },
      status: { type: "string" },
      paymentMethod: { type: ["string", "null"] },
      deviceFingerprint: { type: ["string", "null"] },
      products: { type: "array" },
      timestamp: { type: "string" },
    },
    required: ["amount"],
  },

  // 5. Payment Failed (Node.js payment-service -> Go analytic, Python fraud)
  "payment.failed-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "PaymentFailedPayload",
    type: "object",
    properties: {
      userId: { type: "string" },
      sessionId: { type: ["string", "null"] },
      referenceId: { type: ["string", "null"] },
      amount: { type: "number" },
      error: { type: ["string", "null"] },
      message: { type: ["string", "null"] },
      timestamp: { type: "string" },
    },
    required: ["userId", "amount"],
  },

  // 6. Inventory Stock Sold (Debezium CDC / inventory-service -> Node order, Go analytic)
  "inventory.stock.sold-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "InventoryStockSoldPayload",
    type: "object",
    properties: {
      inventoryItemId: { type: "string" },
      productId: { type: ["integer", "string"] },
      variantId: { type: ["string", "null"] },
      warehouseId: { type: "string" },
      quantity: { type: "integer" },
      availableQuantity: { type: "integer" },
      reservedQuantity: { type: "integer" },
      soldQuantity: { type: "integer" },
      status: { type: "string" },
      reservationId: { type: ["string", "null"] },
      referenceType: { type: ["string", "null"] },
      referenceId: { type: ["string", "null"] },
      occurredAt: { type: "string" },
    },
    required: ["productId", "warehouseId", "quantity"],
  },

  // 7. Payout Scheduled (Debezium CDC -> Go notification/analytic, Python fraud)
  "payout.scheduled-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "PayoutScheduledPayload",
    type: "object",
    properties: {
      payoutId: { type: "string" },
      payoutNumber: { type: "string" },
      sellerId: { type: "string" },
      batchId: { type: ["string", "null"] },
      amount: { type: "number" },
      netAmount: { type: "number" },
      currency: { type: "string", default: "PKR" },
      idempotencyKey: { type: "string" },
      timestamp: { type: "string" },
    },
    required: ["payoutId", "sellerId", "amount"],
  },

  // 8. Payout Completed (Debezium CDC -> Go notification/analytic)
  "payout.completed-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "PayoutCompletedPayload",
    type: "object",
    properties: {
      payoutId: { type: "string" },
      payoutNumber: { type: "string" },
      sellerId: { type: "string" },
      providerReference: { type: "string" },
      amount: { type: "number" },
      currency: { type: "string", default: "PKR" },
      settledAt: { type: "string" },
      timestamp: { type: "string" },
    },
    required: ["payoutId", "sellerId"],
  },

  // 9. Commission Calculated (Node.js commission-service -> Go analytic, Node payout)
  "commission.calculated-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "CommissionCalculatedPayload",
    type: "object",
    properties: {
      calculationId: { type: "string" },
      orderId: { type: "string" },
      sellerId: { type: "string" },
      totalCommission: { type: "number" },
      netVendorPayout: { type: "number" },
      currency: { type: "string", default: "PKR" },
      timestamp: { type: "string" },
    },
    required: ["calculationId", "orderId", "sellerId", "totalCommission"],
  },

  // 10. Notification Dispatch (Node.js -> Go notification-service)
  "notification.dispatch-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "NotificationDispatchPayload",
    type: "object",
    properties: {
      type: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      userId: { type: "string" },
      metadata: { type: "object" },
      timestamp: { type: "string" },
    },
    required: ["type", "title"],
  },

  // 11. Email Dispatch (Go notification-service / Node -> Node email-service)
  "email.dispatch-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "EmailDispatchPayload",
    type: "object",
    properties: {
      recipient: { type: "string" },
      subject: { type: "string" },
      body: { type: "string" },
      template: { type: ["string", "null"] },
      timestamp: { type: "string" },
    },
    required: ["recipient", "subject"],
  },

  // 12. User Registered (Node.js auth-service -> Node email, Go notification/analytic)
  "user.registered-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "UserRegisteredPayload",
    type: "object",
    properties: {
      userId: { type: "string" },
      email: { type: "string" },
      username: { type: ["string", "null"] },
      firstName: { type: ["string", "null"] },
      timestamp: { type: "string" },
    },
    required: ["userId", "email"],
  },

  // 13. Product Created (Node.js product-service -> Node search/catalog, Go analytic, Python recommendation)
  "product.created-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "ProductCreatedPayload",
    type: "object",
    properties: {
      id: { type: ["integer", "string"] },
      name: { type: "string" },
      price: { type: "number" },
      description: { type: ["string", "null"] },
      shortDescription: { type: ["string", "null"] },
      categorySlug: { type: ["string", "null"] },
      sizes: { type: "array" },
      colors: { type: "array" },
    },
    required: ["id", "name", "price"],
  },

  // 14. Product Viewed (Node.js -> Go analytic HLL, Python recommendation)
  "product.viewed-value": {
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "ProductViewedPayload",
    type: "object",
    properties: {
      productId: { type: ["integer", "string"] },
      userId: { type: ["string", "null"] },
      visitorId: { type: ["string", "null"] },
      sessionId: { type: ["string", "null"] },
      entityType: { type: "string" },
      timestamp: { type: "string" },
    },
    required: ["productId"],
  },
};

function matchesJsonType(value: unknown, expected: string | string[]): boolean {
  const types = Array.isArray(expected) ? expected : [expected];
  return types.some((t) => {
    if (t === "null") return value === null;
    if (t === "array") return Array.isArray(value);
    if (t === "integer")
      return typeof value === "number" && Number.isInteger(value);
    if (t === "number")
      return typeof value === "number" && Number.isFinite(value);
    if (t === "object")
      return (
        typeof value === "object" && value !== null && !Array.isArray(value)
      );
    return typeof value === t;
  });
}

/**
 * Validates a payload object against a registered Draft-07 schema in `CORE_EVENT_SCHEMAS`.
 * Returns an array of validation error strings (empty array = valid).
 */
export function validatePayloadAgainstSchema(
  subject: string,
  payload: unknown,
): string[] {
  const schema = CORE_EVENT_SCHEMAS[subject];
  if (!schema) {
    return [`Unknown schema subject "${subject}"`];
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return [`Payload for "${subject}" must be a JSON object`];
  }

  const record = payload as Record<string, unknown>;
  const errors: string[] = [];

  for (const reqField of schema.required ?? []) {
    if (record[reqField] === undefined || record[reqField] === null) {
      errors.push(`Missing required field "${reqField}" for "${subject}"`);
    }
  }

  for (const [key, propSchema] of Object.entries(schema.properties ?? {})) {
    const val = record[key];
    if (val === undefined) continue;
    if (propSchema.type && !matchesJsonType(val, propSchema.type)) {
      errors.push(
        `Field "${key}" for "${subject}" failed type check (expected ${JSON.stringify(propSchema.type)}, got ${val === null ? "null" : typeof val})`,
      );
    }
  }

  return errors;
}

/**
 * Initializes and registers all core event schemas with Schema Registry.
 */
export async function initializeSchemas(
  client?: SchemaRegistryClient,
): Promise<{ registered: number; failed: number }> {
  const registry = client || new SchemaRegistryClient();
  let registered = 0;
  let failed = 0;

  logger.info("Initializing Larekmart Kafka schemas in Schema Registry...");

  for (const [subject, schemaObj] of Object.entries(CORE_EVENT_SCHEMAS)) {
    try {
      const res = await registry.registerSchema(subject, {
        schema: schemaObj,
        schemaType: "JSON",
      });
      logger.info(
        `Registered schema for subject [${subject}] (ID: ${res.id}, version: ${res.version})`,
      );
      registered++;
    } catch (err) {
      logger.warn(`Could not register schema for [${subject}]: ${err}`);
      failed++;
    }
  }

  logger.info(
    `Schema initialization complete: ${registered} registered, ${failed} failed`,
  );
  return { registered, failed };
}

if (process.argv[1]?.endsWith("init-schemas.ts")) {
  initializeSchemas()
    .then((res) => {
      console.log(
        `Schema Registry initialized: ${res.registered} registered, ${res.failed} failed.`,
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error("Schema Registry initialization failed:", err);
      process.exit(1);
    });
}
