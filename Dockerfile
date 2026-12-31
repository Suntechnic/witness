FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --fetch-retries=1 --fetch-timeout=20000 --ignore-scripts --no-audit --no-fund
COPY . .
RUN --network=none npm run check && npm run build
CMD ["npm","test"]

FROM build AS production
RUN --network=none npm prune --offline --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-bookworm-slim AS runtime
ARG WITNESS_COMMIT
ENV WITNESS_COMMIT=${WITNESS_COMMIT}
WORKDIR /app
RUN mkdir /data /backups && chown node:node /data /backups && chmod 700 /data /backups
COPY --from=production /app/node_modules ./node_modules
COPY package.json ./
COPY shared ./shared
USER node
FROM runtime AS bot
COPY spec/schema.sql ./spec/
COPY bot ./bot
ENTRYPOINT ["node","bot/main.ts"]
CMD []
FROM runtime AS web
COPY --from=build /app/dist ./dist
COPY web/main.ts web/server.ts web/api.ts ./web/
CMD ["node","web/main.ts"]
