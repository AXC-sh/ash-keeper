CREATE TABLE `currency_overrides` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`raw_text` text NOT NULL,
	`iso_code` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `currency_overrides_raw_text_unique` ON `currency_overrides` (`raw_text`);--> statement-breakpoint
-- Seed the 3 entries that used to be firefly.ts's hardcoded ARABIC_CURRENCY
-- map / regex-builder.ts's ARABIC_CURRENCY_NAMES list, so retiring those
-- constants in this same change doesn't regress existing types/messages.
-- Hand-written (not via seed.ts): seed.ts has no automatic runner (no
-- `db:seed` script; migrate() is the only thing guaranteed to run against
-- the real dev DB, once, at process start) — this INSERT is what actually
-- guarantees these rows exist after this migration runs.
INSERT INTO `currency_overrides` (`raw_text`, `iso_code`, `created_at`, `updated_at`) VALUES
	('دولار امريكي', 'USD', strftime('%s','now') * 1000, strftime('%s','now') * 1000),
	('دولار أمريكي', 'USD', strftime('%s','now') * 1000, strftime('%s','now') * 1000),
	('دينار أردني', 'JOD', strftime('%s','now') * 1000, strftime('%s','now') * 1000);