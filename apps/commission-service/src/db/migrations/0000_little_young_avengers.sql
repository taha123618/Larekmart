CREATE TABLE "commission_adjustments" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"calculation_id" varchar(64) NOT NULL,
	"order_id" varchar(128) NOT NULL,
	"return_id" varchar(128),
	"adjustment_type" varchar(32) NOT NULL,
	"amount_adjusted" numeric(12, 2) NOT NULL,
	"reason" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commission_calculations" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"order_id" varchar(128) NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"subtotal" numeric(12, 2) NOT NULL,
	"total_commission" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"net_seller_payout" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"currency" varchar(8) DEFAULT 'PKR' NOT NULL,
	"status" varchar(32) DEFAULT 'QUOTED' NOT NULL,
	"calculation_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commission_line_items" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"calculation_id" varchar(64) NOT NULL,
	"order_id" varchar(128) NOT NULL,
	"order_item_id" varchar(128) NOT NULL,
	"product_id" varchar(128) NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"item_price" numeric(12, 2) NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"commissionable_amount" numeric(12, 2) NOT NULL,
	"rule_id" varchar(64) NOT NULL,
	"rule_version" integer DEFAULT 1 NOT NULL,
	"rate_applied" numeric(5, 2) NOT NULL,
	"fee_calculated" numeric(12, 2) NOT NULL,
	"min_max_applied" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commission_plans" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"name" varchar(128) NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" varchar(32) DEFAULT 'ACTIVE' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commission_rule_versions" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"rule_id" varchar(64) NOT NULL,
	"version" integer NOT NULL,
	"rule_snapshot" jsonb NOT NULL,
	"changed_by" varchar(128) NOT NULL,
	"change_reason" text NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "commission_rules" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"plan_id" varchar(64) NOT NULL,
	"rule_type" varchar(32) DEFAULT 'PERCENTAGE' NOT NULL,
	"scope" varchar(32) DEFAULT 'GLOBAL' NOT NULL,
	"scope_id" varchar(128),
	"percentage_rate" numeric(5, 2) DEFAULT '0.00' NOT NULL,
	"fixed_amount" numeric(12, 2) DEFAULT '0.00' NOT NULL,
	"min_commission" numeric(12, 2),
	"max_commission" numeric(12, 2),
	"priority" integer DEFAULT 0 NOT NULL,
	"status" varchar(32) DEFAULT 'ACTIVE' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commission_adjustments" ADD CONSTRAINT "commission_adjustments_calculation_id_commission_calculations_id_fk" FOREIGN KEY ("calculation_id") REFERENCES "public"."commission_calculations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_line_items" ADD CONSTRAINT "commission_line_items_calculation_id_commission_calculations_id_fk" FOREIGN KEY ("calculation_id") REFERENCES "public"."commission_calculations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rule_versions" ADD CONSTRAINT "commission_rule_versions_rule_id_commission_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."commission_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_plan_id_commission_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."commission_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commission_adjustments_calculation_id_idx" ON "commission_adjustments" USING btree ("calculation_id");--> statement-breakpoint
CREATE INDEX "commission_adjustments_order_id_idx" ON "commission_adjustments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "commission_adjustments_return_id_idx" ON "commission_adjustments" USING btree ("return_id");--> statement-breakpoint
CREATE INDEX "commission_calculations_order_id_idx" ON "commission_calculations" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "commission_calculations_seller_id_idx" ON "commission_calculations" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "commission_calculations_status_idx" ON "commission_calculations" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commission_calculations_created_at_idx" ON "commission_calculations" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "commission_line_items_calculation_id_idx" ON "commission_line_items" USING btree ("calculation_id");--> statement-breakpoint
CREATE INDEX "commission_line_items_order_id_idx" ON "commission_line_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "commission_line_items_product_id_idx" ON "commission_line_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "commission_line_items_seller_id_idx" ON "commission_line_items" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "commission_plans_status_idx" ON "commission_plans" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commission_plans_is_default_idx" ON "commission_plans" USING btree ("is_default");--> statement-breakpoint
CREATE INDEX "commission_rule_versions_rule_id_idx" ON "commission_rule_versions" USING btree ("rule_id");--> statement-breakpoint
CREATE INDEX "commission_rule_versions_version_idx" ON "commission_rule_versions" USING btree ("version");--> statement-breakpoint
CREATE INDEX "commission_rules_plan_id_idx" ON "commission_rules" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "commission_rules_scope_idx" ON "commission_rules" USING btree ("scope","scope_id");--> statement-breakpoint
CREATE INDEX "commission_rules_status_idx" ON "commission_rules" USING btree ("status");--> statement-breakpoint
CREATE INDEX "commission_rules_priority_idx" ON "commission_rules" USING btree ("priority");