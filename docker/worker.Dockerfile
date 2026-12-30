FROM oven/bun:1.5.0-debian
# Agents' own browsers run Debian's Chromium in a window on a virtual display (Xvfb).
RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium xvfb fonts-liberation fonts-noto-color-emoji \
  && rm -rf /var/lib/apt/lists/*
ENV BROWSER_EXECUTABLE_PATH=/usr/bin/chromium
WORKDIR /app
COPY --chown=bun:bun package.json bun.lock ./
COPY --chown=bun:bun apps/web/package.json apps/web/package.json
COPY --chown=bun:bun apps/worker/package.json apps/worker/package.json
# Production install includes `postgres` from @orbit/web for migrations at pre-deploy/startup.
RUN bun install --frozen-lockfile --production
COPY --chown=bun:bun apps/worker/src apps/worker/src
COPY --chown=bun:bun apps/worker/tsconfig.json apps/worker/tsconfig.json
# Shared modules: worker entry resolves @/* via worker tsconfig; web lib files use web tsconfig.
COPY --chown=bun:bun apps/web/src/lib apps/web/src/lib
COPY --chown=bun:bun apps/web/tsconfig.json apps/web/tsconfig.json
COPY --chown=bun:bun scripts/migrate.ts ./scripts/migrate.ts
COPY --chown=bun:bun apps/web/drizzle ./apps/web/drizzle
USER bun
# Sentry instruments the libraries the entry imports statically only when preloaded (Bun 1.4.6+).
CMD ["bun", "--no-env-file", "--preload", "./apps/worker/src/instrument.ts", "apps/worker/src/index.ts"]
