PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_card_accounts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`bank_slug` text NOT NULL,
	`kind` text DEFAULT 'card' NOT NULL,
	`identifier` text NOT NULL,
	`account_name` text,
	`target_mapping_id` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`bank_slug`) REFERENCES `banks`(`slug`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_mapping_id`) REFERENCES `card_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_card_accounts`("id", "bank_slug", "kind", "identifier", "account_name", "target_mapping_id", "created_at") SELECT "id", "bank_slug", "kind", "identifier", "account_name", NULL, "created_at" FROM `card_accounts`;--> statement-breakpoint
DROP TABLE `card_accounts`;--> statement-breakpoint
ALTER TABLE `__new_card_accounts` RENAME TO `card_accounts`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
ALTER TABLE `message_types` ADD `from_account_mapping_id` integer REFERENCES card_accounts(id);--> statement-breakpoint
ALTER TABLE `message_types` ADD `to_account_mapping_id` integer REFERENCES card_accounts(id);