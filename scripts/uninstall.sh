#!/bin/sh
# Ashkeeper uninstaller. Run as root.
# Asks y/N on /dev/tty first (--yes skips). Keeps the data (the SQLite dir) unless --purge is given.
set -eu

APP=/opt/ash-keeper
DATA=/var/lib/ash-keeper
ENVF=/etc/ash-keeper.env

die() { echo "ashkeeper: $*" >&2; exit 1; }

PURGE=0
YES=0
for a in "$@"; do
  case $a in
    --purge) PURGE=1 ;;
    --yes) YES=1 ;;
    -h|--help) echo "usage: uninstall.sh [--purge] [--yes]"; exit 0 ;;
    *) die "unknown option: $a (usage: uninstall.sh [--purge] [--yes])" ;;
  esac
done

[ "$(id -u)" = 0 ] || die "run as root"

echo "ashkeeper: this will remove:"
if [ -e /etc/systemd/system/ash-keeper.service ]; then
  echo "  - systemd service ash-keeper (/etc/systemd/system/ash-keeper.service, boot entry)"
else
  echo "  - OpenRC service ash-keeper (/etc/init.d/ash-keeper, boot entry)"
fi
echo "  - $APP"
echo "  - $ENVF"
echo "  - /var/log/ash-keeper.log* and /etc/logrotate.d/ash-keeper"
echo "  - system user ashkeeper"
if [ "$PURGE" = 1 ]; then echo "  - $DATA (ALL DATA)"; else echo "kept: $DATA (use --purge to delete)"; fi

if [ "$YES" != 1 ]; then
  printf 'Proceed? [y/N] ' >&2
  ANS=$({ read -r a </dev/tty; } 2>/dev/null; printf %s "${a:-}")
  case $ANS in y|Y) ;; *) die "aborted; nothing deleted (no terminal? pass --yes)" ;; esac
fi

if [ -e /etc/init.d/ash-keeper ]; then
  rc-service ash-keeper stop || :
  rc-update del ash-keeper default || :
  rm -f /etc/init.d/ash-keeper
fi
if [ -e /etc/systemd/system/ash-keeper.service ]; then
  systemctl disable --now ash-keeper || :
  rm -f /etc/systemd/system/ash-keeper.service
  systemctl daemon-reload
fi
rm -rf "$APP"
rm -f "$ENVF" /etc/logrotate.d/ash-keeper /var/log/ash-keeper.log /var/log/ash-keeper.log.*
if command -v userdel >/dev/null 2>&1; then
  userdel ashkeeper 2>/dev/null || :
  groupdel ashkeeper 2>/dev/null || :
else
  deluser ashkeeper 2>/dev/null || :
  delgroup ashkeeper 2>/dev/null || :
fi
if [ "$PURGE" = 1 ]; then rm -rf "$DATA"; fi
echo "ashkeeper: removed"
