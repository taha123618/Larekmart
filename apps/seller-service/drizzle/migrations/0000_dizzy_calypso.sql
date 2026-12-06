CREATE TABLE "admin_delegations" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"admin_user_id" varchar(128) NOT NULL,
	"permission" varchar(64) DEFAULT 'manage_sellers' NOT NULL,
	"granted_by_user_id" varchar(128) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seller_performance_snapshots" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"rating" numeric(3, 2) DEFAULT '0.00',
	"total_reviews" integer DEFAULT 0 NOT NULL,
	"order_fulfillment_rate" numeric(5, 2) DEFAULT '100.00',
	"cancellation_rate" numeric(5, 2) DEFAULT '0.00',
	"total_orders_completed" integer DEFAULT 0 NOT NULL,
	"response_time_hours" numeric(5, 2) DEFAULT '24.00',
	"calculated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seller_policies" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"policy_type" varchar(32) NOT NULL,
	"title" varchar(128) NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seller_settings" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"default_currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"shipping_origin_postal_code" varchar(32),
	"auto_accept_orders" boolean DEFAULT true NOT NULL,
	"low_stock_threshold" integer DEFAULT 5 NOT NULL,
	"support_email" varchar(255),
	"support_phone" varchar(64),
	"notification_preferences" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seller_staff" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"user_id" varchar(128) NOT NULL,
	"email" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"role" varchar(32) DEFAULT 'MANAGER' NOT NULL,
	"status" varchar(32) DEFAULT 'ACTIVE' NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seller_status_history" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"previous_status" varchar(32) NOT NULL,
	"new_status" varchar(32) NOT NULL,
	"reason" text NOT NULL,
	"changed_by_user_id" varchar(128),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seller_stores" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"seller_id" varchar(64) NOT NULL,
	"name" varchar(128) NOT NULL,
	"slug" varchar(128) NOT NULL,
	"headline" varchar(256),
	"description" text,
	"logo_media_id" varchar(128),
	"banner_media_id" varchar(128),
	"status" varchar(32) DEFAULT 'ACTIVE' NOT NULL,
	"vacation_mode" boolean DEFAULT false NOT NULL,
	"vacation_message" text,
	"vacation_end_date" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_stores_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "sellers" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"vendor_id" varchar(64) NOT NULL,
	"primary_user_id" varchar(128) NOT NULL,
	"status" varchar(32) DEFAULT 'ONBOARDING' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_settings" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"is_seller_enabled" boolean DEFAULT true NOT NULL,
	"is_seller_registration_open" boolean DEFAULT true NOT NULL,
	"is_storefronts_active" boolean DEFAULT true NOT NULL,
	"maintenance_message" text DEFAULT 'Marketplace seller operations are temporarily paused for routine maintenance.',
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" varchar(128)
);
--> statement-breakpoint
ALTER TABLE "seller_performance_snapshots" ADD CONSTRAINT "seller_performance_snapshots_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_policies" ADD CONSTRAINT "seller_policies_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_settings" ADD CONSTRAINT "seller_settings_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_staff" ADD CONSTRAINT "seller_staff_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_status_history" ADD CONSTRAINT "seller_status_history_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_stores" ADD CONSTRAINT "seller_stores_seller_id_sellers_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."sellers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_delegations_user_idx" ON "admin_delegations" USING btree ("admin_user_id");--> statement-breakpoint
CREATE INDEX "seller_perf_seller_id_idx" ON "seller_performance_snapshots" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "seller_policies_seller_id_idx" ON "seller_policies" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "seller_policies_type_idx" ON "seller_policies" USING btree ("seller_id","policy_type");--> statement-breakpoint
CREATE INDEX "seller_settings_seller_id_idx" ON "seller_settings" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "seller_staff_seller_id_idx" ON "seller_staff" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "seller_staff_user_id_idx" ON "seller_staff" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "seller_status_history_seller_id_idx" ON "seller_status_history" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "seller_stores_seller_id_idx" ON "seller_stores" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "seller_stores_slug_idx" ON "seller_stores" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "seller_stores_status_idx" ON "seller_stores" USING btree ("status");--> statement-breakpoint
CREATE INDEX "sellers_vendor_id_idx" ON "sellers" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "sellers_primary_user_id_idx" ON "sellers" USING btree ("primary_user_id");--> statement-breakpoint
CREATE INDEX "sellers_status_idx" ON "sellers" USING btree ("status");