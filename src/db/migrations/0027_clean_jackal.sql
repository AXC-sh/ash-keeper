CREATE TABLE `auto_tag_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`message_type_id` integer NOT NULL,
	`from_account` text NOT NULL,
	`to_account` text NOT NULL,
	`category` text,
	`tags` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`message_type_id`) REFERENCES `message_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auto_tag_rules_criteria_unq` ON `auto_tag_rules` (`message_type_id`,`from_account`,`to_account`);--> statement-breakpoint
ALTER TABLE `messages` ADD `category_auto_tagged_at` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `tags_auto_tagged_at` integer;