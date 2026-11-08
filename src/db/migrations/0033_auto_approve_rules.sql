CREATE TABLE `auto_approve_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_override_id` integer NOT NULL,
	`max_amount` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_override_id`) REFERENCES `account_overrides`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auto_approve_rules_override_unq` ON `auto_approve_rules` (`account_override_id`);--> statement-breakpoint
ALTER TABLE `messages` ADD `auto_approve_rule_id` integer REFERENCES auto_approve_rules(id);