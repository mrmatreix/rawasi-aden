FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY index.html manifest.json sw.js build_www.js ./
COPY scripts ./scripts
COPY css ./css
COPY js ./js
COPY images ./images
COPY views ./views
COPY client-app/www ./client-app/www
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package*.json ./
COPY --from=build /app/www ./
COPY --from=build /app/views ./views
COPY --from=build /app/client-app/www ./client-app/www
COPY server ./server
COPY scripts/restore_bundle.js scripts/rotate_bank_key.js scripts/init_staging_database.js scripts/sync_staging_chart_of_accounts.js scripts/production_import_server.js scripts/reset_staff_password.js scripts/seed_staging_e2e.js ./scripts/
RUN mkdir -p /data && chown node:node /data /app
# Railway mounts persistent volumes after the image build. The isolated staging
# bootstrap must therefore be able to create its first database on that mount.
# Production continues to use the protected main branch rather than this image.
USER root
# Node receives SIGTERM as PID 1. The guarded bootstrap runs only for the
# explicitly configured isolated staging database after Railway mounts /data.
# Production: a one-time import mode (scripts/production_import_server.js) accepts the
# first database upload only when PRODUCTION_IMPORT_TOKEN is set and no database exists yet.
CMD ["sh", "-c", "if [ \"$NODE_ENV\" = \"staging\" ] && [ \"$ALLOW_STAGING_DB_INIT\" = \"true\" ]; then node scripts/init_staging_database.js && node scripts/sync_staging_chart_of_accounts.js; fi; if [ \"$NODE_ENV\" = \"staging\" ] && [ -n \"$E2E_SEED_PASSWORD\" ]; then node scripts/seed_staging_e2e.js || true; fi; if [ \"$NODE_ENV\" = \"production\" ] && [ -n \"$PRODUCTION_IMPORT_TOKEN\" ]; then node scripts/production_import_server.js || exit 1; fi; exec node server/server.js"]
