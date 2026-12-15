import { Hono } from "hono";
import { shouldBeAdmin, shouldBeUser } from "../middleware/authMiddleware.js";
import {
  getPaymentProviderAdapter,
  type SupportedPaymentProvider,
} from "../adapters/payment-provider.adapter.js";
import {
  getCodCollection,
  getReconciliationHistory,
  reconcilePaymentBatch,
  recordCodCollection,
  remitCodCollection,
  validateReconcileBatch,
} from "../services/reconciliation-cod.service.js";

const operationsRoute = new Hono();
const PROVIDERS = new Set<SupportedPaymentProvider>([
  "STRIPE",
  "JAZZCASH",
  "EASYPAISA",
  "COD",
]);

operationsRoute.post("/providers/intent", shouldBeUser, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const provider = String(
    body.provider || "",
  ).toUpperCase() as SupportedPaymentProvider;
  const orderId = String(body.orderId || "");
  const amount = Number(body.amount);
  if (
    !PROVIDERS.has(provider) ||
    !orderId ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    return c.json({ message: "Invalid provider intent payload" }, 400);
  }
  const adapter = getPaymentProviderAdapter(provider);
  const result = await adapter.createPaymentIntent({
    orderId,
    userId: c.get("userId"),
    amount,
    currency: String(body.currency || "PKR"),
    metadata: body.metadata as Record<string, string> | undefined,
  });
  return c.json(result, 201);
});

operationsRoute.post("/reconcile", shouldBeAdmin, async (c) => {
  const parsed = validateReconcileBatch(await c.req.json().catch(() => ({})));
  if (!parsed.success || !parsed.data) {
    return c.json(
      { message: parsed.error || "Invalid reconciliation payload" },
      400,
    );
  }
  const idempotencyKey =
    c.req.header("idempotency-key") ||
    c.req.header("x-idempotency-key") ||
    undefined;
  const result = await reconcilePaymentBatch(
    parsed.data.records,
    idempotencyKey,
  );
  return c.json(result, 200);
});

operationsRoute.get("/reconcile/summary", shouldBeAdmin, async (c) => {
  const history = await getReconciliationHistory();
  return c.json({ count: history.length, items: history });
});

operationsRoute.post("/cod/collect", shouldBeAdmin, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const orderId = String(body.orderId || "");
  const courierId = String(body.courierId || "");
  const expectedAmount = Number(body.expectedAmount);
  const collectedAmount = Number(body.collectedAmount);
  if (
    !orderId ||
    !courierId ||
    !Number.isFinite(expectedAmount) ||
    expectedAmount <= 0 ||
    !Number.isFinite(collectedAmount) ||
    collectedAmount < 0
  ) {
    return c.json({ message: "Invalid COD collection payload" }, 400);
  }
  const idempotencyKey =
    c.req.header("idempotency-key") ||
    c.req.header("x-idempotency-key") ||
    (body.idempotencyKey ? String(body.idempotencyKey) : undefined);
  try {
    const record = await recordCodCollection({
      orderId,
      courierId,
      userId: body.userId ? String(body.userId) : undefined,
      sellerId: body.sellerId ? String(body.sellerId) : undefined,
      expectedAmount,
      collectedAmount,
      currency: String(body.currency || "PKR"),
      receiptReference: body.receiptReference
        ? String(body.receiptReference)
        : undefined,
      idempotencyKey,
    });
    return c.json({ record }, 201);
  } catch (err: unknown) {
    return c.json(
      {
        message: err instanceof Error ? err.message : "COD collection failed",
      },
      409,
    );
  }
});

operationsRoute.post("/cod/remit", shouldBeAdmin, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const orderId = String(body.orderId || "");
  const remittedAmount = Number(body.remittedAmount);
  const settlementBatchId = String(body.settlementBatchId || "");
  if (
    !orderId ||
    !settlementBatchId ||
    !Number.isFinite(remittedAmount) ||
    remittedAmount <= 0
  ) {
    return c.json({ message: "Invalid COD remittance payload" }, 400);
  }
  const idempotencyKey =
    c.req.header("idempotency-key") ||
    c.req.header("x-idempotency-key") ||
    (body.idempotencyKey ? String(body.idempotencyKey) : undefined);
  try {
    const record = await remitCodCollection({
      orderId,
      remittedAmount,
      settlementBatchId,
      idempotencyKey,
    });
    return c.json({ record }, 200);
  } catch (err: unknown) {
    return c.json(
      { message: err instanceof Error ? err.message : "COD remittance failed" },
      409,
    );
  }
});

operationsRoute.get("/cod/:orderId", shouldBeUser, async (c) => {
  const orderId = c.req.param("orderId");
  const record = await getCodCollection(orderId);
  if (!record) {
    return c.json({ message: "COD record not found" }, 404);
  }
  const callerId = c.get("userId");
  const callerRole = (c.get("userRole") || "").toLowerCase();
  const isPrivileged = callerRole === "admin" || callerRole === "seller";
  const isOwner =
    Boolean(record.userId && record.userId === callerId) ||
    Boolean(record.sellerId && record.sellerId === callerId);
  if (!isPrivileged && !isOwner) {
    return c.json(
      { message: "Forbidden: insufficient permissions for COD record" },
      403,
    );
  }
  return c.json({ record });
});

export default operationsRoute;
