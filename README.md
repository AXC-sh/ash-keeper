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

Other scripts: `pnpm test` (vitest), `pnpm db:generate` (create a migration after a schema change), `pnpm preview`.

The Firefly III URL and Personal Access Token are not set in `.env`. Enter them in the app under Settings, where the connection is tested before it is saved.

If you reach the app from anywhere other than `localhost`/`127.0.0.1` on the machine it runs on (a LAN IP, a reverse-proxy hostname, a tunnel), set `ALLOWED_HOSTS` in `.env` (comma-separated bare hostnames, see `.env.example`) before first boot. Any other host is rejected by the CSRF check with `Cross-site POST form submissions are forbidden`.

The Tasker webhook and the browser UI are different clients. If you put the app behind an access gateway, protect them with separate policies: a machine credential for the webhook, a human login for the UI.

## Run with Docker

```
docker compose up -d --build
```

The UI is on port 4321. Set `ALLOWED_HOSTS` in `compose.yaml` (comma-separated bare hostnames, e.g. `ashkeeper.example.com,192.168.1.50`) unless you only use `localhost`.

Data lives in `./data` (SQLite plus its `-wal`/`-shm` files), mounted at `/app/data`. The container runs as the `node` user (uid 1000), so `./data` must be writable by uid 1000 (`chown 1000:1000 data` as root, or `chmod 777 data` on a private host). Migrations apply on startup.

Upgrade: `git pull && docker compose up -d --build`.

Backup: stop the container and copy `data/`, or run `sqlite3 data/ashkeeper.sqlite ".backup backup.sqlite"` while it runs. The Settings Restart button works through the `restart: unless-stopped` policy.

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
