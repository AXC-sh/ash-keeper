# Ashkeeper

Self-hosted companion service for Firefly III. It ingests bank SMS notifications (live via a Tasker webhook, or in bulk from an SMS Import/Export archive), classifies them into transactions using user-defined type rules, and presents a human-in-the-loop review interface before anything is posted to Firefly.

Messages move through a status lifecycle (`staged`, `pending_triage`, `pending_review`, `approved`, `rejected`, `ignored`, `auto_approved`, `post_failed`, `duplicate`). Nothing reaches Firefly until it is approved, either by hand or by a type that has auto-approve enabled.

![Ashkeeper review queue](docs/screenshot.png)

## Stack

- **Frontend:** Astro, Preact islands for interactive components, Tailwind for styling
- **Backend:** Astro's Node SSR adapter (this is not a static site)
- **Persistence:** SQLite via `better-sqlite3`, schema and queries via `drizzle-orm`, WAL mode
- **Realtime:** Server-Sent Events (server to client only)
- **External services:** Firefly III (REST API, Personal Access Token)

## Run

```
pnpm install
cp .env.example .env
pnpm dev        # development server
pnpm build      # production build
node dist/server/entry.mjs   # start the production build (run from the repo root)
```

Migrations apply automatically on startup. Both `pnpm dev` and the production server resolve `src/db/migrations` and `./data/ashkeeper.sqlite` relative to the working directory, so start them from the repo root.

Other scripts: `pnpm test` (vitest), `pnpm db:generate` (create a migration after a schema change), `pnpm preview`, `pnpm test:e2e` (Playwright; needs the dev server running on port 4321).

The Firefly III URL and Personal Access Token are not set in `.env`. Enter them in the app under Settings, where the connection is tested before it is saved.

If you reach the app from anywhere other than `localhost`/`127.0.0.1` on the machine it runs on (a LAN IP, a reverse-proxy hostname, a tunnel), set `ALLOWED_HOSTS` in `.env` (comma-separated bare hostnames, see `.env.example`) before first boot. Any other host is rejected by the CSRF check with `Cross-site POST form submissions are forbidden`.

The Tasker webhook and the browser UI are different clients. If you put the app behind an access gateway, protect them with separate policies: a machine credential for the webhook, a human login for the UI.

## Install

Scripts for Alpine 3.24, Debian 12+ and Ubuntu 22.04+ (bare metal, x64 or arm64) and Docker, run as root: see [docs/INSTALL.md](docs/INSTALL.md). They install the newest [release](https://github.com/ahmadhadidi/ash-keeper/releases): the bare-metal ones download its ready-built archive, Docker pulls its image.

## Run with Docker

```
curl -fsSL https://raw.githubusercontent.com/ahmadhadidi/ash-keeper/main/scripts/install.sh | sh -s -- --docker
```

Or by hand: put `compose.yaml` in a folder, add a `.env` file next to it with `ALLOWED_HOSTS="ashkeeper.example.com,192.168.1.50"` (bare hostnames; omit for `localhost` only), then `docker compose up -d`. It pulls `ghcr.io/ahmadhadidi/ash-keeper:latest` (amd64 or arm64), or the release named by `ASHKEEPER_VERSION="X.Y.Z"` in `.env` (the install script pins it this way); to build from a checkout instead, swap `image:` for the commented `build: .` line and run `docker compose up -d --build`. The UI is on port 4321.

Data (SQLite plus its `-wal`/`-shm` files) lives in the named volume `ash-keeper-data`, mounted at `/app/data`. Migrations apply on startup.

Update: `scripts/update.sh --docker`. Remove: `scripts/uninstall.sh --docker` (keeps the volume; `--purge` deletes it).

Backup: `docker compose stop`, then copy the volume's contents, or run `sqlite3 ashkeeper.sqlite ".backup backup.sqlite"` against a copy. The Settings Restart button works through the `restart: unless-stopped` policy.

## Releases

Changes per version: [CHANGELOG.md](CHANGELOG.md). To cut a release:

1. Set the new version in `package.json` (`"version": "X.Y.Z"`).
2. Add a `## [X.Y.Z]` section at the top of `CHANGELOG.md`; it becomes the release notes.
3. Commit to `main` (one squashed commit) and push it.
4. Tag that commit and push the tag: `git tag -a vX.Y.Z -m vX.Y.Z main`, then `git push origin vX.Y.Z`.

The tag starts `.github/workflows/release.yml`: typecheck and unit tests, then, on native x64 and arm64 runners, the app archives (`ashkeeper-X.Y.Z-linux-<x64|arm64>-<musl|glibc>.tar.gz`, each with a `.sha256`), a boot test of each, and the Docker image. Only when all of them pass does it push the image (`ghcr.io/ahmadhadidi/ash-keeper:X.Y.Z` and `:latest`, amd64 + arm64) and create the GitHub release. For a dry run, use **Run workflow** on the Actions tab (Release): it does everything except those two publish steps, needs no tag, and keeps the archives as run artifacts for 7 days. A failed run publishes nothing; fix it and tag again. `scripts/build-release.sh <out-dir>` builds an archive for the machine it runs on (it prunes `node_modules`, so run it on a copy of the checkout).

## Repository layout

```
.
├── README.md
├── .env.example
├── astro.config.mjs
├── drizzle.config.ts
├── public/
└── src/
    ├── components/        — Preact islands and shared UI
    ├── db/                — drizzle schema, migrations, database setup
    ├── layouts/
    ├── lib/               — classification, account resolution, Firefly posting, import, Tasker export
    ├── pages/             — Astro pages (Review, Triage, History, Ignored)
    │   └── api/           — HTTP routes (webhook, messages, settings, import, ...)
    ├── scripts/
    ├── styles/
    └── middleware.ts
```
