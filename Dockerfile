# syntax=docker/dockerfile:1

# ============================================================================
#  DockerDiscordControl V2 — Alpine multi-stage build
#
#  Result: a small runtime image containing only production dependencies, the
#  compiled server, and the built web UI. No compilers, no sources, no npm
#  cache. Runs as an unprivileged user.
# ============================================================================

ARG NODE_VERSION=22-alpine

# ---------------------------------------------------------------------------
#  base — shared by build and runtime so they cannot drift
# ---------------------------------------------------------------------------
FROM node:${NODE_VERSION} AS base

WORKDIR /app

# libstdc++ and libgcc are the runtime halves of the better-sqlite3 native
# addon. Everything needed to *compile* it stays in the build stage.
RUN apk add --no-cache libstdc++ libgcc \
    && apk upgrade --no-cache

# ---------------------------------------------------------------------------
#  deps — install once, cached on the manifests alone
# ---------------------------------------------------------------------------
FROM base AS deps

# better-sqlite3 ships no musl prebuild, so it is compiled here.
RUN apk add --no-cache python3 make g++

# Copying only manifests first means a source edit does not re-run npm ci.
COPY package.json package-lock.json* ./
COPY server/package.json ./server/
COPY web/package.json ./web/

# `npm ci` when a lockfile is present (reproducible), `npm install` otherwise.
RUN --mount=type=cache,target=/root/.npm \
    if [ -f package-lock.json ]; then npm ci; else npm install; fi

# ---------------------------------------------------------------------------
#  build — typecheck-clean compile of both workspaces
# ---------------------------------------------------------------------------
FROM deps AS build

# Each workspace carries its own tsconfig; there is no root one to copy.
COPY server ./server
COPY web ./web

RUN npm run build

# Drop devDependencies from the tree we are about to copy into the runtime
# image. Native addons that were already compiled survive this.
RUN npm prune --omit=dev \
    && npm cache clean --force \
    # The runtime stage copies this path unconditionally, so make sure it exists
    # even when npm hoisted every dependency to the root.
    && mkdir -p server/node_modules

# better-sqlite3 keeps ~20 MB of build inputs and object files around after
# compiling. Only the finished .node addon is needed at runtime.
RUN cd node_modules/better-sqlite3 \
    && rm -rf deps src build/deps build/Release/obj build/Release/obj.target \
    && find build -name '*.o' -delete \
    && find . -name '*.a' -delete

# ---------------------------------------------------------------------------
#  runtime
# ---------------------------------------------------------------------------
FROM base AS runtime

ENV NODE_ENV=production \
    DATA_DIR=/data \
    WEB_DIST_DIR=/app/web/dist \
    # Trim V8's heap: this process is I/O bound, not compute bound.
    NODE_OPTIONS=--max-old-space-size=256

# Owned by the unprivileged user so a fresh named volume inherits that
# ownership and SQLite can write its WAL.
RUN mkdir -p /data && chown -R node:node /data \
    # npm is not used at runtime (CMD invokes node directly), and shipping a
    # package manager in a production image is both weight and attack surface.
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# Note: web/node_modules is deliberately not copied. The UI is compiled into
# web/dist at build time; React never runs on the server.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server/node_modules ./server/node_modules
COPY --from=build --chown=node:node /app/server/dist ./server/dist
COPY --from=build --chown=node:node /app/web/dist ./web/dist
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/server/package.json ./server/package.json

USER node

# PORT is honoured at runtime, so nothing here hard-codes 8080.
ENV PORT=8080
EXPOSE 8080

# Follows PORT too, so a custom port does not break the health check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "const p=process.env.PORT||8080;fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/dist/index.js"]

LABEL org.opencontainers.image.title="DockerDiscordControl" \
      org.opencontainers.image.description="Discord bot and web interface to monitor and control Docker containers" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.base.name="docker.io/library/node:${NODE_VERSION}"
