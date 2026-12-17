# syntax=docker/dockerfile:1
# Agent Taskbay container image: one image for the web process, the worker and the migration step.
# Build:  docker build -t agent-taskbay .
# Web:    docker run ... agent-taskbay                     (next start on port 3002)
# Worker: docker run ... agent-taskbay worker              (all background loops; needs PostgreSQL)
# Migrate: docker run ... agent-taskbay migrate            (applies pending migrations, then exits)
# See docs/guides/container-deployment.md.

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
    NODE_EXTRA_CA_CERTS=$([ -f /run/secrets/ca ] && echo /run/secrets/ca) npm run build && rm -rf .next/cache

FROM ${NODE_IMAGE}
WORKDIR /app
# The worker, the migration CLI and the operator scripts run through tsx and the MikroORM CLI, which are development
# dependencies, so the runtime keeps the full dependency tree. Application files are owned by root and read-only to the
# process; only the artifact directory and the Next.js cache are writable.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    A2A_DATABASE_PROFILE=postgresql \
    A2A_COMMAND_WORKER_MODE=external \
    A2A_ARTIFACT_DATA_DIR=/var/lib/agent-taskbay/artifacts
COPY --from=build /app /app
RUN mkdir -p /var/lib/agent-taskbay/artifacts /app/.next/cache \
 && chown -R node:node /var/lib/agent-taskbay /app/.next/cache \
 && chmod 0755 deploy/docker-entrypoint.sh
USER node
EXPOSE 3002
VOLUME ["/var/lib/agent-taskbay/artifacts"]
ENTRYPOINT ["deploy/docker-entrypoint.sh"]
CMD ["web"]
