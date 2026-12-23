FROM caddy:2-alpine AS caddy

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY apps/api apps/api
COPY apps/sync apps/sync
COPY apps/worker apps/worker
COPY packages packages
COPY deploy/Caddyfile deploy/start-backend.js deploy/
USER node
EXPOSE 8080
CMD ["node", "deploy/start-backend.js"]
