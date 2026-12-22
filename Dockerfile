# The Build_Core studio as a container for Google Cloud Run (README: "Hosting the studio on Google Cloud Run").
# Cloud Build builds it (cloudbuild.yaml). No secret ever goes into the image: Cloud Run hands the settings to the running
# container from Secret Manager. Only the public NEXT_PUBLIC_* values are built in (every browser sees them anyway).
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# 1. packages (postinstall runs prisma generate, so the schema comes first)
FROM base AS deps
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# 2. the build: the small standalone server (next.config.ts, NEXT_OUTPUT=standalone)
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_SITE_NAME
ARG NEXT_PUBLIC_CONTACT_EMAIL
# an empty value must not replace the default the code has
RUN for v in NEXT_PUBLIC_APP_URL NEXT_PUBLIC_SITE_NAME NEXT_PUBLIC_CONTACT_EMAIL; do [ -n "$(printenv $v)" ] || unset $v; done; \
    NEXT_OUTPUT=standalone npx next build

# 3. what runs: server.js, the static files and the Prisma engine, as the unprivileged "node" user
FROM base AS run
ENV NODE_ENV=production PORT=8080 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/node_modules/.prisma ./node_modules/.prisma
USER node
EXPOSE 8080
CMD ["node", "server.js"]
