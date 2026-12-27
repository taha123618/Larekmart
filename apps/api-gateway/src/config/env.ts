import { z } from "zod";
import {
  DEFAULT_INTERNAL_SECRET,
  validateClerkSecretKey,
  validateInternalServiceSecret,
} from "@repo/types";

export { DEFAULT_INTERNAL_SECRET };

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    PORT: z.coerce.number().default(8080),
    HOST: z.string().default("0.0.0.0"),

    // Number of trusted reverse-proxy hops (or "false"/"true"). Defaults to
    // false so a directly exposed gateway cannot be fooled by a spoofed
    // X-Forwarded-For header. Set to 1 when running behind a trusted ingress.
    TRUST_PROXY: z.string().default("false"),

    // CORS
    CORS_ORIGIN: z
      .string()
      .default(
        "http://localhost:3000,http://localhost:3002,http://localhost:3003,http://localhost:3004",
      ),

    // Clerk Auth
    CLERK_PUBLISHABLE_KEY: z
      .string()
      .default("pk_test_Y2xlcmsuZXhhbXBsZS5jb20k"),
    CLERK_SECRET_KEY: z
      .string()
      .default("sk_test_fake_secret_key_for_testing_12345"),

    // Internal Service Secret for propagation to backend services
    INTERNAL_SERVICE_SECRET: z.string().default(DEFAULT_INTERNAL_SECRET),

    // Redis
    REDIS_URL: z.string().default("redis://localhost:6379"),
    REDIS_KEY_PREFIX: z.string().default("gateway:v1:"),

    // Downstream Microservices
    PRODUCT_SERVICE_URL: z.string().default("http://localhost:8000"),
    ORDER_SERVICE_URL: z.string().default("http://localhost:8001"),
    PAYMENT_SERVICE_URL: z.string().default("http://localhost:8002"),
    AUTH_SERVICE_URL: z.string().default("http://localhost:8003"),
    ANALYTIC_SERVICE_URL: z.string().default("http://localhost:8004"),
    NOTIFICATION_SERVICE_URL: z.string().default("http://localhost:8005"),
    SEARCH_SERVICE_URL: z.string().default("http://localhost:8006"),
    INVENTORY_SERVICE_URL: z.string().default("http://localhost:8007"),
    RECOMMENDATION_SERVICE_URL: z.string().default("http://localhost:8008"),
    CART_SERVICE_URL: z.string().default("http://localhost:8009"),
    CATALOG_SERVICE_URL: z.string().default("http://localhost:8010"),
    SHIPPING_SERVICE_URL: z.string().default("http://localhost:8011"),
    USER_SERVICE_URL: z.string().default("http://localhost:8012"),
    MEDIA_SERVICE_URL: z.string().default("http://localhost:8013"),
    REVIEW_SERVICE_URL: z.string().default("http://localhost:8014"),
    WISHLIST_SERVICE_URL: z.string().default("http://localhost:8015"),
    PROMOTION_SERVICE_URL: z.string().default("http://localhost:8016"),
    TAX_SERVICE_URL: z.string().default("http://localhost:8017"),
    RETURN_SERVICE_URL: z.string().default("http://localhost:8018"),
    PRICING_SERVICE_URL: z.string().default("http://localhost:8019"),
    VENDOR_SERVICE_URL: z.string().default("http://localhost:8020"),
    SELLER_SERVICE_URL: z.string().default("http://localhost:8021"),
    COMMISSION_SERVICE_URL: z.string().default("http://localhost:8022"),
    PAYOUT_SERVICE_URL: z.string().default("http://localhost:8023"),
    FRAUD_SERVICE_URL: z.string().default("http://localhost:8024"),
    SUPPORT_SERVICE_URL: z.string().default("http://localhost:8025"),
    CHAT_SERVICE_URL: z.string().default("http://localhost:8026"),

    // Cell-based routing (Milestone 4). Disabled by default so single-cell
    // deployments keep static route targets.
    CELLS_ENABLED: z.string().default("false"),
    CELL_ID: z.string().default("cell-a"),
    CELL_ROUTING_TABLE: z.string().default(""),
    CELL_ROUTING_TABLE_PATH: z.string().default(""),

    // Multi-region routing (Milestone 5). Disabled by default (active-passive).
    REGIONS_ENABLED: z.string().default("false"),
    REGION_ID: z.string().default("us-east-1"),
    REGION_ROUTING_TABLE: z.string().default(""),
    REGION_ROUTING_TABLE_PATH: z.string().default(""),
  })
  .superRefine((data, ctx) => {
    try {
      validateInternalServiceSecret(
        data.INTERNAL_SERVICE_SECRET,
        data.NODE_ENV,
        "api-gateway",
      );
    } catch (err: any) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["INTERNAL_SERVICE_SECRET"],
        message: err.message,
      });
    }

    try {
      validateClerkSecretKey(
        data.CLERK_SECRET_KEY,
        data.NODE_ENV,
        "api-gateway",
      );
    } catch (err: any) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLERK_SECRET_KEY"],
        message: err.message,
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

function parseEnv(): Env {
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    console.error(
      "Invalid environment variables in api-gateway:",
      result.error.format(),
    );
    process.exit(1);
  }
  return result.data;
}

export const env = parseEnv();
