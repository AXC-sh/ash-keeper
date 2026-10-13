ALTER TABLE `message_types` ADD `use_received_date` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `message_types` ADD `use_received_time` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `extracted_time` text;