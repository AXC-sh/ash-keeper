ALTER TABLE `card_accounts` RENAME COLUMN `card_last4` TO `identifier`;
--> statement-breakpoint
ALTER TABLE `card_accounts` ADD `kind` text DEFAULT 'card' NOT NULL;
--> statement-breakpoint
ALTER TABLE `message_types` ADD `account_resolves_side` text DEFAULT 'none' NOT NULL;
