#!/usr/bin/env bash
# Manual relay update (no automatic deploy by design, see README "Server betreiben"): run as root on the server.
#   amp-update            → fast-forward to origin/main
#   amp-update <commit>   → check out a specific commit (rollback)
# Installed as a reviewed copy in /usr/local/sbin, never run from the checkout itself,
# so pulled code is never executed as root.
set -euo pipefail

APP=/opt/amp
BUN=/home/amp/.bun/bin/bun
as_amp() { su -s /bin/bash amp -c "cd $APP && $*"; }

before=$(as_amp git rev-parse --short HEAD)
if [[ -n "$(as_amp git status --porcelain --untracked-files=no)" ]]; then
  echo "local changes in $APP, refusing to update:" >&2
  as_amp git status --short --untracked-files=no >&2
  exit 1
fi

as_amp git fetch --quiet origin
if [[ $# -gt 0 ]]; then
  as_amp git checkout --quiet --detach "$(printf %q "$1")"
else
  as_amp git checkout --quiet main
  as_amp git merge --quiet --ff-only origin/main
fi
after=$(as_amp git rev-parse --short HEAD)

as_amp "$BUN install --production --frozen-lockfile" >/dev/null
systemctl restart amp-relay

for _ in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8787/healthz >/dev/null 2>&1; then
    echo "relay updated: $before -> $after, healthy"
    as_amp git log --oneline "$before..$after" 2>/dev/null || true
    exit 0
  fi
  sleep 0.5
done
echo "relay did not become healthy after update to $after; roll back with: amp-update $before" >&2
journalctl -u amp-relay -n 20 --no-pager -o cat >&2
exit 1
