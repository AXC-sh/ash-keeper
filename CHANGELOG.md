# Changelog

Notable changes to Ashkeeper, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/). Each `## [X.Y.Z]` section becomes the notes of that version's GitHub release; how a release is cut is in the README.

## [Unreleased]

### Removed

- The Docker image is no longer published with releases; the install scripts no longer have a Docker mode. compose.yaml builds the image locally.

## [1.0.0]

### Added

- Releases on GitHub. Each version comes with release notes, a Docker image on GitHub's container registry, and ready-built app archives for Alpine (musl) and Debian/Ubuntu (glibc), each with a SHA-256 checksum.
- ARM64 support: app archives for 64-bit ARM (musl and glibc) and a Docker image for both x64 and ARM64; the install scripts pick the archive for the machine.
- Reports, behind a new bar-chart button in the top bar. You define the reports yourself:
  - **Settlement**: what is owed since the last payment. One filter picks what counts as owed, another what pays it off (type, tag, category, From, To; empty means any). It shows the running balance, the amount carried over, and the lines since the last payment.
  - **Totals**: the sum of the lines that match a filter over a date range, listed as they are or grouped by category or by month.
  - Each report reads either from Firefly or from Ashkeeper's own posted transactions (refreshed from Firefly), with an option to include transactions still waiting. Amounts in another currency count by their converted amount.
- Rules: one Settings pane replaces Account overrides, Auto tag, Auto approve and Dynamic tokens. Each Rule is a card for one payee name. It lists the SMS names it matches (exact, or with a `{token}` for the part that changes), its tag lines (message type, optional From account, category, tags) and its auto-approve limit. A wizard creates a Rule or joins an existing one; rules for your own accounts sit under "My accounts"; tokens are managed in the same pane. Existing settings move into Rules on upgrade.
- History: auto-approved transactions can be edited. An edited one keeps its Auto badge with a ✏️ and remembers whether a message type or a Rule approved it.
- Add message: an optional Date field, for messages that carry no date or time. A filled-in date wins over the one read from the SMS.

### Changed

- The install scripts support Debian 12+ and Ubuntu 22.04+ (systemd) besides Alpine 3.24 (OpenRC). They download the release archive for the host, check its checksum and keep the data; nothing is built on the server any more. Docker installs pull the published image instead of building it. Updating from 0.1.0: run the new `update.sh`; it swaps the old checkout for the release archive.
- The Docker image and the archives run on Node 24.
- Editing a transaction's date or time in Review or History moves it to that date in the lists.
- On a phone, the date range picker shows one month that fits the screen; the calendar opens above the date field, with Apply and Reset under it.
- The top bar's icon buttons share one look for focus, hover and press.
- Review shows which names auto-approve without waiting for Firefly.

### Fixed

- A manual message without a date was saved some hours off when the server's clock runs in UTC; it now takes the current time in the app's time zone.
- Turning on auto approve for one of your own accounts asks for confirmation when Firefly's account list can't be checked, instead of going ahead.
- Joining an existing Rule from the wizard keeps its approve limit unless you change it (it warns), and saves all or nothing.
- Creating or renaming a token lists the SMS names that would start matching it and asks first; a rename that would make two SMS names equal is refused with a clear message instead of a server error.
- Upgrading no longer stops on old auto-tag entries whose names differ only by spaces; they are merged.
- The trail on each row names the tag line its category came from.

## [0.1.0]

First public release.

- Bank SMS arrive through a Tasker webhook or a bulk import, are classified by user-defined message types, and wait in Review (or Triage) until approved; nothing reaches Firefly III before that.
- Message types can take a dynamic direction, decided from the Firefly account kinds.
- Auto approve by payee, with a maximum amount, applied to new and already-waiting messages.
- Edit popups can create a Firefly asset or liability account from the From/To picker.
- One posting at a time per message, so nothing is posted twice.
- Selectable fonts, including a separate Arabic face, and a Restart button in Settings.
- Install, update and uninstall scripts for Alpine Linux and Docker.
