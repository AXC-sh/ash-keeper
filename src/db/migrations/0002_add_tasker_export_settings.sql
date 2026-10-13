ALTER TABLE `settings` ADD `cf_access_client_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `cf_access_client_secret` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `webhook_url` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `retry_trigger_bssid` text DEFAULT '' NOT NULL;