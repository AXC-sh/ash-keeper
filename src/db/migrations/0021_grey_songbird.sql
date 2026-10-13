CREATE TABLE `account_overrides` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`original_account_name` text NOT NULL,
	`override_account_name` text NOT NULL,
	`created_at` integer NOT NULL
);
