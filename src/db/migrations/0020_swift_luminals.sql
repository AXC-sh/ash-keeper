ALTER TABLE `messages` ADD `manual_from_account` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `manual_from_account_mapping_id` integer REFERENCES card_accounts(id);--> statement-breakpoint
ALTER TABLE `messages` ADD `manual_to_account` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `manual_to_account_mapping_id` integer REFERENCES card_accounts(id);