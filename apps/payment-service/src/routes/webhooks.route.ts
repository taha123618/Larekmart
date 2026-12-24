import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import Stripe from "stripe";
import stripe from "../utils/stripe";
import { redis } from "../utils/redis";
import { publishPaymentEventDurably } from "../outbox/payment-redis-outbox.js";
import {
  getPaymentLedgerStore,
  type WebhookInboxClaim,
} from "../db/payment-ledger.store.js";
import { createEventAttestation } from "@repo/kafka";
import { createLogger, captureError } from "@repo/monitoring";

const logger = createLogger("payment-service:webhooks");
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET as string;
const webhookRoute = new Hono();

webhookRoute.get("/", (c) => {
  return c.json({
    status: "ok webhook",
    uptime: process.uptime(),
    timestamp: Date.now(),
  });
});

webhookRoute.post("/stripe", async (c) => {
  const body = await c.req.text();
  const sig = c.req.header("stripe-signature");

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(body, sig!, webhookSecret);
  } catch (error) {
    captureError(error, {
      serviceName: "payment-service",
      logger,
      context: "stripe.webhook.signatureVerification",
    });
    return c.json({ error: "Webhook verification failed!" }, 400);
  }

  logger.info(`Received Stripe webhook event: ${event.type}`);

  // Durable PostgreSQL inbox is the source of truth for webhook dedupe and
  // claim fencing. Redis is only a best-effort coordination marker.
  const store = getPaymentLedgerStore();
  const claimToken = randomUUID();
  const inboxLeaseMs = Number.parseInt(
    process.env.PAYMENT_WEBHOOK_INBOX_LEASE_MS ?? "60000",
    10,
  );
  const markerKey = `stripe:event:${event.id}`;

  let claim: WebhookInboxClaim;
  try {
    claim = await store.claimWebhookEvent("stripe", event.id, claimToken, {
      leaseTtlMs: inboxLeaseMs,
    });
  } catch (inboxErr) {
    // Fail closed: without the durable inbox we cannot guarantee idempotent
    // processing, so return 500 and let Stripe retry safely.
    captureError(inboxErr, {
      serviceName: "payment-service",
      logger,
      context: "stripe.webhook.inboxClaim",
    });
    return c.json({ error: "Failed to claim Stripe webhook event" }, 500);
  }

  if (claim.outcome === "DUPLICATE") {
    logger.info(
      `Duplicate Stripe webhook event detected and skipped: ${event.id} (type: ${event.type})`,
    );
    return c.json({ received: true, duplicate: true });
  }
  if (claim.outcome === "IN_FLIGHT") {
    logger.warn(
      `Stripe webhook event ${event.id} is already in-flight in the durable inbox; returning 503 so Stripe retries safely`,
    );
    return c.json(
      { error: "Webhook event currently processing; please retry" },
      503,
    );
  }

  await redis.client
    .set(markerKey, "PROCESSING", "EX", 60)
    .catch(() => { });

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object as Stripe.Checkout.Session;

        const lineItems = await stripe.checkout.sessions.listLineItems(
          session.id,
        );

        const amount = session.amount_total ?? 0;
        const attestation = createEventAttestation({
          sessionId: session.id,
          referenceId: session.id,
          amount,
          userId: session.client_reference_id,
        });

        await publishPaymentEventDurably(
          "payment.successful",
          {
            sessionId: session.id,
            referenceId: session.id,
            cartId: session.metadata?.cartId || null,
            reservationId: session.metadata?.reservationId || null,
            couponCode: session.metadata?.couponCode || null,
            taxCalculationId: session.metadata?.taxCalculationId || null,
            taxAmount: session.metadata?.taxAmount
              ? parseFloat(session.metadata.taxAmount)
              : 0,
            userId: session.client_reference_id,
            email: session.customer_details?.email,
            deviceFingerprint: session.metadata?.deviceFingerprint || null,
            amount,
            status: session.payment_status === "paid" ? "success" : "failed",
            products: lineItems.data.map((item) => ({
              name: item.description,
              quantity: item.quantity,
              price: item.price?.unit_amount,
            })),
            attestation,
          },
          session.id,
          { store, eventKey: `stripe:${event.id}:payment.successful` },
        );
        logger.info(
          `Dispatched payment.successful event for session: ${session.id}`,
        );
        break;
      }

      case "checkout.session.expired": {
        const session = event.data.object as Stripe.Checkout.Session;
        await publishPaymentEventDurably(
          "payment.failed",
          {
            sessionId: session.id,
            referenceId: session.id,
            cartId: session.metadata?.cartId || null,
            reservationId: session.metadata?.reservationId || null,
            userId: session.client_reference_id || null,
            deviceFingerprint: session.metadata?.deviceFingerprint || null,
            reason: "checkout_session_expired",
            timestamp: new Date().toISOString(),
          },
          session.id,
          { store, eventKey: `stripe:${event.id}:payment.failed` },
        );
        logger.info(
          `Dispatched payment.failed event for expired checkout session: ${session.id}`,
        );
        break;
      }

      case "payment_intent.payment_failed": {
        const intent = event.data.object as Stripe.PaymentIntent;
        await publishPaymentEventDurably(
          "payment.failed",
          {
            paymentIntentId: intent.id,
            referenceId: intent.id,
            reservationId: intent.metadata?.reservationId || null,
            userId: intent.metadata?.userId || null,
            reason:
              intent.last_payment_error?.message || "payment_intent_failed",
            timestamp: new Date().toISOString(),
          },
          intent.id,
          { store, eventKey: `stripe:${event.id}:payment.failed` },
        );
        logger.info(
          `Dispatched payment.failed event for failed payment_intent: ${intent.id}`,
        );
        break;
      }

      case "charge.dispute.created": {
        const dispute = event.data.object as Stripe.Dispute;
        const chargeId =
          typeof dispute.charge === "string"
            ? dispute.charge
            : dispute.charge?.id;
        const paymentIntentId =
          typeof dispute.payment_intent === "string"
            ? dispute.payment_intent
            : dispute.payment_intent?.id;

        await publishPaymentEventDurably(
          "payment.dispute.created",
          {
            stripeDisputeId: dispute.id,
            chargeId: chargeId || null,
            paymentIntentId: paymentIntentId || null,
            amount: dispute.amount / 100, // standard currency units
            currency: (dispute.currency || "usd").toUpperCase(),
            reason: dispute.reason || "bank_inquiry",
            status: dispute.status,
            timestamp: new Date().toISOString(),
          },
          dispute.id,
          { store, eventKey: `stripe:${event.id}:payment.dispute.created` },
        );
        logger.info(
          `Dispatched payment.dispute.created event for stripeDisputeId: ${dispute.id}`,
        );
        break;
      }

      case "charge.dispute.closed": {
        const dispute = event.data.object as Stripe.Dispute;
        await publishPaymentEventDurably(
          "payment.dispute.closed",
          {
            stripeDisputeId: dispute.id,
            status: dispute.status,
            won: dispute.status === "won",
            timestamp: new Date().toISOString(),
          },
          dispute.id,
          { store, eventKey: `stripe:${event.id}:payment.dispute.closed` },
        );
        logger.info(
          `Dispatched payment.dispute.closed event for stripeDisputeId: ${dispute.id} (status: ${dispute.status})`,
        );
        break;
      }

      default:
        break;
    }

    const completed = await store.completeWebhookEvent(
      "stripe",
      event.id,
      claimToken,
    );
    if (!completed) {
      logger.warn(
        `Stripe webhook event ${event.id} lost its durable inbox claim before completion; a newer delivery owns the event`,
      );
    }
    await redis.client
      .set(markerKey, "COMPLETED", "EX", 86400)
      .catch(() => { });
    return c.json({ received: true });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    await store
      .releaseWebhookEventClaim("stripe", event.id, claimToken, errorMsg)
      .catch((releaseErr) => {
        logger.error(
          `Failed to release Stripe webhook inbox claim for ${event.id}`,
          releaseErr,
        );
      });
    await redis.client.del(markerKey).catch(() => { });
    captureError(err, {
      serviceName: "payment-service",
      logger,
      context: "stripe.webhook.eventProcessing",
    });
    return c.json({ error: "Failed to process Stripe webhook event" }, 500);
  }
});

export default webhookRoute;
