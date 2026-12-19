# Installing Ashkeeper (brief for the public guide writer)

**Status: untested.** As of this commit the scripts have not run on a real host: not on Alpine 3.24, Debian or Ubuntu, and the Docker mode not at all (Docker could not run containers where they were written). Only `sh -n`, `shellcheck -s sh`, argument/OS-refusal paths and some pieces on their own were checked: the x64 glibc release archive was built, unpacked by update.sh's download/check/unpack step and booted by hand on Ubuntu 24.04, and the nodejs.org Node download (x64) ran into a scratch folder. Nothing arm64 has run anywhere yet: not the archives, the image, nor the scripts on an arm64 host. The guide's CI must run Install, Update and Remove for both modes before anything is published.

Scripts: `scripts/install.sh`, `scripts/update.sh`, `scripts/uninstall.sh`. POSIX sh (busybox ash). All run as **root** on the target. No sudo.

## Requirements

- Bare metal: an x64 or arm64 machine (`uname -m` = `x86_64` or `aarch64`; others: use Docker) with internet access, running one of:
  - Alpine Linux **3.24** (OpenRC). The script `apk add`s `nodejs` (24.x), `curl`, `ca-certificates`, `openrc`, `busybox-openrc`, `logrotate`.
  - Debian **12+** or Ubuntu **22.04+** with systemd running. The script `apt-get install`s `curl`, `ca-certificates`, `logrotate`, `xz-utils`. If `node -v` isn't 24.x, it takes the newest 24.x from nodejs.org: reads `https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt`, downloads `https://nodejs.org/dist/vX.Y.Z/node-vX.Y.Z-linux-<x64|arm64>.tar.xz`, checks it against that file with `sha256sum -c`, unpacks it to `/opt/node-vX.Y.Z-linux-<arch>`, points `/opt/node` at it and links `node`, `npm`, `corepack` into `/usr/local/bin`. No apt repository is added. update.sh moves a Node installed this way to the newest 24.x (the old folder stays).
  - Other OSes and versions are refused. Nothing is compiled on the host: the release archive already holds the built app and its native SQLite module.
- Docker: `docker` with the compose plugin, and `curl`. Any distro. The image is published for `linux/amd64` and `linux/arm64`.

## Commands

Base URL: `https://raw.githubusercontent.com/ahmadhadidi/ash-keeper/main/scripts`

| Action | Bare metal (on the Alpine, Debian or Ubuntu host, as root) | Docker (on the Docker host, as root) |
|---|---|---|
| Install | `curl -fsSL $BASE/install.sh \| sh` | `curl -fsSL $BASE/install.sh \| sh -s -- --docker` |
| Update | `curl -fsSL $BASE/update.sh \| sh` | `curl -fsSL $BASE/update.sh \| sh -s -- --docker` |
| Remove | `curl -fsSL $BASE/uninstall.sh \| sh` | `curl -fsSL $BASE/uninstall.sh \| sh -s -- --docker` |

Flags: `--docker` (all three), `--purge` (uninstall only, also deletes the data), `--yes` (uninstall only, skips the confirmation), `-h`.

Install asks one question: the hostnames/IPs the UI will be opened by (`ALLOWED_HOSTS`, comma-separated, letters/digits/`.`/`_`/`-` only; empty = localhost only). For unattended runs set `ASHKEEPER_ALLOWED_HOSTS="ashkeeper.example.com,192.168.1.50"` (an empty value also skips the prompt). With no terminal and no variable it falls back to empty and warns.

## What gets created

| | Bare metal | Docker |
|---|---|---|
| Code | `/opt/ash-keeper`: the unpacked release archive (`dist/`, production `node_modules/`, `src/db/migrations/`, `package.json`), plus `.release-tag` | `/opt/ash-keeper`: `compose.yaml` of the release, `.env`, `.release-tag` |
| Data | `/var/lib/ash-keeper/ashkeeper.sqlite` (+ `-wal`/`-shm`) | named volume `ash-keeper-data` at `/app/data` |
| Settings | `/etc/ash-keeper.env` (root:ashkeeper, 640): `NODE_ENV`, `HOST=0.0.0.0`, `PORT=4321`, `ALLOWED_HOSTS`, `DATABASE_PATH`; values are quoted | `/opt/ash-keeper/.env` holds `ALLOWED_HOSTS`; `HOST`/`PORT`/`DATABASE_PATH` are set in the Dockerfile |
| Service | Alpine: OpenRC `ash-keeper` (supervise-daemon), `rc-update add ... default`. Debian/Ubuntu: systemd `/etc/systemd/system/ash-keeper.service`, `Restart=always`, enabled. Both run as system user `ashkeeper` | compose service `ashkeeper` from image `ghcr.io/ahmadhadidi/ash-keeper:<ASHKEEPER_VERSION>`, `restart: unless-stopped` |
| Port | 4321 | 4321 |

The bare-metal service runs `node --env-file=/etc/ash-keeper.env dist/server/entry.mjs` from `/opt/ash-keeper` (migrations resolve from the working directory). The Settings page's Restart button exits the process; the supervisor restarts it (`ASHKEEPER_SUPERVISED=1` in the env file / Dockerfile tells it not to self-respawn; update.sh adds the line to an older env file). Log: `/var/log/ash-keeper.log` (owned by `ashkeeper`; systemd appends to it with `StandardOutput=append:`), rotated weekly, 4 kept, compressed, copytruncate, via `/etc/logrotate.d/ash-keeper`. On Alpine that runs from `/etc/periodic/daily/logrotate`, so install enables and starts `crond` (`rc-update add crond default`); on Debian/Ubuntu from the `logrotate` package's own timer. Docker uses container logs.

## Versions

Each tag `vX.Y.Z` pushed to GitHub runs the release workflow (see the README's Releases section); only a run where every check and build passed creates a GitHub release. Install and update ask GitHub's API for the newest release (`/repos/ahmadhadidi/ash-keeper/releases/latest`, its `tag_name`), so a tag whose workflow failed is never installed. No release = the script stops with a message.

- Bare metal: downloads `ashkeeper-X.Y.Z-linux-<x64|arm64>-musl.tar.gz` (Alpine) or `-glibc.tar.gz` (Debian/Ubuntu), by `uname -m`, and its `.sha256` from the release into `/opt/ash-keeper.new`, checks it with `sha256sum -c`, unpacks it, sets the files to root, and loads its SQLite module with the host's `node` before touching the running install. Install then moves it to `/opt/ash-keeper`. Update stops the service, moves the old app to `/opt/ash-keeper.old`, moves the new one in, starts the service (migrations run on boot) and deletes the old app. A failed download, checksum or module load leaves the running install as it was.
- Docker: downloads that release's `compose.yaml` into `/opt/ash-keeper`, writes `ASHKEEPER_VERSION="X.Y.Z"` into `.env` (compose pulls `ghcr.io/ahmadhadidi/ash-keeper:X.Y.Z`, so nothing changes until you update), then `docker compose pull` and `docker compose up -d`. Update replaces `compose.yaml` the same way (if yours differed it is kept as `compose.yaml.bak`; keep local changes in a `compose.override.yaml`, which compose reads too) and changes only the `ASHKEEPER_VERSION` line of `.env` (adds it if missing). Without that line compose uses `:latest`.
- Update exits 0 with "already on the newest release" when `/opt/ash-keeper/.release-tag` names that release (both install types write it; on Docker it matches `ASHKEEPER_VERSION` in `.env`). Installs made by 0.1.0's scripts (a git checkout built on the server) have no such file; update replaces them the same way.
- The env file is never overwritten; `.env` only has its `ASHKEEPER_VERSION` line changed. The data directory and the Docker volume are never touched by install or update.

## Uninstall

It prints what it will remove, then asks `Proceed? [y/N]` on `/dev/tty` (works under `curl | sh`). Anything but y/Y aborts with exit 1 and deletes nothing. `--yes` skips the question. With no terminal and no `--yes` it refuses (exit 1). Unattended: add `--yes`, e.g. `sh -s -- --yes`.

- Bare metal: the service and its boot entry, `/opt/ash-keeper`, `/etc/ash-keeper.env`, `/var/log/ash-keeper.log*`, `/etc/logrotate.d/ash-keeper`, user `ashkeeper`. **Keeps `/var/lib/ash-keeper`** unless `--purge`.
- Docker: `docker compose down`, `/opt/ash-keeper`. **Keeps volume `ash-keeper-data`** unless `--purge`. Pulled images stay (`docker image prune` if wanted).
- On Debian/Ubuntu the systemd unit is disabled and removed instead of the OpenRC one; the user is removed with `userdel`.
- Nothing outside those paths is touched. Installed apk/apt packages and a nodejs.org Node (`/opt/node*`, its links in `/usr/local/bin`) stay. A leftover `/opt/ash-keeper.new` or `/opt/ash-keeper.old` from an interrupted update is not removed.

## First run (in the app)

1. Open `http://<host>:4321` from a name listed in `ALLOWED_HOSTS`. Others get rejected POSTs; add more under Settings -> Network (IPs and the CSRF check apply at once; a new domain name needs a restart only in dev mode).
2. Settings -> Firefly connection: Firefly III URL and Personal Access Token. The token is tested, then stored in the app's database; it is never written to the env file or any script.
3. Webhook/Tasker and Cloudflare Access setup are separate; see the README.
