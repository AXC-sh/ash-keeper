CREATE TABLE `dynamic_tokens` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`shape` text DEFAULT '\S+' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dynamic_tokens_name_unique` ON `dynamic_tokens` (`name`);--> statement-breakpoint
ALTER TABLE `messages` ADD `token_values` text;