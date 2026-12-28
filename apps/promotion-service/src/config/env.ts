import { z } from "zod";
import {
  validateClerkSecretKey,
  validateInternalServiceSecret,
} from "@repo/types";

const EnvSchema = z
  .object({
    PORT: z.coerce.number().default(8016),
    HOST: z.string().default("0.0.0.0"),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    DATABASE_URL: z
      .string()
      .default(
        "postgresql://postgres:password123@localhost:5432/larekmart_promotion_db",
      ),
    REDIS_URL: z.string().default("redis://localhost:6379"),
    REDIS_KEY_PREFIX: z.string().default("promotion:v1:"),
    KAFKA_BROKERS: z
      .string()
      .default("localhost:9094,localhost:9095,localhost:9096"),
    KAFKA_CLIENT_ID: z.string().default("promotion-service"),
    KAFKA_GROUP_ID: z.string().default("promotion-service-group"),
    CLERK_SECRET_KEY: z.string().default("CLERK_SECRET_KEY_PLACEHOLDER"),
    CLERK_PUBLISHABLE_KEY: z
      .string()
      .default("pk_test_Y2xlcmsuZXhhbXBsZS5jb20k"),
    INTERNAL_SERVICE_SECRET: z
      .string()
      .default("dev-shared-internal-secret-larekmart"),
  })
  .superRefine((data, ctx) => {
    try {
      validateInternalServiceSecret(
        data.INTERNAL_SERVICE_SECRET,
        data.NODE_ENV,
        "promotion-service",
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
        "promotion-service",
      );
    } catch (err: any) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLERK_SECRET_KEY"],
        message: err.message,
      });
    }
  });

export const env = EnvSchema.parse(process.env);
export type Env = z.infer<typeof EnvSchema>;
