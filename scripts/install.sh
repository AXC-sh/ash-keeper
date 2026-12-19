#!/bin/sh
# Ashkeeper installer. Run as root. Installs the newest GitHub release.
#   Alpine 3.24 (OpenRC), Debian 12+ or Ubuntu 22.04+ (systemd); x64 or arm64:
#                        curl -fsSL <raw-url>/install.sh | sh
#   Docker (any distro): curl -fsSL <raw-url>/install.sh | sh -s -- --docker
# Unattended: ASHKEEPER_ALLOWED_HOSTS="a.example.com,192.168.1.50" (empty string = localhost only).
set -eu

REPO=ahmadhadidi/ash-keeper
APP=/opt/ash-keeper
DATA=/var/lib/ash-keeper
ENVF=/etc/ash-keeper.env
NODE_MAJOR=24

die() { echo "ashkeeper: $*" >&2; exit 1; }

# Newest Node $NODE_MAJOR for linux-$ARCH from nodejs.org, checked against its SHASUMS256.txt, unpacked to
# /opt/node-vX.Y.Z-linux-$ARCH; /opt/node points at it, node/npm/corepack are linked into /usr/local/bin.
node_from_nodejs_org() {
  SUMS=$(curl -fsSL "https://nodejs.org/dist/latest-v$NODE_MAJOR.x/SHASUMS256.txt")
  NV=$(printf '%s\n' "$SUMS" | sed -n "s/^[0-9a-f]*  node-\(v$NODE_MAJOR\.[0-9]*\.[0-9]*\)-linux-$ARCH\.tar\.xz\$/\1/p")
  [ -n "$NV" ] || die "no Node $NODE_MAJOR build for linux-$ARCH listed on nodejs.org"
  ND=node-$NV-linux-$ARCH
  if [ ! -x "/opt/$ND/bin/node" ]; then
    T=$(mktemp -d)
    curl -fsSL "https://nodejs.org/dist/$NV/$ND.tar.xz" -o "$T/$ND.tar.xz"
    printf '%s\n' "$SUMS" | grep "  $ND\.tar\.xz\$" > "$T/SHASUMS256.txt"
    (cd "$T" && sha256sum -c SHASUMS256.txt) || { rm -rf "$T"; die "checksum mismatch for $ND.tar.xz"; }
    tar -xJf "$T/$ND.tar.xz" -C /opt
    rm -rf "$T"
    chown -R root:root "/opt/$ND"
  fi
  ln -sfn "/opt/$ND" /opt/node
  for b in node npm corepack; do ln -sf "/opt/node/bin/$b" "/usr/local/bin/$b"; done
}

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
  command -v curl >/dev/null 2>&1 || die "curl not found (install it with your package manager)"
else
  case $(uname -m) in
    x86_64) ARCH=x64 ;;
    aarch64) ARCH=arm64 ;;
    *) die "bare metal needs an x64 or arm64 machine; use --docker elsewhere" ;;
  esac
  [ -r /etc/os-release ] || die "cannot read /etc/os-release"
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}:${VERSION_ID:-}" in
    alpine:3.24|alpine:3.24.*) OS=alpine ;;
    debian:1[2-9]|debian:[2-9][0-9]) OS=debian ;;
    ubuntu:2[2-9].*|ubuntu:[3-9][0-9].*) OS=debian ;;
    *) die "unsupported OS (${PRETTY_NAME:-unknown}); bare metal needs Alpine 3.24, Debian 12+ or Ubuntu 22.04+. Use --docker elsewhere." ;;
  esac
  [ "$OS" = alpine ] || [ -d /run/systemd/system ] || die "systemd is not running; Debian/Ubuntu installs need it"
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
  if [ "$OS" = alpine ]; then
    apk add --no-cache nodejs curl ca-certificates openrc busybox-openrc logrotate
    NODE=/usr/bin/node
  else
    apt-get update
    apt-get install -y curl ca-certificates logrotate xz-utils
    # The distro's Node is too old: use a Node $NODE_MAJOR already on the PATH, else nodejs.org's.
    case $(node -v 2>/dev/null || :) in
      "v$NODE_MAJOR".*) NODE=$(command -v node) ;;
      *) node_from_nodejs_org; NODE=/usr/local/bin/node ;;
    esac
  fi
  case $("$NODE" -v) in "v$NODE_MAJOR".*) ;; *) die "Node $NODE_MAJOR needed, found $("$NODE" -v)" ;; esac
fi

# Newest published release. A tag whose release workflow failed has no release, so it is never picked.
TAG=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p')
case $TAG in v[0-9]*.[0-9]*.[0-9]*) ;; *) die "no release found for $REPO" ;; esac
echo "ashkeeper: installing $TAG"

if [ "$DOCKER" = 1 ]; then
  mkdir -p "$APP"
  curl -fsSL "https://raw.githubusercontent.com/$REPO/$TAG/compose.yaml" -o "$APP/compose.yaml"
  # ASHKEEPER_VERSION pins the image tag; update.sh moves it to the next release.
  printf 'ALLOWED_HOSTS="%s"\nASHKEEPER_VERSION="%s"\n' "$HOSTS" "${TAG#v}" > "$APP/.env"
  cd "$APP"
  docker compose pull
  docker compose up -d
  echo "$TAG" > .release-tag   # same record as bare metal; matches ASHKEEPER_VERSION in .env
  echo "ashkeeper: up on port 4321. Open http://<this-host>:4321 and set the Firefly URL + token in Settings."
  exit 0
fi

# Download and check the archive for this libc, unpack it next to $APP,
# prove its SQLite module loads on this Node, then move it into place.
LIBC=glibc
[ "$OS" = alpine ] && LIBC=musl
NAME=ashkeeper-${TAG#v}-linux-$ARCH-$LIBC
NEW=$APP.new
rm -rf "$NEW"
trap 'rm -rf "$NEW"' EXIT
mkdir -p "$NEW"
for f in "$NAME.tar.gz" "$NAME.tar.gz.sha256"; do
  curl -fsSL "https://github.com/$REPO/releases/download/$TAG/$f" -o "$NEW/$f"
done
(cd "$NEW" && sha256sum -c "$NAME.tar.gz.sha256") || die "checksum mismatch for $NAME.tar.gz"
tar -xzf "$NEW/$NAME.tar.gz" -C "$NEW"
chown -R root:root "$NEW/$NAME"   # the archive carries the build machine's uids
(cd "$NEW/$NAME" && "$NODE" -e "new (require('better-sqlite3'))(':memory:').close()") \
  || die "the release's SQLite module does not load on this host's Node $("$NODE" -v)"
mv "$NEW/$NAME" "$APP"
echo "$TAG" > "$APP/.release-tag"

if [ "$OS" = alpine ]; then
  addgroup -S ashkeeper 2>/dev/null || :
  adduser -S -D -H -h "$DATA" -s /sbin/nologin -G ashkeeper ashkeeper 2>/dev/null || :
else
  id ashkeeper >/dev/null 2>&1 \
    || useradd --system --user-group --home-dir "$DATA" --no-create-home --shell /usr/sbin/nologin ashkeeper
fi
mkdir -p "$DATA"
chown -R ashkeeper:ashkeeper "$DATA"   # also fixes a kept data dir after a reinstall (new uid)

if [ ! -e "$ENVF" ]; then
  (umask 027 && cat > "$ENVF" <<ENV
NODE_ENV="production"
HOST="0.0.0.0"
PORT="4321"
ASHKEEPER_SUPERVISED="1"
ALLOWED_HOSTS="$HOSTS"
DATABASE_PATH="$DATA/ashkeeper.sqlite"
ENV
  )
  chown root:ashkeeper "$ENVF"
fi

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

if [ "$OS" = alpine ]; then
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
else
  # Restart=always: the Settings Restart button exits 0 and relies on the supervisor to start it again.
  # logrotate runs from its own systemd timer on Debian/Ubuntu.
  cat > /etc/systemd/system/ash-keeper.service <<UNIT
[Unit]
Description=Ashkeeper
Wants=network-online.target
After=network-online.target

[Service]
User=ashkeeper
Group=ashkeeper
WorkingDirectory=$APP
ExecStart=$NODE --env-file=$ENVF dist/server/entry.mjs
Restart=always
RestartSec=2
StandardOutput=append:/var/log/ash-keeper.log
StandardError=append:/var/log/ash-keeper.log

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now ash-keeper
fi
echo "ashkeeper: up on port 4321. Open http://<this-host>:4321 and set the Firefly URL + token in Settings."
