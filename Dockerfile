FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN corepack enable

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build

FROM base AS production-dependencies
COPY . .
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:24-bookworm-slim AS control
WORKDIR /app
RUN node --input-type=module -e "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(':memory:'); db.close();"
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4310 \
    VIBEMOD_DATA_DIR=/app/.vibemod \
    VIBEMOD_EXECUTION_CONTEXT=container
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=production-dependencies --chown=node:node /app/apps/control ./apps/control
COPY --from=production-dependencies --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/control/dist ./apps/control/dist
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/packages/runtime/dist ./packages/runtime/dist
COPY --from=build --chown=node:node /app/packages/jobs/dist ./packages/jobs/dist
COPY --from=build --chown=node:node /app/packages/evidence/dist ./packages/evidence/dist
# Workspace is packaged for completeness; control has no workspace runtime caller.
COPY --from=build --chown=node:node /app/packages/workspace/dist ./packages/workspace/dist
RUN mkdir -p /app/.vibemod && chown node:node /app/.vibemod
USER node
EXPOSE 4310
CMD ["node", "apps/control/dist/main.js"]
