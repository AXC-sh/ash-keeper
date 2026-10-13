DROP INDEX IF EXISTS `messages_dedup_key_unique`;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `messages_dedup_key_idx` ON `messages` (`dedup_key`);
