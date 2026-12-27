import Stripe from "stripe";

const stripeKey =
  process.env.STRIPE_SECRET_KEY || "sk_test_dummy_key_placeholder";
const stripe = new Stripe(stripeKey, {
  apiVersion: "2025-08-27.basil" as any,
  timeout: Number(process.env.STRIPE_TIMEOUT_MS || 15_000),
  maxNetworkRetries: 2,
});

export default stripe;
