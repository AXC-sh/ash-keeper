#!/bin/sh
# Ashkeeper updater. Run as root. Add --docker for the Docker install.
set -eu

REPO=https://github.com/ahmadhadidi/ash-keeper.git
APP=/opt/ash-keeper

die() { echo "ashkeeper: $*" >&2; exit 1; }

DOCKER=0
for a in "$@"; do
  case $a in
    --docker) DOCKER=1 ;;
    -h|--help) echo "usage: update.sh [--docker]"; exit 0 ;;
    *) die "unknown option: $a (usage: update.sh [--docker])" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root"
[ -d "$APP/.git" ] || die "$APP is not an Ashkeeper checkout; run install.sh first"
if [ "$DOCKER" = 1 ]; then
  docker compose version >/dev/null 2>&1 || die "docker compose plugin not found"
else
  [ -e /etc/init.d/ash-keeper ] || die "ash-keeper service not found; was it installed with --docker?"
fi

TAG=$(git ls-remote --tags --sort=-v:refname "$REPO" 'v[0-9]*' | grep -v '\^{}$' | head -n1 | sed 's|.*refs/tags/||')
[ -n "$TAG" ] || die "no release tags found in $REPO"
CUR=$(git -C "$APP" describe --tags --exact-match 2>/dev/null || echo unknown)
if [ "$CUR" = "$TAG" ]; then
  echo "ashkeeper: already on the newest release ($TAG)"
  exit 0
fi
echo "ashkeeper: updating $CUR -> $TAG"

cd "$APP"
git fetch --depth 1 origin tag "$TAG"
git checkout -q "tags/$TAG"

if [ "$DOCKER" = 1 ]; then
  docker compose up -d --build
else
  grep -q '^ASHKEEPER_SUPERVISED=' /etc/ash-keeper.env || echo 'ASHKEEPER_SUPERVISED="1"' >> /etc/ash-keeper.env
  pnpm install --frozen-lockfile
  pnpm build
  rc-service ash-keeper restart   # migrations run on boot
fi
echo "ashkeeper: now on $TAG"
