FROM node:22-bookworm-slim AS frontend-build

WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-bookworm-slim AS server-build

WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci
COPY server/ ./
RUN npm run build

FROM node:22-bookworm-slim AS production

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DB_PATH=./storage/twiggy.db \
    DATA_DIR=../data \
    CORS_ORIGIN=http://localhost:3001

WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY --from=server-build /app/server/dist ./dist
COPY --from=frontend-build /app/frontend/dist /app/frontend/dist
COPY data/ /app/data/
RUN mkdir -p /app/server/storage && chown -R node:node /app

USER node
EXPOSE 3001
CMD ["node", "dist/index.js"]
