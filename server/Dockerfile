# ---------- compile deps (better-sqlite3: compile from source when its prebuild download fails) ----------
FROM node:22-slim AS deps
RUN set -eux; \
    for i in 1 2 3 4 5; do \
      apt-get update && \
      apt-get install -y --no-install-recommends python3 make g++ && break || sleep 5; \
    done; rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev || (sleep 10 && npm ci --omit=dev)

# ---------- build the admin dashboard (Vite + Svelte) ----------
FROM node:22-slim AS dashboard
WORKDIR /dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci || npm install
COPY dashboard/ .
RUN npm run build

# ---------- holai core runtime (: Agent + Tools core server) ----------
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules node_modules
COPY src/ src/
COPY plugins/ plugins/
COPY --from=dashboard /dashboard/dist/ dashboard/dist/
EXPOSE 8080
CMD ["node", "src/index.js"]
