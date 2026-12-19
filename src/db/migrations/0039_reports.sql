CREATE TABLE `reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`source` text DEFAULT 'firefly' NOT NULL,
	`owed_filter` text,
	`pays_filter` text,
	`filter` text,
	`default_range` text DEFAULT 'this_month' NOT NULL,
	`group_by` text DEFAULT 'none' NOT NULL,
	`include_waiting` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
