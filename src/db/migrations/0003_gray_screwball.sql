ALTER TABLE `messages` ADD `firefly_request_payload` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `firefly_response_status` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `firefly_response_body` text;