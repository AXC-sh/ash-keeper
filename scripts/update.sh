#!/bin/sh
# Ashkeeper updater. Run as root. Add --docker for the Docker install.
# Installs the newest GitHub release; the data and the settings file are kept.
set -eu

REPO=ahmadhadidi/ash-keeper
APP=/opt/ash-keeper
ENVF=/etc/ash-keeper.env
NODE_MAJOR=24

die() { echo "ashkeeper: $*" >&2; exit 1; }

# Same as in install.sh.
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
    -h|--help) echo "usage: update.sh [--docker]"; exit 0 ;;
    *) die "unknown option: $a (usage: update.sh [--docker])" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root"
[ -d "$APP" ] || die "$APP not found; run install.sh first"
if [ "$DOCKER" = 1 ]; then
  docker compose version >/dev/null 2>&1 || die "docker compose plugin not found"
elif [ -e /etc/init.d/ash-keeper ]; then
  INIT=openrc LIBC=musl
elif [ -e /etc/systemd/system/ash-keeper.service ]; then
  INIT=systemd LIBC=glibc
else
  die "ash-keeper service not found; was it installed with --docker?"
fi
if [ "$DOCKER" = 0 ]; then
  case $(uname -m) in
    x86_64) ARCH=x64 ;;
    aarch64) ARCH=arm64 ;;
    *) die "unsupported machine $(uname -m)" ;;
  esac
fi

TAG=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p')
case $TAG in v[0-9]*.[0-9]*.[0-9]*) ;; *) die "no release found for $REPO" ;; esac
CUR=$(cat "$APP/.release-tag" 2>/dev/null || :)
CUR=${CUR:-unknown}
if [ "$CUR" = "$TAG" ]; then
  echo "ashkeeper: already on the newest release ($TAG)"
  exit 0
fi
echo "ashkeeper: updating $CUR -> $TAG"

if [ "$DOCKER" = 1 ]; then
  cd "$APP"
  curl -fsSL "https://raw.githubusercontent.com/$REPO/$TAG/compose.yaml" -o compose.yaml.new
  if [ -e compose.yaml ] && ! cmp -s compose.yaml compose.yaml.new; then
    cp compose.yaml compose.yaml.bak
    echo "ashkeeper: compose.yaml replaced by $TAG's; the old one is compose.yaml.bak (keep local changes in compose.override.yaml)" >&2
  fi
  mv compose.yaml.new compose.yaml
  # Move the pinned image tag to the new release (only that line of .env changes).
  if grep -q '^ASHKEEPER_VERSION=' .env 2>/dev/null; then
    sed -i "s/^ASHKEEPER_VERSION=.*/ASHKEEPER_VERSION=\"${TAG#v}\"/" .env
  else
    printf 'ASHKEEPER_VERSION="%s"\n' "${TAG#v}" >> .env
  fi
  docker compose pull
  docker compose up -d   # migrations run on boot
  echo "$TAG" > .release-tag
  echo "ashkeeper: now on $TAG"
  exit 0
fi

# Download, check and unpack next to $APP; the running service is only stopped
# once the new release's SQLite module has loaded on this Node.
# Node: a nodejs.org Node that install.sh put in /opt/node moves to the newest $NODE_MAJOR.x too.
if [ "$INIT" = systemd ] && [ -L /opt/node ]; then node_from_nodejs_org; fi
NODE=$(command -v node) || die "node not found"
NAME=ashkeeper-${TAG#v}-linux-$ARCH-$LIBC
NEW=$APP.new
OLD=$APP.old
rm -rf "$NEW" "$OLD"
trap 'rm -rf "$NEW"' EXIT
mkdir -p "$NEW"
for f in "$NAME.tar.gz" "$NAME.tar.gz.sha256"; do
  curl -fsSL "https://github.com/$REPO/releases/download/$TAG/$f" -o "$NEW/$f"
done
(cd "$NEW" && sha256sum -c "$NAME.tar.gz.sha256") || die "checksum mismatch for $NAME.tar.gz"
tar -xzf "$NEW/$NAME.tar.gz" -C "$NEW"
chown -R root:root "$NEW/$NAME"   # the archive carries the build machine's uids
(cd "$NEW/$NAME" && "$NODE" -e "new (require('better-sqlite3'))(':memory:').close()") \
  || die "the new release's SQLite module does not load on this host's Node $("$NODE" -v); the app was not changed. See the release notes."

grep -q '^ASHKEEPER_SUPERVISED=' "$ENVF" || echo 'ASHKEEPER_SUPERVISED="1"' >> "$ENVF"
if [ "$INIT" = openrc ]; then rc-service ash-keeper stop; else systemctl stop ash-keeper; fi
mv "$APP" "$OLD"
mv "$NEW/$NAME" "$APP"
echo "$TAG" > "$APP/.release-tag"
if [ "$INIT" = openrc ]; then rc-service ash-keeper start; else systemctl start ash-keeper; fi   # migrations run on boot
rm -rf "$OLD"
echo "ashkeeper: now on $TAG"
