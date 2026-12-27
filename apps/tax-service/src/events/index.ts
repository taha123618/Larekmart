import { consumer } from "../utils/kafka.js";
import { taxEventProducer } from "./producers/tax.producer.js";
import {
  handleOrderCreatedEvent,
  handleOrderCancelledEvent,
} from "./consumers/order.consumer.js";
import {
  handleProductTaxCategoryUpdatedEvent,
  handleTaxRulesUpdatedEvent,
} from "./consumers/product.consumer.js";

export async function startKafka(): Promise<void> {
  try {
    await taxEventProducer.connect();
    await consumer.connect();

    const unwrap = (msg: any) =>
      msg && typeof msg === "object" && "value" in msg ? msg.value : msg;

    await consumer.subscribe([
      {
        topicName: "order.created",
        topicHandler: async (msg: any) => handleOrderCreatedEvent(unwrap(msg)),
      },
      {
        topicName: "order.cancelled",
        topicHandler: async (msg: any) =>
          handleOrderCancelledEvent(unwrap(msg)),
      },
      {
        topicName: "product.tax-category.updated",
        topicHandler: async (msg: any) =>
          handleProductTaxCategoryUpdatedEvent(unwrap(msg)),
      },
      {
        topicName: "tax.rules.updated",
        topicHandler: async (msg: any) =>
          handleTaxRulesUpdatedEvent(unwrap(msg)),
      },
    ]);

    console.log("[Kafka] Tax service consumers connected and running");
  } catch (err) {
    console.warn("[Kafka] Warning: Kafka connection deferred or failed:", err);
  }
}
