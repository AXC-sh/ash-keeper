CREATE TABLE `banks` (
	`slug` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`sender_match` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `card_accounts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bank_slug` text NOT NULL,
	`card_last4` text NOT NULL,
	`account_name` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`bank_slug`) REFERENCES `banks`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `ignore_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bank_slug` text NOT NULL,
	`pattern` text NOT NULL,
	`note` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`bank_slug`) REFERENCES `banks`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `import_batches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`filename` text NOT NULL,
	`uploaded_at` integer NOT NULL,
	`total_parsed` integer NOT NULL,
	`total_staged` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `message_types` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bank_slug` text NOT NULL,
	`name` text NOT NULL,
	`pattern` text NOT NULL,
	`field_map` text NOT NULL,
	`source_account` text,
	`destination_account` text,
	`card_resolves_side` text DEFAULT 'none' NOT NULL,
	`direction` text NOT NULL,
	`auto_approve` integer DEFAULT false NOT NULL,
	`track_available_balance` integer DEFAULT false NOT NULL,
	`sample_sms` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`bank_slug`) REFERENCES `banks`(`slug`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bank_slug` text NOT NULL,
	`sms_ts` text NOT NULL,
	`received_at` integer NOT NULL,
	`sms_body` text NOT NULL,
	`source` text NOT NULL,
	`import_batch_id` integer,
	`dedup_key` text NOT NULL,
	`status` text NOT NULL,
	`preview_duplicate` integer,
	`preview_ignore` integer,
	`type_id` integer,
	`extracted_amount` text,
	`extracted_currency` text,
	`extracted_account` text,
	`extracted_card` text,
	`extracted_date` text,
	`extracted_available_balance` text,
	`computed_base_amount` text,
	`computed_fx_rate` text,
	`firefly_transaction_id` text,
	`firefly_post_error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`bank_slug`) REFERENCES `banks`(`slug`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`import_batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`type_id`) REFERENCES `message_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_dedup_key_unique` ON `messages` (`dedup_key`);--> statement-breakpoint
CREATE TABLE `settings` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`firefly_url` text DEFAULT '' NOT NULL,
	`firefly_token` text DEFAULT '' NOT NULL,
	`updated_at` integer DEFAULT 0 NOT NULL
);
