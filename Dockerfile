# Development image
FROM oven/bun:1-alpine AS development
WORKDIR /app

COPY package.json bun.lock* ./
COPY frontend/package.json ./frontend/package.json
RUN bun install --frozen-lockfile

COPY src/ ./src/
COPY shared/ ./shared/
COPY package.json tsconfig.json ./
COPY frontend/ ./frontend/
RUN mkdir -p /app/data

EXPOSE 3000 5173

CMD ["sh", "-c", "bun run dev:backend & (cd frontend && bun run dev -- --host 0.0.0.0) & wait"]

# Stage 1: Build frontend
FROM oven/bun:1-alpine AS frontend-builder
WORKDIR /app
COPY package.json bun.lock* ./
COPY frontend/package.json ./frontend/package.json
RUN bun install --frozen-lockfile
COPY frontend/ ./frontend/
# The frontend imports the snapshot types from shared/.
COPY shared/ ./shared/
RUN cd frontend && bun run build

# Stage 2: Install backend production dependencies
FROM oven/bun:1-alpine AS backend-deps
WORKDIR /app
COPY package.json bun.lock* ./
COPY frontend/package.json ./frontend/package.json
RUN bun install --frozen-lockfile --production

# Stage 3: Final image
FROM oven/bun:1-alpine AS final
WORKDIR /app

# Copy backend deps
COPY --from=backend-deps /app/node_modules ./node_modules

# Copy source
COPY src/ ./src/
COPY shared/ ./shared/
COPY package.json ./
# The checksums of the files published with this version (009): the release workflow puts
# SHA256SUMS here before the build. No script and no worker is copied into the image.
COPY release/ ./release/

# Copy frontend build output
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Create data directory
RUN mkdir -p /app/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["bun", "src/server.ts"]
