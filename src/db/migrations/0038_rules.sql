-- #278 — merge account_overrides (aliases), auto_tag_rules and
-- auto_approve_rules into Rules: rules (one per target account name),
-- rule_matches (SMS names that become it), rule_tag_lines (auto tag lines,
-- To = the Rule). Hand-written: drizzle-kit wants a messages rebuild for the
-- auto_approve_rule_id FK retarget and a TTY rename prompt; see the
-- handwrite-drizzle-rename-migration skill. Names are trimmed, matching how
-- findAccountOverride and the auto-tag matcher already compare them.
CREATE TABLE `rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_name` text NOT NULL,
	`account_id` integer,
	`auto_approve` integer DEFAULT false NOT NULL,
	`auto_approve_max_amount` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rules_account_name_unique` ON `rules` (`account_name`);--> statement-breakpoint
CREATE TABLE `rule_matches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` integer NOT NULL,
	`sms_name` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rule_matches_sms_name_unique` ON `rule_matches` (`sms_name`);--> statement-breakpoint
CREATE TABLE `rule_tag_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` integer NOT NULL,
	`message_type_id` integer NOT NULL,
	`from_account` text,
	`category` text,
	`tags` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_type_id`) REFERENCES `message_types`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- drizzle-kit renders this expression index unquotable; written by hand.
CREATE UNIQUE INDEX `rule_tag_lines_unq` ON `rule_tag_lines` (`rule_id`, `message_type_id`, coalesce(`from_account`, ''));--> statement-breakpoint
-- One Rule per distinct alias target and per distinct tag-rule To. The
-- target's Firefly id comes from the newest alias that has one.
INSERT INTO `rules` (`account_name`, `account_id`, `created_at`, `updated_at`)
SELECT n.`name`,
	(SELECT o.`override_account_id` FROM `account_overrides` o
	 WHERE trim(o.`override_account_name`) = n.`name` AND o.`override_account_id` IS NOT NULL
	 ORDER BY o.`id` DESC LIMIT 1),
	min(n.`created_at`), max(n.`updated_at`)
FROM (
	SELECT trim(`override_account_name`) AS `name`, `created_at`, `created_at` AS `updated_at` FROM `account_overrides`
	UNION ALL
	SELECT trim(`to_account`), `created_at`, `updated_at` FROM `auto_tag_rules`
) n
GROUP BY n.`name`
ORDER BY min(n.`created_at`), n.`name`;--> statement-breakpoint
-- Approve moves onto its alias's Rule. Two approve rows landing on one Rule:
-- an enabled one wins over a disabled one, then the oldest.
UPDATE `rules` SET
	`auto_approve` = a.`enabled`,
	`auto_approve_max_amount` = a.`max_amount`,
	`updated_at` = max(`rules`.`updated_at`, a.`updated_at`)
FROM (
	SELECT trim(o.`override_account_name`) AS `name`, ar.`enabled`, ar.`max_amount`, ar.`updated_at`,
		row_number() OVER (PARTITION BY trim(o.`override_account_name`) ORDER BY ar.`enabled` DESC, ar.`id`) AS `rn`
	FROM `auto_approve_rules` ar JOIN `account_overrides` o ON o.`id` = ar.`account_override_id`
) a
WHERE a.`rn` = 1 AND `rules`.`account_name` = a.`name`;--> statement-breakpoint
-- Each alias becomes a match of its target's Rule, keeping its id. Two aliases
-- for one SMS name: the oldest wins, as findAccountOverride's .find() did.
INSERT INTO `rule_matches` (`id`, `rule_id`, `sms_name`, `created_at`)
SELECT o.`id`, r.`id`, trim(o.`original_account_name`), o.`created_at`
FROM `account_overrides` o JOIN `rules` r ON r.`account_name` = trim(o.`override_account_name`)
WHERE o.`id` = (SELECT min(o2.`id`) FROM `account_overrides` o2
	WHERE trim(o2.`original_account_name`) = trim(o.`original_account_name`))
ORDER BY o.`id`;--> statement-breakpoint
-- Each auto tag rule becomes a tag line of the Rule named by its To, keeping
-- its id, type, From, category and tags. #280: old rules whose To differs only
-- by spaces land on the same Rule, type and From; the oldest keeps its id.
INSERT INTO `rule_tag_lines` (`id`, `rule_id`, `message_type_id`, `from_account`, `category`, `tags`, `created_at`, `updated_at`)
SELECT t.`id`, r.`id`, t.`message_type_id`, t.`from_account`, t.`category`, t.`tags`, t.`created_at`, t.`updated_at`
FROM `auto_tag_rules` t JOIN `rules` r ON r.`account_name` = trim(t.`to_account`)
WHERE t.`id` = (SELECT min(t2.`id`) FROM `auto_tag_rules` t2 WHERE t2.`message_type_id` = t.`message_type_id` AND t2.`from_account` = t.`from_account`
		AND trim(t2.`to_account`) = trim(t.`to_account`))
ORDER BY t.`id`;--> statement-breakpoint
-- #280: such a line takes what the old matcher gave those rules together:
-- the category of the oldest that sets one, the tags of all in id order
-- (trimmed, once each; malformed tags count as none, as parseTags does).
UPDATE `rule_tag_lines` SET
	`category` = (SELECT t2.`category` FROM `auto_tag_rules` k JOIN `auto_tag_rules` t2 ON t2.`message_type_id` = k.`message_type_id` AND t2.`from_account` = k.`from_account`
		AND trim(t2.`to_account`) = trim(k.`to_account`)
		WHERE k.`id` = `rule_tag_lines`.`id` AND trim(coalesce(t2.`category`, '')) <> '' ORDER BY t2.`id` LIMIT 1),
	`tags` = (SELECT CASE WHEN count(*) = 0 THEN NULL ELSE json_group_array(x.`tag`) END FROM (
		SELECT trim(j.`value`) AS `tag` FROM `auto_tag_rules` k JOIN `auto_tag_rules` t2 ON t2.`message_type_id` = k.`message_type_id` AND t2.`from_account` = k.`from_account`
		AND trim(t2.`to_account`) = trim(k.`to_account`),
			json_each(CASE WHEN json_valid(t2.`tags`) AND json_type(t2.`tags`) = 'array' THEN t2.`tags` ELSE '[]' END) j
		WHERE k.`id` = `rule_tag_lines`.`id` AND j.`type` = 'text' AND trim(j.`value`) <> ''
		GROUP BY trim(j.`value`) ORDER BY min(t2.`id` * 1000000 + j.`key`)) x)
WHERE (SELECT count(*) FROM `auto_tag_rules` k JOIN `auto_tag_rules` t2 ON t2.`message_type_id` = k.`message_type_id` AND t2.`from_account` = k.`from_account`
		AND trim(t2.`to_account`) = trim(k.`to_account`) WHERE k.`id` = `rule_tag_lines`.`id`) > 1;--> statement-breakpoint
-- messages.auto_approve_rule_id: remember each row's new Rule, then null the
-- column so the old tables can be dropped with foreign_keys on (drizzle's
-- migrator runs inside one transaction, where PRAGMA foreign_keys is a no-op).
CREATE TABLE `__rule_remap` AS
SELECT m.`id` AS `message_id`, r.`id` AS `rule_id`
FROM `messages` m
JOIN `auto_approve_rules` ar ON ar.`id` = m.`auto_approve_rule_id`
JOIN `account_overrides` o ON o.`id` = ar.`account_override_id`
JOIN `rules` r ON r.`account_name` = trim(o.`override_account_name`);--> statement-breakpoint
UPDATE `messages` SET `auto_approve_rule_id` = NULL WHERE `auto_approve_rule_id` IS NOT NULL;--> statement-breakpoint
DROP TABLE `auto_approve_rules`;--> statement-breakpoint
DROP TABLE `account_overrides`;--> statement-breakpoint
DROP TABLE `auto_tag_rules`;--> statement-breakpoint
-- Retarget messages.auto_approve_rule_id's FK to rules without rebuilding
-- messages: messages still names auto_approve_rules, so renaming rules to that
-- name and back makes SQLite rewrite every reference (messages, rule_matches,
-- rule_tag_lines) to `rules`.
ALTER TABLE `rules` RENAME TO `auto_approve_rules`;--> statement-breakpoint
ALTER TABLE `auto_approve_rules` RENAME TO `rules`;--> statement-breakpoint
UPDATE `messages` SET `auto_approve_rule_id` = (
	SELECT x.`rule_id` FROM `__rule_remap` x WHERE x.`message_id` = `messages`.`id`
) WHERE `id` IN (SELECT `message_id` FROM `__rule_remap`);--> statement-breakpoint
DROP TABLE `__rule_remap`;
