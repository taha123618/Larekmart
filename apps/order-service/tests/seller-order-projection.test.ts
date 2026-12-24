import assert from "node:assert/strict";
import {
  buildSellerOrderProjections,
  toSellerOrderFromProjection,
} from "@repo/order-db";
import {
  isSellerOrderProjectionEnabled,
  readSellerOrdersWithProjection,
  syncSellerOrderProjection,
} from "../src/projections/seller-order-projection.js";

async function runSellerOrderProjectionTests(): Promise<void> {
  console.log("==================================================");
  console.log("⚡ Seller-Oriented Order Projection Test Suite");
  console.log("==================================================");

  // 1. Multi-seller order fans out into one projection per seller.
  console.log("\n1. Testing per-seller projection fan-out...");
  const projections = buildSellerOrderProjections({
    _id: "ord_proj_1",
    userId: "user_1",
    email: "buyer@example.com",
    amount: 15000,
    taxAmount: 1200,
    status: "confirmed",
    paymentMethod: "card",
    isCod: false,
    shippingAddress: { city: "Lahore" },
    products: [
      { name: "Keyboard", quantity: 2, price: 3000, sellerId: "seller_a" },
      { name: "Mouse", quantity: 1, price: 2000, sellerId: "seller_b" },
      { name: "Cable", quantity: 1, price: 1000, sellerId: "seller_a" },
    ],
    createdAt: new Date("2026-01-01T10:00:00.000Z"),
    updatedAt: new Date("2026-01-01T11:00:00.000Z"),
  });

  assert.equal(projections.length, 2);
  const sellerA = projections.find((p) => p.sellerId === "seller_a")!;
  const sellerB = projections.find((p) => p.sellerId === "seller_b")!;
  assert.equal(sellerA.projectionId, "ord_proj_1:seller_a");
  assert.equal(sellerA.sellerSubtotal, 7000);
  assert.equal(sellerA.products.length, 2);
  assert.equal(sellerB.projectionId, "ord_proj_1:seller_b");
  assert.equal(sellerB.sellerSubtotal, 2000);
  assert.equal(sellerB.products.length, 1);
  console.log("  ✓ Each seller receives an isolated projection");

  // 2. Projection maps back to an order-compatible response shape.
  console.log("\n2. Testing projection to order response mapping...");
  const mapped = toSellerOrderFromProjection({
    ...sellerA,
    orderCreatedAt: new Date("2026-01-01T10:00:00.000Z"),
    orderUpdatedAt: new Date("2026-01-01T11:00:00.000Z"),
  } as any);
  assert.equal(mapped._id, "ord_proj_1");
  assert.equal(mapped.sellerId, "seller_a");
  assert.equal(mapped.sellerSubtotal, 7000);
  assert.equal(mapped.taxAmount, 1200);
  assert.deepEqual(mapped.shippingAddress, { city: "Lahore" });
  console.log("  ✓ Projection preserves order-compatible response fields");

  // 3. Orders without a seller produce no projections.
  console.log("\n3. Testing orders without seller assignments...");
  const none = buildSellerOrderProjections({
    _id: "ord_proj_2",
    userId: "user_2",
    email: "buyer2@example.com",
    amount: 500,
    status: "pending_confirmation",
    products: [{ name: "Unassigned", quantity: 1, price: 500 }],
  });
  assert.equal(none.length, 0);
  console.log("  ✓ Unassigned orders emit zero projections");

  // 4. Opt-out switch is honored.
  console.log("\n4. Testing projection feature flag...");
  const originalFlag = process.env.ORDER_SELLER_PROJECTION_ENABLED;
  process.env.ORDER_SELLER_PROJECTION_ENABLED = "false";
  assert.equal(isSellerOrderProjectionEnabled(), false);
  delete process.env.ORDER_SELLER_PROJECTION_ENABLED;
  assert.equal(isSellerOrderProjectionEnabled(), true);
  console.log("  ✓ ORDER_SELLER_PROJECTION_ENABLED toggles projection");

  // 5. Disabled mode reads straight from the authoritative collection.
  console.log("\n5. Testing authoritative fallback when disabled...");
  process.env.ORDER_SELLER_PROJECTION_ENABLED = "false";
  let authoritativeCalls = 0;
  const rows = await readSellerOrdersWithProjection(
    "seller_a",
    10,
    async () => {
      authoritativeCalls++;
      return [{ _id: "ord_proj_1" }];
    },
  );
  assert.equal(authoritativeCalls, 1);
  assert.equal(rows.length, 1);
  // Sync is a strict no-op when disabled (never touches MongoDB).
  await syncSellerOrderProjection({ _id: "ord_proj_1", products: [] });

  if (originalFlag === undefined) {
    delete process.env.ORDER_SELLER_PROJECTION_ENABLED;
  } else {
    process.env.ORDER_SELLER_PROJECTION_ENABLED = originalFlag;
  }
  console.log("  ✓ Fallback path and no-op sync verified");

  console.log("\n==================================================");
  console.log("🎉 ALL SELLER PROJECTION INVARIANTS PASSED!");
  console.log("==================================================");
}

runSellerOrderProjectionTests().catch((error) => {
  console.error("Seller projection test failed:", error);
  process.exit(1);
});
