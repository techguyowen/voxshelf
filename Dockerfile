# VoxShelf — multi-stage production image (Next.js standalone + native sqlite)
FROM node:24-slim AS base

# ---- dependencies (may compile better-sqlite3 from source) ----
FROM base AS deps
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

# ---- build ----
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---- production runner ----
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production \
  NEXT_TELEMETRY_DISABLED=1 \
  DATA_DIR=/app/data \
  PORT=48291 \
  HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/scripts/reset-password.mjs ./scripts/reset-password.mjs

RUN mkdir -p /app/data && chown nextjs:nodejs /app/data

# Native .m4b chapterized audiobook exports (audiobookExport.ts shells to ffmpeg) and offline speech synthesis (espeak-ng).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg espeak-ng espeak-ng-data ca-certificates && rm -rf /var/lib/apt/lists/*

USER nextjs

LABEL org.opencontainers.image.title="VoxShelf" \
  org.opencontainers.image.description="Self-hostable text-to-speech app powered by Gemini speech generation" \
  org.opencontainers.image.licenses="AGPL-3.0-or-later"

EXPOSE 48291
VOLUME /app/data
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||48291)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
