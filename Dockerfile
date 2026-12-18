# syntax=docker/dockerfile:1
# Agent Taskbay container images. One Dockerfile builds two images from the same source:
#
#   docker build --target web    -t agent-taskbay-web .      (the default target)
#   docker build --target worker -t agent-taskbay-worker .
#
# web:    the console, the API, the agent push receiver and the live-update stream (Next.js standalone server, port 3002).
#         Health: /api/health/live and /api/health/ready.
# worker: every background loop, plus the one-shot commands: `migrate`, `provision-identity`, `manage-credentials`,
#         `rebuild-projections`. Health: :3030/health/live and :3030/health/ready.
# Neither image carries development tools (no TypeScript, tsx or build toolchain). See docs/guides/container-deployment.md.

# The official Node image; a mirror of it (for example public.ecr.aws/docker/library/node) can be passed instead.
ARG NODE_IMAGE=node:22.19.0-bookworm-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    npm_config_update_notifier=false
COPY package.json package-lock.json ./
# A build behind a TLS-intercepting proxy can pass its CA bundle: docker build --secret id=ca,src=/path/to/ca.pem .
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=$([ -f /run/secrets/ca ] && echo /run/secrets/ca) npm ci --no-audit --no-fund
COPY . .
# The build downloads the console's fonts from Google Fonts, so it needs HTTPS access (or the same CA and proxy build args).
RUN --mount=type=secret,id=ca,required=false \
    NODE_EXTRA_CA_CERTS=$([ -f /run/secrets/ca ] && echo /run/secrets/ca) A2A_BUILD_STANDALONE=1 npm run build \
 && node scripts/build-worker.mjs

FROM ${NODE_IMAGE} AS worker
WORKDIR /app
ENV NODE_ENV=production \
    A2A_DATABASE_PROFILE=postgresql \
    A2A_COMMAND_WORKER_MODE=external \
    A2A_ARTIFACT_DATA_DIR=/var/lib/agent-taskbay/artifacts \
    A2A_WORKER_HEALTH_PORT=3030 \
    A2A_WORKER_HEALTH_HOST=0.0.0.0
# The compiled commands and only the installed files they load (scripts/build-worker.mjs). Application files are owned by
# root and read-only to the process; only the artifact directory is writable.
COPY --from=build /app/dist/worker ./
COPY --from=build /app/src/server/adapters/db/migrations ./src/server/adapters/db/migrations
COPY --from=build /app/deploy/worker-entrypoint.sh ./worker-entrypoint.sh
RUN mkdir -p /var/lib/agent-taskbay/artifacts && chown -R node:node /var/lib/agent-taskbay && chmod 0755 worker-entrypoint.sh
USER node
EXPOSE 3030
VOLUME ["/var/lib/agent-taskbay/artifacts"]
ENTRYPOINT ["./worker-entrypoint.sh"]
CMD ["worker"]

# The default target. Next.js standalone output: the server and only the files it was traced to need.
FROM ${NODE_IMAGE} AS web
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3002 \
    HOSTNAME=0.0.0.0 \
    A2A_DATABASE_PROFILE=postgresql \
    A2A_COMMAND_WORKER_MODE=external \
    A2A_ARTIFACT_DATA_DIR=/var/lib/agent-taskbay/artifacts
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
RUN mkdir -p /var/lib/agent-taskbay/artifacts /app/.next/cache \
 && chown -R node:node /var/lib/agent-taskbay /app/.next/cache
USER node
EXPOSE 3002
VOLUME ["/var/lib/agent-taskbay/artifacts"]
CMD ["node", "server.js"]
