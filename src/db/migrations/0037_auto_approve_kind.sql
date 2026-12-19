ALTER TABLE `messages` ADD `edited_auto_approve_kind` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
UPDATE `messages` SET `edited_auto_approve_kind` = 'type' WHERE `edited_after_auto_approve` = 1;--> statement-breakpoint
UPDATE `messages` SET `edited_auto_approve_kind` = 'entry' WHERE `status` IN ('approved', 'edit_failed') AND `auto_approve_rule_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` DROP COLUMN `edited_after_auto_approve`;