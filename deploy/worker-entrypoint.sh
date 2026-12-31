#!/bin/sh
# The worker image's commands. `exec` hands PID 1 to Node, so SIGTERM reaches the worker and it stops cleanly.
set -eu
command="${1:-worker}"
[ "$#" -gt 0 ] && shift
case "$command" in
  worker|migrate|wait-for-schema|provision-identity|manage-credentials|rebuild-projections|copy-artifacts|clean-artifacts)
    exec node --enable-source-maps "${command}.mjs" "$@"
    ;;
  *)
    exec "$command" "$@"
    ;;
esac
