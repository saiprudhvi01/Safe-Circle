# Multi-stage production Dockerfile optimized for Render Free Tier (512 MB RAM)
FROM node:24-slim AS builder

WORKDIR /app

COPY server/package*.json ./server/
COPY client/package*.json ./client/
RUN npm ci --prefix server --include=dev && npm ci --prefix client --include=dev

COPY server ./server
COPY client ./client

# Build server TypeScript & client Vite SPA (relative /api & /ws for single-origin Render hosting)
RUN npm run build --prefix server
ENV VITE_API_URL=/api
ENV VITE_WS_URL=
RUN npm run build --prefix client

FROM node:24-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=10000

COPY server/package*.json ./server/
RUN npm ci --prefix server --omit=dev && npm cache clean --force

COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist

RUN mkdir -p /app/server/data/uploads

EXPOSE 10000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 10000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/dist/index.js"]
