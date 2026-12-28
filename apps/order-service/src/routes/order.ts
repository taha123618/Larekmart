import { FastifyInstance } from "fastify";
import {
  shouldBeAdmin,
  shouldBeSeller,
  shouldBeUser,
} from "../middleware/authMiddleware";
import { Order, createOutboxEvent, mongoose } from "@repo/order-db";
import { startOfMonth, subMonths } from "date-fns";
import {
  OrderChartType,
  CreateCodOrderSchema,
  type CreateCodOrderInput,
  verifyPriceQuoteToken,
} from "@repo/types";
import { createLogger, measureAsync } from "@repo/monitoring";
import {
  getCachedOrderChart,
  setCachedOrderChart,
} from "../cache/order-chart-cache";
import { fetchSellerOrdersCoalesced } from "../cache/seller-orders-cache.js";
import { dispatchViaOutbox } from "../outbox/outbox-relay.js";
import { executeWithIdempotency } from "../middleware/idempotency.js";
import {
  getReconciliationStatusSnapshot,
  runFinancialReconciliationSweep,
} from "../utils/reconciliation.js";
import {
  readSellerOrdersWithProjection,
  syncSellerOrderProjection,
} from "../projections/seller-order-projection.js";

/**
 * Resolves server-authoritative unit prices (in paisa) for COD line items.
 *
 * The client-declared per-product price is ignored; the product database is
 * the only price authority. Throws when any productId is unknown to the
 * catalog so a manipulated payload cannot create a mispriced order.
 */
const getServerProductPricesPaisa = async (
  productIds: number[],
): Promise<Map<number, number>> => {
  const uniqueIds = Array.from(new Set(productIds));

  const { prisma } = await import("@repo/product-db");
  const products = await prisma.product.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, price: true },
  });

  const prices = new Map<number, number>();
  for (const product of products) {
    prices.set(product.id, product.price * 100);
  }
  return prices;
};

/**
 * Recomputes the authoritative COD total (paisa) from server prices and the
 * declared order components: items + shipping + COD fee - discount + tax.
 */
export const computeCodOrderTotalPaisa = (
  body: CreateCodOrderInput,
  serverPrices: Map<number, number>,
): number => {
  const itemsTotal = body.products.reduce(
    (sum, product) =>
      sum + (serverPrices.get(product.productId) ?? 0) * product.quantity,
    0,
  );
  return Math.max(
    0,
    itemsTotal +
      (body.shippingRateAmount ?? 0) +
      (body.codFee ?? 0) -
      body.discountTotal +
      body.taxTotal,
  );
};

const logger = createLogger("order-service:routes");

export const orderRoute = async (fastify: FastifyInstance) => {
  fastify.get(
    "/user-orders",
    { preHandler: shouldBeUser },
    async (request, reply) => {
      const { limit: rawLimit, page: rawPage } = (request.query || {}) as {
        limit?: string | number;
        page?: string | number;
      };
      const parsedLimit = Number(rawLimit);
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit > 0
          ? Math.min(Math.floor(parsedLimit), 200)
          : 50;
      const parsedPage = Number(rawPage);
      const page =
        Number.isFinite(parsedPage) && parsedPage > 0
          ? Math.floor(parsedPage)
          : 1;
      const skip = (page - 1) * limit;

      const { result: orders } = await measureAsync(
        "db.order.findUserOrders",
        async () => {
          return await Order.find({ userId: request.userId })
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit);
        },
      );
      return reply.send(orders);
    },
  );

  fastify.get(
    "/seller-orders",
    { preHandler: shouldBeSeller },
    async (request, reply) => {
      const { sellerId, limit } = request.query as {
        sellerId?: string;
        limit?: number;
      };

      // SEC-01 IDOR & Data Exposure Remediation:
      // Scope query strictly to the authenticated seller identity unless caller is an admin.
      const isAdmin = request.userRole === "admin";
      if (!isAdmin && sellerId && sellerId !== request.userId) {
        return reply.status(403).send({
          message: "Access forbidden: you cannot query orders of other sellers",
        });
      }

      const effectiveSellerId = isAdmin ? sellerId : request.userId;
      if (!isAdmin && !effectiveSellerId) {
        return reply.status(400).send({
          message: "Seller identity required to access seller orders",
        });
      }

      const query: Record<string, unknown> = {};
      if (effectiveSellerId) {
        query.$or = [
          { sellerId: effectiveSellerId },
          { "products.sellerId": effectiveSellerId },
        ];
      }

      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);

      const orders = await fetchSellerOrdersCoalesced(
        effectiveSellerId || "all",
        safeLimit,
        async () => {
          const authoritativeFetch = async () => {
            const { result } = await measureAsync(
              "db.order.findSellerOrders",
              async () => {
                return await Order.find(query)
                  .limit(safeLimit)
                  .sort({ createdAt: -1 });
              },
            );
            return result;
          };
          if (!effectiveSellerId) return authoritativeFetch();
          return readSellerOrdersWithProjection(
            effectiveSellerId,
            safeLimit,
            authoritativeFetch,
          );
        },
      );
      return reply.send(orders);
    },
  );

  fastify.get(
    "/orders",
    { preHandler: shouldBeUser },
    async (request, reply) => {
      const isAdmin = request.userRole === "admin";
      const isSeller = request.userRole === "seller";
      const { sellerId, limit } = request.query as {
        sellerId?: string;
        limit?: number;
      };
      const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);

      if (isSeller) {
        const effectiveSellerId =
          sellerId && isAdmin ? sellerId : request.userId;
        const query: Record<string, unknown> = {};
        if (effectiveSellerId) {
          query.$or = [
            { sellerId: effectiveSellerId },
            { "products.sellerId": effectiveSellerId },
          ];
        }
        const orders = await fetchSellerOrdersCoalesced(
          effectiveSellerId || "all",
          safeLimit,
          async () => {
            const authoritativeFetch = async () => {
              const { result } = await measureAsync(
                "db.order.findSellerOrders",
                async () => {
                  return await Order.find(query)
                    .limit(safeLimit)
                    .sort({ createdAt: -1 });
                },
              );
              return result;
            };
            if (!effectiveSellerId) return authoritativeFetch();
            return readSellerOrdersWithProjection(
              effectiveSellerId,
              safeLimit,
              authoritativeFetch,
            );
          },
        );
        return reply.send(orders);
      }

      if (isAdmin) {
        const query: Record<string, unknown> = {};
        if (sellerId) {
          query.$or = [{ sellerId }, { "products.sellerId": sellerId }];
        }
        const orders = await Order.find(query)
          .limit(safeLimit)
          .sort({ createdAt: -1 });
        return reply.send(orders);
      }

      // Default: customer orders for authenticated user
      const orders = await Order.find({ userId: request.userId })
        .limit(safeLimit)
        .sort({ createdAt: -1 });
      return reply.send(orders);
    },
  );

  fastify.get(
    "/orders/:id",
    { preHandler: shouldBeUser },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        return reply.status(400).send({ message: "Invalid order ID format" });
      }
      const order = await Order.findById(id);
      if (!order) {
        return reply.status(404).send({ message: "Order not found" });
      }

      // Prevent IDOR: Ensure only the owning user, assigned seller, or an administrator can access this order
      const isOwner = order.userId === request.userId;
      const isAdmin = request.userRole === "admin";
      const isAssignedSeller =
        request.userRole === "seller" &&
        (order.sellerId === request.userId ||
          order.products.some((p: any) => p.sellerId === request.userId));

      if (!isOwner && !isAdmin && !isAssignedSeller) {
        return reply
          .status(403)
          .send({ message: "Access forbidden: order does not belong to you" });
      }

      return reply.send(order);
    },
  );

  fastify.post(
    "/orders/cod",
    { preHandler: shouldBeUser },
    async (request, reply) => {
      const parsed = CreateCodOrderSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          message: "Invalid order payload",
          errors: parsed.error.flatten().fieldErrors,
        });
      }

      const body = parsed.data;

      return executeWithIdempotency(
        request,
        reply,
        async () => {
          // Price integrity: line items are priced authoritatively.
          // Fast-path: If a signed pricing quote token is provided from pricing-service,
          // verify it cryptographically in 0 DB hops (constant-time timingSafeEqual).
          // Fallback (dev/test): Query product database directly if token is absent.
          let serverPrices: Map<number, number>;

          if (body.signedQuoteToken) {
            const verification = verifyPriceQuoteToken(body.signedQuoteToken);
            if (!verification.valid) {
              const err = new Error(
                `Invalid or expired pricing quote token (${verification.reason})`,
              );
              (err as any).statusCode = 400;
              throw err;
            }

            serverPrices = new Map<number, number>();
            for (const item of verification.payload.items) {
              serverPrices.set(item.productId, item.unitPricePaisa);
            }
          } else if (process.env.NODE_ENV === "production") {
            const err = new Error(
              "A signed pricing quote (signedQuoteToken) is required in production to protect datastore pools",
            );
            (err as any).statusCode = 400;
            throw err;
          } else {
            try {
              serverPrices = await getServerProductPricesPaisa(
                body.products.map((product) => product.productId),
              );
            } catch {
              const err = new Error(
                "Unable to verify product prices, please retry shortly",
              );
              (err as any).statusCode = 502;
              throw err;
            }
          }

          const missingProduct = body.products.find(
            (product) => !serverPrices.has(product.productId),
          );
          if (missingProduct) {
            const err = new Error("Order contains an unknown product");
            (err as any).statusCode = 409;
            throw err;
          }

          const serverAmount = computeCodOrderTotalPaisa(body, serverPrices);
          if (serverAmount !== body.amount) {
            const err = new Error(
              "Declared amount does not match server-computed total",
            );
            (err as any).statusCode = 409;
            throw err;
          }

          const newOrder = new Order({
            userId: request.userId,
            email: body.email,
            amount: serverAmount,
            taxAmount: body.taxTotal ?? 0,
            taxCalculationId: body.taxCalculationId || null,
            status: "success",
            paymentMethod: "cod",
            isCod: true,
            carrier: body.carrier || "custom",
            shippingAddress: body.shippingAddress,
            products: body.products.map((product) => ({
              name: String(product.productId),
              quantity: product.quantity,
              price: serverPrices.get(product.productId) ?? 0,
            })),
          });

          const buildOutboxPayload = (savedDoc: typeof newOrder) => ({
            orderId: savedDoc._id.toString(),
            userId: savedDoc.userId,
            reservationId: body.reservationId || null,
            couponCode: body.couponCode || null,
            taxCalculationId: body.taxCalculationId || null,
            taxAmount: body.taxTotal ?? 0,
            email: savedDoc.email,
            deviceFingerprint:
              body.deviceFingerprint ||
              (request.headers["x-device-fingerprint"] as string) ||
              null,
            amount: savedDoc.amount,
            status: savedDoc.status,
            paymentMethod: "cod",
            isCod: true,
            codAmount: savedDoc.amount,
            codFee: body.codFee ?? 0,
            carrier: body.carrier || "custom",
            serviceType: body.serviceType || "standard",
            shippingRateAmount: body.shippingRateAmount ?? 0,
            shippingAddress: body.shippingAddress,
            products: savedDoc.products,
          });

          // Persist COD order + outbox event atomically when MongoDB replica-set sessions are available
          let saved = newOrder;
          let persistedInTx = false;
          if (typeof mongoose.startSession === "function") {
            const session = await mongoose.startSession();
            try {
              await session.withTransaction(async () => {
                saved = await newOrder.save({ session });
                await createOutboxEvent(
                  "order.created",
                  buildOutboxPayload(saved),
                  { session },
                );
              });
              persistedInTx = true;
            } catch (txErr: any) {
              const msg = String(txErr?.message ?? "");
              const isStandaloneMongo =
                txErr?.code === 20 ||
                msg.includes("Transaction numbers are only allowed") ||
                msg.includes("replica set");
              if (!isStandaloneMongo) {
                throw txErr;
              }
            } finally {
              await session.endSession().catch(() => {});
            }
          }

          if (!persistedInTx) {
            if (process.env.NODE_ENV === "production") {
              const err = new Error(
                "Transactional order persistence requires a MongoDB replica set",
              );
              (err as any).statusCode = 503;
              throw err;
            }
            saved = await newOrder.save();
            await dispatchViaOutbox("order.created", buildOutboxPayload(saved));
          }

          await syncSellerOrderProjection(saved);

          logger.info(`COD Order created with ID: ${saved._id}`);

          return { statusCode: 201, data: saved };
        },
        { prefix: "order:cod:", requireKey: true },
      );
    },
  );

  // Update order status/tracking by assigned seller or admin
  fastify.patch(
    "/orders/:id",
    { preHandler: shouldBeSeller },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        return reply.status(400).send({ message: "Invalid order ID format" });
      }

      const order = await Order.findById(id);
      if (!order) {
        return reply.status(404).send({ message: "Order not found" });
      }

      const isAdmin = request.userRole === "admin";
      const isAssignedSeller =
        order.sellerId === request.userId ||
        order.products.some((p: any) => p.sellerId === request.userId);

      if (!isAdmin && !isAssignedSeller) {
        return reply.status(403).send({
          message:
            "Access forbidden: you cannot update an order you do not own",
        });
      }

      const body = request.body as {
        status?: string;
        carrier?: string;
        trackingNumber?: string;
      };

      const validStatuses = [
        "success",
        "failed",
        "pending_confirmation",
        "confirmed",
        "processing",
        "shipped",
        "delivered",
        "cancelled_out_of_stock",
        "cancelled_tax_mismatch",
        "cancelled",
        "fraud_blocked",
        "refund_pending",
        "refunded",
      ] as const;
      type OrderStatus = (typeof validStatuses)[number];

      if (body.status && validStatuses.includes(body.status as OrderStatus)) {
        order.status = body.status as OrderStatus;
      }
      if (body.carrier) {
        order.carrier = body.carrier;
      }

      await order.save();
      await syncSellerOrderProjection(order);

      // Dispatch order.status.updated via transactional outbox
      await dispatchViaOutbox("order.status.updated", {
        orderId: order._id.toString(),
        userId: order.userId,
        status: order.status,
        carrier: order.carrier,
        trackingNumber: body.trackingNumber || null,
        updatedAt: new Date().toISOString(),
      });

      return reply.send(order); // nosemgrep
    },
  );

  fastify.get(
    "/order-chart",
    { preHandler: shouldBeAdmin },
    async (request, reply) => {
      // Serve the chart from Redis when it is warm; the aggregation below is the
      // expensive path this cache exists to skip.
      const cached = await getCachedOrderChart();
      if (cached) return reply.send(cached);

      const now = new Date();
      const sixMonthsAgo = startOfMonth(subMonths(now, 5));

      const { result: raw } = await measureAsync(
        "db.order.aggregateChart",
        async () => {
          return await Order.aggregate([
            {
              $match: {
                createdAt: { $gte: sixMonthsAgo, $lte: now },
              },
            },
            {
              $group: {
                _id: {
                  year: { $year: "$createdAt" },
                  month: { $month: "$createdAt" },
                },
                total: { $sum: 1 },
                successful: {
                  $sum: {
                    $cond: [{ $eq: ["$status", "success"] }, 1, 0],
                  },
                },
              },
            },
            {
              $project: {
                _id: 0,
                year: "$_id.year",
                month: "$_id.month",
                total: 1,
                successful: 1,
              },
            },
            {
              $sort: { year: 1, month: 1 },
            },
          ]);
        },
      );

      const monthNames = [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
      ];

      const results: OrderChartType[] = [];

      for (let i = 5; i >= 0; i--) {
        const d = subMonths(now, i);
        const year = d.getFullYear();
        const month = d.getMonth() + 1;

        const match = raw.find(
          (item: any) => item.year === year && item.month === month,
        );

        results.push({
          month: monthNames[month - 1] as string,
          total: match ? match.total : 0,
          successful: match ? match.successful : 0,
        });
      }

      await setCachedOrderChart(results);

      logger.debug("Order chart generated successfully");
      return reply.send(results);
    },
  );

  // Admin-only financial & checkout saga reconciliation status and on-demand sweep
  fastify.get(
    "/reconciliation/status",
    { preHandler: shouldBeAdmin },
    async (_request, reply) => {
      const snapshot = await getReconciliationStatusSnapshot();
      return reply.status(200).send(snapshot);
    },
  );

  fastify.post(
    "/reconciliation/sweep",
    { preHandler: shouldBeAdmin },
    async (_request, reply) => {
      const report = await runFinancialReconciliationSweep();
      return reply.status(200).send(report);
    },
  );
};
