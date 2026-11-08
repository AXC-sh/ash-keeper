ALTER TABLE `card_accounts` ADD `account_id` integer;--> statement-breakpoint
ALTER TABLE `message_types` ADD `from_account_id` integer;--> statement-breakpoint
ALTER TABLE `message_types` ADD `to_account_id` integer;