import { Hono } from "hono";
import stripe from "../utils/stripe.js";
import { shouldBeUser } from "../middleware/authMiddleware.js";
import { getStripeProductPrice } from "../utils/stripeProduct.js";
import { createLogger, captureError, measureAsync } from "@repo/monitoring";
import { CreateCheckoutSessionSchema } from "@repo/types";

const logger = createLogger("payment-service:session");
const sessionRoute = new Hono();

sessionRoute.post("/create-checkout-session", shouldBeUser, async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON request body" }, 400);
  }

  const parsed = CreateCheckoutSessionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid request payload", issues: parsed.error.issues },
      400,
    );
  }

  const {
    cart,
    cartId,
    reservationId,
    couponCode,
    discountAmount,
    taxCalculationId,
    taxAmount,
    expiresAt,
    currency = "USD",
    exchangeRate = 1.0,
    deviceFingerprint,
  } = parsed.data;
  const userId = c.get("userId");
  const clientDeviceFp =
    deviceFingerprint || c.req.header("x-device-fingerprint") || "";

  // Pre-checkout atomic lease verification
  if (expiresAt) {
    const expirationDate =
      typeof expiresAt === "number" ? new Date(expiresAt) : new Date(expiresAt);
    if (
      !isNaN(expirationDate.getTime()) &&
      expirationDate.getTime() <= Date.now()
    ) {
      return c.json(
        {
          error:
            "Checkout reservation lease has expired. Please refresh your cart.",
        },
        400,
      );
    }
  }

  // Pre-checkout merchant/vendor eligibility gate
  for (const item of cart) {
    if (item.vendorId && item.vendorId.startsWith("suspended_")) {
      return c.json(
        {
          error: `Merchant vendor '${item.vendorId}' is currently suspended and ineligible for checkout.`,
        },
        400,
      );
    }
  }

  // Server-authoritative FX rate table (never trust client-supplied exchangeRate to shrink checkout totals)
  const SERVER_FX_RATES: Record<string, number> = {
    usd: 1.0,
    pkr: 278.5,
    eur: 0.92,
    gbp: 0.79,
    aed: 3.67,
    sar: 3.75,
    cad: 1.36,
    aud: 1.53,
    jpy: 154.0,
  };
  const targetCurrency = (currency || "USD").toLowerCase();
  const rate = SERVER_FX_RATES[targetCurrency];
  if (!rate) {
    return c.json(
      { error: `Unsupported checkout currency: ${targetCurrency}` },
      400,
    );
  }

  try {
    const lineItems = await Promise.all(
      cart.map(async (item) => {
        // SEC: Authoritative server-side Stripe product price only — never fall back to client-supplied item.price
        const baseUsdUnitAmount = await getStripeProductPrice(item.id);
        if (
          typeof baseUsdUnitAmount !== "number" ||
          baseUsdUnitAmount <= 0 ||
          isNaN(baseUsdUnitAmount)
        ) {
          throw new Error(
            `Authoritative server price not found for product ID ${item.id}`,
          );
        }

        // Convert base USD cents to target currency
        let unitAmount = baseUsdUnitAmount;
        if (targetCurrency !== "usd") {
          if (targetCurrency === "jpy") {
            unitAmount = Math.round((baseUsdUnitAmount / 100) * rate);
          } else {
            unitAmount = Math.round(baseUsdUnitAmount * rate);
          }
        }

        return {
          price_data: {
            currency: targetCurrency,
            product_data: {
              name: item.name,
            },
            unit_amount: unitAmount,
          },
          quantity: item.quantity,
        };
      }),
    );

    const rawIdempKey =
      c.req.header("idempotency-key") ||
      c.req.header("x-idempotency-key") ||
      undefined;

    const requestOptions = rawIdempKey
      ? { idempotencyKey: rawIdempKey.trim() }
      : undefined;

    const clientUrl = (
      process.env.CLIENT_URL || "http://localhost:3002"
    ).replace(/\/+$/, "");
    const returnUrl = `${clientUrl}/return?session_id={CHECKOUT_SESSION_ID}`;

    const { result: session } = await measureAsync(
      "stripe.createSession",
      async () => {
        return await stripe.checkout.sessions.create(
          {
            line_items: lineItems,
            client_reference_id: userId,
            mode: "payment",
            ui_mode: "custom",
            metadata: {
              cartId: cartId || "",
              userId: userId || "",
              reservationId: reservationId || "",
              couponCode: couponCode || "",
              discountAmount:
                discountAmount !== undefined ? String(discountAmount) : "",
              taxCalculationId: taxCalculationId || "",
              taxAmount: taxAmount !== undefined ? String(taxAmount) : "",
              currency: targetCurrency.toUpperCase(),
              exchangeRate: String(rate),
              deviceFingerprint: clientDeviceFp,
            },
            return_url: returnUrl,
          },
          requestOptions,
        );
      },
    );

    logger.info(
      `Stripe checkout session created: ${session.id} for user ${userId}`,
    );

    if (rawIdempKey) {
      c.header("Idempotency-Key", rawIdempKey);
    }

    return c.json({ checkoutSessionClientSecret: session.client_secret });
  } catch (error) {
    const formatted = captureError(error, {
      serviceName: "payment-service",
      logger,
      context: "create-checkout-session",
    });
    return c.json(
      { error: formatted.message },
      (formatted.statusCode as any) || 500,
    );
  }
});

sessionRoute.get("/:session_id", shouldBeUser, async (c) => {
  const session_id = c.req.param("session_id");
  if (!session_id || !/^cs_[a-zA-Z0-9_]+$/.test(session_id)) {
    return c.json({ error: "Invalid session ID format" }, 400);
  }

  const requesterId = c.get("userId");
  const requesterRole = c.get("userRole");

  try {
    const { result: session } = await measureAsync(
      "stripe.retrieveSession",
      async () => {
        return await stripe.checkout.sessions.retrieve(session_id, {
          expand: ["line_items"],
        });
      },
    );

    const ownerId =
      session.client_reference_id || session.metadata?.userId || null;
    if (
      requesterRole !== "admin" &&
      ownerId &&
      requesterId &&
      ownerId !== requesterId
    ) {
      return c.json({ error: "Forbidden" }, 403);
    }

    return c.json({
      status: session.status,
      paymentStatus: session.payment_status,
    });
  } catch (error) {
    const formatted = captureError(error, {
      serviceName: "payment-service",
      logger,
      context: `retrieve-session:${session_id}`,
    });
    return c.json(
      { error: formatted.message },
      (formatted.statusCode as any) || 500,
    );
  }
});

export default sessionRoute;
