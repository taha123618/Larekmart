CREATE TABLE "currency_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"base_currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"target_currency" varchar(3) NOT NULL,
	"exchange_rate" numeric(14, 6) NOT NULL,
	"auto_refresh" boolean DEFAULT true NOT NULL,
	"last_refreshed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_price_id" uuid NOT NULL,
	"variant_price_id" varchar(64),
	"old_price" numeric(12, 4) NOT NULL,
	"new_price" numeric(12, 4) NOT NULL,
	"currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"change_reason" text NOT NULL,
	"changed_by" varchar(64) NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(255) NOT NULL,
	"code" varchar(64) NOT NULL,
	"currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"type" varchar(16) DEFAULT 'b2c' NOT NULL,
	"seller_id" varchar(64),
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_lists_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "price_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" varchar(64) NOT NULL,
	"currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"items" jsonb NOT NULL,
	"subtotal" numeric(12, 4) NOT NULL,
	"total_discount" numeric(12, 4) DEFAULT '0.0000' NOT NULL,
	"promotion_discount" numeric(12, 4) DEFAULT '0.0000' NOT NULL,
	"final_total" numeric(12, 4) NOT NULL,
	"customer_group" varchar(32),
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_quotes_quote_id_unique" UNIQUE("quote_id")
);
--> statement-breakpoint
CREATE TABLE "price_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"price_list_id" uuid NOT NULL,
	"rule_type" varchar(32) NOT NULL,
	"product_id" varchar(64),
	"variant_id" varchar(64),
	"min_quantity" integer DEFAULT 1 NOT NULL,
	"max_quantity" integer,
	"discount_type" varchar(32) NOT NULL,
	"discount_value" numeric(12, 4) NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pricing_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" varchar(128) NOT NULL,
	"payload" jsonb NOT NULL,
	"status" varchar(32) DEFAULT 'PENDING' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"price_list_id" uuid NOT NULL,
	"product_id" varchar(64) NOT NULL,
	"base_price" numeric(12, 4) NOT NULL,
	"min_price" numeric(12, 4),
	"max_price" numeric(12, 4),
	"currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"compare_at_price" numeric(12, 4),
	"cost_price" numeric(12, 4),
	"is_active" boolean DEFAULT true NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "variant_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_price_id" uuid NOT NULL,
	"variant_id" varchar(64) NOT NULL,
	"price" numeric(12, 4) NOT NULL,
	"compare_at_price" numeric(12, 4),
	"cost_price" numeric(12, 4),
	"sku" varchar(64),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_product_price_id_product_prices_id_fk" FOREIGN KEY ("product_price_id") REFERENCES "public"."product_prices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_rules" ADD CONSTRAINT "price_rules_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_prices" ADD CONSTRAINT "product_prices_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_prices" ADD CONSTRAINT "variant_prices_product_price_id_product_prices_id_fk" FOREIGN KEY ("product_price_id") REFERENCES "public"."product_prices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "currency_rates_pair_idx" ON "currency_rates" USING btree ("base_currency","target_currency");--> statement-breakpoint
CREATE INDEX "currency_rates_target_idx" ON "currency_rates" USING btree ("target_currency");--> statement-breakpoint
CREATE INDEX "price_history_product_price_idx" ON "price_history" USING btree ("product_price_id");--> statement-breakpoint
CREATE INDEX "price_history_changed_at_idx" ON "price_history" USING btree ("changed_at");--> statement-breakpoint
CREATE INDEX "price_lists_code_idx" ON "price_lists" USING btree ("code");--> statement-breakpoint
CREATE INDEX "price_lists_type_idx" ON "price_lists" USING btree ("type");--> statement-breakpoint
CREATE INDEX "price_lists_is_default_idx" ON "price_lists" USING btree ("is_default");--> statement-breakpoint
CREATE INDEX "price_lists_seller_idx" ON "price_lists" USING btree ("seller_id");--> statement-breakpoint
CREATE UNIQUE INDEX "price_quotes_quote_id_idx" ON "price_quotes" USING btree ("quote_id");--> statement-breakpoint
CREATE INDEX "price_quotes_expires_at_idx" ON "price_quotes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "price_rules_product_idx" ON "price_rules" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "price_rules_price_list_idx" ON "price_rules" USING btree ("price_list_id");--> statement-breakpoint
CREATE INDEX "price_rules_rule_type_idx" ON "price_rules" USING btree ("rule_type");--> statement-breakpoint
CREATE INDEX "price_rules_list_active_idx" ON "price_rules" USING btree ("price_list_id","is_active");--> statement-breakpoint
CREATE INDEX "pricing_outbox_status_created_idx" ON "pricing_outbox" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "product_prices_unique_idx" ON "product_prices" USING btree ("price_list_id","product_id");--> statement-breakpoint
CREATE INDEX "product_prices_product_id_idx" ON "product_prices" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "product_prices_price_list_idx" ON "product_prices" USING btree ("price_list_id");--> statement-breakpoint
CREATE INDEX "product_prices_list_product_active_idx" ON "product_prices" USING btree ("price_list_id","product_id","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "variant_prices_unique_idx" ON "variant_prices" USING btree ("product_price_id","variant_id");--> statement-breakpoint
CREATE INDEX "variant_prices_variant_id_idx" ON "variant_prices" USING btree ("variant_id");