-- HDD-TODO #36 — unify source_account/destination_account and
-- the account/merchant field vocabulary into from_account/to_account.
-- account_resolves_side is dropped: side is now implicit in which field is
-- tagged (from_account always resolves source, to_account always resolves
-- destination) rather than a per-type dropdown.
ALTER TABLE `message_types` RENAME COLUMN `source_account` TO `from_account`;
--> statement-breakpoint
ALTER TABLE `message_types` RENAME COLUMN `destination_account` TO `to_account`;
--> statement-breakpoint
ALTER TABLE `message_types` DROP COLUMN `account_resolves_side`;
--> statement-breakpoint
ALTER TABLE `messages` RENAME COLUMN `extracted_account` TO `extracted_from_account`;
--> statement-breakpoint
ALTER TABLE `messages` RENAME COLUMN `extracted_merchant` TO `extracted_to_account`;
--> statement-breakpoint
-- Data migration: field_map target keys that referenced the old "account"/
-- "merchant" field-vocabulary names now reference "from_account"/
-- "to_account". Capture-group names inside the regex patterns themselves
-- are unchanged (still literally <account>/<merchant> for ids 7/12/14/19)
-- — only the JSON value each capture maps to changes.
--
-- id 7 "Main Card Tx": merchant -> to_account
UPDATE `message_types` SET `field_map` = '{"card":"card","merchant":"to_account","currency":"currency","amount":"amount","date":"date","time":"time","available_balance":"available_balance"}' WHERE `id` = 7;
--> statement-breakpoint
-- id 12 "Cliq": account -> from_account, merchant -> to_account
UPDATE `message_types` SET `field_map` = '{"amount":"amount","currency":"currency","account":"from_account","merchant":"to_account","available_balance":"available_balance"}' WHERE `id` = 12;
--> statement-breakpoint
-- id 14 "Settle Credit Card": account -> from_account
UPDATE `message_types` SET `field_map` = '{"amount":"amount","account":"from_account","available_balance":"available_balance","currency":"currency"}' WHERE `id` = 14;
--> statement-breakpoint
-- id 15 "Savings Jar": genuine bidirectional fix, not just a key rename — the
-- old pattern hardcoded the destination account number ("0000\*500") as
-- literal text instead of a capture group, so the type could only ever
-- match transfers landing in Home Account, never the reverse. Both masked account
-- numbers are now tagged.
UPDATE `message_types` SET
  `pattern` = 'JO قيدت حوالة بمبلغ JOD (?<amount>[\d.,]+) من حساب (?<from_account>\d{4}\*\d{3}) لحساب (?<to_account>\d{4}\*\d{3}) \. الرصيد JOD (?<available_balance>[\d.,]+) \.',
  `field_map` = '{"amount":"amount","from_account":"from_account","to_account":"to_account","available_balance":"available_balance"}'
WHERE `id` = 15;
--> statement-breakpoint
-- id 19 "Salary": account -> from_account. Note (see HDD-TODO #36 report):
-- the captured account number here is actually the destination (Home Account)
-- number in a different digit grouping (\d{3}\*\d{4}) than the one
-- card_accounts mapping that exists (\d{4}\*\d{3}) — this capture has
-- never matched any real mapping row either before or after this rename,
-- so this is a mechanical key rename only, not a behavior change.
UPDATE `message_types` SET `field_map` = '{"currency":"currency","amount":"amount","account":"from_account","date":"date"}' WHERE `id` = 19;
--> statement-breakpoint
-- HDD-TODO #36 — Savings Jar's own masked account number had no card_accounts
-- mapping row at all (only Home Account's "0000*500" existed); the bidirectional
-- fix above needs one to resolve the Savings Jar->Home Account direction's source
-- and the Home Account->Savings Jar direction's destination.
-- Guarded on the 'example-bank' bank row existing — a fresh install/test DB
-- has no banks seeded yet at migration time (seed.ts/test fixtures insert
-- them afterward), and card_accounts.bank_slug has a FK to banks.slug.
INSERT INTO `card_accounts` (`bank_slug`, `kind`, `identifier`, `account_name`, `created_at`)
SELECT 'example-bank', 'account', '0000*604', 'Savings Jar', (unixepoch() * 1000)
WHERE EXISTS (SELECT 1 FROM `banks` WHERE `slug` = 'example-bank')
AND NOT EXISTS (
  SELECT 1 FROM `card_accounts`
  WHERE `bank_slug` = 'example-bank' AND `kind` = 'account' AND `identifier` = '0000*604'
);
