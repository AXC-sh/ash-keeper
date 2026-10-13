ALTER TABLE `message_types` ADD `static_currency` text;--> statement-breakpoint
ALTER TABLE `message_types` ADD `use_external_id` integer DEFAULT false NOT NULL;