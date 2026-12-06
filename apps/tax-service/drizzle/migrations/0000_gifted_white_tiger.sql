CREATE TABLE `tax_calculation_lines` (
	`id` varchar(64) NOT NULL,
	`calculation_id` varchar(64) NOT NULL,
	`line_id` varchar(100) NOT NULL,
	`product_id` varchar(100),
	`category_id` varchar(36),
	`taxable_amount` decimal(12,4) NOT NULL,
	`rate` decimal(10,6) NOT NULL,
	`tax_amount` decimal(12,4) NOT NULL,
	`jurisdiction_code` varchar(50) NOT NULL,
	`is_inclusive` boolean NOT NULL DEFAULT false,
	`breakdown` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tax_calculation_lines_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `tax_calculations` (
	`id` varchar(64) NOT NULL,
	`reference_type` varchar(20) NOT NULL DEFAULT 'quote',
	`reference_id` varchar(100),
	`currency` varchar(3) NOT NULL DEFAULT 'USD',
	`subtotal` decimal(12,4) NOT NULL,
	`tax_total` decimal(12,4) NOT NULL,
	`total` decimal(12,4) NOT NULL,
	`rule_version` varchar(50) NOT NULL,
	`provider` varchar(50) NOT NULL DEFAULT 'standard',
	`input_snapshot` text NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tax_calculations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `tax_categories` (
	`id` varchar(36) NOT NULL,
	`code` varchar(50) NOT NULL,
	`name` varchar(100) NOT NULL,
	`description` varchar(255),
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tax_categories_id` PRIMARY KEY(`id`),
	CONSTRAINT `tax_categories_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `tax_exemptions` (
	`id` varchar(36) NOT NULL,
	`customer_id` varchar(100),
	`exemption_certificate` varchar(100) NOT NULL,
	`exemption_type` varchar(50) NOT NULL,
	`jurisdiction_id` varchar(36),
	`valid_from` timestamp NOT NULL,
	`valid_to` timestamp,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tax_exemptions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `tax_jurisdictions` (
	`id` varchar(36) NOT NULL,
	`country_code` varchar(3) NOT NULL,
	`region_code` varchar(20),
	`municipality` varchar(100),
	`jurisdiction_code` varchar(50) NOT NULL,
	`name` varchar(100) NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tax_jurisdictions_id` PRIMARY KEY(`id`),
	CONSTRAINT `tax_jurisdictions_jurisdiction_code_unique` UNIQUE(`jurisdiction_code`)
);
--> statement-breakpoint
CREATE TABLE `tax_provider_logs` (
	`id` varchar(36) NOT NULL,
	`provider` varchar(50) NOT NULL,
	`request_payload` text NOT NULL,
	`response_payload` text NOT NULL,
	`status` varchar(20) NOT NULL DEFAULT 'success',
	`latency_ms` int NOT NULL DEFAULT 0,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tax_provider_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `tax_rules` (
	`id` varchar(36) NOT NULL,
	`jurisdiction_id` varchar(36) NOT NULL,
	`category_id` varchar(36) NOT NULL,
	`rate` decimal(10,6) NOT NULL,
	`is_inclusive` boolean NOT NULL DEFAULT false,
	`priority` int NOT NULL DEFAULT 1,
	`effective_from` timestamp NOT NULL,
	`effective_to` timestamp,
	`version` varchar(50) NOT NULL DEFAULT '2026-10',
	`calculation_method` varchar(20) NOT NULL DEFAULT 'percentage',
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `tax_rules_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `tax_calculation_lines` ADD CONSTRAINT `tax_calculation_lines_calculation_id_tax_calculations_id_fk` FOREIGN KEY (`calculation_id`) REFERENCES `tax_calculations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_exemptions` ADD CONSTRAINT `tax_exemptions_jurisdiction_id_tax_jurisdictions_id_fk` FOREIGN KEY (`jurisdiction_id`) REFERENCES `tax_jurisdictions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_rules` ADD CONSTRAINT `tax_rules_jurisdiction_id_tax_jurisdictions_id_fk` FOREIGN KEY (`jurisdiction_id`) REFERENCES `tax_jurisdictions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_rules` ADD CONSTRAINT `tax_rules_category_id_tax_categories_id_fk` FOREIGN KEY (`category_id`) REFERENCES `tax_categories`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `tax_calc_ref_idx` ON `tax_calculations` (`reference_type`,`reference_id`);--> statement-breakpoint
CREATE INDEX `tax_jur_geo_idx` ON `tax_jurisdictions` (`country_code`,`region_code`,`is_active`);--> statement-breakpoint
CREATE INDEX `tax_rules_lookup_idx` ON `tax_rules` (`jurisdiction_id`,`category_id`,`is_active`);