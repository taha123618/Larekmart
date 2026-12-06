CREATE TABLE `return_inspections` (
	`id` varchar(36) NOT NULL,
	`return_id` varchar(36) NOT NULL,
	`inspector_id` varchar(128) NOT NULL,
	`overall_condition` varchar(64) NOT NULL,
	`disposition` varchar(64) NOT NULL,
	`notes` text,
	`inspected_at` timestamp NOT NULL DEFAULT (now()),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_inspections_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `return_items` (
	`id` varchar(36) NOT NULL,
	`return_id` varchar(36) NOT NULL,
	`order_item_id` varchar(128) NOT NULL,
	`product_id` varchar(128) NOT NULL,
	`variant_id` varchar(128),
	`quantity` int NOT NULL,
	`unit_price` decimal(12,2) NOT NULL,
	`item_discount` decimal(12,2) NOT NULL DEFAULT '0.00',
	`prorated_tax` decimal(12,2) NOT NULL DEFAULT '0.00',
	`refund_subtotal` decimal(12,2) NOT NULL,
	`reason` varchar(64) NOT NULL,
	`condition` varchar(64) NOT NULL DEFAULT 'UNOPENED',
	`customer_note` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `return_media` (
	`id` varchar(36) NOT NULL,
	`return_id` varchar(36) NOT NULL,
	`media_id` varchar(128) NOT NULL,
	`url` varchar(512) NOT NULL,
	`media_type` varchar(32) NOT NULL DEFAULT 'PHOTO',
	`uploader_role` varchar(32) NOT NULL DEFAULT 'CUSTOMER',
	`caption` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_media_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `return_outbox` (
	`id` varchar(36) NOT NULL,
	`topic` varchar(128) NOT NULL,
	`event_key` varchar(128),
	`payload` text NOT NULL,
	`status` varchar(32) NOT NULL DEFAULT 'PENDING',
	`retry_count` int NOT NULL DEFAULT 0,
	`last_error` text,
	`locked_by` varchar(128),
	`locked_until` timestamp,
	`published_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_outbox_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `return_policy_versions` (
	`id` varchar(36) NOT NULL,
	`version` varchar(32) NOT NULL,
	`return_window_days` int NOT NULL DEFAULT 14,
	`warranty_grace_days` int NOT NULL DEFAULT 30,
	`restocking_fee_percentage` decimal(5,2) NOT NULL DEFAULT '0.00',
	`requires_receipt` boolean NOT NULL DEFAULT true,
	`effective_date` timestamp NOT NULL DEFAULT (now()),
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_policy_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `return_policy_versions_version_unique` UNIQUE(`version`)
);
--> statement-breakpoint
CREATE TABLE `return_reasons` (
	`id` varchar(64) NOT NULL,
	`title` varchar(128) NOT NULL,
	`description` text,
	`requires_evidence` boolean NOT NULL DEFAULT false,
	`is_seller_fault` boolean NOT NULL DEFAULT false,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_reasons_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `return_refunds` (
	`id` varchar(36) NOT NULL,
	`return_id` varchar(36) NOT NULL,
	`payment_intent_id` varchar(128) NOT NULL,
	`idempotency_key` varchar(128) NOT NULL,
	`amount` decimal(12,2) NOT NULL,
	`tax_amount` decimal(12,2) NOT NULL DEFAULT '0.00',
	`shipping_deduction` decimal(12,2) NOT NULL DEFAULT '0.00',
	`currency` varchar(10) NOT NULL DEFAULT 'USD',
	`status` varchar(32) NOT NULL DEFAULT 'PENDING',
	`stripe_refund_id` varchar(128),
	`failure_reason` text,
	`requested_at` timestamp NOT NULL DEFAULT (now()),
	`completed_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_refunds_id` PRIMARY KEY(`id`),
	CONSTRAINT `return_refunds_idempotency_key_unique` UNIQUE(`idempotency_key`)
);
--> statement-breakpoint
CREATE TABLE `return_shipments` (
	`id` varchar(36) NOT NULL,
	`return_id` varchar(36) NOT NULL,
	`carrier_name` varchar(64) NOT NULL,
	`tracking_number` varchar(128) NOT NULL,
	`label_url` varchar(512),
	`is_prepaid` boolean NOT NULL DEFAULT false,
	`paid_by` varchar(32) NOT NULL DEFAULT 'SELLER',
	`shipping_fee` decimal(12,2) NOT NULL DEFAULT '0.00',
	`tracking_status` varchar(64) NOT NULL DEFAULT 'LABEL_CREATED',
	`shipped_at` timestamp,
	`delivered_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `return_shipments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `return_state_transitions` (
	`id` varchar(36) NOT NULL,
	`return_id` varchar(36) NOT NULL,
	`previous_state` varchar(64) NOT NULL,
	`new_state` varchar(64) NOT NULL,
	`actor_id` varchar(128) NOT NULL,
	`actor_role` varchar(32) NOT NULL,
	`reason_note` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `return_state_transitions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `returns` (
	`id` varchar(36) NOT NULL,
	`order_id` varchar(128) NOT NULL,
	`customer_id` varchar(128) NOT NULL,
	`seller_id` varchar(128),
	`status` varchar(64) NOT NULL DEFAULT 'REQUESTED',
	`reason_category` varchar(64) NOT NULL,
	`customer_comments` text,
	`subtotal_refund` decimal(12,2) NOT NULL DEFAULT '0.00',
	`tax_refund` decimal(12,2) NOT NULL DEFAULT '0.00',
	`shipping_deduction` decimal(12,2) NOT NULL DEFAULT '0.00',
	`total_refund` decimal(12,2) NOT NULL DEFAULT '0.00',
	`currency` varchar(10) NOT NULL DEFAULT 'USD',
	`policy_version` varchar(32) NOT NULL DEFAULT '1.0.0',
	`requires_manual_review` boolean NOT NULL DEFAULT false,
	`auto_approved` boolean NOT NULL DEFAULT false,
	`delivered_at` timestamp,
	`requested_at` timestamp NOT NULL DEFAULT (now()),
	`approved_at` timestamp,
	`received_at` timestamp,
	`inspected_at` timestamp,
	`completed_at` timestamp,
	`cancelled_at` timestamp,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `returns_id` PRIMARY KEY(`id`)
);
