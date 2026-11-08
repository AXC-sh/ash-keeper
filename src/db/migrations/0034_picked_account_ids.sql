ALTER TABLE `account_overrides` ADD `override_account_id` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `manual_from_account_id` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `manual_to_account_id` integer;