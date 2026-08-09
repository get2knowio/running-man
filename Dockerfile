# Development image: backend and frontend dependencies are installed separately
# so bind-mounted source directories do not hide them.
FROM oven/bun:1-alpine AS development
WORKDIR /app

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

WORKDIR /app/frontend
COPY frontend/package.json frontend/bun.lock* ./
RUN bun install --frozen-lockfile

WORKDIR /app
COPY src/ ./src/
COPY package.json ./
COPY frontend/ ./frontend/
RUN mkdir -p /app/data

EXPOSE 3000 5173

CMD ["sh", "-c", "bun run dev:backend & (cd frontend && bun run dev -- --host 0.0.0.0) & wait"]

# Stage 1: Build frontend
FROM oven/bun:1-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package.json frontend/bun.lock* ./
RUN bun install --frozen-lockfile
COPY frontend/ .
RUN bun run build

# Stage 2: Install backend production dependencies
FROM oven/bun:1-alpine AS backend-deps
WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production

# Stage 3: Final image
FROM oven/bun:1-alpine AS final
WORKDIR /app

# Copy backend deps
COPY --from=backend-deps /app/node_modules ./node_modules

# Copy source
COPY src/ ./src/
COPY package.json ./

# Copy frontend build output
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Create data directory
RUN mkdir -p /app/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3000/health || exit 1

CMD ["bun", "src/server.ts"]
