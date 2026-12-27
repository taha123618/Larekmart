import { InventoryItemStatus } from "@repo/inventory-db";
import { inventoryMetrics } from "../observability/metrics.js";
import { publishInventoryEventDurably } from "../outbox/inventory-outbox.js";

export async function publish(
  topic: string,
  value: Record<string, unknown>,
  key?: string,
): Promise<void> {
  const status = await publishInventoryEventDurably(topic, value, key);
  if (status === "failed") {
    throw new Error(
      `Failed to durably publish inventory event to topic ${topic}: both Kafka and outbox failed`,
    );
  }
}

export function itemPayload(item: {
  id: string;
  productId: number;
  variantId: string;
  warehouseId: string;
  quantity: number;
  availableQuantity: number;
  reservedQuantity: number;
  soldQuantity: number;
  status: InventoryItemStatus;
}) {
  return {
    inventoryItemId: item.id,
    productId: item.productId,
    variantId: item.variantId,
    warehouseId: item.warehouseId,
    quantity: item.quantity,
    availableQuantity: item.availableQuantity,
    reservedQuantity: item.reservedQuantity,
    soldQuantity: item.soldQuantity,
    status: item.status,
    occurredAt: new Date().toISOString(),
  };
}

export async function publishLowStockAlerts(
  item: Parameters<typeof itemPayload>[0],
  extra: Record<string, unknown> = {},
): Promise<void> {
  if (
    item.status !== InventoryItemStatus.LOW_STOCK &&
    item.status !== InventoryItemStatus.OUT_OF_STOCK
  ) {
    return;
  }

  const payload = { ...itemPayload(item), ...extra };
  inventoryMetrics.lowStockAlertsTotal.inc();
  await publish(
    "inventory.low_stock",
    payload,
    `${item.productId}:${item.variantId}`,
  );

  // Send alert notification for operations monitoring
  await publish("notification.dispatch", {
    type: "ALERT",
    title: `Low Stock Alert: Product ${item.productId}`,
    body: `Variant ${item.variantId} in warehouse ${item.warehouseId} has reached status ${item.status} (${item.availableQuantity} available)`,
    metadata: payload,
  });
}

export async function publishItemEvent(
  topic: string,
  item: Parameters<typeof itemPayload>[0],
  extra: Record<string, unknown> = {},
): Promise<void> {
  const payload = { ...itemPayload(item), ...extra };
  await publish(topic, payload, `${item.productId}:${item.variantId}`);
  await publishLowStockAlerts(item, extra);
}
