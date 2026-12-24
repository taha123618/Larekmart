import { consumer } from "./kafka";
import { syncSellerOrderProjection } from "../projections/seller-order-projection.js";
import {
  createOrder,
  confirmOrder,
  cancelOutOfStockOrder,
  handlePaymentFailed,
  markOrderRefunded,
  handleTaxCompleted,
  handleTaxFailed,
  handleFraudDetected,
} from "./order";

export const runKafkaSubscriptions = async () => {
  await consumer.subscribe([
    {
      topicName: "payment.successful",
      topicHandler: async (message) => {
        const order = message.value;
        if (order) await createOrder(order);
      },
    },
    {
      topicName: "inventory.stock.sold",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await confirmOrder(payload);
      },
    },
    {
      topicName: "tax.calculation.completed",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await handleTaxCompleted(payload);
      },
    },
    {
      topicName: "tax.calculation.failed",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await handleTaxFailed(payload);
      },
    },
    {
      topicName: "inventory.reservation.failed",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await cancelOutOfStockOrder(payload);
      },
    },
    {
      topicName: "payment.failed",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await handlePaymentFailed(payload);
      },
    },
    {
      topicName: "payment.refund.completed",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await markOrderRefunded(payload);
      },
    },
    {
      topicName: "shipment.created",
      topicHandler: async (message) => {
        const { Order } = await import("@repo/order-db");
        const payload = message.value;
        if (payload?.orderId && payload?.trackingNumber) {
          const order = await Order.findByIdAndUpdate(
            payload.orderId,
            {
              trackingNumber: payload.trackingNumber,
              carrier: payload.carrier,
              status: "shipped",
            },
            { new: true },
          );
          if (order) await syncSellerOrderProjection(order);
        }
      },
    },
    {
      topicName: "return.completed",
      topicHandler: async (message) => {
        const { Order } = await import("@repo/order-db");
        const payload = message.value;
        if (payload?.orderId) {
          const order = await Order.findByIdAndUpdate(
            payload.orderId,
            {
              status: "refunded",
            },
            { new: true },
          );
          if (order) await syncSellerOrderProjection(order);
          console.log(
            `[order-service] Order ${payload.orderId} marked refunded via return.completed`,
          );
        }
      },
    },
    {
      topicName: "fraud.risk.detected",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await handleFraudDetected(payload);
      },
    },
    {
      topicName: "fraud.case.created",
      topicHandler: async (message) => {
        const payload = message.value;
        if (payload) await handleFraudDetected(payload);
      },
    },
  ]);
};
