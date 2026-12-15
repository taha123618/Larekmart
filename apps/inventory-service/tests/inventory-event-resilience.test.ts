import assert from "node:assert";
import {
  confirmReservationsByReference,
  releaseReservationsByReference,
  prisma,
  ReservationAlreadyConfirmedError,
} from "@repo/inventory-db";

async function runInventoryEventResilienceTests() {
  console.log(
    "=== Inventory Transient DB Error Propagation & Idempotency Tests ===",
  );

  const origFindMany = prisma.inventoryReservation.findMany;
  const origTransaction = prisma.$transaction;

  try {
    // 1. Transient PostgreSQL error inside confirmReservationsByReference MUST propagate
    //    (NEVER swallowed into `[]` which previously caused spurious `inventory.reservation.failed`)
    (prisma.inventoryReservation as any).findMany = async () => [
      { id: "res_transient_1", userId: "usr_1", referenceId: "cs_transient_1" },
    ];
    (prisma as any).$transaction = async () => {
      const dbErr = new Error(
        "Connection terminated unexpectedly (ECONNRESET)",
      );
      (dbErr as any).code = "P2024";
      throw dbErr;
    };

    await assert.rejects(
      () => confirmReservationsByReference("cs_transient_1", "usr_1"),
      /Connection terminated unexpectedly/,
      "Transient DB error MUST propagate out of confirmReservationsByReference so Kafka retries instead of cancelling the paid order",
    );
    console.log(
      "  ✓ Transient PostgreSQL error propagates out of confirmReservationsByReference (no spurious cancellation)",
    );

    // 2. Transient PostgreSQL error inside releaseReservationsByReference MUST also propagate
    await assert.rejects(
      () => releaseReservationsByReference("cs_transient_1", "usr_1"),
      /Connection terminated unexpectedly/,
      "Transient DB error MUST propagate out of releaseReservationsByReference",
    );
    console.log(
      "  ✓ Transient PostgreSQL error propagates out of releaseReservationsByReference",
    );

    // 3. Deterministic terminal domain error (already confirmed) IS skipped safely without crashing
    (prisma as any).$transaction = async () => {
      throw new ReservationAlreadyConfirmedError("res_transient_1");
    };
    const confirmed = await confirmReservationsByReference(
      "cs_transient_1",
      "usr_1",
    );
    assert.deepStrictEqual(confirmed, []);
    console.log(
      "  ✓ Deterministic ReservationAlreadyConfirmedError skipped cleanly without propagating",
    );
  } finally {
    (prisma.inventoryReservation as any).findMany = origFindMany;
    (prisma as any).$transaction = origTransaction;
  }

  console.log("=== ALL INVENTORY EVENT RESILIENCE TESTS PASSED ===");
}

runInventoryEventResilienceTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
