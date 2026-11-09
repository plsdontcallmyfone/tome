# tome: one image for the API (with its loops) and one for the web app. Build from the repo root:
#   docker build -f deploy/Dockerfile --target api -t tome-api .
#   docker build -f deploy/Dockerfile --target web --build-arg NEXT_PUBLIC_TOME_API=https://api.example -t tome-web .
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=1
RUN corepack enable && corepack prepare pnpm@10.30.3 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages packages
COPY services services
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

# The API runs its TypeScript directly (tsx), the same way it runs locally.
FROM deps AS api
COPY data/catalysts data/catalysts
COPY programs/devnet.json programs/devnet.json
ENV NODE_ENV=production TOME_API_HOST=0.0.0.0 TOME_API_PORT=12201
EXPOSE 12201
USER node
WORKDIR /app/services/api
CMD ["npx", "tsx", "src/server.ts"]

FROM deps AS web-build
ARG NEXT_PUBLIC_TOME_API
ARG NEXT_PUBLIC_PRIVY_APP_ID
ENV NEXT_PUBLIC_TOME_API=$NEXT_PUBLIC_TOME_API NEXT_PUBLIC_PRIVY_APP_ID=$NEXT_PUBLIC_PRIVY_APP_ID NEXT_TELEMETRY_DISABLED=1
COPY apps/web apps/web
RUN pnpm --filter @tome/web build

FROM web-build AS web
ENV NODE_ENV=production
EXPOSE 12200
USER node
WORKDIR /app/apps/web
CMD ["npx", "next", "start", "--port", "12200", "--hostname", "0.0.0.0"]
