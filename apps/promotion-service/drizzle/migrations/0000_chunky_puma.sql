CREATE TABLE "coupon_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promotion_id" uuid NOT NULL,
	"code" varchar(100) NOT NULL,
	"max_redemptions" integer,
	"redemptions_count" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" varchar(50) DEFAULT 'PROMOTION' NOT NULL,
	"entity_id" varchar(255) NOT NULL,
	"action" varchar(100) NOT NULL,
	"performed_by" varchar(255),
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promotion_id" uuid NOT NULL,
	"total_budget" numeric(14, 2) NOT NULL,
	"reserved_amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"spent_amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"currency" varchar(10) DEFAULT 'USD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promotion_id" uuid NOT NULL,
	"coupon_id" uuid,
	"reservation_id" uuid,
	"user_id" varchar(255),
	"order_id" varchar(255) NOT NULL,
	"discount_amount" numeric(12, 2) NOT NULL,
	"redeemed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promotion_id" uuid NOT NULL,
	"coupon_id" uuid,
	"user_id" varchar(255),
	"guest_id" varchar(255),
	"order_id" varchar(255),
	"discount_amount" numeric(12, 2) NOT NULL,
	"status" varchar(50) DEFAULT 'RESERVED' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"committed_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promotion_id" uuid NOT NULL,
	"min_order_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"customer_segment" varchar(50) DEFAULT 'ALL' NOT NULL,
	"max_per_customer" integer DEFAULT 1 NOT NULL,
	"global_limit" integer,
	"usage_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotion_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"promotion_id" uuid NOT NULL,
	"target_type" varchar(50) NOT NULL,
	"target_id" varchar(255),
	"rule_type" varchar(50) DEFAULT 'INCLUDE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"type" varchar(50) NOT NULL,
	"discount_value" numeric(12, 2) NOT NULL,
	"max_discount_amount" numeric(12, 2),
	"status" varchar(50) DEFAULT 'DRAFT' NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"is_stackable" boolean DEFAULT false NOT NULL,
	"start_date" timestamp with time zone NOT NULL,
	"end_date" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "coupon_codes" ADD CONSTRAINT "coupon_codes_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_budgets" ADD CONSTRAINT "promotion_budgets_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_coupon_id_coupon_codes_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon_codes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_redemptions" ADD CONSTRAINT "promotion_redemptions_reservation_id_promotion_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."promotion_reservations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_reservations" ADD CONSTRAINT "promotion_reservations_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_reservations" ADD CONSTRAINT "promotion_reservations_coupon_id_coupon_codes_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupon_codes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_rules" ADD CONSTRAINT "promotion_rules_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_targets" ADD CONSTRAINT "promotion_targets_promotion_id_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."promotions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_codes_code_unique" ON "coupon_codes" USING btree ("code");--> statement-breakpoint
CREATE INDEX "coupon_codes_promo_idx" ON "coupon_codes" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "coupon_codes_active_idx" ON "coupon_codes" USING btree ("is_active");--> statement-breakpoint
CREATE INDEX "promotion_audit_entity_idx" ON "promotion_audit_logs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "promotion_audit_created_idx" ON "promotion_audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_budgets_promo_unique" ON "promotion_budgets" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_order_idx" ON "promotion_redemptions" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_promo_idx" ON "promotion_redemptions" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_user_idx" ON "promotion_redemptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "promotion_redemptions_redeemed_idx" ON "promotion_redemptions" USING btree ("redeemed_at");--> statement-breakpoint
CREATE INDEX "promotion_reservations_promo_idx" ON "promotion_reservations" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "promotion_reservations_status_idx" ON "promotion_reservations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "promotion_reservations_expires_idx" ON "promotion_reservations" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "promotion_reservations_user_idx" ON "promotion_reservations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "promotion_reservations_guest_idx" ON "promotion_reservations" USING btree ("guest_id");--> statement-breakpoint
CREATE INDEX "promotion_rules_promo_idx" ON "promotion_rules" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "promotion_targets_promo_idx" ON "promotion_targets" USING btree ("promotion_id");--> statement-breakpoint
CREATE INDEX "promotion_targets_lookup_idx" ON "promotion_targets" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "promotions_status_idx" ON "promotions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "promotions_dates_idx" ON "promotions" USING btree ("start_date","end_date");--> statement-breakpoint
CREATE INDEX "promotions_type_idx" ON "promotions" USING btree ("type");--> statement-breakpoint
CREATE INDEX "promotions_priority_idx" ON "promotions" USING btree ("priority");