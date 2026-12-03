# Hypeline: one container = Node API + keeper + web build + Rust matching engine.
# The Node server starts the engine binary itself (localhost only), so the
# engine is never exposed publicly.
#
#   docker build -t hypeline .
#   docker run -p 8795:8795 -v hypeline-data:/data \
#     -e DB_PATH=/data/hypeline.db -e KEEPER_WALLET=/data/keeper-wallet.json \
#     -e YOUTUBE_API_KEY=... -e WEB_ORIGIN=https://your.domain -e COOKIE_SECURE=1 hypeline

# ---- 1. matching engine (Rust)
FROM rust:1-bookworm AS engine
WORKDIR /app/engine
COPY engine/Cargo.toml engine/Cargo.lock ./
COPY engine/src ./src
RUN cargo build --release --locked

# ---- 2. dependencies + web build (Node)
FROM node:24-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci
COPY tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm run build -w apps/web

# ---- 3. runtime
FROM node:24-bookworm-slim
WORKDIR /app
ENV PORT=8795
COPY --from=web /app /app
COPY --from=engine /app/engine/target/release/hypeline-engine /app/engine/target/release/hypeline-engine
EXPOSE 8795
# first boot only: restore the database snapshot named by SEED_DB_URL (if any), then start
CMD ["sh", "-c", "node apps/server/scripts/fetch-seed.mjs && npm --prefix apps/server start"]
