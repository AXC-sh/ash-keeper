CREATE TABLE `manual_tx_templates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`direction` text NOT NULL,
	`from_account` text,
	`to_account` text,
	`amount` text,
	`description` text,
	`category` text,
	`tags` text,
	`note` text,
	`currency` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `manual_tx_templates_name_unique` ON `manual_tx_templates` (`name`);--> statement-breakpoint
ALTER TABLE `messages` ADD `direction` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `description` text;