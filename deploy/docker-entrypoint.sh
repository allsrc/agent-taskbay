#!/bin/sh
# Chooses the process this container runs. `exec` hands PID 1 to Node, so SIGTERM reaches it directly and the web process
# and the worker stop cleanly.
set -eu
command="${1:-web}"
case "$command" in
  web)
    shift || true
    exec node_modules/.bin/next start -p "${PORT:-3002}" "$@"
    ;;
  worker)
    exec node_modules/.bin/tsx scripts/command-worker.ts
    ;;
  migrate)
    exec node_modules/.bin/mikro-orm migration:up
    ;;
  *)
    # Anything else runs as given, for example `npm run auth:provision -- ...` or `npm run security:credentials -- ...`.
    exec "$@"
    ;;
esac
