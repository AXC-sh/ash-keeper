#!/bin/sh
# Ashkeeper updater. Run as root.
# Installs the newest GitHub release; the data and the settings file are kept.
set -eu

REPO=AXC-sh/ash-keeper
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

for a in "$@"; do
  case $a in
    -h|--help) echo "usage: update.sh"; exit 0 ;;
    *) die "unknown option: $a (usage: update.sh)" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root"
[ -d "$APP" ] || die "$APP not found; run install.sh first"
if [ -e /etc/init.d/ash-keeper ]; then
  INIT=openrc LIBC=musl
elif [ -e /etc/systemd/system/ash-keeper.service ]; then
  INIT=systemd LIBC=glibc
else
  die "ash-keeper service not found"
fi
case $(uname -m) in
  x86_64) ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  *) die "unsupported machine $(uname -m)" ;;
esac

TAG=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p')
case $TAG in v[0-9]*.[0-9]*.[0-9]*) ;; *) die "no release found for $REPO" ;; esac
CUR=$(cat "$APP/.release-tag" 2>/dev/null || :)
CUR=${CUR:-unknown}
if [ "$CUR" = "$TAG" ]; then
  echo "ashkeeper: already on the newest release ($TAG)"
  exit 0
fi
echo "ashkeeper: updating $CUR -> $TAG"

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
