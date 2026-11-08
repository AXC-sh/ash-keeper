#!/bin/sh
# Ashkeeper installer. Run as root.
#   Alpine 3.24 (bare metal, OpenRC): curl -fsSL <raw-url>/install.sh | sh
#   Docker (any distro):              curl -fsSL <raw-url>/install.sh | sh -s -- --docker
# Unattended: ASHKEEPER_ALLOWED_HOSTS="a.example.com,192.168.1.50" (empty string = localhost only).
set -eu

REPO=https://github.com/ahmadhadidi/ash-keeper.git
APP=/opt/ash-keeper
DATA=/var/lib/ash-keeper
ENVF=/etc/ash-keeper.env

die() { echo "ashkeeper: $*" >&2; exit 1; }

DOCKER=0
for a in "$@"; do
  case $a in
    --docker) DOCKER=1 ;;
    -h|--help) echo "usage: install.sh [--docker]"; exit 0 ;;
    *) die "unknown option: $a (usage: install.sh [--docker])" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root"
[ ! -e "$APP" ] || die "$APP exists; already installed. Use update.sh, or uninstall.sh first."

if [ "$DOCKER" = 1 ]; then
  command -v docker >/dev/null 2>&1 || die "docker not found"
  docker compose version >/dev/null 2>&1 || die "docker compose plugin not found"
  command -v git >/dev/null 2>&1 || die "git not found (install it with your package manager)"
else
  [ -r /etc/os-release ] || die "cannot read /etc/os-release; only Alpine 3.24 is supported"
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}:${VERSION_ID:-}" in
    alpine:3.24|alpine:3.24.*) ;;
    *) die "unsupported OS (${PRETTY_NAME:-unknown}); bare metal needs Alpine 3.24. Use --docker elsewhere." ;;
  esac
  grep -q '^[^#].*/community' /etc/apk/repositories \
    || die "the community repository is disabled in /etc/apk/repositories (pnpm lives there); enable it and re-run"
fi

# ALLOWED_HOSTS: env var wins (even if empty); else ask on the terminal; else localhost only.
if [ "${ASHKEEPER_ALLOWED_HOSTS+set}" = set ]; then
  HOSTS=$ASHKEEPER_ALLOWED_HOSTS
else
  printf 'Hostnames/IPs you will open the UI by, comma-separated (e.g. ashkeeper.example.com,192.168.1.50).\nEmpty = localhost only: ' >&2
  HOSTS=$({ read -r h </dev/tty; } 2>/dev/null; printf %s "${h:-}")
fi
HOSTS=$(printf %s "$HOSTS" | tr -d ' \t\r\n')
case $HOSTS in
  *[!A-Za-z0-9.,_-]*) die "ALLOWED_HOSTS may only hold bare hostnames/IPs (letters, digits, . _ -) separated by commas" ;;
esac
[ -n "$HOSTS" ] || echo "ashkeeper: ALLOWED_HOSTS empty; the UI will only accept localhost until you set it (Settings -> Network)." >&2

if [ "$DOCKER" = 0 ]; then
  apk add --no-cache nodejs pnpm git curl python3 make g++ ca-certificates openrc busybox-openrc logrotate
fi

# Newest release tag. No tags yet = fail; never fall back to main.
TAG=$(git ls-remote --tags --sort=-v:refname "$REPO" 'v[0-9]*' | grep -v '\^{}$' | head -n1 | sed 's|.*refs/tags/||')
[ -n "$TAG" ] || die "no release tags found in $REPO"
echo "ashkeeper: installing $TAG"

git clone --depth 1 "$REPO" "$APP"
cd "$APP"
git fetch --depth 1 origin tag "$TAG"
git checkout -q "tags/$TAG"

if [ "$DOCKER" = 1 ]; then
  printf 'ALLOWED_HOSTS="%s"\n' "$HOSTS" > .env
  docker compose up -d --build
  echo "ashkeeper: up on port 4321. Open http://<this-host>:4321 and set the Firefly URL + token in Settings."
  exit 0
fi

addgroup -S ashkeeper 2>/dev/null || :
adduser -S -D -H -h "$DATA" -s /sbin/nologin -G ashkeeper ashkeeper 2>/dev/null || :
mkdir -p "$DATA"
chown -R ashkeeper:ashkeeper "$DATA"   # also fixes a kept data dir after a reinstall (new uid)

if [ ! -e "$ENVF" ]; then
  umask 027
  cat > "$ENVF" <<ENV
NODE_ENV="production"
HOST="0.0.0.0"
PORT="4321"
ASHKEEPER_SUPERVISED="1"
ALLOWED_HOSTS="$HOSTS"
DATABASE_PATH="$DATA/ashkeeper.sqlite"
ENV
  chown root:ashkeeper "$ENVF"
fi

pnpm install --frozen-lockfile
pnpm build

install -o ashkeeper -g ashkeeper -m 640 /dev/null /var/log/ash-keeper.log
cat > /etc/logrotate.d/ash-keeper <<'LR'
/var/log/ash-keeper.log {
    weekly
    rotate 4
    compress
    missingok
    notifempty
    copytruncate
}
LR
# logrotate runs from /etc/periodic/daily via crond; make sure crond is on.
rc-update add crond default
rc-service crond start 2>/dev/null || :

cat > /etc/init.d/ash-keeper <<'INIT'
#!/sbin/openrc-run
name="ash-keeper"
description="Ashkeeper"
supervisor=supervise-daemon
command="/usr/bin/node"
command_args="--env-file=/etc/ash-keeper.env dist/server/entry.mjs"
command_user="ashkeeper:ashkeeper"
directory="/opt/ash-keeper"
output_log="/var/log/ash-keeper.log"
error_log="/var/log/ash-keeper.log"
depend() { need net; }
INIT
chmod 755 /etc/init.d/ash-keeper
rc-update add ash-keeper default
rc-service ash-keeper start
echo "ashkeeper: up on port 4321. Open http://<this-host>:4321 and set the Firefly URL + token in Settings."
