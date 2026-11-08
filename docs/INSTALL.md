# Installing Ashkeeper (brief for the public guide writer)

**Status: untested.** As of this commit the scripts have not run on a real Alpine 3.24 LXC, and the Docker mode has not run at all (Docker was unavailable where they were written). Only `sh -n`, `shellcheck -s sh` and argument/OS-refusal paths were checked. The guide's CI must run Install, Update and Remove for both modes before anything is published.

Scripts: `scripts/install.sh`, `scripts/update.sh`, `scripts/uninstall.sh`. POSIX sh (busybox ash). All run as **root** on the target. No sudo.

## Requirements

- Bare metal: Alpine Linux **3.24** (other OSes and versions are refused), community repo enabled in `/etc/apk/repositories`, internet access. Tested target is an LXC. The script `apk add`s: `nodejs` (24.x), `pnpm` (11.x, community), `git`, `curl`, `python3`, `make`, `g++`, `ca-certificates`, `openrc`, `busybox-openrc`, `logrotate`. (`python3`/`make`/`g++` build better-sqlite3 when no musl prebuild fits.)
- Docker: `docker` with the compose plugin, and `git`. Any distro.

## Commands

Base URL: `https://raw.githubusercontent.com/ahmadhadidi/ash-keeper/main/scripts`

| Action | Bare metal (on the Alpine host, as root) | Docker (on the Docker host, as root) |
|---|---|---|
| Install | `curl -fsSL $BASE/install.sh \| sh` | `curl -fsSL $BASE/install.sh \| sh -s -- --docker` |
| Update | `curl -fsSL $BASE/update.sh \| sh` | `curl -fsSL $BASE/update.sh \| sh -s -- --docker` |
| Remove | `curl -fsSL $BASE/uninstall.sh \| sh` | `curl -fsSL $BASE/uninstall.sh \| sh -s -- --docker` |

Flags: `--docker` (all three), `--purge` (uninstall only, also deletes the data), `--yes` (uninstall only, skips the confirmation), `-h`.

Install asks one question: the hostnames/IPs the UI will be opened by (`ALLOWED_HOSTS`, comma-separated, letters/digits/`.`/`_`/`-` only; empty = localhost only). For unattended runs set `ASHKEEPER_ALLOWED_HOSTS="ashkeeper.example.com,192.168.1.50"` (an empty value also skips the prompt). With no terminal and no variable it falls back to empty and warns.

## What gets created

| | Bare metal | Docker |
|---|---|---|
| Code | `/opt/ash-keeper` (git checkout of newest tag) | same |
| Data | `/var/lib/ash-keeper/ashkeeper.sqlite` (+ `-wal`/`-shm`) | named volume `ash-keeper-data` at `/app/data` |
| Settings | `/etc/ash-keeper.env` (root:ashkeeper, 640): `NODE_ENV`, `HOST=0.0.0.0`, `PORT=4321`, `ALLOWED_HOSTS`, `DATABASE_PATH`; values are quoted | `/opt/ash-keeper/.env` holds `ALLOWED_HOSTS`; `HOST`/`PORT`/`DATABASE_PATH` are set in the Dockerfile |
| Service | OpenRC `ash-keeper` (supervise-daemon), `rc-update add ... default`, runs as system user `ashkeeper` | compose service `ashkeeper`, `restart: unless-stopped` |
| Port | 4321 | 4321 |

The bare-metal service runs `node --env-file=/etc/ash-keeper.env dist/server/entry.mjs` from `/opt/ash-keeper` (migrations resolve from the working directory). The Settings page's Restart button exits the process; the supervisor restarts it (`ASHKEEPER_SUPERVISED=1` in the env file / Dockerfile tells it not to self-respawn; update.sh adds the line to an older env file). Log: `/var/log/ash-keeper.log` (owned by `ashkeeper`), rotated weekly, 4 kept, compressed, copytruncate, via `/etc/logrotate.d/ash-keeper` and Alpine's `/etc/periodic/daily/logrotate`. Install enables and starts `crond` (`rc-update add crond default`) so that runs. Docker uses container logs.

## Versions

Every push to GitHub carries a tag `vX.Y.Z`. Install and update pick the newest with `git ls-remote --tags --sort=-v:refname`, then `git clone --depth 1`, `git fetch --depth 1 origin tag $TAG`, `git checkout tags/$TAG`. No tags = the script stops with a message (it never falls back to `main`). Update exits 0 with "already on the newest release" when the checkout is already that tag. Otherwise it fetches the tag, then: bare metal runs `pnpm install --frozen-lockfile`, `pnpm build`, `rc-service ash-keeper restart` (migrations run on boot); Docker runs `docker compose up -d --build`. The env file and `.env` are never overwritten.

## Uninstall

It prints what it will remove, then asks `Proceed? [y/N]` on `/dev/tty` (works under `curl | sh`). Anything but y/Y aborts with exit 1 and deletes nothing. `--yes` skips the question. With no terminal and no `--yes` it refuses (exit 1). Unattended: add `--yes`, e.g. `sh -s -- --yes`.

- Bare metal: the service and its boot entry, `/opt/ash-keeper`, `/etc/ash-keeper.env`, `/var/log/ash-keeper.log*`, `/etc/logrotate.d/ash-keeper`, user `ashkeeper`. **Keeps `/var/lib/ash-keeper`** unless `--purge`.
- Docker: `docker compose down`, `/opt/ash-keeper`. **Keeps volume `ash-keeper-data`** unless `--purge`. Built images stay (`docker image prune` if wanted).
- Nothing outside those paths is touched. Installed apk packages stay.

## First run (in the app)

1. Open `http://<host>:4321` from a name listed in `ALLOWED_HOSTS`. Others get rejected POSTs; add more under Settings -> Network (IPs and the CSRF check apply at once; a new domain name needs a restart only in dev mode).
2. Settings -> Firefly connection: Firefly III URL and Personal Access Token. The token is tested, then stored in the app's database; it is never written to the env file or any script.
3. Webhook/Tasker and Cloudflare Access setup are separate; see the README.
