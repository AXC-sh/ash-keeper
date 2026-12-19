#!/bin/sh
# Builds the release archive for this machine's libc:
#   <out>/ashkeeper-<version>-linux-<x64|arm64>-<musl|glibc>.tar.gz and .tar.gz.sha256
# Needs Linux x64 or arm64, Node 24, pnpm, and python3/make/g++ (better-sqlite3 compiles from source).
# CI runs it in node:24-alpine (musl) and node:24-bookworm (glibc), on x64 and arm64, on a copy of the checkout:
# it prunes node_modules to production deps, so don't run it in a working tree you use.
set -eu

OUT=${1:?usage: build-release.sh <output-dir>}
# Oldest glibc the glibc archive must run on: Ubuntu 22.04.
GLIBC_FLOOR=${GLIBC_FLOOR:-2.35}

die() { echo "build-release: $*" >&2; exit 1; }

case $(uname -m) in
  x86_64) ARCH=x64 ;;
  aarch64) ARCH=arm64 ;;
  *) die "unsupported machine $(uname -m); x64 and arm64 are built" ;;
esac
VER=$(node -p 'require("./package.json").version')
LIBC=$(node -p 'process.report.getReport().header.glibcVersionRuntime ? "glibc" : "musl"')
NAME=ashkeeper-$VER-linux-$ARCH-$LIBC

pnpm install --frozen-lockfile
pnpm build
pnpm prune --prod

if [ "$LIBC" = glibc ]; then
  NEED=$(find node_modules/.pnpm -name '*.node' -exec objdump -T {} + | grep -oE 'GLIBC_[0-9.]+' | sed 's/GLIBC_//' | sort -uV | tail -n1)
  [ "$(printf '%s\n%s\n' "$NEED" "$GLIBC_FLOOR" | sort -V | tail -n1)" = "$GLIBC_FLOOR" ] \
    || die "native modules need glibc $NEED; the floor is $GLIBC_FLOOR (Ubuntu 22.04). Build on an older base image."
fi

STAGE=$OUT/$NAME
rm -rf "$STAGE"
mkdir -p "$STAGE/src/db"
# What the server reads at runtime; migrations resolve from the working directory (src/db/index.ts).
cp -a dist node_modules package.json "$STAGE/"
cp -a src/db/migrations "$STAGE/src/db/"
tar -C "$OUT" -czf "$OUT/$NAME.tar.gz" "$NAME"
rm -rf "$STAGE"
(cd "$OUT" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256")
echo "build-release: $OUT/$NAME.tar.gz"
