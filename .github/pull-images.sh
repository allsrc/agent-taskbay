#!/usr/bin/env bash
# Pulls images before a job needs them, so that a registry that refuses for a moment does not fail the job.
# Usage: pull-images.sh <image>...
#
# public.ecr.aws limits anonymous downloads by address and then answers "toomanyrequests: Data limit exceeded". Its docker/library
# images are Docker's official ones, so when it refuses, the same tag is taken from Docker Hub and gets the name that was asked for.
set -euo pipefail

pull() {
  docker pull --quiet "$1" && return
  local official="${1#public.ecr.aws/docker/library/}"
  [ "$official" != "$1" ] && docker pull --quiet "docker.io/library/$official" && docker tag "docker.io/library/$official" "$1"
}

for image in "$@"; do
  for wait in 10 30 60 120 stop; do
    pull "$image" && break
    if [ "$wait" = stop ]; then echo "::error::Could not pull $image."; exit 1; fi
    echo "Could not pull $image. Trying again in $wait seconds."
    sleep "$wait"
  done
done
