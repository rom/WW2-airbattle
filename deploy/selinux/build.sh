#!/usr/bin/env bash
# Builds (and optionally installs) the ww2air SELinux policy module.
#
# Usage: deploy/selinux/build.sh [--install] [PORT ...]
#   (no option)  compile ww2air.pp in this directory and print how to install it
#   --install    also load it (semodule -i), label the game port(s) as
#                ww2air_port_t and relabel the installed files (needs root)
#   PORT         TCP port(s) or ranges for ww2air_port_t (default: 8096).
#                80 and 443 are already http_port_t, which the module allows.
#
# Requires the policy development files: selinux-policy-devel (Fedora, RHEL,
# Alma, Rocky) or selinux-policy-dev (Debian); semanage comes from
# policycoreutils-python-utils.
set -euo pipefail

usage() { sed -n '2,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p;}' "$0"; }

install=0
ports=()
for a in "$@"; do
  case "$a" in
    --install) install=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown option: $a" >&2; usage >&2; exit 2 ;;
    *) [[ $a =~ ^[0-9]+(-[0-9]+)?$ ]] || { echo "not a port or range: $a" >&2; exit 2; }
       ports+=("$a") ;;
  esac
done
[ ${#ports[@]} -gt 0 ] || ports=(8096)

cd "$(dirname "$0")"
devel=/usr/share/selinux/devel/Makefile
if ! command -v make >/dev/null 2>&1 || [ ! -f "$devel" ]; then
  echo "error: $devel not found; install selinux-policy-devel (or selinux-policy-dev)" >&2
  exit 1
fi

# The refpolicy macros (init_daemon_domain, corenet_*, ...) need the devel
# Makefile; plain checkmodule/semodule_package cannot expand them.
make -f "$devel" ww2air.pp
echo "built $(pwd)/ww2-airbattle.pp"

if [ "$install" -eq 0 ]; then
  cat <<EOF

Install as root with:
  semodule -i $(pwd)/ww2-airbattle.pp
  semanage port -a -t ww2air_port_t -p tcp ${ports[0]}    # -m instead of -a if already labelled
  restorecon -RF /usr/local/bin/ww2-airbattle /etc/ww2-airbattle /var/lib/ww2-airbattle
  systemctl restart ww2air
or simply:  sudo $0 --install ${ports[*]}
Verify:     ps -eZ | grep ww2air_t
EOF
  exit 0
fi

[ "$(id -u)" -eq 0 ] || { echo "--install must run as root" >&2; exit 1; }
command -v semanage >/dev/null 2>&1 || { echo "semanage not found (install policycoreutils-python-utils)" >&2; exit 1; }

semodule -i ww2air.pp
for p in "${ports[@]}"; do
  case "$p" in 80|443) continue ;; esac   # already http_port_t
  semanage port -a -t ww2air_port_t -p tcp "$p" 2>/dev/null \
    || semanage port -m -t ww2air_port_t -p tcp "$p"
done
for path in /usr/local/bin/ww2-airbattle /etc/ww2-airbattle /var/lib/ww2-airbattle \
            /etc/systemd/system/ww2-airbattle.service /etc/systemd/system/ww2-airbattle-certs-reload.path \
            /etc/systemd/system/ww2-airbattle-certs-reload.service; do
  if [ -e "$path" ]; then restorecon -RF "$path"; fi
done

echo "SELinux module loaded. Check with:"
echo "  semodule -l | grep -w ww2air"
echo "  semanage port -l | grep ww2air_port_t"
echo "  ps -eZ | grep ww2air_t              (after: systemctl restart ww2air)"
echo "  ausearch -m AVC -c ww2air -ts recent"
